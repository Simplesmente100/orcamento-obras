import type { Budget, ScheduleAllocation } from "../types";
import { calculateBudget, type ComputedStage } from "./budgetCalc";
import { d, Decimal } from "./decimal";
import { computeMsProjectSchedule, generateScheduleFromBudget } from "./msproject";

export interface ScheduleStageRow {
  stageId: string;
  codePath: string;
  name: string;
  totalValue: Decimal;
  monthlyPercents: Decimal[];
  monthlyValues: Decimal[];
  sumPercent: Decimal;
  isValid100: boolean;
}

export interface ScheduleMonthTotal {
  month: number;
  label: string;
  value: Decimal;
  percent: Decimal;
  cumulativeValue: Decimal;
  cumulativePercent: Decimal;
}

export interface ScheduleSummary {
  months: number;
  totalBudget: Decimal;
  stageRows: ScheduleStageRow[];
  monthlyTotals: ScheduleMonthTotal[];
}

export interface EffectiveSchedule {
  months: number;
  startYear: number;
  startMonth: number; // 1..12
  source: "msproject" | "schedule";
  /** Valor mensal planejado (R$) por etapa (usando apenas itens diretos da etapa, sem contagem dupla B15). */
  directMonthlyValuesByStage: Map<string, Decimal[]>;
  /** Percentual mensal efetivo (0..100) por etapa. */
  percentsByStage: Map<string, Decimal[]>;
  /** Total mensal planejado da obra (soma de todas as etapas, sem contagem dupla). */
  monthlyTotals: Decimal[];
}

type StageCalcLike = ComputedStage;

export function directStageTotalWithBdi(comp: StageCalcLike | undefined): Decimal {
  if (!comp) return new Decimal(0);
  return comp.items.reduce((sum, it) => sum.plus(it.totalWithBdi), new Decimal(0));
}

export function directStageTotalWithoutBdi(comp: StageCalcLike | undefined): Decimal {
  if (!comp) return new Decimal(0);
  return comp.items.reduce((sum, it) => sum.plus(it.totalWithoutBdi), new Decimal(0));
}

function parseYearMonth(iso: string | null | undefined): { y: number; m: number } | null {
  if (!iso || iso.length < 7) return null;
  const y = parseInt(iso.slice(0, 4), 10);
  const m = parseInt(iso.slice(5, 7), 10);
  if (!Number.isFinite(y) || !Number.isFinite(m) || m < 1 || m > 12) return null;
  return { y, m };
}

function parseIsoDayUtc(iso: string): number | null {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(iso || "");
  if (!m) return null;
  return Date.UTC(parseInt(m[1], 10), parseInt(m[2], 10) - 1, parseInt(m[3], 10));
}

function resolveBaseYearMonth(budget: Budget): { y: number; m: number } {
  if (budget.scheduleSource === "gantt" || budget.scheduleSource === "schedule") {
    const ganttStart = parseYearMonth(budget.gantt?.projectStartDate);
    if (ganttStart) return ganttStart;
  } else {
    const msStart = parseYearMonth(budget.msProjectSchedule?.projectStartDate);
    if (msStart) return msStart;
  }

  const candidates: string[] = [];
  for (const e of budget.expenses ?? []) {
    if (e.status === "PAGO") {
      const ym = (e.paidDate || e.dueDate || "").slice(0, 7);
      if (/^\d{4}-\d{2}$/.test(ym)) candidates.push(ym);
    }
  }
  for (const bm of budget.measurements ?? []) {
    const ym = (bm.date || "").slice(0, 7);
    if (/^\d{4}-\d{2}$/.test(ym)) candidates.push(ym);
  }
  const createdYm = (budget.createdAt || "").slice(0, 7);
  if (/^\d{4}-\d{2}$/.test(createdYm)) candidates.push(createdYm);

  candidates.sort();
  if (candidates.length > 0) {
    const parsed = parseYearMonth(candidates[0]);
    if (parsed) return parsed;
  }
  return { y: 2026, m: 11 };
}

