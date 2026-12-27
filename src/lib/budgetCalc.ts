import type { Budget, BudgetLineItem, BudgetStage, PriceStatus } from "../types";
import { d, Decimal, tryDecimal } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";

export interface ComputedLineItem {
  item: BudgetLineItem;
  stageId: string;
  itemCodePath: string;
  effectiveUnitPrice: Decimal | null;
  effectivePriceStatus: PriceStatus;
  isManualPrice: boolean;
  bdiRatePercent: Decimal;
  unitPriceWithBdi: Decimal | null;
  totalWithoutBdi: Decimal;
  bdiValue: Decimal;
  totalWithBdi: Decimal;
  weightPercent: Decimal;
}

export interface ComputedStage {
  stage: BudgetStage;
  codePath: string;
  depth: number;
  items: ComputedLineItem[];
  children: ComputedStage[];
  subtotalWithoutBdi: Decimal;
  subtotalBdi: Decimal;
  subtotalWithBdi: Decimal;
  weightPercent: Decimal;
  missingPriceCount: number;
}

export interface BudgetSummary {
  stagesTree: ComputedStage[];
  flatStages: ComputedStage[];
  flatItems: ComputedLineItem[];
  totalWithoutBdi: Decimal;
  totalBdi: Decimal;
  totalWithBdi: Decimal;
  costPerM2WithoutBdi: Decimal;
  costPerM2WithBdi: Decimal;
  missingPriceCount: number;
  publishedZeroCount: number;
  itemCount: number;
}

export function resolveItemUnitPrice(item: BudgetLineItem): {
  price: Decimal | null;
  status: PriceStatus;
  isManual: boolean;
} {
  const manual = tryDecimal(item.manualUnitPrice);
  if (manual !== null) {
    return {
      price: manual,
      status: manual.isZero() ? "PUBLISHED_ZERO" : "AVAILABLE",
      isManual: true,
    };
  }
  const status = normalizePriceStatus(item.priceStatus, item.baseUnitPrice);
  if (status === "AVAILABLE" || status === "PUBLISHED_ZERO") {
    const base = tryDecimal(item.baseUnitPrice);
    if (base !== null) {
      return { price: base, status, isManual: false };
    }
  }
  return { price: null, status, isManual: false };
}

export function calculateBudget(budget: Budget): BudgetSummary {
  const bdiStd = d(budget.bdiPadrao);
  const bdiDiff = d(budget.bdiDiferenciado);
  const hundred = new Decimal(100);

  const stageByParent = new Map<string | null, BudgetStage[]>();
  for (const s of budget.stages) {
    const key = s.parentId ?? null;
    const list = stageByParent.get(key) ?? [];
    list.push(s);
    stageByParent.set(key, list);
  }
  for (const list of stageByParent.values()) {
    list.sort((a, b) => a.order - b.order);
  }

  let missingPriceCount = 0;
  let publishedZeroCount = 0;
  const flatStages: ComputedStage[] = [];
  const flatItems: ComputedLineItem[] = [];

  function buildNode(stage: BudgetStage, codePath: string, depth: number): ComputedStage {
    const computedItems: ComputedLineItem[] = stage.items.map((item, idx) => {
      const { price, status, isManual } = resolveItemUnitPrice(item);
      if (price === null) missingPriceCount += 1;
      else if (status === "PUBLISHED_ZERO") publishedZeroCount += 1;

      const qty = d(item.quantity);
      const bdiRate = item.useDifferentiatedBdi ? bdiDiff : bdiStd;
      const bdiMultiplier = new Decimal(1).plus(bdiRate.div(hundred));

      const unitPriceWithBdi = price !== null ? price.mul(bdiMultiplier).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : null;
      const totalWithoutBdi = price !== null ? price.mul(qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : new Decimal(0);
      const totalWithBdi =
        unitPriceWithBdi !== null
          ? unitPriceWithBdi.mul(qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
          : new Decimal(0);
      const bdiValue = totalWithBdi.minus(totalWithoutBdi);

      return {
        item,
        stageId: stage.id,
        itemCodePath: `${codePath}.${idx + 1}`,
        effectiveUnitPrice: price,
        effectivePriceStatus: status,
        isManualPrice: isManual,
        bdiRatePercent: bdiRate,
        unitPriceWithBdi,
        totalWithoutBdi,
        bdiValue,
        totalWithBdi,
        weightPercent: new Decimal(0),
      };
    });

    const childStages = stageByParent.get(stage.id) ?? [];
    const computedChildren = childStages.map((child, idx) =>
      buildNode(child, `${codePath}.${idx + 1}`, depth + 1)
    );

    let subtotalWithoutBdi = new Decimal(0);
    let subtotalWithBdi = new Decimal(0);
    let stageMissing = 0;

    for (const ci of computedItems) {
      subtotalWithoutBdi = subtotalWithoutBdi.plus(ci.totalWithoutBdi);
      subtotalWithBdi = subtotalWithBdi.plus(ci.totalWithBdi);
      if (ci.effectiveUnitPrice === null) stageMissing += 1;
    }
    for (const ch of computedChildren) {
      subtotalWithoutBdi = subtotalWithoutBdi.plus(ch.subtotalWithoutBdi);
      subtotalWithBdi = subtotalWithBdi.plus(ch.subtotalWithBdi);
      stageMissing += ch.missingPriceCount;
    }

    const node: ComputedStage = {
      stage,
      codePath,
      depth,
      items: computedItems,
      children: computedChildren,
      subtotalWithoutBdi,
      subtotalBdi: subtotalWithBdi.minus(subtotalWithoutBdi),
      subtotalWithBdi,
      weightPercent: new Decimal(0),
      missingPriceCount: stageMissing,
    };

    return node;
  }

  const roots = stageByParent.get(null) ?? [];
  const stagesTree = roots.map((root, idx) => buildNode(root, String(idx + 1), 0));

  let totalWithoutBdi = new Decimal(0);
  let totalWithBdi = new Decimal(0);
  for (const r of stagesTree) {
    totalWithoutBdi = totalWithoutBdi.plus(r.subtotalWithoutBdi);
    totalWithBdi = totalWithBdi.plus(r.subtotalWithBdi);
  }
  const totalBdi = totalWithBdi.minus(totalWithoutBdi);

  // Fill weightPercent and flatten in display order
  function finalize(node: ComputedStage) {
    node.weightPercent = totalWithBdi.gt(0)
      ? node.subtotalWithBdi.div(totalWithBdi).mul(hundred).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    flatStages.push(node);
    for (const ci of node.items) {
      ci.weightPercent = totalWithBdi.gt(0)
        ? ci.totalWithBdi.div(totalWithBdi).mul(hundred).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : new Decimal(0);
      flatItems.push(ci);
    }
    for (const ch of node.children) {
      finalize(ch);
    }
  }
  for (const r of stagesTree) finalize(r);

  const area = d(budget.areaM2);
  const costPerM2WithoutBdi = area.gt(0)
    ? totalWithoutBdi.div(area).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);
  const costPerM2WithBdi = area.gt(0)
    ? totalWithBdi.div(area).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  return {
    stagesTree,
    flatStages,
    flatItems,
    totalWithoutBdi,
    totalBdi,
    totalWithBdi,
    costPerM2WithoutBdi,
    costPerM2WithBdi,
    missingPriceCount,
    publishedZeroCount,
    itemCount: flatItems.length,
  };
}
