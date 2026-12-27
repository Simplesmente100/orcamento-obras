import type { Budget, GanttCalendarMode, GanttPlan, GanttTask, ScheduleAllocation } from "../types";
import { Decimal, d } from "./decimal";
import { calculateBudget } from "./budgetCalc";

export interface ComputedGanttTask extends GanttTask {
  es: number; // Early Start (day offset from project start, 0-based)
  ef: number; // Early Finish (es + duration)
  ls: number; // Late Start
  lf: number; // Late Finish
  totalFloat: number;
  freeFloat: number;
  isCritical: boolean;
  startDate: string; // YYYY-MM-DD
  endDate: string;   // YYYY-MM-DD (inclusive end day)
  baselineStartDate?: string;
  baselineEndDate?: string;
}

export interface CpmResult {
  hasCycle: boolean;
  cycleTaskIds: string[];
  tasks: ComputedGanttTask[];
  projectDurationDays: number;
  projectStartDate: string;
  projectEndDate: string;
  criticalPathIds: string[];
  overallProgressPercent: Decimal;
}

function parseIsoDate(iso: string): Date {
  const [y, m, day] = iso.split("-").map((n) => parseInt(n, 10));
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, day || 1));
}

function formatIsoDate(dt: Date): string {
  const y = dt.getUTCFullYear();
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const day = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

/** Add N working days (Mon–Fri) or calendar days to an ISO date */
export function addProjectDays(
  startIso: string,
  dayOffset: number,
  mode: GanttCalendarMode
): string {
  const dt = parseIsoDate(startIso);
  if (dayOffset <= 0) {
    if (mode === "DIAS_UTEIS") {
      // Snap Saturday/Sunday forward to Monday if offset is 0
      while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) {
        dt.setUTCDate(dt.getUTCDate() + 1);
      }
    }
    return formatIsoDate(dt);
  }
  if (mode === "DIAS_CORRIDOS") {
    dt.setUTCDate(dt.getUTCDate() + dayOffset);
    return formatIsoDate(dt);
  }
  // DIAS_UTEIS
  while (dt.getUTCDay() === 0 || dt.getUTCDay() === 6) {
    dt.setUTCDate(dt.getUTCDate() + 1);
  }
  let added = 0;
  while (added < dayOffset) {
    dt.setUTCDate(dt.getUTCDate() + 1);
    const dow = dt.getUTCDay();
    if (dow !== 0 && dow !== 6) {
      added++;
    }
  }
  return formatIsoDate(dt);
}

