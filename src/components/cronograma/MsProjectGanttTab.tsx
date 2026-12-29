import React, { useMemo, useRef, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  ChevronDown,
  ChevronRight,
  Diamond,
  Link2,
  Pencil,
  Trash2,
} from "lucide-react";
import type { MsProjectSchedule, MsProjectTask } from "../../types";
import {
  addCalendarDays,
  calendarDaysBetween,
  formatMonthKeyLabel,
  formatPredecessors,
  formatShortBrDate,
  isWorkingDay,
  nextWorkingDay,
  parseIsoDate,
  parsePredecessorString,
  todayIsoDate,
  type ComputedMsProjectSchedule,
  type ComputedMsProjectTask,
} from "../../lib/msproject";
import { formatBRL } from "../../lib/decimal";

export type GanttZoom = "day" | "week" | "month" | "fit";

interface MsProjectGanttTabProps {
  schedule: MsProjectSchedule;
  computed: ComputedMsProjectSchedule;
  zoom: GanttZoom;
  showCriticalPath: boolean;
  showBaseline: boolean;
  rdoDatesByTask?: Record<string, string[]>;
  onUpdateTask: (taskId: string, updater: (t: MsProjectTask) => MsProjectTask) => void;
  onMoveTask: (taskId: string, direction: "up" | "down") => void;
  onDeleteTask: (taskId: string) => void;
  onEditTask: (taskId: string) => void;
}

const ROW_HEIGHT = 38;
const HEADER_HEIGHT = 54;

interface DragState {
  taskId: string;
  mode: "move" | "resize";
  startClientX: number;
  origStartDate: string;
  origDurationDays: number;
  deltaDays: number;
}

