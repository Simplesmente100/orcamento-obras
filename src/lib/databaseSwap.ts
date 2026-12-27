import type {
  Budget,
  BudgetLineItem,
  ItemKind,
  PriceBaseDataset,
  PriceStatus,
  RegimeType,
} from "../types";
import { calculateBudget, resolveItemUnitPrice } from "./budgetCalc";
import { d, Decimal, tryDecimal } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";
import { createBudgetRevision } from "./revisions";

export interface DatabaseSwapTarget {
  sourceKey: string;
  referenceKey: string;
  region: string;
  regime: RegimeType;
  keepManualPrices: boolean;
  /** If true, only updates items whose source_key matches budget.defaultSourceKey or target.sourceKey */
  onlyMatchingSource?: boolean;
}

export type SwapChangeType =
  | "INCREASE"
  | "DECREASE"
  | "UNCHANGED"
  | "NOW_MISSING"
  | "NOW_AVAILABLE"
  | "PUBLISHED_ZERO"
  | "MANUAL_KEPT"
  | "SKIPPED";

export interface DatabaseSwapItemDiff {
  itemId: string;
  stageId: string;
  stageName: string;
  code: string;
  kind: ItemKind;
  description: string;
  unit: string;
  quantity: Decimal;
  oldSourceKey: string;
  oldReferenceKey: string;
  oldUnitPrice: Decimal | null;
  oldPriceStatus: PriceStatus;
  newUnitPrice: Decimal | null;
  newPriceStatus: PriceStatus;
  deltaUnit: Decimal | null;
  deltaPercent: Decimal | null;
  oldTotalWithoutBdi: Decimal;
  newTotalWithoutBdi: Decimal;
  deltaTotalWithoutBdi: Decimal;
  changeType: SwapChangeType;
  willUpdate: boolean;
}

export interface DatabaseSwapPreview {
  target: DatabaseSwapTarget;
  items: DatabaseSwapItemDiff[];
  oldTotalWithoutBdi: Decimal;
  newTotalWithoutBdi: Decimal;
  oldTotalWithBdi: Decimal;
  newTotalWithBdi: Decimal;
  deltaTotalWithBdi: Decimal;
  deltaPercentWithBdi: Decimal | null;
  increasedCount: number;
  decreasedCount: number;
  unchangedCount: number;
  missingCount: number;
  publishedZeroCount: number;
  manualKeptCount: number;
  skippedCount: number;
}

function lookupPriceInBase(
  base: PriceBaseDataset,
  kind: ItemKind,
  code: string,
  referenceKey: string,
  region: string,
  regime: RegimeType
): { price: string | null; status: PriceStatus } {
  if (kind === "COMPOSICAO") {
    const cp = base.composition_prices.find(
      (p) =>
        p.code === code &&
        p.reference_key === referenceKey &&
        p.region === region &&
        p.regime === regime
    );
    if (!cp) return { price: null, status: "MISSING" };
    const status = normalizePriceStatus(cp.price_status, cp.base_unit_cost);
    return {
      price: status === "AVAILABLE" || status === "PUBLISHED_ZERO" ? cp.base_unit_cost : null,
      status,
    };
  } else {
    const ip = base.item_prices.find(
      (p) =>
        p.code === code &&
        p.reference_key === referenceKey &&
        p.region === region &&
        p.regime === regime
    );
    if (!ip) return { price: null, status: "MISSING" };
    const status = normalizePriceStatus(ip.price_status, ip.unit_price);
    return {
      price: status === "AVAILABLE" || status === "PUBLISHED_ZERO" ? ip.unit_price : null,
      status,
    };
  }
}

