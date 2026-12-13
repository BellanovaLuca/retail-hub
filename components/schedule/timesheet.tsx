"use client";

/**
 * Modalità "Foglio orario" del foglio turni (§8.1), come i fogli Week 39/40: un blocco per giorno,
 * colonne persone per area (Vista, Sole, Jolly), mezze celle da 30' da "dipingere".
 * Usa gli stessi dati dell'editor persone × giorni; ogni giornata dipinta si salva con `onSaveDay`.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ClipboardPaste, Copy, Eraser } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent } from "@/components/ui/dialog";
import { weekdayOf } from "@/lib/domain/time";
import type { DepartmentRef, ShiftInput, Zone } from "@/lib/domain/types";
import {
  leaveFill,
  openingFor,
  repaintBreak,
  shiftRangeLabel,
  shiftsFromMarks,
  timesheetGroups,
  toPersonInput,
  toShiftInputs,
  type TimesheetCalendar,
} from "@/lib/export/timesheet-model";
import { formatHours, residualHoursByDay, totalContractHours } from "@/lib/hours";
import type { LeaveRecord, SchedulePerson, ShiftRecord } from "@/lib/schedule/types";
import { resolveBackOffice } from "@/lib/schedule/cells";
import { isHolidayClosure } from "@/lib/schedule/opening";
import { isFullDayLeave, leaveLabelAdmin } from "@/lib/schedule/view";
import {
  quickShiftFrom,
  repaintedSegments,
  segmentsToMarkedSlots,
  type MarkedSegment,
  type SlotMark,
} from "@/lib/shifts/slots";
import { cn } from "@/lib/utils";
import {
  COL_WIDTH,
  tableWidth,
  TimesheetColGroup,
  TimesheetDay,
  type Brush,
  type DayData,
  type DayLeave,
  type TimesheetColumn,
} from "./timesheet-day";

/** Stessa forma dell'input della Server Action `saveShiftDay`. */
export type TimesheetSaveInput = {
  weekId: string;
  profileId: string;
  date: string;
  templateId: string | null;
  segments: { start: string; end: string; isBackOffice: boolean | null }[];
  breakMinutes: number;
  departmentId: string | null;
  zone: Zone | null;
  note: string | null;
};

export type TimesheetProps = {
  weekId: string;
  weekNumber: number;
  days: string[];
  today: string;
  shifts: ShiftRecord[];
  leaves: LeaveRecord[];
  /** Richieste di assenza in attesa (solo admin): colonna in verde tratteggiato. */
  pendingRequests?: { profileId: string; date: string }[];
  people: SchedulePerson[];
  departments: DepartmentRef[];
  calendar: TimesheetCalendar;
  readOnly?: boolean;
  onSaveDay?: (input: TimesheetSaveInput) => Promise<{ ok: boolean; message?: string }>;
  /** Messaggio della regola violata nella mezz'ora che inizia a `start` ("HH:mm"). */
  violationsByDaySlot?: (date: string, start: string) => string | undefined;
};

const MAX_SEGMENTS = 4;
const WEEKDAYS = ["lun", "mar", "mer", "gio", "ven", "sab", "dom"];
const k = (profileId: string, date: string) => `${profileId}|${date}`;

/**
 * Giornata modificata e non ancora confermata dal server. Di solito bastano le mezze celle
 * dipinte; `segments` (con la sua pausa) c'è quando la giornata è stata scritta per intero —
 * turno standard con un tocco, colonna incollata, colonna svuotata — e vale così com'è.
 */
type Override = {
  marks: SlotMark[];
  zone: Zone | null;
  segments?: MarkedSegment[];
  breakMinutes?: number;
};

/** Una giornata scritta per intero: le fasce e la pausa. */
type DayContent = { segments: MarkedSegment[]; breakMinutes: number };

const QUICK_TAP_KEY = "foglio-orario:tocco-turno";