export function calculateCpm(plan: GanttPlan): CpmResult {
  const taskMap = new Map<string, GanttTask>();
  for (const t of plan.tasks) {
    taskMap.set(t.id, t);
  }

  // Kahn's topological sort for cycle detection (FS dependencies)
  const inDegree = new Map<string, number>();
  const successors = new Map<string, string[]>();
  for (const t of plan.tasks) {
    inDegree.set(t.id, 0);
    successors.set(t.id, []);
  }

  for (const t of plan.tasks) {
    const validPreds = Array.from(new Set(t.predecessors.filter((p) => taskMap.has(p) && p !== t.id)));
    inDegree.set(t.id, validPreds.length);
    for (const p of validPreds) {
      successors.get(p)!.push(t.id);
    }
  }

  const queue: string[] = [];
  for (const t of plan.tasks) {
    if ((inDegree.get(t.id) ?? 0) === 0) {
      queue.push(t.id);
    }
  }

  const topoOrder: string[] = [];
  while (queue.length > 0) {
    const curr = queue.shift()!;
    topoOrder.push(curr);
    for (const nxt of successors.get(curr) ?? []) {
      const nextDeg = (inDegree.get(nxt) ?? 0) - 1;
      inDegree.set(nxt, nextDeg);
      if (nextDeg === 0) {
        queue.push(nxt);
      }
    }
  }

  if (topoOrder.length !== plan.tasks.length) {
    const visited = new Set(topoOrder);
    const cycleTaskIds = plan.tasks.filter((t) => !visited.has(t.id)).map((t) => t.id);
    return {
      hasCycle: true,
      cycleTaskIds,
      tasks: plan.tasks.map((t) => ({
        ...t,
        es: 0,
        ef: Math.max(1, t.durationDays),
        ls: 0,
        lf: Math.max(1, t.durationDays),
        totalFloat: 0,
        freeFloat: 0,
        isCritical: false,
        startDate: plan.projectStartDate,
        endDate: addProjectDays(plan.projectStartDate, Math.max(0, t.durationDays - 1), plan.calendarMode),
      })),
      projectDurationDays: 0,
      projectStartDate: plan.projectStartDate,
      projectEndDate: plan.projectStartDate,
      criticalPathIds: [],
      overallProgressPercent: new Decimal(0),
    };
  }

  // Forward pass (ES, EF)
  const esMap = new Map<string, number>();
  const efMap = new Map<string, number>();
  let projectDurationDays = 0;

  for (const id of topoOrder) {
    const t = taskMap.get(id)!;
    const dur = Math.max(1, Math.round(t.durationDays || 1));
    let es = 0;
    for (const p of t.predecessors) {
      if (efMap.has(p)) {
        es = Math.max(es, efMap.get(p)!);
      }
    }
    const ef = es + dur;
    esMap.set(id, es);
    efMap.set(id, ef);
    if (ef > projectDurationDays) projectDurationDays = ef;
  }

  // Backward pass (LS, LF)
  const lsMap = new Map<string, number>();
  const lfMap = new Map<string, number>();
  for (let i = topoOrder.length - 1; i >= 0; i--) {
    const id = topoOrder[i];
    const t = taskMap.get(id)!;
    const dur = Math.max(1, Math.round(t.durationDays || 1));
    const succs = successors.get(id) ?? [];
    let lf = projectDurationDays;
    if (succs.length > 0) {
      lf = Math.min(...succs.map((s) => lsMap.get(s)!));
    }
    const ls = lf - dur;
    lfMap.set(id, lf);
    lsMap.set(id, ls);
  }

  // Compute task outputs + weighted overall progress
  let weightedDur = new Decimal(0);
  let totalDur = new Decimal(0);
  const criticalPathIds: string[] = [];

  const computedTasks: ComputedGanttTask[] = plan.tasks.map((t) => {
    const dur = Math.max(1, Math.round(t.durationDays || 1));
    const es = esMap.get(t.id) ?? 0;
    const ef = efMap.get(t.id) ?? dur;
    const ls = lsMap.get(t.id) ?? es;
    const lf = lfMap.get(t.id) ?? ef;
    const totalFloat = ls - es;
    const succs = successors.get(t.id) ?? [];
    const freeFloat =
      succs.length > 0
        ? Math.max(0, Math.min(...succs.map((s) => esMap.get(s) ?? ef)) - ef)
        : Math.max(0, projectDurationDays - ef);
    const isCritical = totalFloat === 0;
    if (isCritical) criticalPathIds.push(t.id);

    const prog = Decimal.min(100, Decimal.max(0, d(t.progressPercent)));
    weightedDur = weightedDur.plus(prog.times(dur));
    totalDur = totalDur.plus(dur);

    const startDate = addProjectDays(plan.projectStartDate, es, plan.calendarMode);
    const endDate = addProjectDays(plan.projectStartDate, Math.max(es, ef - 1), plan.calendarMode);

    let baselineStartDate: string | undefined;
    let baselineEndDate: string | undefined;
    if (t.baselineStartOffset !== undefined && t.baselineDurationDays !== undefined) {
      baselineStartDate = addProjectDays(plan.projectStartDate, t.baselineStartOffset, plan.calendarMode);
      baselineEndDate = addProjectDays(
        plan.projectStartDate,
        Math.max(t.baselineStartOffset, t.baselineStartOffset + Math.max(1, t.baselineDurationDays) - 1),
        plan.calendarMode
      );
    }

    return {
      ...t,
      durationDays: dur,
      es,
      ef,
      ls,
      lf,
      totalFloat,
      freeFloat,
      isCritical,
      startDate,
      endDate,
      baselineStartDate,
      baselineEndDate,
    };
  });

  const overallProgressPercent = totalDur.gt(0)
    ? weightedDur.div(totalDur).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  const projectEndDate =
    projectDurationDays > 0
      ? addProjectDays(plan.projectStartDate, projectDurationDays - 1, plan.calendarMode)
      : plan.projectStartDate;

  return {
    hasCycle: false,
    cycleTaskIds: [],
    tasks: computedTasks,
    projectDurationDays,
    projectStartDate: plan.projectStartDate,
    projectEndDate,
    criticalPathIds,
    overallProgressPercent,
  };
}

