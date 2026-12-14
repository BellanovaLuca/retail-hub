/**
 * Assegnazione obiettivi divisa per area: una tabella per il Vista (con i jolly) e una per il Sole,
 * ciascuna con le voci del proprio gruppo. Le voci dell'altra area si possono mostrare per dare
 * obiettivi «misti». I valori sono solo quelli scritti dall'admin: le proposte automatiche si
 * applicano su richiesta alle celle vuote.
 */
import { buildAssignmentPreview, cellKey, type AssignmentPerson } from "@/lib/kpi/assignment";
import { assignmentKpisFor, isCalculationOn } from "@/lib/kpi/simple-assignment";
import type { DefaultTargetRule, StoreWeeklyTargets, TargetZone } from "@/lib/targets";

export type Area = "vista" | "sole";

export const AREA_LABEL: Record<Area, string> = { vista: "Vista", sole: "Sole" };

/** I jolly stanno con il Vista (§8.3). */
export function areaOf(zone: TargetZone): Area {
  return zone === "sole" ? "sole" : "vista";
}

export type AreaKpi = { kpiId: string; code: string; label: string };
export type AreaSet = {
  id: string;
  name: string;
  items: {
    kpiId: string;
    labelOverride: string | null;
    sortOrder: number;
    /** Voce in evidenza (colorata) in questo gruppo. */
    highlighted?: boolean;
  }[];
};
/** Voce nel foglio di un'area: con l'etichetta del gruppo e la sua evidenza. */
export type AreaSheetKpi = AreaKpi & { highlighted: boolean };
export type AreaColumn = AreaSheetKpi & {
  /** Voce dell'altra area, mostrata per gli obiettivi misti. */
  mixed: boolean;
};

const setFor = (sets: AreaSet[], area: Area) => sets.find((s) => s.name === AREA_LABEL[area]);

/** Voci del gruppo dell'area, nell'ordine del gruppo e con la sua etichetta. */
export function areaSheet(sets: AreaSet[], kpis: AreaKpi[], area: Area): AreaSheetKpi[] {
  const byId = new Map(kpis.map((k) => [k.kpiId, k]));
  return [...(setFor(sets, area)?.items ?? [])]
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .flatMap((i) => {
      const k = byId.get(i.kpiId);
      return k
        ? [
            {
              kpiId: k.kpiId,
              code: k.code,
              label: i.labelOverride || k.label,
              highlighted: i.highlighted === true,
            },
          ]
        : [];
    });
}

/**
 * Colonne della tabella di un'area: prima le voci del suo gruppo, poi (se richiesto, o se
 * qualcuno dell'area ha già un valore lì) le altre voci attive come colonne «miste».
 */
export function areaColumns(input: {
  area: Area;
  sets: AreaSet[];
  kpis: AreaKpi[];
  showMixed: boolean;
  /** Voci in cui almeno una persona dell'area ha un valore. */
  usedKpiIds: Set<string>;
}): AreaColumn[] {
  const own = areaSheet(input.sets, input.kpis, input.area);
  const ownIds = new Set(own.map((k) => k.kpiId));
  const mixed = input.kpis.filter(
    (k) => !ownIds.has(k.kpiId) && (input.showMixed || input.usedKpiIds.has(k.kpiId)),
  );
  return [
    ...own.map((k) => ({ ...k, mixed: false })),
    // Una voce dell'altra area non è mai in evidenza qui: l'evidenza è del gruppo.
    ...mixed.map((k) => ({
      kpiId: k.kpiId,
      code: k.code,
      label: k.label,
      highlighted: false,
      mixed: true,
    })),
  ];
}

/**
 * «Proponi in automatico»: riempie le celle VUOTE delle voci dell'area di ciascuno con la proposta
 * (regole fisse, «% di …» sui valori già scritti, WO e pezzi sole dal calcolo se ci sono i valori
 * del negozio). Non tocca mai una cella già scritta. Restituisce i valori aggiornati e quante
 * celle ha riempito.
 */
export function fillProposals(input: {
  store: StoreWeeklyTargets;
  people: { profileId: string; name: string; zone: TargetZone; plannedHours: number }[];
  kpis: (AreaKpi & { defaultTargetRule: DefaultTargetRule })[];
  sets: AreaSet[];
  values: Record<string, number>;
}): { values: Record<string, number>; filled: number } {
  const sheets = {
    vista: areaSheet(input.sets, input.kpis, "vista"),
    sole: areaSheet(input.sets, input.kpis, "sole"),
  };
  const people: AssignmentPerson[] = input.people.map((p) => ({
    ...p,
    kpis: sheets[areaOf(p.zone)],
  }));
  const preview = buildAssignmentPreview({
    store: input.store,
    people,
    kpis: assignmentKpisFor(input.kpis, isCalculationOn(input.store)),
    overrides: input.values,
  });
  const values = { ...input.values };
  let filled = 0;
  for (const p of people) {
    for (const k of p.kpis) {
      const key = cellKey(p.profileId, k.kpiId);
      const v = preview.cells.get(key)?.value;
      if (!(key in values) && typeof v === "number") {
        values[key] = v;
        filled++;
      }
    }
  }
  return { values, filled };
}

