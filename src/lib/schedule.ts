import type { Budget, ScheduleAllocation } from "../types";
import { calculateBudget } from "./budgetCalc";
import { d, Decimal } from "./decimal";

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

export function calculateSchedule(budget: Budget): ScheduleSummary {
  const months = Math.max(1, Math.min(36, budget.scheduleMonths || 6));
  const summary = calculateBudget(budget);
  const rootStages = summary.stagesTree;
  const hundred = new Decimal(100);

  const stageRows: ScheduleStageRow[] = rootStages.map((st) => {
    const rawArr = (budget.schedule ?? {})[st.stage.id] ?? [];
    const monthlyPercents: Decimal[] = [];
    const monthlyValues: Decimal[] = [];
    let sumPercent = new Decimal(0);

    for (let m = 0; m < months; m++) {
      const pct = d(rawArr[m] ?? "0");
      monthlyPercents.push(pct);
      sumPercent = sumPercent.plus(pct);
      monthlyValues.push(
        st.subtotalWithBdi.mul(pct).div(hundred).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      );
    }

    const isValid100 = sumPercent.minus(hundred).abs().lte(new Decimal("0.05"));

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
      for (let k = 0; k < activeMonths; k++) {
        // Bell-shaped weight for S-curve cumulative
        const t = (k + 0.5) / activeMonths;
        const w = Math.sin(Math.PI * t) + 0.25;
        weights.push(w);
      }
      const wSum = weights.reduce((a, b) => a + b, 0);
      let sum = new Decimal(0);
      for (let k = 0; k < activeMonths; k++) {
        const m = startMonth + k;
        if (k === activeMonths - 1) {
          arr[m] = new Decimal(100).minus(sum).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        } else {
          const pct = new Decimal((weights[k] / wSum) * 100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          arr[m] = pct;
          sum = sum.plus(pct);
        }
      }
    }
    result[stageId] = arr.map((x) => x.toFixed(2));
  });

  return result;
}
