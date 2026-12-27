import type {
  Budget,
  PriceBaseDataset,
  PurchaseOrder,
  PurchaseRequisition,
  Supplier,
} from "../types";
import { Decimal, d } from "./decimal";
import { calculateAbcInputs } from "./curvaAbc";

export interface AbcPurchaseBalanceRow {
  code: string;
  description: string;
  unit: string;
  category: string;
  budgetedQuantity: Decimal;
  orderedQuantity: Decimal;
  remainingQuantity: Decimal;
  budgetedUnitPrice: Decimal;
  budgetedTotal: Decimal;
}

export interface QuotationItemComparison {
  itemId: string;
  code: string;
  description: string;
  unit: string;
  requestedQuantity: Decimal;
  budgetedUnitPrice: Decimal;
  budgetedTotal: Decimal;
  bestSupplierId: string | null;
  bestSupplierName: string | null;
  bestUnitPrice: Decimal | null;
  bestTotal: Decimal | null;
  savingsVsBudget: Decimal;
  savingsPercent: Decimal;
  quotesBySupplier: Record<string, { unitPrice: Decimal; total: Decimal; isBest: boolean; deliveryDays?: number; paymentTerms?: string }>;
}

export interface SupplierGlobalSummary {
  supplierId: string;
  supplierName: string;
  quotedItemsCount: number;
  totalItemsCount: number;
  isComplete: boolean;
  globalTotal: Decimal;
  savingsVsBudget: Decimal;
  isLowestComplete: boolean;
}

export interface QuotationMapResult {
  items: QuotationItemComparison[];
  suppliers: SupplierGlobalSummary[];
  totalBudgeted: Decimal;
  totalBestByItem: Decimal;
  totalSavingsByItem: Decimal;
  totalSavingsPercent: Decimal;
  bestGlobalSupplierId: string | null;
}

/** Explode Curva ABC inputs and subtract already-ordered quantities from active POs */
export function computeAbcPurchaseBalance(
  budget: Budget,
  bases: PriceBaseDataset[]
): AbcPurchaseBalanceRow[] {
  const abc = calculateAbcInputs(budget, bases);
  const orderedByCode = new Map<string, Decimal>();

  for (const po of budget.purchaseOrders ?? []) {
    if (po.status === "CANCELADA") continue;
    for (const item of po.items) {
      const prev = orderedByCode.get(item.code) ?? new Decimal(0);
      orderedByCode.set(item.code, prev.plus(d(item.quantity)));
    }
  }

  return abc.rows.map((row) => {
    const ordered = orderedByCode.get(row.code) ?? new Decimal(0);
    const remaining = Decimal.max(0, row.quantity.minus(ordered));
    return {
      code: row.code,
      description: row.description,
      unit: row.unit,
      category: row.category || "MATERIAL",
      budgetedQuantity: row.quantity,
      orderedQuantity: ordered,
      remainingQuantity: remaining,
      budgetedUnitPrice: row.unitPrice,
      budgetedTotal: row.totalCost,
    };
  });
}