/** Build or sync Gantt tasks from the budget's EAP leaf stages */
export function buildGanttFromBudgetStages(budget: Budget, startDate = "2026-11-10"): GanttPlan {
  const calc = calculateBudget(budget);
  const stageCodeById = new Map(calc.flatStages.map((s) => [s.stage.id, s.codePath]));
  const existingByStage = new Map<string, GanttTask>();
  for (const t of budget.gantt?.tasks ?? []) {
    if (t.stageId) existingByStage.set(t.stageId, t);
  }

  // Leaf stages (stages that have items or no children)
  const parentIds = new Set(budget.stages.map((s) => s.parentId).filter(Boolean));
  const leafStages = budget.stages.filter((s) => !parentIds.has(s.id) || s.items.length > 0);

  const tasks: GanttTask[] = [];
  let prevId: string | null = null;
  for (const st of leafStages) {
    const existing = existingByStage.get(st.id);
    if (existing) {
      tasks.push(existing);
      prevId = existing.id;
    } else {
      const code = stageCodeById.get(st.id) ?? String(tasks.length + 1);
      const id = `gt-${st.id}`;
      tasks.push({
        id,
        stageId: st.id,
        code,
        name: st.name,
        durationDays: 20,
        predecessors: prevId ? [prevId] : [],
        progressPercent: "0",
      });
      prevId = id;
    }
  }

  return {
    projectStartDate: budget.gantt?.projectStartDate ?? startDate,
    calendarMode: budget.gantt?.calendarMode ?? "DIAS_UTEIS",
    baselineSavedAt: budget.gantt?.baselineSavedAt ?? null,
    tasks,
  };
}

/** Snapshot current CPM ES and duration into each task's baseline */
export function saveGanttBaseline(plan: GanttPlan): GanttPlan {
  const cpm = calculateCpm(plan);
  if (cpm.hasCycle) return plan;
  const map = new Map(cpm.tasks.map((t) => [t.id, t]));
  return {
    ...plan,
    baselineSavedAt: new Date().toISOString(),
    tasks: plan.tasks.map((t) => {
      const ct = map.get(t.id);
      return {
        ...t,
        baselineStartOffset: ct?.es ?? 0,
        baselineDurationDays: ct?.durationDays ?? t.durationDays,
      };
    }),
  };
}

/** Convert CPM Gantt plan into monthly ScheduleAllocation (summing strictly to 100.00% per stage) */
export function generateScheduleFromGantt(
  plan: GanttPlan
): { scheduleMonths: number; schedule: ScheduleAllocation } {
  const cpm = calculateCpm(plan);
  const daysPerMonth = plan.calendarMode === "DIAS_UTEIS" ? 22 : 30;
  const totalMonths = Math.max(1, Math.ceil(Math.max(1, cpm.projectDurationDays) / daysPerMonth));
  const schedule: ScheduleAllocation = {};

  // Group tasks by stageId
  const byStage = new Map<string, ComputedGanttTask[]>();
  for (const t of cpm.tasks) {
    if (!t.stageId) continue;
    const list = byStage.get(t.stageId) ?? [];
    list.push(t);
    byStage.set(t.stageId, list);
  }

  for (const [stageId, stageTasks] of byStage.entries()) {
    const monthWeights = Array.from({ length: totalMonths }, () => 0);
    let totalWeight = 0;

    for (const t of stageTasks) {
      for (let day = t.es; day < t.ef; day++) {
        const mIdx = Math.min(totalMonths - 1, Math.floor(day / daysPerMonth));
        monthWeights[mIdx] += 1;
        totalWeight += 1;
      }
    }

    if (totalWeight === 0) {
      schedule[stageId] = Array.from({ length: totalMonths }, (_, i) => (i === 0 ? "100.00" : "0.00"));
      continue;
    }

    const pcts: Decimal[] = [];
    let running = new Decimal(0);
    let lastNonZeroIdx = 0;
    for (let m = 0; m < totalMonths; m++) {
      if (monthWeights[m] > 0) lastNonZeroIdx = m;
    }

    for (let m = 0; m < totalMonths; m++) {
      if (monthWeights[m] === 0) {
        pcts.push(new Decimal(0));
      } else if (m === lastNonZeroIdx) {
        pcts.push(new Decimal(100).minus(running).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
      } else {
        const p = new Decimal(monthWeights[m]).div(totalWeight).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        pcts.push(p);
        running = running.plus(p);
      }
    }
    schedule[stageId] = pcts.map((p) => p.toFixed(2));
  }

  return { scheduleMonths: totalMonths, schedule };
}
