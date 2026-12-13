/**
 * Modalità "foglio orario" (§8.1): ogni ora dalle 07:00 alle 22:00 è divisa in due mezze celle
 * da 30 minuti (30 slot). Qui la conversione tra fasce orarie e mezze celle "dipinte".
 */
import { fromMinutes, toMinutes } from "@/lib/domain/time";
import type { Interval } from "@/lib/domain/types";

export const SLOT_MINUTES = 30;
export const SLOT_FIRST_HOUR = 7;
export const SLOT_LAST_HOUR = 22;
const FIRST = SLOT_FIRST_HOUR * 60;
export const SLOT_COUNT = ((SLOT_LAST_HOUR - SLOT_FIRST_HOUR) * 60) / SLOT_MINUTES; // 30

/** Segno di una mezza cella: vendita, back office (righe diagonali) o vuota. */
export type SlotMark = "sale" | "bo" | null;

/** Fascia con il flag back office, come una riga di `shifts`. */
export type MarkedSegment = Interval & { backOffice: boolean };

/**
 * Indice della mezza cella che contiene `time` (07:00 → 0, 07:30 → 1, 21:30 → 29).
 * Fuori dalla griglia restituisce valori < 0 o ≥ SLOT_COUNT: il chiamante decide se scartarli.
 */
export function slotIndex(time: string): number {
  return Math.floor((toMinutes(time) - FIRST) / SLOT_MINUTES);
}

/** Orario di inizio della mezza cella `i` (0 → "07:00", 30 → "22:00"). */
export function slotTime(i: number): string {
  return fromMinutes(FIRST + i * SLOT_MINUTES);
}

/** Indici delle mezze celle toccate da una fascia (anche solo in parte), limitati alla griglia. */
function slotsOf(segment: Interval): number[] {
  const start = toMinutes(segment.start);
  const end = toMinutes(segment.end);
  const out: number[] = [];
  for (let i = 0; i < SLOT_COUNT; i++) {
    const s = FIRST + i * SLOT_MINUTES;
    if (s < end && s + SLOT_MINUTES > start) out.push(i);
  }
  return out;
}

/**
 * Fasce → mezze celle dipinte. Una mezza cella è dipinta se una fascia la tocca anche solo in parte
 * (un turno 10:15–… dipinge la mezza cella 10:00–10:30); ciò che sta fuori 07–22 è tagliato.
 */
export function segmentsToSlots(segments: Interval[]): boolean[] {
  const slots = Array<boolean>(SLOT_COUNT).fill(false);
  for (const seg of segments) for (const i of slotsOf(seg)) slots[i] = true;
  return slots;
}

/** Mezze celle dipinte → fasce: le celle consecutive si uniscono, i vuoti in mezzo diventano pausa/spezzato. */
export function slotsToSegments(slots: boolean[]): Interval[] {
  return markedSlotsToSegments(slots.map((on) => (on ? "sale" : null))).map(({ start, end }) => ({
    start,
    end,
  }));
}

/** Fasce con flag back office → mezze celle segnate ("bo" vince su "sale" se si sovrappongono). */
export function segmentsToMarkedSlots(segments: MarkedSegment[]): SlotMark[] {
  const marks = Array<SlotMark>(SLOT_COUNT).fill(null);
  for (const seg of segments) {
    for (const i of slotsOf(seg)) {
      if (seg.backOffice) marks[i] = "bo";
      else if (marks[i] === null) marks[i] = "sale";
    }
  }
  return marks;
}

/**
 * Mezze celle segnate → fasce: celle consecutive dello stesso tipo formano una fascia;
 * il passaggio da back office a vendita (es. 08:30–10:00 bo, 10:00–17:30 vendita) spezza il turno.
 */
export function markedSlotsToSegments(marks: SlotMark[]): MarkedSegment[] {
  const out: MarkedSegment[] = [];
  let i = 0;
  while (i < marks.length) {
    const mark = marks[i];
    if (mark === null) {
      i++;
      continue;
    }
    let j = i;
    while (j + 1 < marks.length && marks[j + 1] === mark) j++;
    out.push({ start: slotTime(i), end: slotTime(j + 1), backOffice: mark === "bo" });
    i = j + 1;
  }
  return out;
}

/** Valore della cella ORA (`hour` = 7…21): 1 se entrambe le mezze celle sono dipinte, 0,5 se una, 0 se nessuna. */
export function hourCellValue(slots: ReadonlyArray<boolean | SlotMark>, hour: number): 0 | 0.5 | 1 {
  const first = (hour - SLOT_FIRST_HOUR) * 2;
  const count = [slots[first], slots[first + 1]].filter((v) => !!v).length;
  return count === 2 ? 1 : count === 1 ? 0.5 : 0;
}

type MinuteSegment = { start: number; end: number; backOffice: boolean };

