"use client";

import { addDays, format, parseISO } from "date-fns";
import {
  CalendarX,
  ChevronLeft,
  ChevronRight,
  FileDown,
  FileSpreadsheet,
  Grid3x3,
  Rows3,
  Send,
} from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState, useTransition } from "react";
import {
  SpreadsheetGrid,
  type CellChange,
  type CellState,
  type ChangeMeta,
  type FooterRow,
  type GridColumn,
  type GridRow,
  type MobileEditorContext,
  type SaveState,
} from "@/components/spreadsheet";
import { DefaultMobileEditor } from "@/components/spreadsheet/mobile-sheet";
import { Timesheet, type TimesheetSaveInput } from "@/components/schedule/timesheet";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { weekNumber } from "@/lib/dates";
import type { StoreCalendar } from "@/lib/data/schedule";
import {
  buildSnapshot,
  cellText,
  resolveBackOffice,
  resolveZone,
  sortShifts,
} from "@/lib/schedule/cells";
import {
  leaveCellState,
  leaveKeys,
  leavesInSelection,
  leaveTitle,
  type LeaveRequestInfo,
} from "@/lib/schedule/leave-cells";
import { isHolidayClosure } from "@/lib/schedule/opening";
import type {
  LeaveRecord,
  PublishedShift,
  SchedulePerson,
  ShiftRecord,
  TemplateRecord,
} from "@/lib/schedule/types";
import {
  dayBreakMinutes,
  dayHeader,
  formatHoursIt,
  groupPeopleByDepartment,
  groupShiftsByDay,
  isFullDayLeave,
  isWeekend,
  key,
  leaveLabelAdmin,
  weekHoursByPerson,
  withAbsenceShifts,
} from "@/lib/schedule/view";
import { formatShiftCompact, parseShiftCell } from "@/lib/shifts/parse";
import { cn } from "@/lib/utils";
import { saveShiftCells, saveShiftDay } from "../actions";
import { createCellMemory, snapshotOf } from "./cell-restore";
import { createCellSaveQueue, type CellSaveHandlers } from "./cell-save-queue";
import { DayDialog } from "./day-dialog";
import { PublishDialog } from "./publish-dialog";
import { RemoveLeavesDialog } from "./remove-leaves-dialog";
import { WeekMenu } from "./week-menu";
import { useWeekRealtime } from "./use-week-realtime";

export type EditorProps = {
  me: { id: string; displayName: string };
  week: {
    id: string;
    weekStart: string;
    status: "draft" | "published";
    version: number;
    publishedAt: string | null;
    note: string | null;
    ruleSetId: string | null;
    publishedShifts: PublishedShift[];
  };
  days: string[];
  today: string;
  shifts: ShiftRecord[];
  leaves: LeaveRecord[];
  /** Richieste approvate da cui nascono le assenze della settimana (per id). */
  leaveRequests?: Record<string, LeaveRequestInfo>;
  people: SchedulePerson[];
  templates: TemplateRecord[];
  departments: { id: string; name: string }[];
  calendar: StoreCalendar;
  weekTemplates: { id: string; name: string }[];
  ruleSets: { id: string; name: string; is_default: boolean }[];
  /** Pannello avvisi delle regole (milestone Coperture). */
  sidePanelExtra?: React.ReactNode;
  footerExtra?: FooterRow[];
  cellWarning?: (profileId: string, date: string) => string | undefined;
  warningsCount?: number;
  warningsList?: React.ReactNode;
  /** Richieste di assenza in attesa (verde tratteggiato nel foglio orario). */
  pendingRequests?: { profileId: string; date: string }[];
  /** Avviso delle regole per una fascia del foglio orario. */
  slotWarning?: (date: string, start: string) => string | undefined;
};