/** Evaluate comparative supplier quotation map in Decimal.js */
export function evaluateQuotationMap(
  req: PurchaseRequisition,
  suppliers: Supplier[]
): QuotationMapResult {
  const supplierMap = new Map(suppliers.map((s) => [s.id, s]));
  const participatingSupplierIds = new Set<string>();
  for (const qList of Object.values(req.quotes)) {
    for (const q of qList) {
      if (d(q.unitPrice).gt(0)) participatingSupplierIds.add(q.supplierId);
    }
  }

  let totalBudgeted = new Decimal(0);
  let totalBestByItem = new Decimal(0);

  const items: QuotationItemComparison[] = req.items.map((item) => {
    const qty = d(item.requestedQuantity);
    const budUnit = d(item.budgetedUnitPrice);
    const budTotal = qty.times(budUnit).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    totalBudgeted = totalBudgeted.plus(budTotal);

    const rawQuotes = (req.quotes[item.id] ?? []).filter((q) => d(q.unitPrice).gt(0));
    let bestUnitPrice: Decimal | null = null;
    let bestSupplierId: string | null = null;

    for (const q of rawQuotes) {
      const up = d(q.unitPrice);
      if (bestUnitPrice === null || up.lt(bestUnitPrice)) {
        bestUnitPrice = up;
        bestSupplierId = q.supplierId;
      }
    }

    const quotesBySupplier: QuotationItemComparison["quotesBySupplier"] = {};
    for (const q of rawQuotes) {
      const up = d(q.unitPrice);
      const tot = qty.times(up).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      quotesBySupplier[q.supplierId] = {
        unitPrice: up,
        total: tot,
        isBest: bestUnitPrice !== null && up.eq(bestUnitPrice),
        deliveryDays: q.deliveryDays,
        paymentTerms: q.paymentTerms,
      };
    }

    const bestTotal = bestUnitPrice !== null ? qty.times(bestUnitPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : null;
    if (bestTotal !== null) {
      totalBestByItem = totalBestByItem.plus(bestTotal);
    } else {
      totalBestByItem = totalBestByItem.plus(budTotal);
    }

    const savingsVsBudget = bestTotal !== null ? budTotal.minus(bestTotal) : new Decimal(0);
    const savingsPercent = budTotal.gt(0) && bestTotal !== null
      ? savingsVsBudget.div(budTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    return {
      itemId: item.id,
      code: item.code,
      description: item.description,
      unit: item.unit,
      requestedQuantity: qty,
      budgetedUnitPrice: budUnit,
      budgetedTotal: budTotal,
      bestSupplierId,
      bestSupplierName: bestSupplierId ? supplierMap.get(bestSupplierId)?.name ?? bestSupplierId : null,
      bestUnitPrice,
      bestTotal,
      savingsVsBudget,
      savingsPercent,
      quotesBySupplier,
    };
  });

  // Global supplier totals
  const supplierSummaries: SupplierGlobalSummary[] = Array.from(participatingSupplierIds).map((supId) => {
    let quotedItemsCount = 0;
    let globalTotal = new Decimal(0);
    let quotedBudgetedTotal = new Decimal(0);

    for (const it of items) {
      const q = it.quotesBySupplier[supId];
      if (q) {
        quotedItemsCount++;
        globalTotal = globalTotal.plus(q.total);
        quotedBudgetedTotal = quotedBudgetedTotal.plus(it.budgetedTotal);
      }
    }

    return {
      supplierId: supId,
      supplierName: supplierMap.get(supId)?.name ?? supId,
      quotedItemsCount,
      totalItemsCount: items.length,
      isComplete: items.length > 0 && quotedItemsCount === items.length,
      globalTotal,
      savingsVsBudget: quotedBudgetedTotal.minus(globalTotal),
      isLowestComplete: false,
    };
  });

  let bestGlobalSupplierId: string | null = null;
  let lowestCompleteTotal: Decimal | null = null;
  for (const s of supplierSummaries) {
    if (s.isComplete) {
      if (lowestCompleteTotal === null || s.globalTotal.lt(lowestCompleteTotal)) {
        lowestCompleteTotal = s.globalTotal;
        bestGlobalSupplierId = s.supplierId;
      }
    }
  }
  for (const s of supplierSummaries) {
    if (s.supplierId === bestGlobalSupplierId) s.isLowestComplete = true;
  }

  const totalSavingsByItem = totalBudgeted.minus(totalBestByItem);
  const totalSavingsPercent = totalBudgeted.gt(0)
    ? totalSavingsByItem.div(totalBudgeted).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  return {
    items,
    suppliers: supplierSummaries.sort((a, b) => a.globalTotal.comparedTo(b.globalTotal)),
    totalBudgeted,
    totalBestByItem,
    totalSavingsByItem,
    totalSavingsPercent,
    bestGlobalSupplierId,
  };
}

export function calculatePurchaseOrderTotals(po: PurchaseOrder): {
  total: Decimal;
  budgetedTotal: Decimal;
  savings: Decimal;
} {
  let total = new Decimal(0);
  let budgetedTotal = new Decimal(0);
  for (const it of po.items) {
    const qty = d(it.quantity);
    total = total.plus(qty.times(d(it.unitPrice)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
    budgetedTotal = budgetedTotal.plus(qty.times(d(it.budgetedUnitPrice)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
  }
  return {
    total,
    budgetedTotal,
    savings: budgetedTotal.minus(total),
  };
}