/** Toglie la fascia [from, to) da ogni segmento (che può spezzarsi in due). */
function subtract(segments: MinuteSegment[], from: number, to: number): MinuteSegment[] {
  const out: MinuteSegment[] = [];
  for (const s of segments) {
    if (s.end <= from || s.start >= to) {
      out.push(s);
      continue;
    }
    if (s.start < from) out.push({ ...s, end: from });
    if (s.end > to) out.push({ ...s, start: to });
  }
  return out;
}

/**
 * Giornata ridipinta → fasce da salvare, partendo dai turni com'erano (`original`) e applicando
 * solo le mezze celle che sono cambiate rispetto a quelle dipinte dai turni stessi. Così ciò che
 * non è stato toccato resta identico: un inizio alle 10:15 non diventa 10:00 e le ore fuori dalla
 * griglia 07–22 (es. un turno 06:00–14:00) non vengono tagliate.
 *
 * - mezza cella svuotata: quella mezz'ora si toglie dai turni;
 * - mezza cella dipinta dove non c'era nulla: si aggiunge la mezz'ora e, se la cella accanto era
 *   dipinta solo in parte dallo stesso tipo di turno (finiva alle 18:45), il turno si allunga
 *   fino al bordo senza lasciare un vuoto di un quarto d'ora;
 * - cambio vendita ↔ back office: cambia il tipo, gli orari restano quelli.
 */
export function repaintedSegments(original: MarkedSegment[], marks: SlotMark[]): MarkedSegment[] {
  const base = segmentsToMarkedSlots(original);
  let segs: MinuteSegment[] = original.map((s) => ({
    start: toMinutes(s.start),
    end: toMinutes(s.end),
    backOffice: s.backOffice,
  }));
  for (let i = 0; i < SLOT_COUNT; i++) {
    const mark = marks[i] ?? null;
    if (mark === base[i]) continue;
    const from = FIRST + i * SLOT_MINUTES;
    const to = from + SLOT_MINUTES;
    if (mark === null) {
      segs = subtract(segs, from, to);
      continue;
    }
    const backOffice = mark === "bo";
    if (base[i] !== null) {
      // Cambio di tipo: le parti dei turni dentro la mezza cella passano all'altro tipo.
      const inside = segs
        .filter((s) => s.start < to && s.end > from)
        .map((s) => ({ start: Math.max(s.start, from), end: Math.min(s.end, to), backOffice }));
      segs = [...subtract(segs, from, to), ...inside];
      continue;
    }
    // Il turno dello stesso tipo che finisce (o inizia) a metà della cella accanto arriva al bordo.
    if (i > 0 && marks[i - 1] === mark) {
      const before = segs
        .filter((s) => s.backOffice === backOffice && s.end > from - SLOT_MINUTES && s.end < from)
        .sort((a, b) => b.end - a.end)[0];
      if (before) before.end = from;
    }
    if (i + 1 < SLOT_COUNT && marks[i + 1] === mark) {
      const after = segs
        .filter((s) => s.backOffice === backOffice && s.start > to && s.start < to + SLOT_MINUTES)
        .sort((a, b) => a.start - b.start)[0];
      if (after) after.start = to;
    }
    segs.push({ start: from, end: to, backOffice });
  }

  // Ordina e unisce i pezzi dello stesso tipo che si toccano o si sovrappongono.
  const merged: MinuteSegment[] = [];
  for (const s of segs.filter((x) => x.end > x.start).sort((a, b) => a.start - b.start)) {
    const last = merged[merged.length - 1];
    if (last && last.backOffice === s.backOffice && s.start <= last.end) {
      last.end = Math.max(last.end, s.end);
    } else if (last && s.start < last.end) {
      // Tipi diversi sovrapposti (dati sporchi): il secondo parte dove finisce il primo.
      if (s.end > last.end) merged.push({ ...s, start: last.end });
    } else merged.push({ ...s });
  }
  return merged.map((s) => ({
    start: fromMinutes(s.start),
    end: fromMinutes(s.end),
    backOffice: s.backOffice,
  }));
}

/** Turno «standard» del foglio orario: 8 ore di lavoro più 1 ora di pausa (9 ore di presenza). */
export const QUICK_SHIFT = { workHours: 8, breakMinutes: 60 } as const;

/**
 * Turno standard che comincia dalla mezza cella toccata: es. alle 10:00 → 10:00–19:00 con 60' di
 * pausa. Se la fine del foglio (22:00) lo taglia, resta più corto; sotto le 6 ore niente pausa.
 */
export function quickShiftFrom(
  slot: number,
  backOffice = false,
): { segment: MarkedSegment; breakMinutes: number } {
  const span = (QUICK_SHIFT.workHours * 60 + QUICK_SHIFT.breakMinutes) / SLOT_MINUTES;
  const from = Math.max(0, Math.min(Math.trunc(slot), SLOT_COUNT - 1));
  const to = Math.min(from + span, SLOT_COUNT);
  const presence = (to - from) * SLOT_MINUTES;
  return {
    segment: { start: slotTime(from), end: slotTime(to), backOffice },
    breakMinutes: presence > 6 * 60 ? QUICK_SHIFT.breakMinutes : 0,
  };
}