/**
 * Voce che corrisponde a un nome scritto a mano (senza badare a maiuscole e spazi ai bordi): per
 * etichetta propria o per l'etichetta che ha in un gruppo. Se più voci corrispondono vince, in
 * ordine: quella con quel nome nel gruppo di destinazione, quella con quell'etichetta propria,
 * quella che si chiama così in un altro gruppo.
 */
export function findKpiByName<K extends { id: string; label: string }>(
  name: string,
  kpis: K[],
  items: { set_id: string; kpi_id: string; label_override: string | null }[],
  targetSetId: string,
): K | undefined {
  const wanted = name.trim().toLowerCase();
  const named = (i: { label_override: string | null }) =>
    (i.label_override ?? "").trim().toLowerCase() === wanted;
  const byId = new Map(kpis.map((k) => [k.id, k]));
  const here = items.find((i) => i.set_id === targetSetId && named(i));
  const elsewhere = items.find((i) => i.set_id !== targetSetId && named(i));
  return (
    (here && byId.get(here.kpi_id)) ||
    kpis.find((k) => k.label.trim().toLowerCase() === wanted) ||
    (elsewhere && byId.get(elsewhere.kpi_id)) ||
    undefined
  );
}

/** Codice della voce di volume di ciascuna area: su di essa si misura l'incidenza delle altre. */
export const AREA_BASE_CODE: Record<Area, string> = { vista: "WO", sole: "PZ_SOLE" };

export type KpiIncidence = {
  /** Totale assegnato della voce ÷ totale assegnato della voce di riferimento (0,2 = 20%). */
  ratio: number;
  /** "20%", "16,7%". */
  text: string;
  /** Voce di riferimento. */
  baseKpiId: string;
  /** Quota prevista dalla regola «% di …» della voce, se ne ha una (0,2 = 20%). */
  rulePct: number | null;
};

/** Percentuale all'italiana con al massimo un decimale: 0,2 → "20%", 0,1667 → "16,7%". */
export function formatIncidence(ratio: number): string {
  return `${(ratio * 100).toLocaleString("it-IT", { maximumFractionDigits: 1 })}%`;
}

/**
 * Incidenza totale delle voci (richiesta del 14/12/2026), per la riga sotto «Assegnati»: quanto
 * pesa il totale assegnato di una voce sul totale assegnato della sua voce di riferimento. Es.
 * &TE assegnati 12 con N. WO assegnati 60 → 20%.
 *
 * La voce di riferimento è quella della regola «% di …» della voce; per le altre è il volume
 * dell'area (N. WO per il Vista, Pz sole per il Sole). Le voci di volume (regola «assegnazione»:
 * N. WO, Pz sole) non hanno incidenza, e nemmeno quelle senza numeri o senza riferimento.
 */
export function incidenceByKpi(input: {
  area: Area;
  kpis: (AreaKpi & { defaultTargetRule: DefaultTargetRule })[];
  /** Somma assegnata per voce tra le persone della tabella (solo le voci con almeno un numero). */
  totals: Record<string, number>;
}): Record<string, KpiIncidence> {
  const byCode = new Map(input.kpis.map((k) => [k.code, k]));
  const areaBase = byCode.get(AREA_BASE_CODE[input.area]);
  const out: Record<string, KpiIncidence> = {};
  for (const k of input.kpis) {
    const total = input.totals[k.kpiId];
    const rule = k.defaultTargetRule;
    if (total === undefined || rule?.type === "assignment") continue;
    const base = (rule?.type === "pct_of" ? byCode.get(rule.kpi) : undefined) ?? areaBase;
    if (!base || base.kpiId === k.kpiId) continue;
    const baseTotal = input.totals[base.kpiId];
    if (!baseTotal || baseTotal <= 0) continue;
    const ratio = total / baseTotal;
    out[k.kpiId] = {
      ratio,
      text: formatIncidence(ratio),
      baseKpiId: base.kpiId,
      rulePct: rule?.type === "pct_of" ? rule.pct : null,
    };
  }
  return out;
}