export const MsProjectGanttTab: React.FC<MsProjectGanttTabProps> = ({
  schedule,
  computed,
  zoom,
  showCriticalPath,
  showBaseline,
  rdoDatesByTask,
  onUpdateTask,
  onMoveTask,
  onDeleteTask,
  onEditTask,
}) => {
  const leftBodyRef = useRef<HTMLDivElement>(null);
  const rightBodyRef = useRef<HTMLDivElement>(null);
  const syncingScrollRef = useRef<"left" | "right" | null>(null);

  const [predDrafts, setPredDrafts] = useState<Record<string, string>>({});
  const [predError, setPredError] = useState<string | null>(null);
  const [drag, setDrag] = useState<DragState | null>(null);

  // Filter out children of collapsed summary tasks
  const collapsedIds = useMemo(() => {
    const s = new Set<string>();
    for (const ct of computed.tasks) {
      if (ct.isSummary && ct.task.collapsed) s.add(ct.task.id);
    }
    return s;
  }, [computed.tasks]);

  const visibleTasks = useMemo(() => {
    return computed.tasks.filter((ct) => {
      let pid = ct.task.parentId;
      let guard = 0;
      while (pid && guard < 10) {
        if (collapsedIds.has(pid)) return false;
        pid = computed.taskById.get(pid)?.task.parentId ?? null;
        guard++;
      }
      return true;
    });
  }, [computed.tasks, computed.taskById, collapsedIds]);

  const visibleIndexById = useMemo(() => {
    const map = new Map<string, number>();
    visibleTasks.forEach((ct, idx) => map.set(ct.task.id, idx));
    return map;
  }, [visibleTasks]);

  // Lookup maps for predecessor inline editing
  const rowIndexToTaskId = useMemo(() => {
    const m = new Map<number, string>();
    computed.tasks.forEach((ct) => m.set(ct.rowIndex, ct.task.id));
    return m;
  }, [computed.tasks]);

  const wbsToTaskId = useMemo(() => {
    const m = new Map<string, string>();
    computed.tasks.forEach((ct) => m.set(ct.wbs, ct.task.id));
    return m;
  }, [computed.tasks]);

  // Timeline bounds (add breathing room before & after)
  const timelineStart = useMemo(() => {
    const baseStart = computed.kpis.projectStartDate;
    let earliest = baseStart;
    if (showBaseline) {
      for (const ct of computed.tasks) {
        if (ct.baselineStartDate && ct.baselineStartDate < earliest) {
          earliest = ct.baselineStartDate;
        }
      }
    }
    return addCalendarDays(earliest, -3);
  }, [computed, showBaseline]);

  const timelineEnd = useMemo(() => {
    let latest = computed.kpis.projectFinishDate;
    if (showBaseline) {
      for (const ct of computed.tasks) {
        if (ct.baselineFinishDate && ct.baselineFinishDate > latest) {
          latest = ct.baselineFinishDate;
        }
      }
    }
    return addCalendarDays(latest, 14);
  }, [computed, showBaseline]);

  const totalDays = Math.max(30, calendarDaysBetween(timelineStart, timelineEnd) + 1);

  const dayWidth = useMemo(() => {
    switch (zoom) {
      case "day":
        return 30;
      case "week":
        return 14;
      case "month":
        return 5.5;
      case "fit":
      default:
        return Math.max(4, Math.min(28, 760 / totalDays));
    }
  }, [zoom, totalDays]);

  const chartWidth = Math.max(680, Math.ceil(totalDays * dayWidth));
  const chartHeight = Math.max(160, visibleTasks.length * ROW_HEIGHT);

  const dateToX = (dateStr: string): number => {
    return calendarDaysBetween(timelineStart, dateStr) * dayWidth;
  };

  // Build month groups & tick columns for header
  const monthSegments = useMemo(() => {
    const segs: Array<{ key: string; label: string; x: number; width: number }> = [];
    let cur = timelineStart;
    let i = 0;
    while (i < totalDays) {
      const mk = cur.slice(0, 7);
      const startIdx = i;
      while (i < totalDays && addCalendarDays(timelineStart, i).slice(0, 7) === mk) {
        i++;
      }
      segs.push({
        key: mk,
        label: formatMonthKeyLabel(mk),
        x: startIdx * dayWidth,
        width: (i - startIdx) * dayWidth,
      });
      cur = addCalendarDays(timelineStart, i);
    }
    return segs;
  }, [timelineStart, totalDays, dayWidth]);

  const subTicks = useMemo(() => {
    const ticks: Array<{ key: string; label: string; x: number; width: number; isWeekend: boolean }> = [];
    const calOpts = {
      workweek: schedule.workweek,
      useBrazilianHolidays: schedule.useBrazilianHolidays,
    };
    if (zoom === "day") {
      for (let i = 0; i < totalDays; i++) {
        const dtStr = addCalendarDays(timelineStart, i);
        const dayNum = dtStr.slice(8, 10);
        ticks.push({
          key: dtStr,
          label: dayNum,
          x: i * dayWidth,
          width: dayWidth,
          isWeekend: !isWorkingDay(dtStr, calOpts),
        });
      }
    } else if (zoom === "week" || (zoom === "fit" && dayWidth >= 9)) {
      for (let i = 0; i < totalDays; i += 7) {
        const dtStr = addCalendarDays(timelineStart, i);
        const span = Math.min(7, totalDays - i);
        ticks.push({
          key: dtStr,
          label: dtStr.slice(8, 10) + "/" + dtStr.slice(5, 7),
          x: i * dayWidth,
          width: span * dayWidth,
          isWeekend: false,
        });
      }
    } else {
      // Month / wide fit: show fortnightly ticks
      for (let i = 0; i < totalDays; i += 15) {
        const dtStr = addCalendarDays(timelineStart, i);
        const span = Math.min(15, totalDays - i);
        ticks.push({
          key: dtStr,
          label: dtStr.slice(8, 10) + "/" + dtStr.slice(5, 7),
          x: i * dayWidth,
          width: span * dayWidth,
          isWeekend: false,
        });
      }
    }
    return ticks;
  }, [timelineStart, totalDays, dayWidth, zoom, schedule.workweek, schedule.useBrazilianHolidays]);

  // Weekend shading bands (only when dayWidth >= 6 so it looks clean)
  const weekendStrips = useMemo(() => {
    if (dayWidth < 6) return [];
    const strips: Array<{ x: number; width: number }> = [];
    for (let i = 0; i < totalDays; i++) {
      const dtStr = addCalendarDays(timelineStart, i);
      const dow = parseIsoDate(dtStr).getUTCDay();
      if (dow === 0 || (dow === 6 && schedule.workweek === "MON_FRI")) {
        strips.push({ x: i * dayWidth, width: dayWidth });
      }
    }
    return strips;
  }, [timelineStart, totalDays, dayWidth, schedule.workweek]);

  // Today line
  const todayStr = todayIsoDate();
  const todayX =
    todayStr >= timelineStart && todayStr <= timelineEnd ? dateToX(todayStr) : null;

  // Synchronized vertical scroll
  const handleLeftScroll = () => {
    if (syncingScrollRef.current === "right") return;
    syncingScrollRef.current = "left";
    if (leftBodyRef.current && rightBodyRef.current) {
      rightBodyRef.current.scrollTop = leftBodyRef.current.scrollTop;
    }
    requestAnimationFrame(() => {
      syncingScrollRef.current = null;
    });
  };

  const handleRightScroll = () => {
    if (syncingScrollRef.current === "left") return;
    syncingScrollRef.current = "right";
    if (leftBodyRef.current && rightBodyRef.current) {
      leftBodyRef.current.scrollTop = rightBodyRef.current.scrollTop;
    }
    requestAnimationFrame(() => {
      syncingScrollRef.current = null;
    });
  };

  // Drag handlers for moving/resizing Gantt bars
  const beginDrag = (
    e: React.MouseEvent,
    ct: ComputedMsProjectTask,
    mode: "move" | "resize"
  ) => {
    if (ct.isSummary) return;
    e.stopPropagation();
    e.preventDefault();

    const startClientX = e.clientX;
    const origStartDate = ct.startDate;
    const origDurationDays = ct.durationDays;

    const onMouseMove = (ev: MouseEvent) => {
      const dx = ev.clientX - startClientX;
      const deltaDays = Math.round(dx / dayWidth);
      setDrag({
        taskId: ct.task.id,
        mode,
        startClientX,
        origStartDate,
        origDurationDays,
        deltaDays,
      });
    };

    const onMouseUp = (ev: MouseEvent) => {
      window.removeEventListener("mousemove", onMouseMove);
      window.removeEventListener("mouseup", onMouseUp);
      const dx = ev.clientX - startClientX;
      const deltaDays = Math.round(dx / dayWidth);
      setDrag(null);
      if (deltaDays === 0) return;

      const calOpts = {
        workweek: schedule.workweek,
        useBrazilianHolidays: schedule.useBrazilianHolidays,
      };
      if (mode === "move") {
        const shifted = nextWorkingDay(addCalendarDays(origStartDate, deltaDays), calOpts);
        onUpdateTask(ct.task.id, (t) => ({ ...t, manualStartDate: shifted }));
      } else {
        const newDur = Math.max(1, origDurationDays + deltaDays);
        onUpdateTask(ct.task.id, (t) => ({ ...t, durationDays: newDur, isMilestone: false }));
      }
    };

    window.addEventListener("mousemove", onMouseMove);
    window.addEventListener("mouseup", onMouseUp);
  };

  // Commit inline predecessor text
  const commitPredText = (ct: ComputedMsProjectTask) => {
    const raw = predDrafts[ct.task.id];
    if (raw === undefined) return;
    const parsed = parsePredecessorString(raw, {
      byRowIndex: rowIndexToTaskId,
      byWbs: wbsToTaskId,
      selfTaskId: ct.task.id,
    });
    if (parsed.errors.length > 0) {
      setPredError(`Linha #${ct.rowIndex}: ${parsed.errors[0]}`);
    } else {
      setPredError(null);
      onUpdateTask(ct.task.id, (t) => ({ ...t, predecessors: parsed.predecessors }));
    }
    setPredDrafts((prev) => {
      const next = { ...prev };
      delete next[ct.task.id];
      return next;
    });
  };

  // SVG dependency arrows between visible tasks
  const arrows = useMemo(() => {
    const list: Array<{ key: string; path: string; isCritical: boolean }> = [];
    for (const ct of visibleTasks) {
      const toIdx = visibleIndexById.get(ct.task.id);
      if (toIdx === undefined) continue;
      for (const pred of ct.task.predecessors ?? []) {
        const fromIdx = visibleIndexById.get(pred.taskId);
        const fromTask = computed.taskById.get(pred.taskId);
        if (fromIdx === undefined || !fromTask) continue;

        const fromStartX = dateToX(fromTask.startDate);
        const fromEndX =
          fromTask.isMilestone
            ? fromStartX + 6
            : dateToX(addCalendarDays(fromTask.finishDate, 1));
        const toStartX = dateToX(ct.startDate);
        const toEndX =
          ct.isMilestone ? toStartX + 6 : dateToX(addCalendarDays(ct.finishDate, 1));

        const x1 = pred.type === "SS" || pred.type === "SF" ? fromStartX : fromEndX;
        const y1 = fromIdx * ROW_HEIGHT + ROW_HEIGHT / 2;
        const x2 = pred.type === "FF" || pred.type === "SF" ? toEndX : toStartX;
        const y2 = toIdx * ROW_HEIGHT + ROW_HEIGHT / 2;

        const elbow = 10;
        let path: string;
        if (x2 >= x1 + elbow) {
          const midX = x1 + elbow;
          path = `M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}`;
        } else {
          const dir = y2 >= y1 ? 1 : -1;
          const midY = y1 + dir * (ROW_HEIGHT / 2);
          path = `M ${x1} ${y1} L ${x1 + elbow} ${y1} L ${x1 + elbow} ${midY} L ${x2 - elbow} ${midY} L ${x2 - elbow} ${y2} L ${x2} ${y2}`;
        }

        list.push({
          key: `${pred.taskId}-${ct.task.id}-${pred.type}-${pred.lagDays}`,
          path,
          isCritical: showCriticalPath && fromTask.isCritical && ct.isCritical,
        });
      }
    }
    return list;
  }, [visibleTasks, visibleIndexById, computed.taskById, dayWidth, timelineStart, showCriticalPath]);

  return (
    <div className="space-y-2">
      {predError && (
        <div className="flex items-center justify-between rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-900">
          <span>
            <strong>Aviso na Predecessora:</strong> {predError} (Exemplos válidos: <code>2</code>,{" "}
            <code>2TI+3d</code>, <code>3II</code>, <code>4TT-2d</code>)
          </span>
          <button
            onClick={() => setPredError(null)}
            className="font-semibold underline hover:text-amber-700"
          >
            Fechar
          </button>
        </div>
      )}

      {/* Split Pane Container */}
      <div className="flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs lg:flex-row">
        {/* LEFT PANE: EAP TABLE */}
        <div className="flex w-full flex-col border-b border-slate-200 lg:w-[54%] lg:border-b-0 lg:border-r">
          <div
            ref={leftBodyRef}
            onScroll={handleLeftScroll}
            className="max-h-[580px] overflow-auto"
          >
            <table className="w-full min-w-[830px] border-collapse text-xs">
              <thead className="sticky top-0 z-20 bg-slate-900 text-white">
                <tr style={{ height: `${HEADER_HEIGHT}px` }}>
                  <th className="w-8 border-r border-slate-700 px-1.5 text-center font-semibold">#</th>
                  <th className="w-12 border-r border-slate-700 px-1.5 text-center font-semibold">EAP</th>
                  <th className="min-w-[180px] border-r border-slate-700 px-2 text-left font-semibold">
                    Nome da Tarefa
                  </th>
                  <th className="w-14 border-r border-slate-700 px-1.5 text-center font-semibold">
                    Dur. (d)
                  </th>
                  <th className="w-[70px] border-r border-slate-700 px-1.5 text-center font-semibold">
                    Início
                  </th>
                  <th className="w-[70px] border-r border-slate-700 px-1.5 text-center font-semibold">
                    Término
                  </th>
                  <th className="w-24 border-r border-slate-700 px-1.5 text-center font-semibold">
                    Predec.
                  </th>
                  <th className="w-12 border-r border-slate-700 px-1 text-center font-semibold">%</th>
                  <th className="w-32 min-w-[120px] border-r border-slate-700 px-2 text-right font-semibold whitespace-nowrap">
                    Custo (R$)
                  </th>
                  <th className="w-20 border-r border-slate-700 px-1.5 text-left font-semibold">
                    Equipe
                  </th>
                  <th className="w-[82px] px-1 text-center font-semibold">Ações</th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-100">
                {visibleTasks.map((ct) => {
                  const formattedPred = formatPredecessors(
                    ct.task.predecessors,
                    computed.rowIndexById,
                    "pt"
                  );
                  const predVal = predDrafts[ct.task.id] ?? formattedPred;

                  return (
                    <tr
                      key={ct.task.id}
                      style={{ height: `${ROW_HEIGHT}px` }}
                      className={
                        ct.isSummary
                          ? "bg-slate-100/90 font-semibold text-slate-900"
                          : showCriticalPath && ct.isCritical
                            ? "bg-red-50/40 hover:bg-red-50/70"
                            : "hover:bg-slate-50"
                      }
                    >
                      <td className="border-r border-slate-100 px-1 text-center font-mono text-[11px] text-slate-700">
                        {ct.rowIndex}
                      </td>
                      <td className="border-r border-slate-100 px-1 text-center font-mono text-[11px] text-slate-600">
                        {ct.wbs}
                      </td>

                      {/* Name + collapse toggle */}
                      <td className="border-r border-slate-100 px-1.5">
                        <div
                          className="flex items-center gap-1"
                          style={{ paddingLeft: `${(ct.outlineLevel - 1) * 14}px` }}
                        >
                          {ct.isSummary ? (
                            <button
                              type="button"
                              onClick={() =>
                                onUpdateTask(ct.task.id, (t) => ({
                                  ...t,
                                  collapsed: !t.collapsed,
                                }))
                              }
                              className="rounded p-0.5 text-slate-500 hover:bg-slate-200"
                              title={ct.task.collapsed ? "Expandir etapa" : "Recolher etapa"}
                            >
                              {ct.task.collapsed ? (
                                <ChevronRight className="h-3.5 w-3.5" />
                              ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                              )}
                            </button>
                          ) : ct.isMilestone ? (
                            <Diamond className="h-3 w-3 shrink-0 fill-amber-500 text-amber-600" />
                          ) : null}

                          {rdoDatesByTask?.[ct.task.id]?.length ? (
                            <span
                              title={"Dias com RDO: " + rdoDatesByTask[ct.task.id].join(", ")}
                              className="shrink-0 rounded bg-emerald-100 px-1 py-0.5 text-[9px] font-bold text-emerald-700"
                            >
                              RDO {rdoDatesByTask[ct.task.id].length}d
                            </span>
                          ) : null}
                          <input
                            type="text"
                            value={ct.task.name}
                            onChange={(e) =>
                              onUpdateTask(ct.task.id, (t) => ({ ...t, name: e.target.value }))
                            }
                            aria-label={`Nome da tarefa ${ct.task.name}`}
                          className={`w-full truncate rounded bg-transparent px-1 py-0.5 text-xs focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500 ${
                              ct.isSummary
                                ? "font-bold text-slate-900"
                                : showCriticalPath && ct.isCritical
                                  ? "font-medium text-red-800"
                                  : "text-slate-800"
                            }`}
                          />
                        </div>
                      </td>

                      {/* Duration */}
                      <td className="border-r border-slate-100 px-1 text-center tabular-nums">
                        {ct.isSummary ? (
                          <span className="font-semibold text-slate-700">{ct.durationDays}d</span>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            max={999}
                            value={ct.durationDays}
                            onChange={(e) => {
                              const val = Math.max(0, Number(e.target.value) || 0);
                              onUpdateTask(ct.task.id, (t) => ({
                                ...t,
                                durationDays: val,
                                isMilestone: val === 0,
                              }));
                            }}
                            aria-label={`Duração em dias de ${ct.task.name}`}
                          className="w-11 rounded border border-transparent bg-transparent px-1 py-0.5 text-center text-xs tabular-nums hover:border-slate-200 focus:border-brand-500 focus:bg-white focus:outline-none"
                          />
                        )}
                      </td>

                      {/* Start & Finish */}
                      <td className="border-r border-slate-100 px-1 text-center font-mono text-[11px] text-slate-600">
                        {formatShortBrDate(ct.startDate)}
                      </td>
                      <td className="border-r border-slate-100 px-1 text-center font-mono text-[11px] text-slate-600">
                        {formatShortBrDate(ct.finishDate)}
                      </td>

                      {/* Predecessors inline + visual picker trigger */}
                      <td className="border-r border-slate-100 px-1">
                        <div className="flex items-center gap-0.5">
                          <input
                            type="text"
                            value={predVal}
                            placeholder="ex: 2TI"
                            onChange={(e) =>
                              setPredDrafts((prev) => ({ ...prev, [ct.task.id]: e.target.value }))
                            }
                            onBlur={() => commitPredText(ct)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                (e.target as HTMLInputElement).blur();
                              }
                            }}
                            className="w-full rounded border border-transparent bg-transparent px-1 py-0.5 text-center font-mono text-[11px] text-slate-700 hover:border-slate-200 focus:border-brand-500 focus:bg-white focus:outline-none"
                          />
                          <button
                            type="button"
                            onClick={() => onEditTask(ct.task.id)}
                            className="rounded p-0.5 text-slate-400 hover:bg-brand-50 hover:text-brand-600"
                            title="Abrir seletor visual de predecessoras"
                          >
                            <Link2 className="h-3 w-3" />
                          </button>
                        </div>
                      </td>

                      {/* % Complete */}
                      <td className="border-r border-slate-100 px-1 text-center tabular-nums">
                        {ct.isSummary ? (
                          <span className="font-semibold text-slate-700">
                            {Math.round(ct.percentComplete)}%
                          </span>
                        ) : (
                          <input
                            type="number"
                            min={0}
                            max={100}
                            value={Math.round(ct.percentComplete)}
                            onChange={(e) => {
                              const pct = Math.min(100, Math.max(0, Number(e.target.value) || 0));
                              onUpdateTask(ct.task.id, (t) => ({ ...t, percentComplete: pct }));
                            }}
                            aria-label={`Percentual concluído de ${ct.task.name}`}
                          className="w-10 rounded border border-transparent bg-transparent px-0.5 py-0.5 text-center text-xs tabular-nums hover:border-slate-200 focus:border-brand-500 focus:bg-white focus:outline-none"
                          />
                        )}
                      </td>

                      {/* Cost */}
                      <td className="border-r border-slate-100 px-1.5 text-right tabular-nums text-[11px] font-medium text-slate-800">
                        {formatBRL(ct.cost)}
                      </td>

                      {/* Resource */}
                      <td className="border-r border-slate-100 px-1">
                        <input
                          type="text"
                          value={ct.task.resource ?? ""}
                          placeholder="—"
                          onChange={(e) =>
                            onUpdateTask(ct.task.id, (t) => ({ ...t, resource: e.target.value }))
                          }
                          aria-label={`Predecessoras de ${ct.task.name}`}
                          className="w-full truncate rounded bg-transparent px-1 py-0.5 text-[11px] text-slate-700 focus:bg-white focus:outline-none focus:ring-1 focus:ring-brand-500"
                        />
                      </td>

                      {/* Actions */}
                      <td className="px-1">
                        <div className="flex items-center justify-center gap-0.5">
                          <button
                            type="button"
                            onClick={() => onEditTask(ct.task.id)}
                            className="rounded p-1 text-slate-500 hover:bg-brand-50 hover:text-brand-600"
                            title="Propriedades da tarefa"
                          >
                            <Pencil className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onMoveTask(ct.task.id, "up")}
                            className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                            title="Mover para cima"
                          >
                            <ArrowUp className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onMoveTask(ct.task.id, "down")}
                            className="rounded p-1 text-slate-400 hover:bg-slate-200 hover:text-slate-700"
                            title="Mover para baixo"
                          >
                            <ArrowDown className="h-3 w-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteTask(ct.task.id)}
                            className="rounded p-1 text-slate-400 hover:bg-red-50 hover:text-red-600"
                            title="Excluir tarefa"
                          >
                            <Trash2 className="h-3 w-3" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>

        {/* RIGHT PANE: INTERACTIVE GANTT CHART */}
        <div className="flex w-full flex-col lg:w-[46%]">
          <div
            ref={rightBodyRef}
            onScroll={handleRightScroll}
            tabIndex={0}
          aria-label="Gráfico de Gantt do cronograma"
          className="max-h-[580px] overflow-auto bg-white"
          >
            <div style={{ width: `${chartWidth}px` }} className="relative select-none">
              {/* Sticky Two-Tier Time Header */}
              <div
                style={{ height: `${HEADER_HEIGHT}px` }}
                className="sticky top-0 z-20 border-b border-slate-300 bg-slate-900 text-white"
              >
                {/* Top tier: Months */}
                <div className="relative h-[27px] border-b border-slate-700">
                  {monthSegments.map((seg) => (
                    <div
                      key={seg.key}
                      style={{ left: `${seg.x}px`, width: `${seg.width}px` }}
                      className="absolute top-0 flex h-full items-center justify-center overflow-hidden border-r border-slate-700 px-1 text-[11px] font-bold tracking-wide"
                    >
                      {seg.label}
                    </div>
                  ))}
                </div>
                {/* Bottom tier: Days or Weeks */}
                <div className="relative h-[27px] bg-slate-800">
                  {subTicks.map((tk) => (
                    <div
                      key={tk.key}
                      style={{ left: `${tk.x}px`, width: `${tk.width}px` }}
                      className={`absolute top-0 flex h-full items-center justify-center overflow-hidden border-r border-slate-700/70 text-[10px] ${
                        tk.isWeekend ? "bg-slate-700/70 text-slate-400" : "text-slate-200"
                      }`}
                    >
                      {tk.label}
                    </div>
                  ))}
                </div>
              </div>

              {/* Gantt Grid + Bars + SVG Arrows */}
              <div style={{ height: `${chartHeight}px` }} className="relative">
                {/* Weekend shading */}
                {weekendStrips.map((st, idx) => (
                  <div
                    key={idx}
                    style={{ left: `${st.x}px`, width: `${st.width}px` }}
                    className="pointer-events-none absolute top-0 bottom-0 bg-slate-100/80"
                  />
                ))}

                {/* Month vertical gridlines */}
                {monthSegments.map((seg) => (
                  <div
                    key={seg.key}
                    style={{ left: `${seg.x}px` }}
                    className="pointer-events-none absolute top-0 bottom-0 border-l border-slate-200/80"
                  />
                ))}

                {/* Horizontal row stripes */}
                {visibleTasks.map((ct, idx) => (
                  <div
                    key={ct.task.id}
                    style={{ top: `${idx * ROW_HEIGHT}px`, height: `${ROW_HEIGHT}px` }}
                    className={`pointer-events-none absolute left-0 right-0 border-b border-slate-100 ${
                      ct.isSummary ? "bg-slate-50/70" : ""
                    }`}
                  />
                ))}

                {/* Today line */}
                {todayX !== null && (
                  <div
                    style={{ left: `${todayX}px` }}
                    className="pointer-events-none absolute top-0 bottom-0 z-10 border-l-2 border-dashed border-emerald-500"
                  >
                    <span className="absolute -top-0.5 -translate-x-1/2 rounded bg-emerald-600 px-1 py-0.5 text-[9px] font-bold text-white shadow-xs">
                      Hoje
                    </span>
                  </div>
                )}

                {/* SVG Dependency Arrows */}
                <svg
                  width={chartWidth}
                  height={chartHeight}
                  className="pointer-events-none absolute inset-0 z-10"
                >
                  <defs>
                    <marker
                      id="arrow-default"
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="5"
                      markerHeight="5"
                      orient="auto"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#64748b" />
                    </marker>
                    <marker
                      id="arrow-critical"
                      viewBox="0 0 10 10"
                      refX="9"
                      refY="5"
                      markerWidth="5.5"
                      markerHeight="5.5"
                      orient="auto"
                    >
                      <path d="M 0 1 L 10 5 L 0 9 z" fill="#dc2626" />
                    </marker>
                  </defs>
                  {arrows.map((a) => (
                    <path
                      key={a.key}
                      d={a.path}
                      fill="none"
                      stroke={a.isCritical ? "#dc2626" : "#64748b"}
                      strokeWidth={a.isCritical ? 1.6 : 1.15}
                      strokeOpacity={a.isCritical ? 0.9 : 0.65}
                      markerEnd={a.isCritical ? "url(#arrow-critical)" : "url(#arrow-default)"}
                    />
                  ))}
                </svg>

                {/* Task Bars */}
                {visibleTasks.map((ct, idx) => {
                  const isDraggingThis = drag?.taskId === ct.task.id;
                  const movePx = isDraggingThis && drag.mode === "move" ? drag.deltaDays * dayWidth : 0;
                  const resizePx =
                    isDraggingThis && drag.mode === "resize" ? drag.deltaDays * dayWidth : 0;

                  const rawX = dateToX(ct.startDate) + movePx;
                  const rawEndX = dateToX(addCalendarDays(ct.finishDate, 1)) + movePx + resizePx;
                  const barW = Math.max(8, rawEndX - rawX);
                  const topY = idx * ROW_HEIGHT;

                  const isCrit = showCriticalPath && ct.isCritical;

                  // Baseline bar coordinates
                  const hasBase =
                    showBaseline && ct.baselineStartDate && ct.baselineFinishDate;
                  const baseX = hasBase ? dateToX(ct.baselineStartDate!) : 0;
                  const baseW = hasBase
                    ? Math.max(
                        6,
                        dateToX(addCalendarDays(ct.baselineFinishDate!, 1)) - baseX
                      )
                    : 0;

                  if (ct.isSummary) {
                    return (
                      <div
                        key={ct.task.id}
                        style={{ top: `${topY}px`, height: `${ROW_HEIGHT}px` }}
                        className="absolute left-0 right-0 z-10"
                        onDoubleClick={() => onEditTask(ct.task.id)}
                      >
                        {/* Classic MS Project Summary Bracket Bar */}
                        <div
                          style={{ left: `${rawX}px`, width: `${barW}px`, top: "11px" }}
                          className="absolute h-[8px] rounded-xs bg-slate-800 shadow-xs"
                          title={`${ct.task.name} (${ct.durationDays}d • ${Math.round(ct.percentComplete)}%)`}
                        >
                          {/* Progress fill inside summary */}
                          <div
                            style={{ width: `${Math.min(100, ct.percentComplete)}%` }}
                            className="h-full bg-brand-500"
                          />
                          {/* Left downward cap */}
                          <div className="absolute -bottom-[5px] left-0 h-0 w-0 border-t-[6px] border-r-[5px] border-t-slate-800 border-r-transparent" />
                          {/* Right downward cap */}
                          <div className="absolute -bottom-[5px] right-0 h-0 w-0 border-t-[6px] border-l-[5px] border-t-slate-800 border-l-transparent" />
                        </div>

                        {hasBase && (
                          <div
                            style={{ left: `${baseX}px`, width: `${baseW}px`, top: "26px" }}
                            className="absolute h-[4px] rounded-full bg-amber-400/90"
                            title={`Linha de Base: ${formatShortBrDate(ct.baselineStartDate!)} → ${formatShortBrDate(ct.baselineFinishDate!)}`}
                          />
                        )}
                      </div>
                    );
                  }

                  if (ct.isMilestone) {
                    return (
                      <div
                        key={ct.task.id}
                        style={{ top: `${topY}px`, height: `${ROW_HEIGHT}px` }}
                        className="absolute left-0 right-0 z-10"
                        onDoubleClick={() => onEditTask(ct.task.id)}
                      >
                        <div
                          onMouseDown={(e) => beginDrag(e, ct, "move")}
                          style={{ left: `${rawX - 6}px`, top: "12px" }}
                          className={`absolute h-3.5 w-3.5 rotate-45 cursor-grab rounded-[2px] border shadow-xs active:cursor-grabbing ${
                            isCrit
                              ? "border-red-800 bg-red-600"
                              : "border-amber-700 bg-amber-500"
                          }`}
                          title={`Marco: ${ct.task.name} (${formatShortBrDate(ct.startDate)})`}
                        />
                        <span
                          style={{ left: `${rawX + 14}px`, top: "10px" }}
                          className="pointer-events-none absolute whitespace-nowrap text-[10px] font-semibold text-slate-700"
                        >
                          ◆ {ct.task.name} ({formatShortBrDate(ct.startDate)})
                        </span>
                      </div>
                    );
                  }

                  return (
                    <div
                      key={ct.task.id}
                      style={{ top: `${topY}px`, height: `${ROW_HEIGHT}px` }}
                      className="absolute left-0 right-0 z-10"
                    >
                      {/* Regular Task Bar */}
                      <div
                        onMouseDown={(e) => beginDrag(e, ct, "move")}
                        onDoubleClick={() => onEditTask(ct.task.id)}
                        style={{ left: `${rawX}px`, width: `${barW}px`, top: "8px" }}
                        className={`group absolute flex h-[19px] cursor-grab items-center overflow-hidden rounded-[4px] border shadow-xs transition-shadow hover:shadow-md active:cursor-grabbing ${
                          isCrit
                            ? "border-red-700 bg-red-500/90"
                            : "border-blue-700 bg-blue-500/90"
                        }`}
                        title={`${ct.task.name} | ${ct.durationDays}d | ${formatShortBrDate(ct.startDate)} → ${formatShortBrDate(ct.finishDate)} | ${Math.round(ct.percentComplete)}% | Folga: ${ct.totalFloat}d`}
                      >
                        {/* Inner progress bar */}
                        <div
                          style={{ width: `${Math.min(100, ct.percentComplete)}%` }}
                          className={`h-full ${isCrit ? "bg-red-800/80" : "bg-blue-800/80"}`}
                        />

                        {/* Right resize handle */}
                        <div
                          onMouseDown={(e) => beginDrag(e, ct, "resize")}
                          className="absolute top-0 right-0 bottom-0 w-2 cursor-ew-resize bg-black/0 hover:bg-white/40"
                          title="Arraste para alterar a duração"
                        />
                      </div>

                      {/* Side label */}
                      <span
                        style={{ left: `${rawX + barW + 6}px`, top: "10px" }}
                        className="pointer-events-none absolute whitespace-nowrap text-[10px] font-medium text-slate-600"
                      >
                        {isDraggingThis
                          ? drag.mode === "move"
                            ? `${drag.deltaDays > 0 ? "+" : ""}${drag.deltaDays}d`
                            : `${Math.max(1, drag.origDurationDays + drag.deltaDays)}d`
                          : `${ct.durationDays}d${ct.percentComplete > 0 ? ` • ${Math.round(ct.percentComplete)}%` : ""}`}
                      </span>

                      {/* Baseline thin bar underneath */}
                      {hasBase && (
                        <div
                          style={{ left: `${baseX}px`, width: `${baseW}px`, top: "29px" }}
                          className="absolute h-[4px] rounded-full bg-amber-400/90"
                          title={`Linha de Base: ${formatShortBrDate(ct.baselineStartDate!)} → ${formatShortBrDate(ct.baselineFinishDate!)}`}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>

      {/* Subtle legend footer */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-2 text-[11px] text-slate-600">
        <div className="flex flex-wrap items-center gap-4">
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-4 rounded-xs bg-slate-800" /> Etapa Resumo
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-4 rounded-xs bg-blue-500" /> Tarefa Normal
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-4 rounded-xs bg-red-600" /> Caminho Crítico
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="inline-block h-2.5 w-2.5 rotate-45 bg-amber-500" /> Marco
          </span>
          {showBaseline && (
            <span className="inline-flex items-center gap-1.5">
              <span className="inline-block h-1.5 w-4 rounded-full bg-amber-400" /> Linha de Base
            </span>
          )}
        </div>
        <span className="text-slate-500">
          Dica: arraste a barra para mover início, arraste a borda direita para redimensionar ou dê duplo clique para propriedades.
        </span>
      </div>
    </div>
  );
};