/** Riusa l'oggetto precedente se la firma non cambia: i giorni non toccati non si rirenderizzano. */
function useStableDays(make: () => { sig: string; value: DayData }[], deps: unknown[]) {
  const cache = useRef(new Map<string, { sig: string; value: DayData }>());
  return useMemo(() => {
    const out = make().map((entry) => {
      const prev = cache.current.get(entry.value.date);
      if (prev && prev.sig === entry.sig) return prev.value;
      cache.current.set(entry.value.date, entry);
      return entry.value;
    });
    return out;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function Timesheet({
  weekId,
  weekNumber,
  days,
  today,
  shifts,
  leaves,
  pendingRequests,
  people,
  departments,
  calendar,
  readOnly = false,
  onSaveDay,
  violationsByDaySlot,
}: TimesheetProps) {
  const [brush, setBrush] = useState<Brush>("sale");
  const [overrides, setOverrides] = useState<Map<string, Override>>(new Map());
  const [zonePrompt, setZonePrompt] = useState<{
    profileId: string;
    date: string;
    marks: SlotMark[];
    content?: DayContent;
  } | null>(null);
  // Un tocco su una colonna vuota inserisce il turno standard (8 h + 1 h di pausa).
  const [quickTap, setQuickTap] = useState(true);
  useEffect(() => {
    try {
      if (window.localStorage.getItem(QUICK_TAP_KEY) === "0") setQuickTap(false);
    } catch {
      // Senza memoria del browser resta attivo.
    }
  }, []);
  const toggleQuickTap = (on: boolean) => {
    setQuickTap(on);
    try {
      window.localStorage.setItem(QUICK_TAP_KEY, on ? "1" : "0");
    } catch {
      // La scelta vale comunque per questa visita.
    }
  };
  // Colonna (persona × giorno) scelta toccando il nome, e colonna copiata.
  const [selected, setSelected] = useState<{ profileId: string; date: string } | null>(null);
  const [clip, setClip] = useState<(DayContent & { label: string }) | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [saving, setSaving] = useState(0);
  const editable = !readOnly && Boolean(onSaveDay);

  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const groups = useMemo(() => timesheetGroups(people), [people]);
  const columns: TimesheetColumn[] = useMemo(
    () =>
      groups.flatMap((g) =>
        g.people.map((p) => ({
          id: p.id,
          displayName: p.displayName,
          shortLabel: p.shortLabel,
          zone: g.zone,
        })),
      ),
    [groups],
  );
  const personInputs = useMemo(() => people.map(toPersonInput), [people]);

  /** Turni salvati per giornata (persona|data). */
  const recordsByKey = useMemo(() => {
    const map = new Map<string, ShiftRecord[]>();
    for (const s of shifts)
      map.set(k(s.profileId, s.date), [...(map.get(k(s.profileId, s.date)) ?? []), s]);
    for (const list of map.values())
      list.sort((a, b) => (a.start ?? "").localeCompare(b.start ?? ""));
    return map;
  }, [shifts]);
  const baseInputs = useMemo(() => toShiftInputs(shifts, peopleById), [shifts, peopleById]);

  // Le modifiche ottimistiche restano finché il server non restituisce i dati aggiornati. Una
  // giornata dipinta da tastiera aspetta qualche istante prima di salvare (timer): finché il
  // timer è pendente, o il salvataggio è in corso, o si sta scegliendo l'area, i dati che
  // arrivano dal server (il ricarico dopo un altro salvataggio, un collega che modifica) NON
  // la cancellano, altrimenti le ore appena scritte sparirebbero senza essere mai salvate.
  const inflight = useRef(new Map<string, number>());
  const timers = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const promptKey = useRef<string | null>(null);
  promptKey.current = zonePrompt ? k(zonePrompt.profileId, zonePrompt.date) : null;
  const lastShifts = useRef(shifts);
  useEffect(() => {
    if (lastShifts.current === shifts) return;
    lastShifts.current = shifts;
    setOverrides((prev) => {
      const next = new Map(
        [...prev].filter(
          ([key]) =>
            (inflight.current.get(key) ?? 0) > 0 ||
            timers.current.has(key) ||
            promptKey.current === key,
        ),
      );
      return next.size === prev.size ? prev : next;
    });
  }, [shifts]);
  const overridesRef = useRef(overrides);
  overridesRef.current = overrides;

  /** Base comune per i turni ricostruiti dalle mezze celle (reparto, pausa, turni com'erano). */
  const metaFor = useCallback(
    (profileId: string, date: string) => {
      const records = recordsByKey.get(k(profileId, date)) ?? [];
      const timed = records.filter((r) => r.start && r.end);
      const first = timed[0] ?? records[0];
      const person = peopleById.get(profileId);
      return {
        first,
        departmentId: first?.departmentId ?? null,
        note: first?.note ?? null,
        zone: (records.find((r) => r.zone)?.zone ?? null) as Zone | null,
        // Pausa della giornata: resta se ridipingendo il numero di pezzi non cambia.
        breakMinutes: timed.reduce((sum, r) => sum + r.breakMinutes, 0),
        // Turni salvati (back office risolto): ridipingendo si applicano solo le celle cambiate.
        original: timed.map((r) => ({
          start: r.start!,
          end: r.end!,
          backOffice: resolveBackOffice(r, person),
        })),
      };
    },
    [recordsByKey, peopleById],
  );

  /** Turni effettivi: salvati, sostituiti dalle giornate ridipinte in attesa di conferma. */
  const effectiveInputs = useMemo(() => {
    if (overrides.size === 0) return baseInputs;
    const out: ShiftInput[] = baseInputs.filter((s) => !overrides.has(k(s.profileId, s.date)));
    for (const [key, o] of overrides) {
      const [profileId, date] = key.split("|");
      const meta = metaFor(profileId, date);
      const person = peopleById.get(profileId);
      const zone = o.zone ?? (person && person.homeZone !== "jolly" ? person.homeZone : null);
      if (o.segments) {
        out.push(
          ...o.segments.map((seg, i) => ({
            profileId,
            date,
            start: seg.start,
            end: seg.end,
            breakMinutes: i === 0 ? (o.breakMinutes ?? 0) : 0,
            zone,
            backOffice: seg.backOffice,
            departmentId: meta.departmentId,
          })),
        );
        continue;
      }
      out.push(
        ...shiftsFromMarks(
          o.marks,
          {
            profileId,
            date,
            zone,
            departmentId: meta.departmentId,
            breakMinutes: meta.breakMinutes,
          },
          meta.original,
        ),
      );
    }
    return out;
  }, [baseInputs, overrides, metaFor, peopleById]);

  const leaveByKey = useMemo(
    () => new Map(leaves.filter(isFullDayLeave).map((l) => [k(l.profileId, l.date), l])),
    [leaves],
  );
  const pendingSet = useMemo(
    () => new Set((pendingRequests ?? []).map((p) => k(p.profileId, p.date))),
    [pendingRequests],
  );

  const dayData = useStableDays(() => {
    const residuals = columns.map((c) =>
      residualHoursByDay(
        peopleById.get(c.id)?.weeklyHours ?? null,
        effectiveInputs.filter((s) => s.profileId === c.id),
        days,
      ),
    );
    return days.map((date, d) => {
      const holiday = calendar.holidays.find((h) => h.date === date) ?? null;
      const leavesOfDay: DayLeave[] = columns.map((c) => {
        const leave = leaveByKey.get(k(c.id, date));
        if (leave) {
          return {
            fill: leaveFill(leave),
            // L'assenza colora la colonna ma non la blocca: ci si può dipingere sopra (il turno
            // resta segnalato in conflitto; un turno rapido di assenza viene sostituito).
            label: `${leaveLabelAdmin(leave)}${leave.source === "request" ? " · richiesta approvata" : ""}`,
          };
        }
        if (pendingSet.has(k(c.id, date))) return { fill: "pending", label: "Richiesta in attesa" };
        return null;
      });
      const value: DayData = {
        date,
        label: `${WEEKDAYS[weekdayOf(date) - 1]} ${Number(date.slice(8, 10))}`,
        closed: isHolidayClosure(date, calendar),
        holidayLabel: holiday?.label ?? null,
        opening: openingFor(date, calendar),
        inputs: effectiveInputs.filter((s) => s.date === date),
        residual: residuals.map((r) => r[d]?.before ?? null),
        leaves: leavesOfDay,
      };
      const { inputs, ...rest } = value;
      const sig = JSON.stringify([
        rest,
        inputs.map((s) => [
          s.profileId,
          s.start,
          s.end,
          s.backOffice,
          s.zone,
          s.breakMinutes,
          s.departmentId,
        ]),
        columns.map((c) => c.id),
      ]);
      return { sig, value };
    });
  }, [columns, peopleById, effectiveInputs, days, calendar, leaveByKey, pendingSet]);

  // --- Salvataggio ----------------------------------------------------------------------------

  const chains = useRef(new Map<string, Promise<unknown>>());
  const saveRef = useRef(onSaveDay);
  saveRef.current = onSaveDay;
  // I turni «com'erano» si leggono al momento del salvataggio: tra la pittura e il salvataggio
  // (attesa da tastiera, salvataggi in coda) i dati del server possono essere cambiati.
  const metaRef = useRef(metaFor);
  metaRef.current = metaFor;

  const dropOverride = useCallback((key: string) => {
    setOverrides((prev) => {
      if (!prev.has(key)) return prev;
      const next = new Map(prev);
      next.delete(key);
      return next;
    });
  }, []);

  const runSave = useCallback(
    (profileId: string, date: string) => {
      const key = k(profileId, date);
      const save = saveRef.current;
      if (!save) return;
      inflight.current.set(key, (inflight.current.get(key) ?? 0) + 1);
      setSaving((n) => n + 1);
      const previous = chains.current.get(key) ?? Promise.resolve();
      const job = previous.then(async () => {
        // Si salva l'ultimo stato dipinto, anche se nel frattempo è cambiato.
        const o = overridesRef.current.get(key);
        if (!o) return;
        const person = peopleById.get(profileId);
        const meta = metaRef.current(profileId, date);
        const defaultBo = person ? !person.countsForCoverage : false;
        const segments = (o.segments ?? repaintedSegments(meta.original, o.marks)).map((s) => ({
          start: s.start,
          end: s.end,
          // null = valore predefinito del profilo: lo si scrive solo se diverso.
          isBackOffice: s.backOffice === defaultBo ? null : s.backOffice,
        }));
        try {
          const res = await save({
            weekId,
            profileId,
            date,
            templateId: null,
            segments,
            breakMinutes: o.segments
              ? (o.breakMinutes ?? 0)
              : repaintBreak(meta.breakMinutes, meta.original, segments.length),
            departmentId: meta.departmentId,
            zone: o.zone ?? meta.zone,
            note: meta.note,
          });
          if (!res.ok) {
            setMessage(res.message ?? "Turno non salvato.");
            dropOverride(key);
          } else setMessage(null);
        } catch {
          setMessage("Turno non salvato: controlla la connessione e riprova.");
          dropOverride(key);
        }
      });
      chains.current.set(key, job);
      void job.finally(() => {
        inflight.current.set(key, (inflight.current.get(key) ?? 1) - 1);
        setSaving((n) => n - 1);
      });
    },
    [weekId, peopleById, dropOverride],
  );

  const applyAndSave = useCallback(
    (
      profileId: string,
      date: string,
      marks: SlotMark[],
      zone: Zone | null,
      debounceMs: number,
      content?: DayContent,
    ) => {
      const key = k(profileId, date);
      // Una giornata scritta per intero e non ancora confermata dal server fa da base: se la
      // si ritocca subito, orari esatti e pausa restano i suoi (e non quelli, ormai vecchi,
      // dell'ultimo dato arrivato dal server).
      const pending = overridesRef.current.get(key);
      if (!content && pending?.segments) {
        const segments = repaintedSegments(pending.segments, marks);
        content = {
          segments,
          breakMinutes: repaintBreak(pending.breakMinutes ?? 0, pending.segments, segments.length),
        };
      }
      const pieces = content?.segments ?? repaintedSegments(metaFor(profileId, date).original, marks);
      if (pieces.length > MAX_SEGMENTS) {
        setMessage(`Al massimo ${MAX_SEGMENTS} fasce per giornata: riempi qualche vuoto.`);
        return;
      }
      const next: Override = content ? { marks, zone, ...content } : { marks, zone };
      setOverrides((prev) => new Map(prev).set(key, next));
      overridesRef.current = new Map(overridesRef.current).set(key, next);
      const timer = timers.current.get(key);
      if (timer) clearTimeout(timer);
      if (debounceMs > 0) {
        timers.current.set(
          key,
          setTimeout(() => {
            timers.current.delete(key);
            runSave(profileId, date);
          }, debounceMs),
        );
      } else {
        timers.current.delete(key);
        runSave(profileId, date);
      }
    },
    [runSave, metaFor],
  );

  // Smontando il foglio (cambio vista, altra settimana) le giornate dipinte da tastiera e non
  // ancora salvate partono subito: cancellare i timer le farebbe perdere in silenzio.
  const runSaveRef = useRef(runSave);
  runSaveRef.current = runSave;
  useEffect(() => {
    const t = timers.current;
    return () => {
      for (const [key, id] of [...t]) {
        clearTimeout(id);
        t.delete(key);
        const [profileId, date] = key.split("|");
        runSaveRef.current(profileId, date);
      }
    };
  }, []);

  // Chiudere la pagina con giornate in attesa o in salvataggio farebbe perdere le ultime ore.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      const saving = [...inflight.current.values()].some((n) => n > 0);
      if (timers.current.size > 0 || saving) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, []);

  const onCommit = useCallback(
    (profileId: string, date: string, marks: SlotMark[], debounceMs: number) => {
      if (!editable) return;
      const person = peopleById.get(profileId);
      const key = k(profileId, date);
      const zone = overridesRef.current.get(key)?.zone ?? metaFor(profileId, date).zone;
      // Per i jolly la prima pittura della giornata chiede l'area.
      if (person?.homeZone === "jolly" && !zone && marks.some(Boolean)) {
        setOverrides((prev) => new Map(prev).set(key, { marks, zone: null }));
        setZonePrompt({ profileId, date, marks });
        return;
      }
      applyAndSave(profileId, date, marks, zone, debounceMs);
    },
    [editable, peopleById, metaFor, applyAndSave],
  );

  const chooseZone = (zone: Zone | null) => {
    const prompt = zonePrompt;
    setZonePrompt(null);
    if (!prompt) return;
    if (!zone) {
      dropOverride(k(prompt.profileId, prompt.date));
      return;
    }
    applyAndSave(prompt.profileId, prompt.date, prompt.marks, zone, 0, prompt.content);
  };

  /** Scrive una giornata per intero (turno standard, colonna incollata o svuotata). */
  const applyDay = useCallback(
    (profileId: string, date: string, content: DayContent) => {
      if (!editable) return;
      const person = peopleById.get(profileId);
      const key = k(profileId, date);
      const marks = segmentsToMarkedSlots(content.segments);
      const zone = overridesRef.current.get(key)?.zone ?? metaFor(profileId, date).zone;
      // Per i jolly la prima scrittura della giornata chiede l'area.
      if (person?.homeZone === "jolly" && !zone && content.segments.length > 0) {
        setOverrides((prev) => new Map(prev).set(key, { marks, zone: null, ...content }));
        setZonePrompt({ profileId, date, marks, content });
        return;
      }
      applyAndSave(profileId, date, marks, zone, 0, content);
    },
    [editable, peopleById, metaFor, applyAndSave],
  );

  /** Com'è adesso una giornata (con le modifiche in attesa): quello che «Copia» mette da parte. */
  const dayContent = useCallback(
    (profileId: string, date: string): DayContent => {
      const o = overridesRef.current.get(k(profileId, date));
      const meta = metaFor(profileId, date);
      if (o?.segments) return { segments: o.segments, breakMinutes: o.breakMinutes ?? 0 };
      if (o) {
        const segments = repaintedSegments(meta.original, o.marks);
        return {
          segments,
          breakMinutes: repaintBreak(meta.breakMinutes, meta.original, segments.length),
        };
      }
      return { segments: meta.original, breakMinutes: meta.breakMinutes };
    },
    [metaFor],
  );

  const columnLabel = useCallback(
    (profileId: string, date: string) =>
      `${peopleById.get(profileId)?.displayName ?? "—"} · ${WEEKDAYS[weekdayOf(date) - 1]} ${Number(date.slice(8, 10))}`,
    [peopleById],
  );

  const selectColumn = useCallback((profileId: string, date: string) => {
    setSelected((prev) =>
      prev?.profileId === profileId && prev.date === date ? prev : { profileId, date },
    );
  }, []);

  const quickShift = useCallback(
    (profileId: string, date: string, slot: number) => {
      const q = quickShiftFrom(slot, brush === "bo");
      selectColumn(profileId, date);
      applyDay(profileId, date, { segments: [q.segment], breakMinutes: q.breakMinutes });
    },
    [brush, applyDay, selectColumn],
  );

  const copyColumn = useCallback(
    (profileId: string, date: string) => {
      const content = dayContent(profileId, date);
      selectColumn(profileId, date);
      setClip({ ...content, label: columnLabel(profileId, date) });
      setMessage(null);
    },
    [dayContent, selectColumn, columnLabel],
  );

  const clipRef = useRef(clip);
  clipRef.current = clip;
  const pasteColumn = useCallback(
    (profileId: string, date: string) => {
      const c = clipRef.current;
      if (!c) {
        setMessage("Prima copia una colonna: tocca il nome in cima alla colonna e poi «Copia».");
        return;
      }
      selectColumn(profileId, date);
      applyDay(profileId, date, { segments: c.segments, breakMinutes: c.breakMinutes });
    },
    [applyDay, selectColumn],
  );

  const clearColumn = useCallback(
    (profileId: string, date: string) => applyDay(profileId, date, { segments: [], breakMinutes: 0 }),
    [applyDay],
  );

  const toggleBrush = useCallback(() => setBrush((b) => (b === "sale" ? "bo" : "sale")), []);

  const contractTotal = totalContractHours(people);
  const minWidth = tableWidth(columns.length);
  const maxWidth = tableWidth(columns.length, COL_WIDTH.personMax);
  const promptPerson = zonePrompt ? peopleById.get(zonePrompt.profileId) : undefined;

  const selectedContent = selected ? dayContent(selected.profileId, selected.date) : null;
  const selectedRange = selectedContent ? shiftRangeLabel(selectedContent.segments) : "";

  return (
    <div className="flex flex-col gap-4">
      {/* Strumenti sempre a portata di mano: il foglio è lungo, la barra resta in alto. */}
      <div className="sticky top-0 z-20 -mx-1 flex flex-col gap-2 border-b border-line bg-background px-1 py-2">
        <div className="flex flex-wrap items-center gap-x-5 gap-y-2">
          {editable ? (
            <div role="radiogroup" aria-label="Pennello" className="flex border border-foreground">
              {(
                [
                  ["sale", "Vendita"],
                  ["bo", "Back office"],
                ] as const
              ).map(([value, label], i) => (
                <button
                  key={value}
                  type="button"
                  role="radio"
                  aria-checked={brush === value}
                  onClick={() => setBrush(value)}
                  className={cn(
                    "flex min-h-9 items-center gap-2 px-3 text-sm",
                    i > 0 && "border-l border-foreground",
                    brush === value && "bg-foreground text-background",
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      "inline-block size-3 border border-shift-ink",
                      value === "sale" ? "bg-shift" : "bg-shift-soft text-shift-ink hatch",
                    )}
                  />
                  {label}
                </button>
              ))}
            </div>
          ) : null}
          {editable ? (
            <label className="flex min-h-9 cursor-pointer items-center gap-2 text-sm">
              <input
                type="checkbox"
                className="size-4 accent-foreground"
                checked={quickTap}
                onChange={(e) => toggleQuickTap(e.target.checked)}
              />
              Un tocco = turno di 8 h + 1 h di pausa
            </label>
          ) : null}
          <p className="text-xs text-muted" aria-live="polite">
            {saving > 0 ? "Salvataggio…" : ""}
          </p>
        </div>

        {editable ? (
          <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-sm">
            <span className="text-muted">
              {selected ? (
                <>
                  Colonna:{" "}
                  <strong className="font-semibold text-foreground">
                    {columnLabel(selected.profileId, selected.date)}
                  </strong>
                  <span className="nums"> · {selectedRange || "vuota"}</span>
                </>
              ) : (
                "Tocca un nome in cima a una colonna per copiarla, incollarla o svuotarla."
              )}
            </span>
            <Button
              size="sm"
              variant="secondary"
              disabled={!selected}
              onClick={() => selected && copyColumn(selected.profileId, selected.date)}
            >
              <Copy aria-hidden /> Copia
            </Button>
            <Button
              size="sm"
              variant="secondary"
              disabled={!selected || !clip}
              onClick={() => selected && pasteColumn(selected.profileId, selected.date)}
            >
              <ClipboardPaste aria-hidden /> Incolla
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={!selected || !selectedRange}
              onClick={() => selected && clearColumn(selected.profileId, selected.date)}
            >
              <Eraser aria-hidden /> Svuota
            </Button>
            {clip ? (
              <span className="text-xs text-muted nums">
                Copiata: {clip.label} ({shiftRangeLabel(clip.segments) || "vuota"}
                {clip.breakMinutes ? ` · pausa ${clip.breakMinutes}'` : ""})
              </span>
            ) : null}
          </div>
        ) : null}
      </div>

      <ul className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
        <Legend className="bg-shift">Vendita</Legend>
        <Legend className="bg-shift-soft text-shift-ink hatch">Back office</Legend>
        <Legend className="bg-danger/10">Ferie</Legend>
        <Legend className="bg-success/10">Richiesta approvata</Legend>
        {pendingRequests ? (
          <Legend className="border-dashed border-success bg-success/5">In attesa</Legend>
        ) : null}
        <Legend className="bg-line/60">Altre assenze</Legend>
        <Legend className="bg-surface">Fuori orario</Legend>
      </ul>

      {message ? (
        <p role="alert" className="border-l-2 border-danger pl-3 text-sm text-danger">
          {message}
        </p>
      ) : null}

      <div className="overflow-x-auto border-y border-line">
        <table
          className="w-full table-fixed border-collapse text-sm"
          style={{ minWidth, maxWidth }}
          aria-label={`Foglio orario della week ${weekNumber}`}
        >
          <TimesheetColGroup count={columns.length} />
          <thead>
            <tr>
              <th
                colSpan={2}
                rowSpan={2}
                scope="col"
                className="py-2 text-left align-bottom font-display text-4xl font-light nums"
              >
                {weekNumber}
              </th>
              {groups.map((g) => (
                <th
                  key={g.zone}
                  colSpan={g.people.length}
                  scope="colgroup"
                  className={cn(
                    "border-l-2 border-l-foreground py-1 text-center eyebrow font-bold",
                    g.zone === "vista"
                      ? "bg-vista/15 text-vista-ink"
                      : g.zone === "sole"
                        ? "bg-sole/15 text-sole-ink"
                        : "bg-surface",
                  )}
                >
                  {g.label}
                </th>
              ))}
              <th
                colSpan={5}
                rowSpan={2}
                scope="col"
                className="border-l-2 border-l-foreground px-2 text-right align-bottom text-xs text-muted"
              >
                Contratto
                <span className="block font-display text-xl font-light text-foreground nums">
                  {formatHours(contractTotal)} h
                </span>
              </th>
            </tr>
            <tr>
              {columns.map((c) => {
                const h = peopleById.get(c.id)?.weeklyHours;
                return (
                  <th
                    key={c.id}
                    scope="col"
                    className="border-l border-line-strong pb-1 text-center text-[0.625rem] font-normal text-muted nums"
                    title={`${c.displayName}: ore di contratto`}
                  >
                    {h == null ? "—" : formatHours(h)}
                  </th>
                );
              })}
            </tr>
          </thead>
          {dayData.map((day, i) => (
            <TimesheetDay
              key={day.date}
              day={day}
              columns={columns}
              people={personInputs}
              departments={departments}
              isToday={day.date === today}
              prevDate={days[i - 1] ?? null}
              nextDate={days[i + 1] ?? null}
              readOnly={!editable}
              brush={brush}
              onToggleBrush={toggleBrush}
              onCommit={onCommit}
              quickTap={quickTap}
              selectedId={selected?.date === day.date ? selected.profileId : null}
              onSelect={selectColumn}
              onQuickShift={quickShift}
              onCopy={copyColumn}
              onPaste={pasteColumn}
              violationsByDaySlot={violationsByDaySlot}
            />
          ))}
        </table>
      </div>

      {editable ? (
        <p className="text-xs text-muted">
          Un tocco su una colonna vuota inserisce il turno di 8 ore con 1 ora di pausa a partire
          da quell&apos;ora (si può disattivare qui sopra); trascinando si dipinge o si cancella
          come prima. Per copiare una colonna tocca il nome in cima, poi «Copia», tocca il nome di
          un&apos;altra colonna (anche di un altro giorno) e «Incolla». Tastiera: frecce per
          muoversi, <kbd className="nums">8</kbd> turno di 8 ore, <kbd className="nums">1</kbd> ora
          piena, <kbd>.</kbd> o <kbd className="nums">5</kbd> mezz&apos;ora, <kbd>Canc</kbd> svuota
          l&apos;ora, <kbd>B</kbd> alterna back office, <kbd>Ctrl</kbd>+<kbd>C</kbd> /{" "}
          <kbd>Ctrl</kbd>+<kbd>V</kbd> copia e incolla la colonna. I vuoti in mezzo al turno
          diventano la pausa.
        </p>
      ) : null}

      <Dialog open={Boolean(zonePrompt)} onOpenChange={(open) => (open ? null : chooseZone(null))}>
        {zonePrompt ? (
          <DialogContent
            title="In quale area?"
            description={`${promptPerson?.displayName ?? "La persona"} è jolly: scegli l'area del turno di ${
              WEEKDAYS[weekdayOf(zonePrompt.date) - 1]
            } ${Number(zonePrompt.date.slice(8, 10))}. Si può cambiare dal dettaglio della giornata.`}
          >
            <div className="flex gap-3">
              <Button className="flex-1" variant="secondary" onClick={() => chooseZone("vista")}>
                <span aria-hidden className="size-2 rounded-full bg-vista" /> Vista
              </Button>
              <Button className="flex-1" variant="secondary" onClick={() => chooseZone("sole")}>
                <span aria-hidden className="size-2 rounded-full bg-sole" /> Sole
              </Button>
            </div>
          </DialogContent>
        ) : null}
      </Dialog>
    </div>
  );
}

function Legend({ className, children }: { className: string; children: React.ReactNode }) {
  return (
    <li className="flex items-center gap-1.5">
      <span
        aria-hidden
        className={cn("inline-block size-3 border border-line-strong", className)}
      />
      {children}
    </li>
  );
}