export function previewDatabaseSwap(
  budget: Budget,
  bases: PriceBaseDataset[],
  target: DatabaseSwapTarget
): DatabaseSwapPreview {
  const targetBase = bases.find((b) => b.source_key === target.sourceKey);
  const oldSummary = calculateBudget(budget);

  const stageNames = new Map(budget.stages.map((s) => [s.id, s.name]));
  const items: DatabaseSwapItemDiff[] = [];

  let increasedCount = 0;
  let decreasedCount = 0;
  let unchangedCount = 0;
  let missingCount = 0;
  let publishedZeroCount = 0;
  let manualKeptCount = 0;
  let skippedCount = 0;

  const updatedStages = budget.stages.map((stage) => ({
    ...stage,
    items: stage.items.map((item) => {
      const qty = d(item.quantity);
      const oldResolved = resolveItemUnitPrice(item);
      const oldUnit = oldResolved.price;
      const oldTotal = oldUnit !== null ? oldUnit.mul(qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : new Decimal(0);

      if (
        target.onlyMatchingSource &&
        item.source_key !== budget.defaultSourceKey &&
        item.source_key !== target.sourceKey
      ) {
        skippedCount += 1;
        items.push({
          itemId: item.id,
          stageId: stage.id,
          stageName: stageNames.get(stage.id) ?? "",
          code: item.code,
          kind: item.kind,
          description: item.description,
          unit: item.unit,
          quantity: qty,
          oldSourceKey: item.source_key,
          oldReferenceKey: item.reference_key,
          oldUnitPrice: oldUnit,
          oldPriceStatus: oldResolved.status,
          newUnitPrice: oldUnit,
          newPriceStatus: oldResolved.status,
          deltaUnit: new Decimal(0),
          deltaPercent: new Decimal(0),
          oldTotalWithoutBdi: oldTotal,
          newTotalWithoutBdi: oldTotal,
          deltaTotalWithoutBdi: new Decimal(0),
          changeType: "SKIPPED",
          willUpdate: false,
        });
        return item;
      }

      const lookedUp = targetBase
        ? lookupPriceInBase(targetBase, item.kind, item.code, target.referenceKey, target.region, target.regime)
        : { price: null, status: "MISSING" as PriceStatus };

      const keepManual = target.keepManualPrices && oldResolved.isManual;
      const newUnitDec = keepManual ? oldUnit : tryDecimal(lookedUp.price);
      const newStatus: PriceStatus = keepManual ? oldResolved.status : lookedUp.status;
      const newTotal = newUnitDec !== null ? newUnitDec.mul(qty).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : new Decimal(0);

      let deltaUnit: Decimal | null = null;
      let deltaPercent: Decimal | null = null;
      if (oldUnit !== null && newUnitDec !== null) {
        deltaUnit = newUnitDec.minus(oldUnit).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        if (oldUnit.gt(0)) {
          deltaPercent = deltaUnit.div(oldUnit).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        }
      }

      let changeType: SwapChangeType = "UNCHANGED";
      if (keepManual) {
        changeType = "MANUAL_KEPT";
        manualKeptCount += 1;
      } else if (newStatus === "PUBLISHED_ZERO") {
        changeType = "PUBLISHED_ZERO";
        publishedZeroCount += 1;
      } else if (newUnitDec === null) {
        changeType = "NOW_MISSING";
        missingCount += 1;
      } else if (oldUnit === null) {
        changeType = "NOW_AVAILABLE";
        increasedCount += 1;
      } else if (newUnitDec.gt(oldUnit)) {
        changeType = "INCREASE";
        increasedCount += 1;
      } else if (newUnitDec.lt(oldUnit)) {
        changeType = "DECREASE";
        decreasedCount += 1;
      } else {
        changeType = "UNCHANGED";
        unchangedCount += 1;
      }

      items.push({
        itemId: item.id,
        stageId: stage.id,
        stageName: stageNames.get(stage.id) ?? "",
        code: item.code,
        kind: item.kind,
        description: item.description,
        unit: item.unit,
        quantity: qty,
        oldSourceKey: item.source_key,
        oldReferenceKey: item.reference_key,
        oldUnitPrice: oldUnit,
        oldPriceStatus: oldResolved.status,
        newUnitPrice: newUnitDec,
        newPriceStatus: newStatus,
        deltaUnit,
        deltaPercent,
        oldTotalWithoutBdi: oldTotal,
        newTotalWithoutBdi: newTotal,
        deltaTotalWithoutBdi: newTotal.minus(oldTotal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
        changeType,
        willUpdate: true,
      });

      return {
        ...item,
        source_key: target.sourceKey,
        reference_key: target.referenceKey,
        region: target.region,
        regime: target.regime,
        baseUnitPrice: lookedUp.price,
        priceStatus: lookedUp.status,
        manualUnitPrice: keepManual ? item.manualUnitPrice : null,
      };
    }),
  }));

  const simulatedBudget: Budget = {
    ...budget,
    defaultSourceKey: target.sourceKey,
    defaultReferenceKey: target.referenceKey,
    defaultRegion: target.region,
    defaultRegime: target.regime,
    stages: updatedStages,
  };
  const newSummary = calculateBudget(simulatedBudget);

  const deltaTotalWithBdi = newSummary.totalWithBdi
    .minus(oldSummary.totalWithBdi)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const deltaPercentWithBdi = oldSummary.totalWithBdi.gt(0)
    ? deltaTotalWithBdi.div(oldSummary.totalWithBdi).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : null;

  return {
    target,
    items,
    oldTotalWithoutBdi: oldSummary.totalWithoutBdi,
    newTotalWithoutBdi: newSummary.totalWithoutBdi,
    oldTotalWithBdi: oldSummary.totalWithBdi,
    newTotalWithBdi: newSummary.totalWithBdi,
    deltaTotalWithBdi,
    deltaPercentWithBdi,
    increasedCount,
    decreasedCount,
    unchangedCount,
    missingCount,
    publishedZeroCount,
    manualKeptCount,
    skippedCount,
  };
}

export function applyDatabaseSwap(
  budget: Budget,
  bases: PriceBaseDataset[],
  target: DatabaseSwapTarget,
  createSafetyRevision = true
): Budget {
  const targetBase = bases.find((b) => b.source_key === target.sourceKey);
  const revisions = [...(budget.revisions ?? [])];

  if (createSafetyRevision) {
    const rev = createBudgetRevision(
      budget,
      `Pré-troca ${budget.defaultSourceKey.toUpperCase()} (${budget.defaultReferenceKey.split("|")[0]})`,
      `Snapshot automático antes de migrar para ${target.sourceKey.toUpperCase()} / ${target.referenceKey} / ${target.region} / ${target.regime}`
    );
    revisions.unshift(rev);
  }

  const nextStages = budget.stages.map((stage) => ({
    ...stage,
    items: stage.items.map((item) => {
      if (
        target.onlyMatchingSource &&
        item.source_key !== budget.defaultSourceKey &&
        item.source_key !== target.sourceKey
      ) {
        return item;
      }

      const lookedUp = targetBase
        ? lookupPriceInBase(targetBase, item.kind, item.code, target.referenceKey, target.region, target.regime)
        : { price: null, status: "MISSING" as PriceStatus };

      const keepManual = target.keepManualPrices && item.manualUnitPrice !== null;

      return {
        ...item,
        source_key: target.sourceKey,
        reference_key: target.referenceKey,
        region: target.region,
        regime: target.regime,
        baseUnitPrice: lookedUp.price,
        priceStatus: lookedUp.status,
        manualUnitPrice: keepManual ? item.manualUnitPrice : null,
      };
    }),
  }));

  return {
    ...budget,
    defaultSourceKey: target.sourceKey,
    defaultReferenceKey: target.referenceKey,
    defaultRegion: target.region,
    defaultRegime: target.regime,
    stages: nextStages,
    revisions,
    updatedAt: new Date().toISOString(),
  };
}

/**
 * Replaces a single item's source/code/price from another catalog/source while preserving quantity,
 * Memória de Cálculo, Memorial Descritivo, and BDI setting.
 */
export function swapItemSource(
  item: BudgetLineItem,
  replacement: {
    source_key: string;
    reference_key: string;
    region: string;
    regime: RegimeType;
    kind: ItemKind;
    code: string;
    description: string;
    unit: string;
    baseUnitPrice: string | null;
    priceStatus: PriceStatus;
    category?: string;
  }
): BudgetLineItem {
  return {
    ...item,
    source_key: replacement.source_key,
    reference_key: replacement.reference_key,
    region: replacement.region,
    regime: replacement.regime,
    kind: replacement.kind,
    code: replacement.code,
    description: replacement.description,
    unit: replacement.unit,
    baseUnitPrice: replacement.baseUnitPrice,
    priceStatus: replacement.priceStatus,
    manualUnitPrice: null,
    category: replacement.category ?? item.category,
  };
}
