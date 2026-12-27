import type { Budget, MeasurementBulletin } from "../types";
import { calculateBudget, type ComputedLineItem } from "./budgetCalc";
import { d, Decimal } from "./decimal";

export interface MeasuredLineRow {
  computed: ComputedLineItem;
  contractedQty: Decimal;
  previousQty: Decimal;
  currentQty: Decimal;
  accumulatedQty: Decimal;
  balanceQty: Decimal;
  executedPercent: Decimal;
  previousValue: Decimal;
  currentValue: Decimal;
  accumulatedValue: Decimal;
  balanceValue: Decimal;
}

export interface BulletinSummary {
  bulletin: MeasurementBulletin;
  rows: MeasuredLineRow[];
  totalContracted: Decimal;
  totalPrevious: Decimal;
  totalCurrent: Decimal;
  totalAccumulated: Decimal;
  totalBalance: Decimal;
  executedPercent: Decimal;
}

export function calculateBulletin(budget: Budget, bulletinId: string): BulletinSummary | null {
  const ordered = [...budget.measurements].sort((a, b) => a.number - b.number);
  const idx = ordered.findIndex((b) => b.id === bulletinId);
  if (idx === -1) return null;

  const bulletin = ordered[idx];
  const previousBulletins = ordered.slice(0, idx);
  const budgetSummary = calculateBudget(budget);

  let totalPrevious = new Decimal(0);
  let totalCurrent = new Decimal(0);
  let totalAccumulated = new Decimal(0);
  let totalBalance = new Decimal(0);

  const rows: MeasuredLineRow[] = budgetSummary.flatItems.map((computed) => {
    const itemId = computed.item.id;
    const contractedQty = d(computed.item.quantity);
    let previousQty = new Decimal(0);
    for (const prev of previousBulletins) {
      previousQty = previousQty.plus(d(prev.entries[itemId] ?? "0"));
    }
    const currentQty = d(bulletin.entries[itemId] ?? "0");
    const accumulatedQty = previousQty.plus(currentQty);
    const balanceQty = contractedQty.minus(accumulatedQty);

    const unitWithBdi = computed.unitPriceWithBdi ?? new Decimal(0);
    const previousValue = previousQty.mul(unitWithBdi).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const currentValue = currentQty.mul(unitWithBdi).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const accumulatedValue = accumulatedQty.mul(unitWithBdi).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const balanceValue = computed.totalWithBdi.minus(accumulatedValue);

    const executedPercent = contractedQty.gt(0)
      ? accumulatedQty.div(contractedQty).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    totalPrevious = totalPrevious.plus(previousValue);
    totalCurrent = totalCurrent.plus(currentValue);
    totalAccumulated = totalAccumulated.plus(accumulatedValue);
    totalBalance = totalBalance.plus(balanceValue);

    return {
      computed,
      contractedQty,
      previousQty,
      currentQty,
      accumulatedQty,
      balanceQty,
      executedPercent,
      previousValue,
      currentValue,
      accumulatedValue,
      balanceValue,
    };
  });

  const executedPercent = budgetSummary.totalWithBdi.gt(0)
    ? totalAccumulated.div(budgetSummary.totalWithBdi).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  return {
    bulletin,
    rows,
    totalContracted: budgetSummary.totalWithBdi,
    totalPrevious,
    totalCurrent,
    totalAccumulated,
    totalBalance,
    executedPercent,
  };
}