export function ShiftEditor(props: EditorProps) {
  const { week, days, today, shifts, leaves, people, templates, departments, calendar } = props;
  const router = useRouter();
  const [mode, setMode] = useState<"grid" | "timesheet">("grid");
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [pending, setPending] = useState<Map<string, string>>(new Map());
  const [dialog, setDialog] = useState<{ profileId: string; date: string } | null>(null);
  // Assenze nelle celle selezionate (firma "persona|giorno,…"): accendono «Togli l'assenza».
  const [selectedLeaveKeys, setSelectedLeaveKeys] = useState("");
  const [removing, setRemoving] = useState<LeaveRecord[] | null>(null);
  const [, startTransition] = useTransition();
  const presence = useWeekRealtime(week.id, props.me);

  // Le celle modificate si accumulano in una coda e partono in un solo lotto dopo una breve
  // pausa (digitazione in fila, incolla, riempimento): una chiamata per lotto, non per cella.
  // Se il server non risponde il lotto resta in coda e viene riprovato (vedi cell-save-queue).
  const handlers = useRef<CellSaveHandlers>(null!);
  useEffect(() => {
    handlers.current = {
      save: (batch) => saveShiftCells(week.id, batch),
      onState: (state, text) => {
        setSaveState(state);
        if (state !== "saving") setMessage(text);
      },
      onSettled: () => router.refresh(),
    };
  });
  const [saveQueue] = useState(() => createCellSaveQueue(() => handlers.current));

  // Le modifiche ottimistiche valgono finché il server non restituisce i dati aggiornati,
  // e comunque finché ci sono salvataggi in coda o in corso.
  const lastShifts = useRef(shifts);
  useEffect(() => {
    if (lastShifts.current !== shifts) {
      lastShifts.current = shifts;
      if (!saveQueue.busy()) setPending(new Map());
    }
  }, [shifts, saveQueue]);

  // Chiudere la pagina con salvataggi in coda o in corso farebbe perdere le ultime celle.
  useEffect(() => {
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      if (saveQueue.busy()) e.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [saveQueue]);

  const tplById = useMemo(() => new Map(templates.map((t) => [t.id, t])), [templates]);
  const peopleById = useMemo(() => new Map(people.map((p) => [p.id, p])), [people]);
  const personNames = useMemo(() => new Map(people.map((p) => [p.id, p.displayName])), [people]);
  const byDay = useMemo(() => groupShiftsByDay(shifts), [shifts]);
  const leaveByDay = useMemo(
    () => new Map(leaves.map((l) => [key(l.profileId, l.date), l])),
    [leaves],
  );
  // "Chiuso" solo se nessuna eccezione riapre il negozio in quel festivo (come per le regole).
  const holidays = useMemo(
    () =>
      new Map(
        calendar.holidays.map((h) => [
          h.date,
          { ...h, storeClosed: isHolidayClosure(h.date, calendar) },
        ]),
      ),
    [calendar],
  );
  const hours = useMemo(() => weekHoursByPerson(shifts), [shifts]);
  const timesheetLeaves = useMemo(
    () => withAbsenceShifts(leaves, shifts, tplById),
    [leaves, shifts, tplById],
  );

  const publishedByDay = useMemo(() => {
    const grouped = new Map<string, PublishedShift[]>();
    for (const s of week.publishedShifts) {
      const k = key(s.profile_id, s.date);
      grouped.set(k, [...(grouped.get(k) ?? []), s]);
    }
    return grouped;
  }, [week.publishedShifts]);

  const { changes: unpublished } = useMemo(
    () => buildSnapshot(shifts, tplById, peopleById, week.publishedShifts),
    [shifts, tplById, peopleById, week.publishedShifts],
  );
  const changedKeys = useMemo(
    () => new Set(unpublished.map((c) => key(c.profileId, c.date))),
    [unpublished],
  );

  const groups = useMemo(() => groupPeopleByDepartment(people, departments), [people, departments]);
  const deptName = useMemo(() => new Map(departments.map((d) => [d.id, d.name])), [departments]);

  const rows: GridRow[] = useMemo(
    () =>
      groups.flatMap((g) =>
        g.people.map((p) => {
          const others = p.departmentIds
            .filter((d) => d !== p.primaryDepartmentId)
            .map((d) => deptName.get(d));
          return {
            id: p.id,
            label: p.displayName,
            sublabel: others.length ? `+ ${others.join(", ")}` : undefined,
            groupId: g.id,
            accentColor: p.color ?? undefined,
            // Nomi del Vista azzurri, del Sole arancioni (i jolly restano neri).
            labelClassName:
              p.homeZone === "vista"
                ? "text-vista-ink font-semibold"
                : p.homeZone === "sole"
                  ? "text-sole-ink font-semibold"
                  : undefined,
          };
        }),
      ),
    [groups, deptName],
  );

  const columns: GridColumn[] = useMemo(
    () =>
      days.map((d) => {
        const h = dayHeader(d);
        const holiday = holidays.get(d);
        return {
          id: d,
          label: h.label,
          sublabel: holiday
            ? `${h.sublabel} · ${holiday.storeClosed ? "chiuso" : "festivo"}`
            : h.sublabel,
          highlight: d === today,
          shaded: isWeekend(d) || Boolean(holiday),
          width: 128,
          minWidth: 100,
          // Colonne ben distinte: riga verticale marcata tra un giorno e l'altro.
          className: "border-r-muted",
        };
      }),
    [days, today, holidays],
  );

  const getValue = useCallback(
    (profileId: string, date: string) => {
      const k = key(profileId, date);
      if (pending.has(k)) return pending.get(k)!;
      const person = peopleById.get(profileId);
      // Solo il turno: è il testo che si edita e si copia. L'assenza del giorno la disegna
      // `renderCell` (etichetta) insieme al tratteggio di `getCellState`.
      return cellText(byDay.get(k) ?? [], tplById, (s) => resolveBackOffice(s, person));
    },
    [pending, byDay, tplById, peopleById],
  );

  const getCellState = useCallback(
    (profileId: string, date: string): CellState | undefined => {
      const k = key(profileId, date);
      const leave = leaveByDay.get(k);
      const dayShifts = byDay.get(k) ?? [];
      const warning = props.cellWarning?.(profileId, date);
      // Nei giorni di assenza la cella si scrive come le altre: tratteggio (o rosso se il turno
      // è in conflitto) ed etichetta dicono solo che lì c'è un'assenza.
      const absence = leaveCellState(
        leave,
        dayShifts.some((s) => s.conflict),
      );
      if (absence) return absence;
      if (warning) return { tone: "warning", title: warning };
      if (holidays.get(date)?.storeClosed) return { tone: "muted", title: "Negozio chiuso" };
      // Le celle con un orario sono gialle, come le ore dipinte nel foglio orario.
      if (dayShifts.some((s) => s.start)) return { className: "bg-shift-soft" };
      return undefined;
    },
    [leaveByDay, byDay, holidays, props],
  );

  const renderCell = useCallback(
    (profileId: string, date: string, value: string) => {
      const k = key(profileId, date);
      const person = peopleById.get(profileId);
      const dayShifts = byDay.get(k) ?? [];
      const first = dayShifts[0];
      const zone = first ? resolveZone(first, person) : null;
      const backOffice = dayShifts.some((s) => resolveBackOffice(s, person) && s.start);
      const needsZone = person?.homeZone === "jolly" && dayShifts.some((s) => s.start) && !zone;
      const leave = leaveByDay.get(k);
      return (
        <span className="flex w-full items-center gap-1.5 truncate">
          {zone && person?.homeZone === "jolly" ? (
            <span
              aria-label={zone === "vista" ? "Vista" : "Sole"}
              className={cn(
                "size-1.5 shrink-0 rounded-full",
                zone === "vista" ? "bg-vista" : "bg-sole",
              )}
            />
          ) : null}
          {/* Assenza a giornata intera: etichetta su fondo pieno, leggibile sopra il tratteggio. */}
          {leave && isFullDayLeave(leave) ? (
            <span
              data-leave=""
              className="shrink-0 rounded-sm bg-background px-1 text-[0.6875rem] text-muted"
            >
              {leaveLabelAdmin(leave)}
            </span>
          ) : null}
          <span className="truncate">{value}</span>
          {/* Nelle giornate miste il testo porta già "BO" sul pezzo in back office. */}
          {backOffice && !/\bBO\b/.test(value) ? (
            <span className="text-[0.625rem] text-muted">BO</span>
          ) : null}
          {needsZone ? (
            <span className="text-[0.625rem] text-warning" title="Scegli l'area">
              ?
            </span>
          ) : null}
          {leave && !isFullDayLeave(leave) ? (
            <span className="text-[0.625rem] text-muted">{leaveLabelAdmin(leave)}</span>
          ) : null}
          {changedKeys.has(k) && week.status === "published" ? (
            <span
              aria-label="Modificato dopo la pubblicazione"
              className="ml-auto size-1.5 shrink-0 rounded-full bg-warning"
            />
          ) : null}
        </span>
      );
    },
    [peopleById, byDay, leaveByDay, changedKeys, week.status],
  );

  const normalize = useCallback(
    (value: string) => {
      const parsed = parseShiftCell(
        value,
        templates.map((t) => ({ ...t })),
      );
      if (parsed.kind === "error") return { error: parsed.message };
      if (parsed.kind === "template") return { value: parsed.code };
      // Forma canonica (la stessa di `cellText`): riscrivere lo stesso orario con un altro
      // trattino o formato ("10-19" su "10–19") non è una modifica e non tocca pausa e dettagli.
      if (parsed.kind === "times") return { value: formatShiftCompact(parsed.segments) };
      return { value };
    },
    [templates],
  );

  // Annulla/Ripeti: la cella mostra solo gli orari, ma la giornata ha anche pausa, nota, area,
  // reparto e back office. Prima che una cella cambi si ricorda com'era la giornata; quando
  // Annulla riporta quel testo, le righe ricordate partono insieme e tornano identiche.
  const [cellMemory] = useState(() => createCellMemory());
  const onChange = useCallback(
    (changes: CellChange[], meta?: ChangeMeta) => {
      for (const c of changes) {
        const k = key(c.rowId, c.colId);
        // Con un salvataggio in sospeso sulla cella i turni caricati non sono quelli a schermo.
        if (pending.has(k)) continue;
        const dayShifts = byDay.get(k) ?? [];
        const person = peopleById.get(c.rowId);
        cellMemory.remember(
          k,
          cellText(dayShifts, tplById, (s) => resolveBackOffice(s, person)),
          snapshotOf(dayShifts),
        );
      }
      const restoring = meta?.source === "undo" || meta?.source === "redo";
      setPending((prev) => {
        const next = new Map(prev);
        for (const c of changes) next.set(key(c.rowId, c.colId), c.value);
        return next;
      });
      saveQueue.enqueue(
        changes.map((c) => ({
          profileId: c.rowId,
          date: c.colId,
          value: c.value,
          restore: restoring ? cellMemory.recall(key(c.rowId, c.colId), c.value) : undefined,
        })),
      );
    },
    [saveQueue, cellMemory, pending, byDay, tplById, peopleById],
  );

  // Comando rapido: con una o più celle selezionate che hanno un'assenza compare «Togli
  // l'assenza» sopra il foglio. Lo stato cambia solo se cambia l'insieme delle assenze
  // selezionate, così spostare la selezione tra celle normali non rirenderizza il foglio.
  const onSelectionChange = useCallback(
    ({ rowIds, colIds }: { rowIds: string[]; colIds: string[] }) => {
      const next = leaveKeys(leavesInSelection(leaves, rowIds, colIds));
      setSelectedLeaveKeys((prev) => (prev === next ? prev : next));
    },
    [leaves],
  );
  // Riletta sui dati attuali: dopo una rimozione l'assenza non c'è più anche se la selezione
  // non si è mossa.
  const selectedLeaves = useMemo(
    () =>
      selectedLeaveKeys ? selectedLeaveKeys.split(",").flatMap((k) => leaveByDay.get(k) ?? []) : [],
    [selectedLeaveKeys, leaveByDay],
  );
  const leaveToolbar = useMemo(
    () =>
      selectedLeaves.length > 0 ? (
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setRemoving(selectedLeaves)}
          title={selectedLeaves.map((l) => leaveTitle(l)).join(", ")}
        >
          <CalendarX aria-hidden />
          {selectedLeaves.length === 1
            ? "Togli l'assenza"
            : `Togli ${selectedLeaves.length} assenze`}
        </Button>
      ) : undefined,
    [selectedLeaves],
  );

  // Smontando l'editor (cambio vista) la coda parte subito.
  useEffect(() => {
    saveQueue.revive();
    return () => saveQueue.dispose();
  }, [saveQueue]);

  // Da telefono o tablet (puntatore grossolano) il foglio dal basso offre, oltre al valore,
  // il dettaglio della giornata e, per i jolly senza area, la scelta rapida Vista/Sole.
  const renderMobileEditor = useCallback(
    (ctx: MobileEditorContext) => {
      const person = peopleById.get(ctx.rowId);
      const dayShifts = byDay.get(key(ctx.rowId, ctx.colId)) ?? [];
      const leave = leaveByDay.get(key(ctx.rowId, ctx.colId));
      const first = sortShifts(dayShifts)[0];
      const needsZone =
        person?.homeZone === "jolly" &&
        dayShifts.some((s) => s.start) &&
        !resolveZone(first, person);
      const openDetail = () => {
        ctx.close();
        setDialog({ profileId: ctx.rowId, date: ctx.colId });
      };
      const chooseZone = (zone: "vista" | "sole") => {
        ctx.close();
        setSaveState("saving");
        startTransition(async () => {
          const res = await saveShiftDay({
            weekId: week.id,
            profileId: ctx.rowId,
            date: ctx.colId,
            templateId: first?.templateId ?? null,
            segments: sortShifts(dayShifts)
              .filter((s) => s.start && s.end)
              .map((s) => ({ start: s.start!, end: s.end!, isBackOffice: s.isBackOffice })),
            breakMinutes: dayBreakMinutes(dayShifts),
            departmentId: first?.departmentId ?? person?.primaryDepartmentId ?? null,
            zone,
            note: first?.note ?? null,
          });
          setSaveState(res.ok ? "saved" : "error");
          setMessage(res.ok ? null : res.message);
          router.refresh();
        });
      };
      return (
        <div className="flex flex-col gap-3">
          <DefaultMobileEditor value={ctx.value} commit={ctx.commit} close={ctx.close} />
          {needsZone ? (
            <div className="grid grid-cols-2 gap-2" role="group" aria-label="Area della giornata">
              <Button type="button" variant="secondary" onClick={() => chooseZone("vista")}>
                <span aria-hidden className="size-2 rounded-full bg-vista" /> Vista
              </Button>
              <Button type="button" variant="secondary" onClick={() => chooseZone("sole")}>
                <span aria-hidden className="size-2 rounded-full bg-sole" /> Sole
              </Button>
            </div>
          ) : null}
          {leave ? (
            <p className="border-l-2 border-line-strong pl-3 text-sm text-muted">
              {leaveTitle(leave)}: puoi scrivere il turno lo stesso. Per togliere l&apos;assenza
              apri il dettaglio.
            </p>
          ) : null}
          <Button type="button" variant={leave ? "secondary" : "ghost"} onClick={openDetail}>
            {leave ? "Dettaglio della giornata · togli l'assenza" : "Dettaglio della giornata"}
          </Button>
        </div>
      );
    },
    [peopleById, byDay, leaveByDay, week.id, router],
  );

  // Foglio orario: ogni giornata dipinta sostituisce i turni del giorno, poi si ricaricano i dati.
  const onSaveDay = useCallback(
    async (input: TimesheetSaveInput) => {
      const res = await saveShiftDay(input);
      router.refresh();
      return res;
    },
    [router],
  );

  const footerRows: FooterRow[] = useMemo(() => {
    const presentBy = (date: string, deptId?: string) =>
      people.filter((p) => {
        const list = byDay.get(key(p.id, date)) ?? [];
        if (!list.some((s) => s.start)) return false;
        if (!deptId) return true;
        return list.some((s) => (s.departmentId ?? p.primaryDepartmentId) === deptId);
      }).length;
    const totalHours = (date: string) =>
      formatHoursIt(
        [...weekHoursByPerson(shifts.filter((s) => s.date === date)).values()].reduce(
          (a, b) => a + b,
          0,
        ),
      );
    return [
      {
        id: "presenti",
        label: "Presenti",
        cells: Object.fromEntries(days.map((d) => [d, presentBy(d)])),
      },
      ...departments.map((dep) => ({
        id: `dep-${dep.id}`,
        label: dep.name,
        cells: Object.fromEntries(days.map((d) => [d, presentBy(d, dep.id)])),
      })),
      {
        id: "ore",
        label: "Ore totali",
        cells: Object.fromEntries(days.map((d) => [d, totalHours(d)])),
      },
      ...(props.footerExtra ?? []),
    ];
  }, [people, byDay, days, departments, shifts, props.footerExtra]);

  const prevWeek = format(addDays(parseISO(week.weekStart), -7), "yyyy-MM-dd");
  const nextWeek = format(addDays(parseISO(week.weekStart), 7), "yyyy-MM-dd");
  const contractTotal = people.reduce((sum, p) => sum + (p.weeklyHours ?? 0), 0);
  const plannedTotal = [...hours.values()].reduce((a, b) => a + b, 0);

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
        <div>
          <p className="mb-2 eyebrow">Turni</p>
          <div className="flex items-center gap-3">
            <Button asChild variant="ghost" size="icon" aria-label="Settimana precedente">
              <Link href={`/admin/turni/${prevWeek}`}>
                <ChevronLeft />
              </Link>
            </Button>
            <h1 className="font-display text-4xl font-light tracking-tight nums">
              Week {weekNumber(parseISO(week.weekStart))}
            </h1>
            <Button asChild variant="ghost" size="icon" aria-label="Settimana successiva">
              <Link href={`/admin/turni/${nextWeek}`}>
                <ChevronRight />
              </Link>
            </Button>
          </div>
          <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted">
            <span>
              {dayHeader(days[0]).sublabel} – {dayHeader(days[6]).sublabel}
            </span>
            {week.status === "draft" ? (
              <Badge>Bozza</Badge>
            ) : (
              <Badge tone="solid">Pubblicata · v{week.version}</Badge>
            )}
            {week.status === "published" && unpublished.length > 0 ? (
              <Badge tone="warning">
                {unpublished.length === 1
                  ? "1 modifica da pubblicare"
                  : `${unpublished.length} modifiche da pubblicare`}
              </Badge>
            ) : null}
            <span className="nums">
              {formatHoursIt(plannedTotal)} / {formatHoursIt(contractTotal)} h di contratto
            </span>
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div role="radiogroup" aria-label="Vista" className="flex border border-foreground">
            <button
              type="button"
              role="radio"
              aria-checked={mode === "grid"}
              onClick={() => setMode("grid")}
              className={cn(
                "flex min-h-10 items-center gap-2 px-3 text-sm",
                mode === "grid" && "bg-foreground text-background",
              )}
            >
              <Grid3x3 className="size-4 stroke-[1.5]" aria-hidden /> Persone × giorni
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={mode === "timesheet"}
              onClick={() => setMode("timesheet")}
              className={cn(
                "flex min-h-10 items-center gap-2 border-l border-foreground px-3 text-sm",
                mode === "timesheet" && "bg-foreground text-background",
              )}
            >
              <Rows3 className="size-4 stroke-[1.5]" aria-hidden /> Foglio orario
            </button>
          </div>
          <WeekMenu
            weekId={week.id}
            weekTemplates={props.weekTemplates}
            ruleSets={props.ruleSets}
            ruleSetId={week.ruleSetId}
            note={week.note}
          />
          <Button asChild variant="secondary" size="sm">
            <a href={`/api/export/turni/${week.weekStart}?formato=xlsx`}>
              <FileSpreadsheet aria-hidden /> Excel
            </a>
          </Button>
          <Button asChild variant="secondary" size="sm">
            <a
              href={`/api/export/turni/${week.weekStart}?formato=pdf${mode === "timesheet" ? "&layout=week" : ""}`}
            >
              <FileDown aria-hidden /> PDF
            </a>
          </Button>
          <PublishDialog
            weekId={week.id}
            firstPublish={week.status === "draft"}
            changes={unpublished}
            people={peopleById}
            warnings={props.warningsCount}
            warningsList={props.warningsList}
            onPublished={setNotice}
            trigger={
              <Button size="sm">
                <Send aria-hidden /> {week.status === "draft" ? "Pubblica" : "Ripubblica"}
              </Button>
            }
          />
        </div>
      </header>

      {message ? (
        <p role="alert" className="border-l-2 border-danger pl-3 text-sm text-danger">
          {message}
        </p>
      ) : null}
      {notice ? (
        <p role="status" className="border-l-2 border-line-strong pl-3 text-sm text-muted">
          {notice}
        </p>
      ) : null}

      {/* Il foglio prende tutta la larghezza (si deve vedere per intero, con tutti i nomi):
          avvisi e ore per persona stanno sotto, di fianco solo sugli schermi molto larghi. */}
      <div className="grid gap-6 min-[1800px]:grid-cols-[1fr_17rem]">
        <div className="min-w-0">
          {mode === "grid" ? (
            <SpreadsheetGrid
              ariaLabel={`Turni della week ${weekNumber(parseISO(week.weekStart))}`}
              rows={rows}
              columns={columns}
              groups={groups.map((g) => ({ id: g.id, label: g.label, collapsible: true }))}
              getValue={getValue}
              getCellState={getCellState}
              renderCell={renderCell}
              normalize={normalize}
              onChange={onChange}
              onCellActivate={(profileId, date) => setDialog({ profileId, date })}
              onSelectionChange={onSelectionChange}
              toolbar={leaveToolbar}
              renderMobileEditor={renderMobileEditor}
              footerRows={footerRows}
              rowHeaderLabel="Persona"
              saveState={saveState}
              presence={presence}
              showDensityToggle
              fitColumns
              // Tutte le persone a schermo: niente scorrimento interno al foglio.
              className="[--grid-max-height:none]"
            />
          ) : (
            <Timesheet
              weekId={week.id}
              weekNumber={weekNumber(parseISO(week.weekStart))}
              days={days}
              today={today}
              shifts={shifts}
              leaves={timesheetLeaves}
              people={people}
              departments={departments}
              calendar={calendar}
              onSaveDay={onSaveDay}
              pendingRequests={props.pendingRequests}
              violationsByDaySlot={props.slotWarning}
            />
          )}
          <p className={cn("mt-3 text-xs text-muted", mode === "timesheet" && "hidden")}>
            Digita un codice (
            {templates
              .slice(0, 4)
              .map((t) => t.code)
              .join(", ")}
            …) o un orario come <span className="nums">10-14 16-20</span>. Doppio clic o Alt+Invio
            per il dettaglio (pausa, reparto, area, back office, nota). Nei giorni di assenza
            (tratteggio) si scrive lo stesso: dal dettaglio, o selezionando la cella, si toglie
            l&apos;assenza.
          </p>
        </div>

        <aside className="grid gap-6 md:grid-cols-2 min-[1800px]:flex min-[1800px]:flex-col">
          {props.sidePanelExtra}
          <section>
            <h2 className="mb-3 eyebrow">Ore per persona</h2>
            <ul className="divide-y divide-line border-y border-line text-sm">
              {people.map((p) => {
                const planned = hours.get(p.id) ?? 0;
                const contract = p.weeklyHours ?? 0;
                const diff = planned - contract;
                const off = contract > 0 && Math.abs(diff) / contract > 0.1;
                return (
                  <li key={p.id} className="flex items-center justify-between gap-2 py-1.5">
                    <span className="truncate">{p.displayName}</span>
                    <span className={cn("shrink-0 nums", off ? "text-danger" : "text-muted")}>
                      {formatHoursIt(planned)}
                      <span className="text-subtle">
                        {" "}
                        / {contract ? formatHoursIt(contract) : "—"}
                      </span>
                    </span>
                  </li>
                );
              })}
            </ul>
          </section>
        </aside>
      </div>

      {dialog ? (
        <DayDialog
          open
          onClose={() => setDialog(null)}
          weekId={week.id}
          person={peopleById.get(dialog.profileId)!}
          date={dialog.date}
          shifts={byDay.get(key(dialog.profileId, dialog.date)) ?? []}
          leave={leaveByDay.get(key(dialog.profileId, dialog.date))}
          leaveRequest={
            props.leaveRequests?.[
              leaveByDay.get(key(dialog.profileId, dialog.date))?.requestId ?? ""
            ]
          }
          templates={templates}
          departments={departments}
          published={publishedByDay.get(key(dialog.profileId, dialog.date)) ?? []}
          onSaved={(text) => {
            setNotice(text ?? null);
            router.refresh();
          }}
        />
      ) : null}
      <RemoveLeavesDialog
        weekId={week.id}
        leaves={removing}
        names={personNames}
        onClose={() => setRemoving(null)}
        onRemoved={(text) => {
          setRemoving(null);
          setNotice(text ?? null);
          router.refresh();
        }}
      />
    </div>
  );
}
