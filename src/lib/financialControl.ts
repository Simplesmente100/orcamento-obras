import type { Budget } from "../types";
import { Decimal, d } from "./decimal";
import { calculateBudget } from "./budgetCalc";
import { calculateBulletin, getMeasurementStatus } from "./measurements";
import { calculatePurchaseOrderTotals } from "./procurement";
import { calculateSchedule, directStageTotalWithBdi } from "./schedule";
import { calculateInccAdjustment } from "./contractAdditives";

export interface StageFinancialRow {
  stageId: string;
  stageCode: string;
  stageName: string;
  budgeted: Decimal;
  measured: Decimal;
  committed: Decimal;      // Active POs (not CANCELADA)
  paid: Decimal;           // Expenses with status PAGO
  plannedExpense: Decimal; // Expenses with status PREVISTO
  totalRealized: Decimal;  // paid + plannedExpense
  varianceValue: Decimal;  // budgeted - paid (positive = under budget / saldo disponível)
  variancePercent: Decimal;
  committedPercent: Decimal;
  paidPercent: Decimal;
}

export interface MonthlyCashflowRow {
  monthKey: string; // YYYY-MM or Mês N
  label: string;
  plannedBudget: Decimal;
  measuredInflow: Decimal;
  committedOutflow: Decimal;
  paidOutflow: Decimal;
  netMonthly: Decimal;
  cumulativeBalance: Decimal;
}

export interface FinancialControlSummary {
  stageRows: StageFinancialRow[];
  monthlyCashflow: MonthlyCashflowRow[];
  totalBudgeted: Decimal;
  totalMeasured: Decimal;
  totalInccAdjustment: Decimal;
  totalCommitted: Decimal;
  totalPaid: Decimal;
  totalPlannedExpense: Decimal;
  totalVarianceValue: Decimal; // totalBudgeted - totalPaid
  totalVariancePercent: Decimal;
}

const MONTH_NAMES = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];

function formatMonthLabel(ym: string): string {
  const [y, m] = ym.split("-").map((x) => parseInt(x, 10));
  if (!y || !m || m < 1 || m > 12) return ym;
  return `${MONTH_NAMES[m - 1]}/${String(y).slice(-2)}`;
}

