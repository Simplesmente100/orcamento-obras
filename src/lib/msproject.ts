import type {
  Budget,
  MsProjectBaseline,
  MsProjectDistributionCurve,
  MsProjectLinkType,
  MsProjectPredecessor,
  MsProjectSchedule,
  MsProjectTask,
  MsProjectWorkweek,
} from "../types";
import { calculateBudget } from "./budgetCalc";

// ============================================================================
// 1. PURE UTC DATE HELPERS & BRAZILIAN NATIONAL HOLIDAYS
// ============================================================================

const MS_PER_DAY = 86_400_000;

export function parseIsoDate(dateStr: string): Date {
  const [y, m, d] = dateStr.split("-").map(Number);
  return new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
}

export function formatIsoDate(date: Date): string {
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function formatBrDate(dateStr: string): string {
  if (!dateStr || !dateStr.includes("-")) return "—";
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y}`;
}

export function formatShortBrDate(dateStr: string): string {
  if (!dateStr || !dateStr.includes("-")) return "—";
  const [y, m, d] = dateStr.split("-");
  return `${d}/${m}/${y.slice(-2)}`;
}

export function addCalendarDays(dateStr: string, days: number): string {
  const dt = parseIsoDate(dateStr);
  return formatIsoDate(new Date(dt.getTime() + days * MS_PER_DAY));
}

export function calendarDaysBetween(startStr: string, endStr: string): number {
  const a = parseIsoDate(startStr).getTime();
  const b = parseIsoDate(endStr).getTime();
  return Math.round((b - a) / MS_PER_DAY);
}

export function todayIsoDate(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  const d = String(now.getDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/** Anonymous Gregorian algorithm for Easter Sunday */
export function getEasterSunday(year: number): string {
  const a = year % 19;
  const b = Math.floor(year / 100);
  const c = year % 100;
  const d = Math.floor(b / 4);
  const e = b % 4;
  const f = Math.floor((b + 8) / 25);
  const g = Math.floor((b - f + 1) / 3);
  const h = (19 * a + b - d - g + 15) % 30;
  const i = Math.floor(c / 4);
  const k = c % 4;
  const l = (32 + 2 * e + 2 * i - h - k) % 7;
  const m = Math.floor((a + 11 * h + 22 * l) / 451);
  const month = Math.floor((h + l - 7 * m + 114) / 31);
  const day = ((h + l - 7 * m + 114) % 31) + 1;
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

const holidayCache = new Map<number, Set<string>>();

/** Brazilian national holidays (fixed + movable) */
export function getBrazilianHolidays(year: number): Set<string> {
  const cached = holidayCache.get(year);
  if (cached) return cached;

  const easter = getEasterSunday(year);
  const set = new Set<string>([
    `${year}-01-01`, // Confraternização Universal
    addCalendarDays(easter, -48), // Carnaval (Segunda)
    addCalendarDays(easter, -47), // Carnaval (Terça)
    addCalendarDays(easter, -2),  // Sexta-Feira Santa
    `${year}-04-21`, // Tiradentes
    `${year}-05-01`, // Dia do Trabalho
    addCalendarDays(easter, 60),  // Corpus Christi
    `${year}-09-07`, // Independência do Brasil
    `${year}-10-12`, // Nossa Senhora Aparecida
    `${year}-11-02`, // Finados
    `${year}-11-15`, // Proclamação da República
    `${year}-11-20`, // Dia da Consciência Negra
    `${year}-12-25`, // Natal
  ]);
  holidayCache.set(year, set);
  return set;
}

export interface CalendarOptions {
  workweek: MsProjectWorkweek;
  useBrazilianHolidays: boolean;
}

export function isWorkingDay(dateStr: string, opts: CalendarOptions): boolean {
  const dt = parseIsoDate(dateStr);
  const dow = dt.getUTCDay(); // 0 = Sun, 6 = Sat
  if (dow === 0) return false;
  if (dow === 6 && opts.workweek === "MON_FRI") return false;
  if (opts.useBrazilianHolidays) {
    const holidays = getBrazilianHolidays(dt.getUTCFullYear());
    if (holidays.has(dateStr)) return false;
  }
  return true;
}

export function nextWorkingDay(dateStr: string, opts: CalendarOptions): string {
  let cur = dateStr;
  for (let i = 0; i < 30; i++) {
    if (isWorkingDay(cur, opts)) return cur;
    cur = addCalendarDays(cur, 1);
  }
  return cur;
}

export function prevWorkingDay(dateStr: string, opts: CalendarOptions): string {
  let cur = dateStr;
  for (let i = 0; i < 30; i++) {
    if (isWorkingDay(cur, opts)) return cur;
    cur = addCalendarDays(cur, -1);
  }
  return cur;
}

/**
 * Advances or rewinds by `workingDaysDelta` working days from `dateStr`.
 * If delta === 0, returns nextWorkingDay(dateStr).
 */
export function addWorkingDays(
  dateStr: string,
  workingDaysDelta: number,
  opts: CalendarOptions
): string {
  let cur = isWorkingDay(dateStr, opts)
    ? dateStr
    : workingDaysDelta >= 0
      ? nextWorkingDay(dateStr, opts)
      : prevWorkingDay(dateStr, opts);

  if (workingDaysDelta === 0) return cur;

  const step = workingDaysDelta > 0 ? 1 : -1;
  let remaining = Math.abs(Math.trunc(workingDaysDelta));
  while (remaining > 0) {
    cur = addCalendarDays(cur, step);
    if (isWorkingDay(cur, opts)) {
      remaining--;
    }
  }
  return cur;
}

/** Inclusive count of working days between startStr and finishStr */
export function workingDaysBetween(
  startStr: string,
  finishStr: string,
  opts: CalendarOptions
): number {
  if (finishStr < startStr) return 0;
  let count = 0;
  let cur = startStr;
  let guard = 0;
  while (cur <= finishStr && guard < 10_000) {
    if (isWorkingDay(cur, opts)) count++;
    cur = addCalendarDays(cur, 1);
    guard++;
  }
  return count;
}

/**
 * Converts a date to a 0-based working-day index relative to `projectStart`.
 * Can be negative if dateStr < projectStart.
 */
export function dateToWorkingOffset(
  projectStart: string,
  dateStr: string,
  opts: CalendarOptions
): number {
  const base = nextWorkingDay(projectStart, opts);
  const target = nextWorkingDay(dateStr, opts);
  if (target === base) return 0;
  if (target > base) {
    let offset = 0;
    let cur = base;
    let guard = 0;
    while (cur < target && guard < 10_000) {
      cur = addCalendarDays(cur, 1);
      if (isWorkingDay(cur, opts)) offset++;
      guard++;
    }
    return offset;
  } else {
    let offset = 0;
    let cur = base;
    let guard = 0;
    while (cur > target && guard < 10_000) {
      cur = addCalendarDays(cur, -1);
      if (isWorkingDay(cur, opts)) offset--;
      guard++;
    }
    return offset;
  }
}

export function workingOffsetToDate(
  projectStart: string,
  offset: number,
  opts: CalendarOptions
): string {
  const base = nextWorkingDay(projectStart, opts);
  return addWorkingDays(base, offset, opts);
}

// ============================================================================
// 2. PREDECESSOR PARSING & FORMATTING (EN + PT-BR)
// ============================================================================

const LINK_TYPE_MAP: Record<string, MsProjectLinkType> = {
  FS: "FS",
  TI: "FS", // Término-Início
  SS: "SS",
  II: "SS", // Início-Início
  FF: "FF",
  TT: "FF", // Término-Término
  SF: "SF",
  IT: "SF", // Início-Término
};

const PT_LINK_LABEL: Record<MsProjectLinkType, string> = {
  FS: "TI",
  SS: "II",
  FF: "TT",
  SF: "IT",
};

/**
 * Parses MS Project predecessor strings like:
 *  "2", "2TI", "2FS+3d", "3II", "4TT-2d", "1FS, 3SS+2d", "1.2TI+5"
 * Resolves numeric row numbers (1-based) or WBS codes to taskIds.
 */
export function parsePredecessorString(
  raw: string,
  lookup: {
    byRowIndex: Map<number, string>;
    byWbs?: Map<string, string>;
    selfTaskId?: string;
  }
): { predecessors: MsProjectPredecessor[]; errors: string[] } {
  const predecessors: MsProjectPredecessor[] = [];
  const errors: string[] = [];
  const cleaned = raw.trim();
  if (!cleaned) return { predecessors, errors };

  const tokens = cleaned.split(/[;,]+/).map((t) => t.trim()).filter(Boolean);
  const seen = new Set<string>();

  for (const token of tokens) {
    const match = token.match(
      /^(\d+(?:\.\d+)*)\s*(FS|SS|FF|SF|TI|II|TT|IT)?\s*(?:([+-])\s*(\d+)\s*(?:d|dias?)?)?$/i
    );
    if (!match) {
      errors.push(`Formato inválido: "${token}"`);
      continue;
    }

    const [, ref, rawType, sign, rawLag] = match;
    let taskId: string | undefined;
    if (ref.includes(".") && lookup.byWbs) {
      taskId = lookup.byWbs.get(ref);
    } else {
      const rowNum = Number(ref);
      taskId = lookup.byRowIndex.get(rowNum) ?? lookup.byWbs?.get(ref);
    }

    if (!taskId) {
      errors.push(`Tarefa predecessora "${ref}" não encontrada`);
      continue;
    }
    if (lookup.selfTaskId && taskId === lookup.selfTaskId) {
      errors.push(`Uma tarefa não pode ser predecessora de si mesma ("${ref}")`);
      continue;
    }

    const type: MsProjectLinkType = rawType
      ? (LINK_TYPE_MAP[rawType.toUpperCase()] ?? "FS")
      : "FS";
    const lagMag = rawLag ? parseInt(rawLag, 10) : 0;
    const lagDays = sign === "-" ? -lagMag : lagMag;

    const dedupeKey = `${taskId}:${type}:${lagDays}`;
    if (!seen.has(dedupeKey)) {
      seen.add(dedupeKey);
      predecessors.push({ taskId, type, lagDays });
    }
  }

  return { predecessors, errors };
}

export function formatPredecessors(
  predecessors: MsProjectPredecessor[],
  taskIdToRowIndex: Map<string, number>,
  notation: "pt" | "en" = "pt"
): string {
  if (!predecessors.length) return "";
  return predecessors
    .map((p) => {
      const row = taskIdToRowIndex.get(p.taskId);
      if (row === undefined) return null;
      const typeCode = notation === "pt" ? PT_LINK_LABEL[p.type] : p.type;
      const showType = p.type !== "FS" || p.lagDays !== 0;
      const lagPart =
        p.lagDays > 0 ? `+${p.lagDays}d` : p.lagDays < 0 ? `${p.lagDays}d` : "";
      return `${row}${showType ? typeCode : ""}${lagPart}`;
    })
    .filter(Boolean)
    .join(", ");
}

// ============================================================================
// 3. COMPUTED OUTPUT TYPES
// ============================================================================

export interface ComputedMsProjectTask {
  task: MsProjectTask;
  rowIndex: number; // 1-based
  wbs: string;
  outlineLevel: number; // 1 = top-level, 2 = child, ...
  isSummary: boolean;
  isMilestone: boolean;
  durationDays: number;
  earlyStartOffset: number;
  earlyFinishOffset: number;
  lateStartOffset: number;
  lateFinishOffset: number;
  startDate: string;
  finishDate: string;
  totalFloat: number;
  freeFloat: number;
  isCritical: boolean;
  cost: number;
  percentComplete: number;
  baselineStartDate: string | null;
  baselineFinishDate: string | null;
  baselineDurationDays: number | null;
  /** YYYY-MM -> R$ */
  monthlyCosts: Record<string, number>;
  /** YYYY-Www -> R$ */
  weeklyCosts: Record<string, number>;
}

export interface MonthlyCashflowRow {
  monthKey: string; // YYYY-MM
  monthNumber: number; // 1..N
  label: string; // e.g. "Jan/26"
  plannedValue: number;
  plannedPercent: number;
  cumulativePlannedValue: number;
  cumulativePlannedPercent: number;
  baselineValue: number;
  baselinePercent: number;
  cumulativeBaselineValue: number;
  cumulativeBaselinePercent: number;
  actualValue: number;
  actualPercent: number;
  cumulativeActualValue: number;
  cumulativeActualPercent: number;
}

export interface WeeklyCashflowRow {
  weekKey: string; // YYYY-Www
  weekStartDate: string;
  label: string;
  plannedValue: number;
  cumulativePlannedValue: number;
}

export interface MsProjectKPIs {
  projectStartDate: string;
  projectFinishDate: string;
  totalWorkingDays: number;
  totalCalendarDays: number;
  totalMonths: number;
  totalCost: number;
  globalPercentComplete: number;
  criticalTaskCount: number;
  leafTaskCount: number;
  milestoneCount: number;
  peakMonth: { monthKey: string; label: string; value: number } | null;
}

export interface ComputedMsProjectSchedule {
  tasks: ComputedMsProjectTask[];
  taskById: Map<string, ComputedMsProjectTask>;
  rowIndexById: Map<string, number>;
  months: MonthlyCashflowRow[];
  weeks: WeeklyCashflowRow[];
  kpis: MsProjectKPIs;
  hasCycle: boolean;
  cycleTaskIds: string[];
  warnings: string[];
}

// ============================================================================
// 4. HIERARCHY, WBS & CPM ENGINE
// ============================================================================

function round2(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

const PT_MONTHS = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

export function formatMonthKeyLabel(monthKey: string): string {
  const [y, m] = monthKey.split("-").map(Number);
  const name = PT_MONTHS[(m || 1) - 1] ?? "Mês";
  return `${name}/${String(y || 2026).slice(-2)}`;
}

export function getMonthKey(dateStr: string): string {
  return dateStr.slice(0, 7);
}

/** ISO week key YYYY-Www */
export function getIsoWeekKey(dateStr: string): string {
  const dt = parseIsoDate(dateStr);
  const dayNum = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((dt.getTime() - yearStart.getTime()) / MS_PER_DAY + 1) / 7);
  return `${dt.getUTCFullYear()}-W${String(weekNo).padStart(2, "0")}`;
}

function listMonthKeysBetween(startDate: string, finishDate: string): string[] {
  const result: string[] = [];
  const [sy, sm] = startDate.split("-").map(Number);
  const [fy, fm] = finishDate.split("-").map(Number);
  let y = sy;
  let m = sm;
  let guard = 0;
  while ((y < fy || (y === fy && m <= fm)) && guard < 240) {
    result.push(`${y}-${String(m).padStart(2, "0")}`);
    m++;
    if (m > 12) {
      m = 1;
      y++;
    }
    guard++;
  }
  return result;
}

/**
 * Evaluates curve weight at normalized position u in [0, 1]
 */
function curveWeight(curve: MsProjectDistributionCurve, u: number): number {
  switch (curve) {
    case "s-curve":
      // Bell-shaped derivative -> S-shaped cumulative
      return 0.25 + Math.sin(Math.PI * u);
    case "front":
      // Front-loaded: higher weight near u = 0
      return 1.75 - 1.5 * u;
    case "back":
      // Back-loaded: higher weight near u = 1
      return 0.25 + 1.5 * u;
    case "linear":
    default:
      return 1;
  }
}

/**
 * Distributes `totalCost` across buckets with exact 2-decimal cent closure.
 */
function distributeAmountExact(
  totalCost: number,
  bucketWeights: Array<{ key: string; weight: number }>
): Record<string, number> {
  const result: Record<string, number> = {};
  const roundedTotal = round2(totalCost);
  if (roundedTotal === 0 || bucketWeights.length === 0) return result;

  const totalWeight = bucketWeights.reduce((acc, b) => acc + Math.max(0, b.weight), 0);
  if (totalWeight <= 0) {
    result[bucketWeights[0].key] = roundedTotal;
    return result;
  }

  let runningSum = 0;
  for (let i = 0; i < bucketWeights.length; i++) {
    const b = bucketWeights[i];
    if (i === bucketWeights.length - 1) {
      result[b.key] = round2(roundedTotal - runningSum);
    } else {
      const share = round2((roundedTotal * Math.max(0, b.weight)) / totalWeight);
      result[b.key] = share;
      runningSum = round2(runningSum + share);
    }
  }
  return result;
}

/**
 * Distributes a single leaf task's cost across months and weeks based on its
 * actual working days and chosen distribution curve.
 */
function distributeTaskCost(
  cost: number,
  startDate: string,
  finishDate: string,
  curve: MsProjectDistributionCurve,
  opts: CalendarOptions
): { monthly: Record<string, number>; weekly: Record<string, number> } {
  const roundedCost = round2(cost);
  if (roundedCost === 0) return { monthly: {}, weekly: {} };

  // Collect every working day of the task
  const workDays: string[] = [];
  if (finishDate <= startDate) {
    workDays.push(startDate);
  } else {
    let cur = startDate;
    let guard = 0;
    while (cur <= finishDate && guard < 10_000) {
      if (isWorkingDay(cur, opts)) workDays.push(cur);
      cur = addCalendarDays(cur, 1);
      guard++;
    }
    if (workDays.length === 0) workDays.push(startDate);
  }

  const n = workDays.length;
  const monthWeightMap = new Map<string, number>();
  const weekWeightMap = new Map<string, number>();

  for (let i = 0; i < n; i++) {
    const u = n === 1 ? 0.5 : (i + 0.5) / n;
    const w = curveWeight(curve, u);
    const day = workDays[i];
    const mk = getMonthKey(day);
    const wk = getIsoWeekKey(day);
    monthWeightMap.set(mk, (monthWeightMap.get(mk) ?? 0) + w);
    weekWeightMap.set(wk, (weekWeightMap.get(wk) ?? 0) + w);
  }

  const monthly = distributeAmountExact(
    roundedCost,
    Array.from(monthWeightMap.entries()).map(([key, weight]) => ({ key, weight }))
  );
  const weekly = distributeAmountExact(
    roundedCost,
    Array.from(weekWeightMap.entries()).map(([key, weight]) => ({ key, weight }))
  );
  return { monthly, weekly };
}

/**
 * Main deterministic MS Project schedule computation:
 * - WBS & hierarchy normalization
 * - Cycle detection
 * - Forward & Backward CPM pass (FS, SS, FF, SF + lags)
 * - Total Float, Free Float & Critical Path
 * - Summary rollup (dates, duration, cost, weighted % complete)
 * - Physical-Financial monthly/weekly distribution & Curva S
 */
export function computeMsProjectSchedule(
  schedule: MsProjectSchedule
): ComputedMsProjectSchedule {
  const opts: CalendarOptions = {
    workweek: schedule.workweek || "MON_FRI",
    useBrazilianHolidays: schedule.useBrazilianHolidays ?? true,
  };
  const projectStart = nextWorkingDay(schedule.projectStartDate || todayIsoDate(), opts);
  const tasks = schedule.tasks ?? [];
  const warnings: string[] = [];

  // Map parent -> children
  const idSet = new Set(tasks.map((t) => t.id));
  const childrenMap = new Map<string, MsProjectTask[]>();
  for (const t of tasks) {
    const pid = t.parentId && idSet.has(t.parentId) ? t.parentId : "__ROOT__";
    const list = childrenMap.get(pid) ?? [];
    list.push(t);
    childrenMap.set(pid, list);
  }

  // Compute outline level and WBS in visual order
  const outlineLevelMap = new Map<string, number>();
  const wbsMap = new Map<string, string>();
  const isSummaryMap = new Map<string, boolean>();
  const rowIndexById = new Map<string, number>();

  const assignWbs = (parentId: string, prefix: string, level: number) => {
    const kids = childrenMap.get(parentId) ?? [];
    kids.forEach((child, idx) => {
      const code = prefix ? `${prefix}.${idx + 1}` : String(idx + 1);
      wbsMap.set(child.id, code);
      outlineLevelMap.set(child.id, level);
      const hasKids = (childrenMap.get(child.id)?.length ?? 0) > 0;
      isSummaryMap.set(child.id, hasKids);
      if (hasKids) {
        assignWbs(child.id, code, level + 1);
      }
    });
  };
  assignWbs("__ROOT__", "", 1);

  tasks.forEach((t, idx) => {
    rowIndexById.set(t.id, idx + 1);
    if (!outlineLevelMap.has(t.id)) {
      outlineLevelMap.set(t.id, 1);
      wbsMap.set(t.id, String(idx + 1));
      isSummaryMap.set(t.id, false);
    }
  });

  // Helper to get all leaf descendants of a task (or itself if leaf)
  const getLeafIds = (taskId: string): string[] => {
    const kids = childrenMap.get(taskId);
    if (!kids || kids.length === 0) return [taskId];
    return kids.flatMap((k) => getLeafIds(k.id));
  };

  // Expand links on leaf tasks (also expand links pointing to/from summary tasks safely)
  const leafTasks = tasks.filter((t) => !isSummaryMap.get(t.id));
  const leafById = new Map(leafTasks.map((t) => [t.id, t]));
  const leafPreds = new Map<string, MsProjectPredecessor[]>();
  for (const lt of leafTasks) {
    leafPreds.set(lt.id, []);
  }

  // Inherit predecessors from summary ancestors + direct predecessors
  for (const t of tasks) {
    if (!t.predecessors?.length) continue;
    const targetLeaves = getLeafIds(t.id);
    for (const pred of t.predecessors) {
      if (!idSet.has(pred.taskId)) continue;
      const predLeaves = getLeafIds(pred.taskId);
      for (const tl of targetLeaves) {
        const arr = leafPreds.get(tl);
        if (!arr) continue;
        for (const pl of predLeaves) {
          if (pl === tl) continue;
          arr.push({ taskId: pl, type: pred.type, lagDays: pred.lagDays || 0 });
        }
      }
    }
  }

  // 3-color DFS cycle detection + topological ordering
  const color = new Map<string, 0 | 1 | 2>(); // 0=unvisited, 1=visiting, 2=visited
  const cycleSet = new Set<string>();
  const brokenEdges = new Set<string>(); // "predId->taskId"
  const topoOrder: string[] = [];

  const dfs = (u: string) => {
    color.set(u, 1);
    const preds = leafPreds.get(u) ?? [];
    for (const p of preds) {
      const v = p.taskId;
      const c = color.get(v) ?? 0;
      if (c === 1) {
        cycleSet.add(u);
        cycleSet.add(v);
        brokenEdges.add(`${v}->${u}`);
      } else if (c === 0) {
        dfs(v);
      }
    }
    color.set(u, 2);
    topoOrder.push(u);
  };

  for (const lt of leafTasks) {
    if ((color.get(lt.id) ?? 0) === 0) {
      dfs(lt.id);
    }
  }

  const hasCycle = cycleSet.size > 0;
  if (hasCycle) {
    const names = Array.from(cycleSet)
      .map((id) => leafById.get(id)?.name ?? id)
      .slice(0, 5);
    warnings.push(
      `Dependência circular detectada envolvendo: ${names.join(", ")}. O vínculo cíclico foi ignorado temporariamente no cálculo.`
    );
  }

  // Build clean adjacency lists (without cycle-causing edges)
  const cleanPreds = new Map<string, MsProjectPredecessor[]>();
  const cleanSuccs = new Map<string, Array<{ taskId: string; type: MsProjectLinkType; lagDays: number }>>();
  for (const lt of leafTasks) {
    cleanPreds.set(lt.id, []);
    cleanSuccs.set(lt.id, []);
  }
  for (const lt of leafTasks) {
    const preds = leafPreds.get(lt.id) ?? [];
    for (const p of preds) {
      if (brokenEdges.has(`${p.taskId}->${lt.id}`)) continue;
      cleanPreds.get(lt.id)!.push(p);
      cleanSuccs.get(p.taskId)!.push({ taskId: lt.id, type: p.type, lagDays: p.lagDays });
    }
  }

  // Helper for leaf effective duration
  const getLeafDuration = (t: MsProjectTask): number => {
    if (t.isMilestone) return 0;
    return Math.max(0, Math.round(t.durationDays));
  };

  // Forward Pass
  const ES = new Map<string, number>();
  const EF = new Map<string, number>();

  for (const id of topoOrder) {
    const t = leafById.get(id)!;
    const dur = getLeafDuration(t);
    let es = 0;

    if (t.manualStartDate) {
      es = Math.max(es, dateToWorkingOffset(projectStart, t.manualStartDate, opts));
    }

    for (const p of cleanPreds.get(id) ?? []) {
      const pTask = leafById.get(p.taskId);
      if (!pTask) continue;
      const pDur = getLeafDuration(pTask);
      const pES = ES.get(p.taskId) ?? 0;
      const pEF = EF.get(p.taskId) ?? 0;
      const lag = p.lagDays || 0;

      let candidateES = 0;
      switch (p.type) {
        case "FS":
          // If predecessor is a milestone (0d), successor can start on same day + lag
          candidateES = pDur === 0 ? pES + lag : pEF + 1 + lag;
          break;
        case "SS":
          candidateES = pES + lag;
          break;
        case "FF": {
          const reqEF = pEF + lag;
          candidateES = dur === 0 ? reqEF : reqEF - (dur - 1);
          break;
        }
        case "SF": {
          const reqEF = pES + lag;
          candidateES = dur === 0 ? reqEF : reqEF - (dur - 1);
          break;
        }
      }
      if (candidateES > es) es = candidateES;
    }

    const ef = dur === 0 ? es : es + dur - 1;
    ES.set(id, es);
    EF.set(id, ef);
  }

  // Project finish offset
  let projectFinishOffset = 0;
  for (const ef of EF.values()) {
    if (ef > projectFinishOffset) projectFinishOffset = ef;
  }

  // Backward Pass
  const LS = new Map<string, number>();
  const LF = new Map<string, number>();

  for (let i = topoOrder.length - 1; i >= 0; i--) {
    const id = topoOrder[i];
    const t = leafById.get(id)!;
    const dur = getLeafDuration(t);
    const succs = cleanSuccs.get(id) ?? [];

    let lf = projectFinishOffset;
    if (succs.length > 0) {
      lf = Number.POSITIVE_INFINITY;
      for (const s of succs) {
        const sLS = LS.get(s.taskId) ?? projectFinishOffset;
        const sLF = LF.get(s.taskId) ?? projectFinishOffset;
        const lag = s.lagDays || 0;

        let candidateLF = projectFinishOffset;
        switch (s.type) {
          case "FS":
            candidateLF = dur === 0 ? sLS - lag : sLS - 1 - lag;
            break;
          case "SS": {
            const maxLS = sLS - lag;
            candidateLF = dur === 0 ? maxLS : maxLS + (dur - 1);
            break;
          }
          case "FF":
            candidateLF = sLF - lag;
            break;
          case "SF": {
            const maxLS = sLF - lag;
            candidateLF = dur === 0 ? maxLS : maxLS + (dur - 1);
            break;
          }
        }
        if (candidateLF < lf) lf = candidateLF;
      }
      if (!Number.isFinite(lf)) lf = projectFinishOffset;
    }

    const ls = dur === 0 ? lf : lf - (dur - 1);
    LS.set(id, ls);
    LF.set(id, lf);
  }

  // Compute leaf results
  const computedMap = new Map<string, ComputedMsProjectTask>();

  for (const lt of leafTasks) {
    const dur = getLeafDuration(lt);
    const es = ES.get(lt.id) ?? 0;
    const ef = EF.get(lt.id) ?? es;
    const ls = LS.get(lt.id) ?? es;
    const lf = LF.get(lt.id) ?? ef;
    const totalFloat = Math.max(0, ls - es);

    // Free float: slack without delaying any immediate successor's ES
    const succs = cleanSuccs.get(lt.id) ?? [];
    let freeFloat = totalFloat;
    if (succs.length > 0) {
      let minSlack = Number.POSITIVE_INFINITY;
      for (const s of succs) {
        const sES = ES.get(s.taskId) ?? es;
        const sEF = EF.get(s.taskId) ?? ef;
        const lag = s.lagDays || 0;
        let slack = totalFloat;
        switch (s.type) {
          case "FS":
            slack = dur === 0 ? sES - es - lag : sES - ef - 1 - lag;
            break;
          case "SS":
            slack = sES - es - lag;
            break;
          case "FF":
            slack = sEF - ef - lag;
            break;
          case "SF":
            slack = sEF - es - lag;
            break;
        }
        if (slack < minSlack) minSlack = slack;
      }
      freeFloat = Number.isFinite(minSlack) ? Math.max(0, minSlack) : totalFloat;
    }

    const startDate = workingOffsetToDate(projectStart, es, opts);
    const finishDate = workingOffsetToDate(projectStart, ef, opts);
    const isCritical = leafTasks.length > 0 && ls - es <= 0;
    const cost = round2(Math.max(0, Number(lt.cost) || 0));
    const pct = Math.min(100, Math.max(0, Number(lt.percentComplete) || 0));

    const dist = distributeTaskCost(
      cost,
      startDate,
      finishDate,
      lt.distributionCurve || "linear",
      opts
    );

    const baseTask = schedule.baseline?.tasks?.[lt.id];

    computedMap.set(lt.id, {
      task: lt,
      rowIndex: rowIndexById.get(lt.id) ?? 1,
      wbs: wbsMap.get(lt.id) ?? "1",
      outlineLevel: outlineLevelMap.get(lt.id) ?? 1,
      isSummary: false,
      isMilestone: dur === 0 || Boolean(lt.isMilestone),
      durationDays: dur,
      earlyStartOffset: es,
      earlyFinishOffset: ef,
      lateStartOffset: ls,
      lateFinishOffset: lf,
      startDate,
      finishDate,
      totalFloat,
      freeFloat,
      isCritical,
      cost,
      percentComplete: pct,
      baselineStartDate: baseTask?.startDate ?? null,
      baselineFinishDate: baseTask?.finishDate ?? null,
      baselineDurationDays: baseTask?.durationDays ?? null,
      monthlyCosts: dist.monthly,
      weeklyCosts: dist.weekly,
    });
  }

  // Rollup summary tasks bottom-up (deepest outlineLevel first)
  const summaryTasks = tasks
    .filter((t) => isSummaryMap.get(t.id))
    .sort((a, b) => (outlineLevelMap.get(b.id) ?? 1) - (outlineLevelMap.get(a.id) ?? 1));

  for (const st of summaryTasks) {
    const kids = (childrenMap.get(st.id) ?? [])
      .map((k) => computedMap.get(k.id))
      .filter((x): x is ComputedMsProjectTask => Boolean(x));

    if (kids.length === 0) continue;

    let minES = kids[0].earlyStartOffset;
    let maxEF = kids[0].earlyFinishOffset;
    let minLS = kids[0].lateStartOffset;
    let maxLF = kids[0].lateFinishOffset;
    let minStart = kids[0].startDate;
    let maxFinish = kids[0].finishDate;
    let totalCost = 0;
    let weightedProgressByCost = 0;
    let totalDur = 0;
    let weightedProgressByDur = 0;
    let anyCritical = false;

    const monthlySum: Record<string, number> = {};
    const weeklySum: Record<string, number> = {};

    for (const k of kids) {
      if (k.earlyStartOffset < minES) minES = k.earlyStartOffset;
      if (k.earlyFinishOffset > maxEF) maxEF = k.earlyFinishOffset;
      if (k.lateStartOffset < minLS) minLS = k.lateStartOffset;
      if (k.lateFinishOffset > maxLF) maxLF = k.lateFinishOffset;
      if (k.startDate < minStart) minStart = k.startDate;
      if (k.finishDate > maxFinish) maxFinish = k.finishDate;
      totalCost = round2(totalCost + k.cost);
      weightedProgressByCost += k.cost * k.percentComplete;
      totalDur += k.durationDays;
      weightedProgressByDur += k.durationDays * k.percentComplete;
      if (k.isCritical) anyCritical = true;

      for (const [mk, val] of Object.entries(k.monthlyCosts)) {
        monthlySum[mk] = round2((monthlySum[mk] ?? 0) + val);
      }
      for (const [wk, val] of Object.entries(k.weeklyCosts)) {
        weeklySum[wk] = round2((weeklySum[wk] ?? 0) + val);
      }
    }

    const durationDays = workingDaysBetween(minStart, maxFinish, opts);
    const percentComplete =
      totalCost > 0
        ? round2(weightedProgressByCost / totalCost)
        : totalDur > 0
          ? round2(weightedProgressByDur / totalDur)
          : 0;

    const baseTask = schedule.baseline?.tasks?.[st.id];

    computedMap.set(st.id, {
      task: st,
      rowIndex: rowIndexById.get(st.id) ?? 1,
      wbs: wbsMap.get(st.id) ?? "1",
      outlineLevel: outlineLevelMap.get(st.id) ?? 1,
      isSummary: true,
      isMilestone: false,
      durationDays,
      earlyStartOffset: minES,
      earlyFinishOffset: maxEF,
      lateStartOffset: minLS,
      lateFinishOffset: maxLF,
      startDate: minStart,
      finishDate: maxFinish,
      totalFloat: Math.max(0, minLS - minES),
      freeFloat: 0,
      isCritical: anyCritical,
      cost: totalCost,
      percentComplete,
      baselineStartDate: baseTask?.startDate ?? null,
      baselineFinishDate: baseTask?.finishDate ?? null,
      baselineDurationDays: baseTask?.durationDays ?? null,
      monthlyCosts: monthlySum,
      weeklyCosts: weeklySum,
    });
  }

  // Final ordered task array
  const computedTasks = tasks
    .map((t) => computedMap.get(t.id))
    .filter((x): x is ComputedMsProjectTask => Boolean(x));

  // Project date bounds
  let overallStart = projectStart;
  let overallFinish = projectStart;
  if (computedTasks.length > 0) {
    overallStart = computedTasks.reduce((min, t) => (t.startDate < min ? t.startDate : min), computedTasks[0].startDate);
    overallFinish = computedTasks.reduce((max, t) => (t.finishDate > max ? t.finishDate : max), computedTasks[0].finishDate);
  }

  // Aggregate monthly & weekly cashflow from leaf tasks
  const leafComputed = computedTasks.filter((t) => !t.isSummary);
  const totalCost = round2(leafComputed.reduce((sum, t) => sum + t.cost, 0));

  const monthKeys = listMonthKeysBetween(overallStart, overallFinish);
  // Also include any baseline months if baseline extends beyond current schedule
  if (schedule.baseline?.monthlyTotals) {
    for (const mk of Object.keys(schedule.baseline.monthlyTotals)) {
      if (!monthKeys.includes(mk)) monthKeys.push(mk);
    }
    monthKeys.sort();
  }

  const baselineTotalCost = schedule.baseline?.monthlyTotals
    ? round2(Object.values(schedule.baseline.monthlyTotals).reduce((a, b) => a + b, 0))
    : 0;

  let cumPlanned = 0;
  let cumBaseline = 0;
  let cumActual = 0;

  const months: MonthlyCashflowRow[] = monthKeys.map((mk, idx) => {
    let plannedVal = 0;
    let actualVal = 0;
    for (const lt of leafComputed) {
      const mCost = lt.monthlyCosts[mk] ?? 0;
      if (mCost > 0) {
        plannedVal = round2(plannedVal + mCost);
        actualVal = round2(actualVal + mCost * (lt.percentComplete / 100));
      }
    }
    const baseVal = round2(schedule.baseline?.monthlyTotals?.[mk] ?? 0);

    cumPlanned = round2(cumPlanned + plannedVal);
    cumBaseline = round2(cumBaseline + baseVal);
    cumActual = round2(cumActual + actualVal);

    const label = formatMonthKeyLabel(mk);

    return {
      monthKey: mk,
      monthNumber: idx + 1,
      label,
      plannedValue: plannedVal,
      plannedPercent: totalCost > 0 ? round2((plannedVal / totalCost) * 100) : 0,
      cumulativePlannedValue: cumPlanned,
      cumulativePlannedPercent: totalCost > 0 ? round2((cumPlanned / totalCost) * 100) : 0,
      baselineValue: baseVal,
      baselinePercent: baselineTotalCost > 0 ? round2((baseVal / baselineTotalCost) * 100) : 0,
      cumulativeBaselineValue: cumBaseline,
      cumulativeBaselinePercent: baselineTotalCost > 0 ? round2((cumBaseline / baselineTotalCost) * 100) : 0,
      actualValue: actualVal,
      actualPercent: totalCost > 0 ? round2((actualVal / totalCost) * 100) : 0,
      cumulativeActualValue: cumActual,
      cumulativeActualPercent: totalCost > 0 ? round2((cumActual / totalCost) * 100) : 0,
    };
  });

  // Weekly cashflow aggregation
  const weekTotals = new Map<string, number>();
  for (const lt of leafComputed) {
    for (const [wk, val] of Object.entries(lt.weeklyCosts)) {
      weekTotals.set(wk, round2((weekTotals.get(wk) ?? 0) + val));
    }
  }
  const sortedWeekKeys = Array.from(weekTotals.keys()).sort();
  let cumWeek = 0;
  const weeks: WeeklyCashflowRow[] = sortedWeekKeys.map((wk) => {
    const val = weekTotals.get(wk) ?? 0;
    cumWeek = round2(cumWeek + val);
    return {
      weekKey: wk,
      weekStartDate: wk,
      label: wk.replace("-W", " S"),
      plannedValue: val,
      cumulativePlannedValue: cumWeek,
    };
  });

  // KPIs
  const totalWorkingDays =
    computedTasks.length > 0 ? workingDaysBetween(overallStart, overallFinish, opts) : 0;
  const totalCalendarDays =
    computedTasks.length > 0 ? calendarDaysBetween(overallStart, overallFinish) + 1 : 0;

  let weightedPct = 0;
  let totalDur = 0;
  let weightedPctDur = 0;
  for (const lt of leafComputed) {
    weightedPct += lt.cost * lt.percentComplete;
    totalDur += lt.durationDays;
    weightedPctDur += lt.durationDays * lt.percentComplete;
  }
  const globalPercentComplete =
    totalCost > 0
      ? round2(weightedPct / totalCost)
      : totalDur > 0
        ? round2(weightedPctDur / totalDur)
        : 0;

  const kpis: MsProjectKPIs = {
    projectStartDate: overallStart,
    projectFinishDate: overallFinish,
    totalWorkingDays,
    totalCalendarDays,
    totalMonths: months.length,
    totalCost,
    globalPercentComplete,
    criticalTaskCount: leafComputed.filter((t) => t.isCritical).length,
    leafTaskCount: leafComputed.length,
    milestoneCount: leafComputed.filter((t) => t.isMilestone).length,
    peakMonth: (() => { const best = months.reduce<MonthlyCashflowRow | null>((acc, m) => (!acc || m.plannedValue > acc.plannedValue ? m : acc), null); return best && best.plannedValue > 0 ? { monthKey: best.monthKey, label: best.label, value: best.plannedValue } : null; })(),
  };

  return {
    tasks: computedTasks,
    taskById: computedMap,
    rowIndexById,
    months,
    weeks,
    kpis,
    hasCycle,
    cycleTaskIds: Array.from(cycleSet),
    warnings,
  };
}

// ============================================================================
// 5. AUTO-GENERATION & COST SYNC FROM BUDGET
// ============================================================================

function makeTaskId(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

/**
 * Generates a realistic, ready-to-edit MS Project schedule from the active Budget.
 * Imports every stage as a Summary task and its line items as Child tasks with BDI costs.
 */
export function generateScheduleFromBudget(
  budget: Budget,
  options?: {
    projectStartDate?: string;
    workweek?: MsProjectWorkweek;
    useBrazilianHolidays?: boolean;
  }
): MsProjectSchedule {
  const summary = calculateBudget(budget);
  const totalBudgetVal = summary.totalWithBdi.toNumber();
  const targetMonths = Math.max(2, Math.min(24, budget.scheduleMonths || 6));
  const targetTotalDays = targetMonths * 22;

  const tasks: MsProjectTask[] = [];
  let uid = 1;
  let prevStageAnchorTaskId: string | null = null;

  const stageParentTaskId = (parentStageId: string | null) =>
    parentStageId ? `msp-stg-${parentStageId}` : null;

  summary.flatStages.forEach((stageSummary, stageIdx) => {
    const stageId = stageSummary.stage.id;
    const stageCost = round2(stageSummary.subtotalWithBdi.toNumber());
    const stageTaskId = `msp-stg-${stageId}`;
    const items = stageSummary.items;
    const hasChildren = stageSummary.children.length > 0;

    // U-034: ignorar etapas completamente vazias (sem itens e sem subetapas)
    if (items.length === 0 && !hasChildren) {
      return;
    }

    // U-035: etapa-pai que agrupa subetapas deve ser tarefa resumo (isSummary: true),
    // nunca tarefa executável com custo duplicado!
    if (items.length === 0 && hasChildren) {
      tasks.push({
        id: stageTaskId,
        uid: uid++,
        wbs: stageSummary.codePath || String(stageIdx + 1),
        name: stageSummary.stage.name,
        parentId: stageParentTaskId(stageSummary.stage.parentId),
        isSummary: true,
        isMilestone: false,
        durationDays: 0,
        predecessors: [],
        percentComplete: 0,
        cost: 0,
        distributionCurve: "linear",
        resource: "",
        notes: "",
        budgetStageId: stageId,
        budgetItemId: null,
        collapsed: false,
      });
      return;
    }

    // Create Summary Task for the stage
    tasks.push({
      id: stageTaskId,
      uid: uid++,
      wbs: stageSummary.codePath || String(stageIdx + 1),
      name: stageSummary.stage.name,
      parentId: stageParentTaskId(stageSummary.stage.parentId),
      isSummary: true,
      isMilestone: false,
      durationDays: 0,
      predecessors: [],
      percentComplete: 0,
      cost: stageCost,
      distributionCurve: "linear",
      resource: "",
      notes: "",
      budgetStageId: stageId,
      budgetItemId: null,
      collapsed: false,
    });

    let prevItemTaskId: string | null = null;
    items.forEach((line, itemIdx) => {
      const itemCost = round2(line.totalWithBdi.toNumber());
      const itemShare =
        totalBudgetVal > 0
          ? itemCost / totalBudgetVal
          : 1 / Math.max(1, summary.flatItems.length);
      const estDays = Math.max(3, Math.min(25, Math.round(itemShare * targetTotalDays * 1.6)));
      const itemTaskId = `msp-itm-${line.item.id}`;

      const preds: MsProjectPredecessor[] = [];
      if (itemIdx === 0 && prevStageAnchorTaskId) {
        // Slight realistic overlap between stages (FS - 2d when stage > 1)
        preds.push({
          taskId: prevStageAnchorTaskId,
          type: "FS",
          lagDays: stageIdx >= 2 ? -2 : 0,
        });
      } else if (prevItemTaskId) {
        // Items within the same stage flow sequentially (or slight overlap for large stages)
        preds.push({
          taskId: prevItemTaskId,
          type: items.length > 4 && itemIdx % 2 === 0 ? "SS" : "FS",
          lagDays: items.length > 4 && itemIdx % 2 === 0 ? 2 : 0,
        });
      }

      tasks.push({
        id: itemTaskId,
        uid: uid++,
        wbs: `${stageIdx + 1}.${itemIdx + 1}`,
        name: line.item.description,
        parentId: stageTaskId,
        isSummary: false,
        isMilestone: false,
        durationDays: estDays,
        predecessors: preds,
        percentComplete: 0,
        cost: itemCost,
        distributionCurve: estDays >= 10 ? "s-curve" : "linear",
        resource: "",
        notes: line.item.code ? `Código: ${line.item.code} (${line.item.unit})` : "",
        budgetStageId: stageId,
        budgetItemId: line.item.id,
      });

      prevItemTaskId = itemTaskId;
    });

    if (prevItemTaskId) {
      prevStageAnchorTaskId = prevItemTaskId;
    }
  });

  // Add final delivery milestone
  if (tasks.length > 0) {
    tasks.push({
      id: makeTaskId("msp-mile"),
      uid: uid++,
      wbs: String(summary.flatStages.length + 1),
      name: "Entrega da Obra / Recebimento Definitivo",
      parentId: null,
      isSummary: false,
      isMilestone: true,
      durationDays: 0,
      predecessors: prevStageAnchorTaskId
        ? [{ taskId: prevStageAnchorTaskId, type: "FS", lagDays: 0 }]
        : [],
      percentComplete: 0,
      cost: 0,
      distributionCurve: "linear",
      resource: "Engenharia / Fiscalização",
      notes: "Marco contratual de conclusão e entrega técnica.",
    });
  }

  return {
    projectStartDate: options?.projectStartDate || todayIsoDate(),
    workweek: options?.workweek || "MON_FRI",
    useBrazilianHolidays: options?.useBrazilianHolidays ?? true,
    tasks,
    baseline: null,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Syncs costs from the active Budget into an existing MS Project schedule
 * without losing edited dates, durations, predecessors, progress, resources, or notes.
 */
export function syncScheduleCostsFromBudget(
  schedule: MsProjectSchedule,
  budget: Budget
): { schedule: MsProjectSchedule; updatedCount: number; addedCount: number } {
  const summary = calculateBudget(budget);
  const itemCostMap = new Map<string, { cost: number; name: string; stageId: string; code: string; unit: string }>();
  const stageCostMap = new Map<string, { cost: number; name: string }>();

  for (const st of summary.flatStages) {
    stageCostMap.set(st.stage.id, {
      cost: round2(st.subtotalWithBdi.toNumber()),
      name: st.stage.name,
    });
    for (const it of st.items) {
      itemCostMap.set(it.item.id, {
        cost: round2(it.totalWithBdi.toNumber()),
        name: it.item.description,
        stageId: st.stage.id,
        code: it.item.code,
        unit: it.item.unit,
      });
    }
  }

  let updatedCount = 0;
  let addedCount = 0;
  let maxUid = schedule.tasks.reduce((m, t) => Math.max(m, t.uid || 0), 0);

  const existingStageTaskByStageId = new Map<string, string>();
  const existingItemIds = new Set<string>();

  const nextTasks = schedule.tasks.map((t) => {
    if (t.budgetItemId && itemCostMap.has(t.budgetItemId)) {
      existingItemIds.add(t.budgetItemId);
      const info = itemCostMap.get(t.budgetItemId)!;
      if (round2(t.cost) !== info.cost) {
        updatedCount++;
        return { ...t, cost: info.cost };
      }
      return t;
    }
    if (t.budgetStageId && !t.budgetItemId && stageCostMap.has(t.budgetStageId)) {
      existingStageTaskByStageId.set(t.budgetStageId, t.id);
      const info = stageCostMap.get(t.budgetStageId)!;
      if (round2(t.cost) !== info.cost) {
        updatedCount++;
        return { ...t, cost: info.cost };
      }
    }
    return t;
  });

  // Append newly added items from budget if any
  for (const [itemId, info] of itemCostMap.entries()) {
    if (existingItemIds.has(itemId)) continue;
    let parentTaskId = existingStageTaskByStageId.get(info.stageId) ?? null;
    if (!parentTaskId) {
      const stInfo = stageCostMap.get(info.stageId);
      if (stInfo) {
        parentTaskId = `msp-stg-${info.stageId}`;
        nextTasks.push({
          id: parentTaskId,
          uid: ++maxUid,
          wbs: "",
          name: stInfo.name,
          parentId: null,
          isSummary: true,
          isMilestone: false,
          durationDays: 0,
          predecessors: [],
          percentComplete: 0,
          cost: stInfo.cost,
          distributionCurve: "linear",
          budgetStageId: info.stageId,
          budgetItemId: null,
        });
        existingStageTaskByStageId.set(info.stageId, parentTaskId);
      }
    }

    nextTasks.push({
      id: `msp-itm-${itemId}`,
      uid: ++maxUid,
      wbs: "",
      name: info.name,
      parentId: parentTaskId,
      isSummary: false,
      isMilestone: false,
      durationDays: 5,
      predecessors: [],
      percentComplete: 0,
      cost: info.cost,
      distributionCurve: "linear",
      notes: info.code ? `Código: ${info.code} (${info.unit})` : "",
      budgetStageId: info.stageId,
      budgetItemId: itemId,
    });
    addedCount++;
  }

  return {
    schedule: {
      ...schedule,
      tasks: nextTasks,
      updatedAt: new Date().toISOString(),
    },
    updatedCount,
    addedCount,
  };
}

// ============================================================================
// 6. BASELINE SNAPSHOT
// ============================================================================

export function createBaselineSnapshot(
  computed: ComputedMsProjectSchedule,
  label = "Linha de Base 1"
): MsProjectBaseline {
  const tasks: MsProjectBaseline["tasks"] = {};
  for (const ct of computed.tasks) {
    tasks[ct.task.id] = {
      taskId: ct.task.id,
      startDate: ct.startDate,
      finishDate: ct.finishDate,
      durationDays: ct.durationDays,
      cost: ct.cost,
    };
  }
  const monthlyTotals: Record<string, number> = {};
  for (const m of computed.months) {
    monthlyTotals[m.monthKey] = m.plannedValue;
  }
  return {
    savedAt: new Date().toISOString(),
    label,
    tasks,
    monthlyTotals,
  };
}

// ============================================================================
// 7. MS PROJECT XML (MSPDI) EXPORTER
// ============================================================================

function escapeXml(str: string): string {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

/** MSPDI PredecessorLink Type codes: 0=FF, 1=FS, 2=SF, 3=SS */
const MSPDI_LINK_TYPE: Record<MsProjectLinkType, number> = {
  FF: 0,
  FS: 1,
  SF: 2,
  SS: 3,
};

/**
 * Generates a valid Microsoft Project XML (MSPDI) file compatible with
 * Microsoft Project and ProjectLibre.
 */
export function exportToMsProjectXml(
  schedule: MsProjectSchedule,
  computed: ComputedMsProjectSchedule,
  projectName: string
): string {
  const uidById = new Map<string, number>();
  computed.tasks.forEach((ct, idx) => {
    uidById.set(ct.task.id, ct.task.uid || idx + 1);
  });

  const hoursPerDay = 8;
  const satWorking = schedule.workweek === "MON_SAT" ? 1 : 0;

  const taskNodes = computed.tasks.map((ct, idx) => {
    const uid = uidById.get(ct.task.id) ?? idx + 1;
    const id = idx + 1;
    const durationHours = ct.isMilestone ? 0 : ct.durationDays * hoursPerDay;
    const predLinks = (ct.task.predecessors ?? [])
      .map((p) => {
        const predUid = uidById.get(p.taskId);
        if (!predUid) return "";
        // MSPDI LinkLag is in tenths of a minute (8h/day = 480 min = 4800 tenths of a min)
        const lagTenthsMin = (p.lagDays || 0) * hoursPerDay * 60 * 10;
        return [
          "      <PredecessorLink>",
          `        <PredecessorUID>${predUid}</PredecessorUID>`,
          `        <Type>${MSPDI_LINK_TYPE[p.type] ?? 1}</Type>`,
          `        <LinkLag>${lagTenthsMin}</LinkLag>`,
          "        <LagFormat>7</LagFormat>",
          "      </PredecessorLink>",
        ].join("\n");
      })
      .filter(Boolean)
      .join("\n");

    const lines = [
      "    <Task>",
      `      <UID>${uid}</UID>`,
      `      <ID>${id}</ID>`,
      `      <Name>${escapeXml(ct.task.name)}</Name>`,
      `      <WBS>${escapeXml(ct.wbs)}</WBS>`,
      `      <OutlineNumber>${escapeXml(ct.wbs)}</OutlineNumber>`,
      `      <OutlineLevel>${ct.outlineLevel}</OutlineLevel>`,
      `      <Summary>${ct.isSummary ? 1 : 0}</Summary>`,
      `      <Milestone>${ct.isMilestone ? 1 : 0}</Milestone>`,
      `      <Critical>${ct.isCritical ? 1 : 0}</Critical>`,
      `      <Start>${ct.startDate}T08:00:00</Start>`,
      `      <Finish>${ct.finishDate}T17:00:00</Finish>`,
      `      <Duration>PT${durationHours}H0M0S</Duration>`,
      "      <DurationFormat>7</DurationFormat>",
      `      <PercentComplete>${Math.round(ct.percentComplete)}</PercentComplete>`,
      `      <Cost>${ct.cost.toFixed(2)}</Cost>`,
    ];

    if (ct.task.notes) {
      lines.push(`      <Notes>${escapeXml(ct.task.notes)}</Notes>`);
    }
    if (predLinks) {
      lines.push(predLinks);
    }
    lines.push("    </Task>");
    return lines.join("\n");
  });

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Project xmlns="http://schemas.microsoft.com/project">',
    `  <Name>${escapeXml(projectName)}</Name>`,
    `  <Title>${escapeXml(projectName)}</Title>`,
    "  <Author>OrçaObras Pro</Author>",
    `  <CreationDate>${new Date().toISOString().slice(0, 19)}</CreationDate>`,
    `  <StartDate>${computed.kpis.projectStartDate}T08:00:00</StartDate>`,
    `  <FinishDate>${computed.kpis.projectFinishDate}T17:00:00</FinishDate>`,
    "  <CalendarUID>1</CalendarUID>",
    "  <MinutesPerDay>480</MinutesPerDay>",
    "  <MinutesPerWeek>2400</MinutesPerWeek>",
    "  <DaysPerMonth>22</DaysPerMonth>",
    "  <CurrencySymbol>R$</CurrencySymbol>",
    "  <CurrencyCode>BRL</CurrencyCode>",
    "  <Calendars>",
    "    <Calendar>",
    "      <UID>1</UID>",
    "      <Name>Padrão Obra (Brasil)</Name>",
    "      <IsBaseCalendar>1</IsBaseCalendar>",
    "      <WeekDays>",
    "        <WeekDay><DayType>1</DayType><DayWorking>0</DayWorking></WeekDay>",
    "        <WeekDay><DayType>2</DayType><DayWorking>1</DayWorking></WeekDay>",
    "        <WeekDay><DayType>3</DayType><DayWorking>1</DayWorking></WeekDay>",
    "        <WeekDay><DayType>4</DayType><DayWorking>1</DayWorking></WeekDay>",
    "        <WeekDay><DayType>5</DayType><DayWorking>1</DayWorking></WeekDay>",
    "        <WeekDay><DayType>6</DayType><DayWorking>1</DayWorking></WeekDay>",
    `        <WeekDay><DayType>7</DayType><DayWorking>${satWorking}</DayWorking></WeekDay>`,
    "      </WeekDays>",
    "    </Calendar>",
    "  </Calendars>",
    "  <Tasks>",
    ...taskNodes,
    "  </Tasks>",
    "</Project>",
  ].join("\n");
}