/**
 * Fonte única de verdade para o cronograma físico-financeiro (B16):
 * - Quando `msProjectSchedule` possui tarefas, deriva a distribuição mensal diretamente dele.
 * - Caso contrário, usa `budget.schedule`, herdando percentuais de etapas-mãe para subetapas sem alocação própria
 *   e evitando contagem dupla entre etapa-mãe e subetapas (B15).
 */
export function resolveEffectiveSchedule(budget: Budget): EffectiveSchedule {
  const summary = calculateBudget(budget);
  const computedById = new Map(summary.flatStages.map((s) => [s.stage.id, s]));
  const stageById = new Map(budget.stages.map((s) => [s.id, s]));
  const itemToStage = new Map<string, string>();
  const itemTotalWithBdi = new Map<string, Decimal>();
  for (const comp of summary.flatStages) {
    for (const it of comp.items) {
      itemToStage.set(it.item.id, comp.stage.id);
      itemTotalWithBdi.set(it.item.id, it.totalWithBdi);
    }
  }

  const baseYm = resolveBaseYearMonth(budget);
  const baseMonths = Math.max(1, Math.min(36, budget.scheduleMonths || 6));

  const hasExplicitScheduleAllocations = Object.keys(budget.schedule ?? {}).length > 0;

  // 1. Fonte primária: msProjectSchedule salvo OU prévia automática do Cronograma quando não há schedule manual/Gantt salvo (B16)
  // Se o Gantt foi aplicado depois, scheduleSource="gantt" faz valer budget.schedule sem apagar o cronograma salvo.
  const ganttOverridesSavedSchedule =
    budget.scheduleSource === "gantt" || budget.scheduleSource === "schedule";
  const effectiveMsSchedule =
    !ganttOverridesSavedSchedule && budget.msProjectSchedule && budget.msProjectSchedule.tasks.length > 0
      ? budget.msProjectSchedule
      : !ganttOverridesSavedSchedule && !hasExplicitScheduleAllocations && budget.stages.some((s) => s.items.length > 0)
        ? generateScheduleFromBudget(budget, {
            projectStartDate:
              budget.gantt?.projectStartDate ||
              `${baseYm.y}-${String(baseYm.m).padStart(2, "0")}-01`,
            workweek: "MON_FRI",
            useBrazilianHolidays: true,
          })
        : null;

  if (effectiveMsSchedule && effectiveMsSchedule.tasks.length > 0) {
    const computedMs = computeMsProjectSchedule(effectiveMsSchedule);
    const leafTasks = computedMs.tasks.filter((t) => !t.isSummary);
    if (leafTasks.length > 0) {
      let startYm = parseYearMonth(effectiveMsSchedule.projectStartDate) ?? baseYm;
      let maxMonthIdx = baseMonths - 1;

      // Ajustar início se houver tarefa antes de projectStartDate e calcular total de meses
      for (const t of leafTasks) {
        const sYm = parseYearMonth(t.startDate);
        if (sYm && (sYm.y < startYm.y || (sYm.y === startYm.y && sYm.m < startYm.m))) {
          startYm = sYm;
        }
      }
      for (const t of leafTasks) {
        const eYm = parseYearMonth(t.finishDate);
        if (eYm) {
          const idx = (eYm.y - startYm.y) * 12 + (eYm.m - startYm.m);
          if (idx > maxMonthIdx) maxMonthIdx = idx;
        }
      }
      const months = Math.max(1, Math.min(36, maxMonthIdx + 1));
      const directMonthlyValuesByStage = new Map<string, Decimal[]>();
      const ensureStageArr = (stId: string): Decimal[] => {
        let arr = directMonthlyValuesByStage.get(stId);
        if (!arr) {
          arr = Array.from({ length: months }, () => new Decimal(0));
          directMonthlyValuesByStage.set(stId, arr);
        }
        return arr;
      };
      for (const st of budget.stages) {
        ensureStageArr(st.id);
      }

      for (const t of leafTasks) {
        const rawTask = t.task;
        const stId =
          (rawTask?.budgetItemId ? itemToStage.get(rawTask.budgetItemId) : undefined) ||
          (rawTask?.budgetStageId && stageById.has(rawTask.budgetStageId) ? rawTask.budgetStageId : undefined);
        if (!stId) continue;

        const arr = ensureStageArr(stId);
        const mEntries = Object.entries(t.monthlyCosts ?? {});
        if (mEntries.length > 0) {
          for (const [ym, valNum] of mEntries) {
            const parsed = parseYearMonth(ym);
            const val = new Decimal(valNum || 0).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
            if (val.lte(0)) continue;
            const idx = parsed
              ? Math.max(0, Math.min(months - 1, (parsed.y - startYm.y) * 12 + (parsed.m - startYm.m)))
              : 0;
            arr[idx] = arr[idx].plus(val);
          }
        } else if (t.cost > 0) {
          arr[0] = arr[0].plus(new Decimal(t.cost).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
        }
      }

      const percentsByStage = new Map<string, Decimal[]>();
      const monthlyTotals = Array.from({ length: months }, () => new Decimal(0));
      for (const st of budget.stages) {
        const vals = ensureStageArr(st.id);
        const stTotal = vals.reduce((a, b) => a.plus(b), new Decimal(0));
        const pcts = vals.map((v, m) => {
          monthlyTotals[m] = monthlyTotals[m].plus(v);
          return stTotal.gt(0)
            ? v.div(stTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            : new Decimal(0);
        });
        percentsByStage.set(st.id, pcts);
      }

      return {
        months,
        startYear: startYm.y,
        startMonth: startYm.m,
        source: "msproject",
        directMonthlyValuesByStage,
        percentsByStage,
        monthlyTotals,
      };
    }
  }

  // 2. Fallback: budget.schedule (com herança de etapa-mãe para subetapa e sem contagem dupla B15)
  const months = baseMonths;
  const rawSchedule = budget.schedule ?? {};
  const hundred = new Decimal(100);

  const hasNonZeroAlloc = (stageId: string): boolean => {
    const arr = rawSchedule[stageId];
    if (!Array.isArray(arr) || arr.length === 0) return false;
    return arr.some((v) => d(v ?? "0").gt(0));
  };

  const resolveRawAlloc = (stageId: string): string[] => {
    if (hasNonZeroAlloc(stageId)) return rawSchedule[stageId] ?? [];
    let cur = stageById.get(stageId);
    const visited = new Set<string>([stageId]);
    while (cur?.parentId && !visited.has(cur.parentId)) {
      visited.add(cur.parentId);
      if (hasNonZeroAlloc(cur.parentId)) return rawSchedule[cur.parentId] ?? [];
      cur = stageById.get(cur.parentId);
    }
    return rawSchedule[stageId] ?? [];
  };

  const directMonthlyValuesByStage = new Map<string, Decimal[]>();
  const percentsByStage = new Map<string, Decimal[]>();
  const monthlyTotals = Array.from({ length: months }, () => new Decimal(0));

  for (const st of budget.stages) {
    const comp = computedById.get(st.id);
    const directTotal = directStageTotalWithBdi(comp);
    const rawArr = resolveRawAlloc(st.id);
    const pcts: Decimal[] = [];
    const vals: Decimal[] = [];

    for (let m = 0; m < months; m++) {
      const pct = d(rawArr[m] ?? "0");
      pcts.push(pct);
      const val = directTotal.mul(pct).div(hundred).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      vals.push(val);
      monthlyTotals[m] = monthlyTotals[m].plus(val);
    }
    percentsByStage.set(st.id, pcts);
    directMonthlyValuesByStage.set(st.id, vals);
  }

  return {
    months,
    startYear: baseYm.y,
    startMonth: baseYm.m,
    source: "schedule",
    directMonthlyValuesByStage,
    percentsByStage,
    monthlyTotals,
  };
}

function collectSubtreeStageIds(node: StageCalcLike): string[] {
  const ids = [node.stage.id];
  for (const child of node.children) {
    ids.push(...collectSubtreeStageIds(child));
  }
  return ids;
}

export function calculateSchedule(budget: Budget): ScheduleSummary {
  const summary = calculateBudget(budget);
  const eff = resolveEffectiveSchedule(budget);
  const months = eff.months;
  const rootStages = summary.stagesTree;
  const hundred = new Decimal(100);

  const stageRows: ScheduleStageRow[] = rootStages.map((st) => {
    const subtreeIds = collectSubtreeStageIds(st);
    const monthlyValues: Decimal[] = Array.from({ length: months }, () => new Decimal(0));

    for (const id of subtreeIds) {
      const vals = eff.directMonthlyValuesByStage.get(id);
      if (!vals) continue;
      for (let m = 0; m < months; m++) {
        monthlyValues[m] = monthlyValues[m].plus(vals[m] ?? new Decimal(0));
      }
    }

    const monthlyPercents: Decimal[] = [];
    let sumPercent = new Decimal(0);
    const rawRootArr = (budget.schedule ?? {})[st.stage.id] ?? [];

    for (let m = 0; m < months; m++) {
      const pct = st.subtotalWithBdi.gt(0)
        ? monthlyValues[m].div(st.subtotalWithBdi).mul(hundred).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : d(rawRootArr[m] ?? "0");
      monthlyPercents.push(pct);
      sumPercent = sumPercent.plus(pct);
    }

    const isValid100 = sumPercent.minus(hundred).abs().lte(new Decimal("0.10"));

    return {
      stageId: st.stage.id,
      codePath: st.codePath,
      name: st.stage.name,
      totalValue: st.subtotalWithBdi,
      monthlyPercents,
      monthlyValues,
      sumPercent: sumPercent.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      isValid100,
    };
  });

  const monthlyTotals: ScheduleMonthTotal[] = [];
  let cumulativeValue = new Decimal(0);

  for (let m = 0; m < months; m++) {
    let monthVal = new Decimal(0);
    for (const row of stageRows) {
      monthVal = monthVal.plus(row.monthlyValues[m]);
    }
    cumulativeValue = cumulativeValue.plus(monthVal);
    const pct = summary.totalWithBdi.gt(0)
      ? monthVal.div(summary.totalWithBdi).mul(hundred).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    const cumPct = summary.totalWithBdi.gt(0)
      ? cumulativeValue.div(summary.totalWithBdi).mul(hundred).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    monthlyTotals.push({
      month: m + 1,
      label: `Mês ${m + 1}`,
      value: monthVal,
      percent: pct,
      cumulativeValue,
      cumulativePercent: Decimal.min(cumPct, hundred),
    });
  }

  return {
    months,
    totalBudget: summary.totalWithBdi,
    stageRows,
    monthlyTotals,
  };
}

export function generateAutoSchedule(
  stageIds: string[],
  months: number,
  mode: "LINEAR" | "CURVA_S"
): ScheduleAllocation {
  const result: ScheduleAllocation = {};
  const count = Math.max(1, stageIds.length);

  stageIds.forEach((stageId, idx) => {
    const arr = Array.from({ length: months }, () => new Decimal(0));
    if (mode === "LINEAR") {
      const base = new Decimal(100).div(months).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      let sum = new Decimal(0);
      for (let m = 0; m < months; m++) {
        if (m === months - 1) {
          arr[m] = new Decimal(100).minus(sum);
        } else {
          arr[m] = base;
          sum = sum.plus(base);
        }
      }
    } else {
      // Staggered S-curve: stages overlap sequentially across project timeline
      const startFrac = idx / count;
      const span = Math.max(1, Math.ceil(months / Math.max(1.5, count * 0.55)));
      const startMonth = Math.min(months - 1, Math.floor(startFrac * months));
      const endMonth = Math.min(months - 1, startMonth + span - 1);
      const activeMonths = endMonth - startMonth + 1;
      const weights: number[] = [];
      let wSum = 0;
      for (let i = 0; i < activeMonths; i++) {
        const t = (i + 0.5) / activeMonths;
        const w = Math.sin(Math.PI * t) + 0.15;
        weights.push(w);
        wSum += w;
      }
      let sum = new Decimal(0);
      for (let i = 0; i < activeMonths; i++) {
        const m = startMonth + i;
        if (i === activeMonths - 1) {
          arr[m] = new Decimal(100).minus(sum);
        } else {
          const val = new Decimal((weights[i] / wSum) * 100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          arr[m] = val;
          sum = sum.plus(val);
        }
      }
    }
    result[stageId] = arr.map((v) => v.toFixed(2));
  });

  return result;
}
