import type { Budget, RdoEntry } from "../types";

export function getRdoDatesByScheduleTask(entries: RdoEntry[] | undefined): Record<string, string[]> {
  const map: Record<string, Set<string>> = {};
  for (const rdo of entries ?? []) {
    for (const act of rdo.activities ?? []) {
      if (!act.scheduleTaskId) continue;
      if (!map[act.scheduleTaskId]) map[act.scheduleTaskId] = new Set<string>();
      map[act.scheduleTaskId].add(rdo.date);
    }
  }
  const result: Record<string, string[]> = {};
  for (const [taskId, dates] of Object.entries(map)) {
    result[taskId] = Array.from(dates).sort();
  }
  return result;
}

/** Explicitly applies RDO daily % increments to linked MS Project schedule tasks (never automatic). */
export function applyRdoProgressToSchedule(
  budget: Budget,
  rdoEntry: RdoEntry
): { budget: Budget; updatedTasks: number } {
  const schedule = budget.msProjectSchedule;
  if (!schedule || !Array.isArray(schedule.tasks) || schedule.tasks.length === 0) {
    return { budget, updatedTasks: 0 };
  }
  const deltaByTask = new Map<string, number>();
  for (const act of rdoEntry.activities ?? []) {
    if (act.scheduleTaskId && typeof act.percentDay === "number" && act.percentDay > 0) {
      deltaByTask.set(act.scheduleTaskId, (deltaByTask.get(act.scheduleTaskId) ?? 0) + act.percentDay);
    }
  }
  if (deltaByTask.size === 0) return { budget, updatedTasks: 0 };

  let updatedTasks = 0;
  const nextTasks = schedule.tasks.map((t) => {
    const add = deltaByTask.get(t.id);
    if (!add) return t;
    updatedTasks++;
    const nextPct = Math.min(100, Math.max(0, Math.round((t.percentComplete + add) * 100) / 100));
    return { ...t, percentComplete: nextPct };
  });

  return {
    budget: {
      ...budget,
      msProjectSchedule: { ...schedule, tasks: nextTasks, updatedAt: new Date().toISOString() },
      updatedAt: new Date().toISOString(),
    },
    updatedTasks,
  };
}