export function calculateFinancialControl(budget: Budget): FinancialControlSummary {
  const calc = calculateBudget(budget);
  const computedStageById = new Map(calc.flatStages.map((s) => [s.stage.id, s]));
  const parentIds = new Set(budget.stages.map((s) => s.parentId).filter(Boolean));
  const leafStages = budget.stages.filter((s) => !parentIds.has(s.id) || s.items.length > 0);

  // Build item -> stage lookup
  const itemToStage = new Map<string, string>();
  for (const st of budget.stages) {
    for (const it of st.items) {
      itemToStage.set(it.id, st.id);
    }
  }

  // 1. Measured per stage + monthly measured inflow + INCC adjustment
  const measuredByStage = new Map<string, Decimal>();
  const measuredByMonth = new Map<string, Decimal>();
  let totalInccAdjustment = new Decimal(0);

  for (const bm of (budget.measurements ?? []).filter((b) => getMeasurementStatus(b) === "APPROVED")) {
    const bmCalc = calculateBulletin(budget, bm.id);
    if (!bmCalc) continue;
    let bmInccFactor = new Decimal(0);
    const applied = budget.inccConfig?.appliedBulletins?.[bm.id];
    if (applied && budget.inccConfig?.baseIndex) {
      const adj = calculateInccAdjustment(bmCalc.totalCurrent, budget.inccConfig.baseIndex, applied.targetIndex);
      totalInccAdjustment = totalInccAdjustment.plus(adj.adjustmentValue);
      bmInccFactor = adj.factor;
    }

    const ym = (bm.date || "").slice(0, 7) || "Sem data";
    const bmTotalWithIncc = bmCalc.totalCurrent.plus(
      bmCalc.totalCurrent.times(bmInccFactor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    );
    measuredByMonth.set(ym, (measuredByMonth.get(ym) ?? new Decimal(0)).plus(bmTotalWithIncc));

    for (const row of bmCalc.rows) {
      const stId = itemToStage.get(row.computed.item.id);
      if (!stId) continue;
      const val = row.currentValue.plus(
        row.currentValue.times(bmInccFactor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      );
      measuredByStage.set(stId, (measuredByStage.get(stId) ?? new Decimal(0)).plus(val));
    }
  }

  // 2. Committed per stage from active Purchase Orders
  const committedByStage = new Map<string, Decimal>();
  const committedByMonth = new Map<string, Decimal>();
  for (const po of budget.purchaseOrders ?? []) {
    if (po.status === "CANCELADA") continue;
    const poTotals = calculatePurchaseOrderTotals(po);
    const ym = (po.expectedDelivery || po.issueDate || "").slice(0, 7) || "Sem data";
    committedByMonth.set(ym, (committedByMonth.get(ym) ?? new Decimal(0)).plus(poTotals.total));

    // Distribute by item.stageId if present, else po.stageId
    for (const it of po.items) {
      const stId = it.stageId || po.stageId;
      if (!stId) continue;
      const itVal = d(it.quantity).times(d(it.unitPrice)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      committedByStage.set(stId, (committedByStage.get(stId) ?? new Decimal(0)).plus(itVal));
    }
  }

  // 3. Expenses (PAGO and PREVISTO) per stage and per month
  const paidByStage = new Map<string, Decimal>();
  const plannedByStage = new Map<string, Decimal>();
  const paidByMonth = new Map<string, Decimal>();
  const plannedExpByMonth = new Map<string, Decimal>();

  for (const exp of budget.expenses ?? []) {
    const amt = d(exp.amount).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    if (exp.status === "PAGO") {
      paidByStage.set(exp.stageId, (paidByStage.get(exp.stageId) ?? new Decimal(0)).plus(amt));
      const ym = (exp.paidDate || exp.dueDate || "").slice(0, 7) || "Sem data";
      paidByMonth.set(ym, (paidByMonth.get(ym) ?? new Decimal(0)).plus(amt));
    } else {
      plannedByStage.set(exp.stageId, (plannedByStage.get(exp.stageId) ?? new Decimal(0)).plus(amt));
      const ym = (exp.dueDate || "").slice(0, 7) || "Sem data";
      plannedExpByMonth.set(ym, (plannedExpByMonth.get(ym) ?? new Decimal(0)).plus(amt));
    }
  }

  // Stage rows
  let totalBudgeted = new Decimal(0);
  let totalMeasured = new Decimal(0);
  let totalCommitted = new Decimal(0);
  let totalPaid = new Decimal(0);
  let totalPlannedExpense = new Decimal(0);

  const stageRows: StageFinancialRow[] = leafStages.map((st) => {
    const stCalc = computedStageById.get(st.id);
    const budgeted = directStageTotalWithBdi(stCalc);
    const measured = measuredByStage.get(st.id) ?? new Decimal(0);
    const committed = committedByStage.get(st.id) ?? new Decimal(0);
    const paid = paidByStage.get(st.id) ?? new Decimal(0);
    const plannedExpense = plannedByStage.get(st.id) ?? new Decimal(0);
    const totalRealized = paid.plus(plannedExpense);
    const varianceValue = budgeted.minus(paid);
    const variancePercent = budgeted.gt(0)
      ? varianceValue.div(budgeted).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    const committedPercent = budgeted.gt(0)
      ? committed.div(budgeted).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    const paidPercent = budgeted.gt(0)
      ? paid.div(budgeted).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    totalBudgeted = totalBudgeted.plus(budgeted);
    totalMeasured = totalMeasured.plus(measured);
    totalCommitted = totalCommitted.plus(committed);
    totalPaid = totalPaid.plus(paid);
    totalPlannedExpense = totalPlannedExpense.plus(plannedExpense);

    return {
      stageId: st.id,
      stageCode: stCalc?.codePath ?? "",
      stageName: st.name,
      budgeted,
      measured,
      committed,
      paid,
      plannedExpense,
      totalRealized,
      varianceValue,
      variancePercent,
      committedPercent,
      paidPercent,
    };
  });

  // Monthly cashflow: align schedule months starting from gantt.projectStartDate (or 2026-11)
  const sched = calculateSchedule(budget);
  const startIso = budget.gantt?.projectStartDate ?? "2026-11-01";
  const [startY, startM] = startIso.split("-").map((x) => parseInt(x, 10));
  const plannedBudgetByMonth = new Map<string, Decimal>();

  const monthKeys = new Set<string>();
  for (let i = 0; i < sched.monthlyTotals.length; i++) {
    const dt = new Date(Date.UTC(startY || 2026, (startM || 11) - 1 + i, 1));
    const ym = `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, "0")}`;
    plannedBudgetByMonth.set(ym, sched.monthlyTotals[i].value);
    monthKeys.add(ym);
  }
  for (const k of measuredByMonth.keys()) if (k !== "Sem data") monthKeys.add(k);
  for (const k of committedByMonth.keys()) if (k !== "Sem data") monthKeys.add(k);
  for (const k of paidByMonth.keys()) if (k !== "Sem data") monthKeys.add(k);
  for (const k of plannedExpByMonth.keys()) if (k !== "Sem data") monthKeys.add(k);

  const sortedMonths = Array.from(monthKeys).sort();
  let cumulativeBalance = new Decimal(0);
  const monthlyCashflow: MonthlyCashflowRow[] = sortedMonths.map((ym) => {
    const plannedBudget = plannedBudgetByMonth.get(ym) ?? new Decimal(0);
    const measuredInflow = measuredByMonth.get(ym) ?? new Decimal(0);
    const committedOutflow = (committedByMonth.get(ym) ?? new Decimal(0)).plus(
      plannedExpByMonth.get(ym) ?? new Decimal(0)
    );
    const paidOutflow = paidByMonth.get(ym) ?? new Decimal(0);
    const netMonthly = measuredInflow.minus(paidOutflow);
    cumulativeBalance = cumulativeBalance.plus(netMonthly);
    return {
      monthKey: ym,
      label: formatMonthLabel(ym),
      plannedBudget,
      measuredInflow,
      committedOutflow,
      paidOutflow,
      netMonthly,
      cumulativeBalance,
    };
  });

  const totalVarianceValue = totalBudgeted.minus(totalPaid);
  const totalVariancePercent = totalBudgeted.gt(0)
    ? totalVarianceValue.div(totalBudgeted).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  return {
    stageRows,
    monthlyCashflow,
    totalBudgeted,
    totalMeasured,
    totalInccAdjustment,
    totalCommitted,
    totalPaid,
    totalPlannedExpense,
    totalVarianceValue,
    totalVariancePercent,
  };
}
