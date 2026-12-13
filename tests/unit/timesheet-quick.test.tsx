// @vitest-environment jsdom
/**
 * Foglio orario: un tocco su una colonna vuota inserisce il turno di 8 ore con 1 ora di pausa;
 * le colonne (persona × giorno) si copiano e si incollano, anche su un altro giorno.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Timesheet, type TimesheetSaveInput } from "@/components/schedule/timesheet";
import type { SchedulePerson, ShiftRecord } from "@/lib/schedule/types";
import { quickShiftFrom, slotIndex } from "@/lib/shifts/slots";

afterEach(() => cleanup());

const DAYS = Array.from({ length: 7 }, (_, i) => `2026-10-${String(19 + i).padStart(2, "0")}`);
const person = (
  id: string,
  displayName: string,
  homeZone: SchedulePerson["homeZone"],
): SchedulePerson => ({
  id,
  displayName,
  shortLabel: displayName.toUpperCase(),
  color: null,
  homeZone,
  weeklyHours: 40,
  countsForCoverage: true,
  primaryDepartmentId: "d-ott",
  departmentIds: ["d-ott"],
});
// Colonne del foglio: prima il Vista (Francy = 0), poi il Sole (Giulia = 1).
const PEOPLE = [person("p-giu", "Giulia", "sole"), person("p-fra", "Francy", "vista")];
const CALENDAR = {
  openingHours: Object.fromEntries(
    [1, 2, 3, 4, 5, 6, 7].map((d) => [String(d), { open: "10:00", close: "20:00" }]),
  ),
  exceptions: {},
  holidays: [],
};
const shift = (over: Partial<ShiftRecord>): ShiftRecord => ({
  id: "s1",
  profileId: "p-fra",
  date: DAYS[0],
  templateId: null,
  start: "09:30",
  end: "18:30",
  breakMinutes: 60,
  departmentId: null,
  zone: null,
  isBackOffice: null,
  note: null,
  conflict: false,
  ...over,
});

function setup(shifts: ShiftRecord[] = []) {
  const saved: TimesheetSaveInput[] = [];
  const onSaveDay = vi.fn(async (input: TimesheetSaveInput) => {
    saved.push(input);
    return { ok: true };
  });
  render(
    <Timesheet
      weekId="w1"
      weekNumber={43}
      days={DAYS}
      today={DAYS[0]}
      shifts={shifts}
      leaves={[]}
      people={PEOPLE}
      departments={[{ id: "d-ott", name: "Ottici" }]}
      calendar={CALENDAR}
      onSaveDay={onSaveDay}
    />,
  );
  return { saved };
}
const cell = (day: number, col: number, time: string) =>
  document.getElementById(`ts-${DAYS[day]}-${col}-${slotIndex(time)}`)!;
const flush = () => act(async () => void (await Promise.resolve()));
async function tap(el: HTMLElement) {
  fireEvent.pointerDown(el, { button: 0 });
  await act(async () => void window.dispatchEvent(new Event("pointerup")));
  await flush();
}

describe("turno standard", () => {
  it("8 ore di lavoro e 1 di pausa dall'ora toccata", () => {
    expect(quickShiftFrom(slotIndex("10:00"))).toEqual({
      segment: { start: "10:00", end: "19:00", backOffice: false },
      breakMinutes: 60,
    });
    expect(quickShiftFrom(slotIndex("09:30"), true).segment).toEqual({
      start: "09:30",
      end: "18:30",
      backOffice: true,
    });
    // Troppo tardi: il foglio finisce alle 22 e sotto le 6 ore non c'è pausa.
    expect(quickShiftFrom(slotIndex("14:00"))).toEqual({
      segment: { start: "14:00", end: "22:00", backOffice: false },
      breakMinutes: 60,
    });
    expect(quickShiftFrom(slotIndex("17:00")).breakMinutes).toBe(0);
  });
});

describe("un tocco nel foglio orario", () => {
  it("su una colonna vuota inserisce 10–19 con 60' di pausa", async () => {
    const { saved } = setup();
    await tap(cell(0, 1, "10:00"));
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      profileId: "p-giu",
      date: DAYS[0],
      segments: [{ start: "10:00", end: "19:00" }],
      breakMinutes: 60,
    });
  });

  it("su una colonna che ha già un turno cancella solo la mezz'ora toccata", async () => {
    const { saved } = setup([shift({})]);
    await tap(cell(0, 0, "18:00"));
    expect(saved).toHaveLength(1);
    expect(saved[0].segments).toEqual([{ start: "09:30", end: "18:00", isBackOffice: null }]);
    // Stesso numero di pezzi: la pausa resta quella di prima.
    expect(saved[0].breakMinutes).toBe(60);
  });

  it("disattivato, il tocco dipinge mezz'ora come prima", async () => {
    const { saved } = setup();
    fireEvent.click(screen.getByRole("checkbox", { name: /Un tocco = turno di 8 h/ }));
    await tap(cell(0, 1, "10:00"));
    expect(saved[0]).toMatchObject({
      segments: [{ start: "10:00", end: "10:30" }],
      breakMinutes: 0,
    });
  });

  it("da tastiera: 8 inserisce il turno standard", async () => {
    const { saved } = setup();
    fireEvent.keyDown(cell(2, 0, "11:30"), { key: "8" });
    await flush();
    expect(saved[0]).toMatchObject({
      profileId: "p-fra",
      date: DAYS[2],
      segments: [{ start: "11:00", end: "20:00" }],
      breakMinutes: 60,
    });
  });
});

describe("copia e incolla delle colonne", () => {
  it("dal nome in cima alla colonna: copia e incolla su un'altra persona e un altro giorno", async () => {
    const { saved } = setup([shift({})]);
    // Colonna di Francy di lunedì (9:30–18:30, pausa 60): scegli e copia.
    fireEvent.click(screen.getAllByRole("button", { name: /^Francy, lun 19: scegli la colonna/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Copia" }));
    expect(screen.getByText(/Copiata: Francy · lun 19 \(9:30–18:30 · pausa 60'\)/)).toBeTruthy();
    // Incolla su Giulia di mercoledì.
    fireEvent.click(screen.getAllByRole("button", { name: /^Giulia, mer 21: scegli la colonna/ })[0]);
    fireEvent.click(screen.getByRole("button", { name: "Incolla" }));
    await flush();
    expect(saved).toHaveLength(1);
    expect(saved[0]).toMatchObject({
      profileId: "p-giu",
      date: DAYS[2],
      segments: [{ start: "09:30", end: "18:30", isBackOffice: null }],
      breakMinutes: 60,
    });
  });

  it("da tastiera: Ctrl+C e Ctrl+V sulla cella, poi «Svuota»", async () => {
    const { saved } = setup([shift({})]);
    fireEvent.keyDown(cell(0, 0, "12:00"), { key: "c", ctrlKey: true });
    fireEvent.keyDown(cell(1, 0, "12:00"), { key: "v", ctrlKey: true });
    await flush();
    expect(saved[0]).toMatchObject({ profileId: "p-fra", date: DAYS[1], breakMinutes: 60 });
    expect(saved[0].segments).toEqual([{ start: "09:30", end: "18:30", isBackOffice: null }]);
    // La colonna incollata resta scelta: «Svuota» la cancella.
    fireEvent.click(screen.getByRole("button", { name: "Svuota" }));
    await flush();
    expect(saved[1]).toMatchObject({ profileId: "p-fra", date: DAYS[1], segments: [] });
  });

  it("senza nulla di copiato «Incolla» non fa niente", () => {
    setup();
    fireEvent.click(screen.getAllByRole("button", { name: /^Giulia, lun 19: scegli la colonna/ })[0]);
    expect((screen.getByRole("button", { name: "Incolla" }) as HTMLButtonElement).disabled).toBe(
      true,
    );
  });
});
