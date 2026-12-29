import type {
  Budget,
  BudgetLineItem,
  BudgetStage,
  PriceStatus,
  RoundingConfig,
  RoundingMode,
} from "../types";
import { d, Decimal, tryDecimal } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";

export const DEFAULT_ROUNDING_CONFIG: RoundingConfig = {
  unitPriceDecimals: 2,
  totalDecimals: 2,
  quantityDecimals: 4,
  mode: "HALF_UP",
};

export function toDecimalRoundingMode(mode: RoundingMode): Decimal.Rounding {
  switch (mode) {
    case "DOWN":
      return Decimal.ROUND_DOWN;
    case "UP":
      return Decimal.ROUND_UP;
    case "HALF_UP":
    default:
      return Decimal.ROUND_HALF_UP;
  }
}

export function getBudgetRounding(budget: Budget): RoundingConfig {
  return {
    ...DEFAULT_ROUNDING_CONFIG,
    ...(budget.roundingConfig ?? {}),
  };
}

export interface ComputedLineItem {
  item: BudgetLineItem;
  stageId: string;
  itemCodePath: string;
  grossUnitPrice: Decimal | null;
  discountPercent: Decimal;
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

/**
 * Mapeia a categoria livre do item (ex.: grupos da SINAPI como "PAREDES E PAINÉIS",
 * "MATERIAIS", "MAO DE OBRA", ou vazio) para as chaves padrão de desconto por grupo
 * (MATERIAL, MAO_DE_OBRA, EQUIPAMENTO, SERVICO, OUTROS) — correção U-005.
 */
export function resolveDiscountGroupKey(item: BudgetLineItem): string {
  const raw = String(item.category ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .trim()
    .toUpperCase();

  if (raw === "MATERIAL" || raw === "MATERIAIS" || raw.includes("MATERIAL")) return "MATERIAL";
  if (raw === "MAO_DE_OBRA" || raw === "MAO DE OBRA" || raw.includes("MAO DE OBRA") || raw.includes("MAO_DE_OBRA")) {
    return "MAO_DE_OBRA";
  }
  if (raw === "EQUIPAMENTO" || raw === "EQUIPAMENTOS" || raw.includes("EQUIP")) return "EQUIPAMENTO";
  if (raw === "SERVICO" || raw === "SERVICOS" || raw.includes("SERVIC")) return "SERVICO";
  if (raw === "OUTROS" || raw === "OUTRO") return "OUTROS";

  // Composições SINAPI vêm com categoria de disciplina (ex.: ALVENARIA, ESTRUTURA, REVESTIMENTO)
  if (item.kind === "COMPOSICAO") return "SERVICO";
  if (item.kind === "INSUMO") return "MATERIAL";
  return "OUTROS";
}

export function resolveItemDiscountPercent(
  item: BudgetLineItem,
  groupDiscounts?: Record<string, string>
): Decimal {
  const itemDisc = tryDecimal(item.discountPercent);
  if (itemDisc !== null && itemDisc.gt(0)) {
    return Decimal.min(itemDisc, new Decimal(100));
  }
  if (groupDiscounts) {
    // 1) Correspondência exata pela categoria original do item (compatibilidade legada)
    if (item.category) {
      const exact = tryDecimal(groupDiscounts[String(item.category)]);
      if (exact !== null && exact.gt(0)) {
        return Decimal.min(exact, new Decimal(100));
      }
    }
    // 2) Correspondência pela chave normalizada do grupo de desconto (U-005)
    const normalizedKey = resolveDiscountGroupKey(item);
    const grp = tryDecimal(groupDiscounts[normalizedKey]);
    if (grp !== null && grp.gt(0)) {
      return Decimal.min(grp, new Decimal(100));
    }
  }
  return new Decimal(0);
}

export function calculateBudget(budget: Budget): BudgetSummary {
  const bdiStd = d(budget.bdiPadrao);
  const bdiDiff = d(budget.bdiDiferenciado);
  const hundred = new Decimal(100);
  const rounding = getBudgetRounding(budget);
  const rMode = toDecimalRoundingMode(rounding.mode);
  const unitDec = rounding.unitPriceDecimals;
  const totalDec = rounding.totalDecimals;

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
      const { price: grossPrice, status, isManual } = resolveItemUnitPrice(item);
      if (grossPrice === null) missingPriceCount += 1;
      else if (status === "PUBLISHED_ZERO") publishedZeroCount += 1;

      const discountPct = resolveItemDiscountPercent(item, budget.groupDiscounts);
      const discountMult = new Decimal(1).minus(discountPct.div(hundred));

      const effectivePrice =
        grossPrice !== null
          ? discountPct.gt(0)
            ? grossPrice.mul(discountMult).toDecimalPlaces(unitDec, rMode)
            : grossPrice.toDecimalPlaces(unitDec, rMode)
          : null;

      const qty = d(item.quantity);
      const bdiRate = item.useDifferentiatedBdi ? bdiDiff : bdiStd;
      const bdiMultiplier = new Decimal(1).plus(bdiRate.div(hundred));

      const unitPriceWithBdi =
        effectivePrice !== null
          ? effectivePrice.mul(bdiMultiplier).toDecimalPlaces(unitDec, rMode)
          : null;
      const totalWithoutBdi =
        effectivePrice !== null
          ? effectivePrice.mul(qty).toDecimalPlaces(totalDec, rMode)
          : new Decimal(0);
      const totalWithBdi =
        unitPriceWithBdi !== null
          ? unitPriceWithBdi.mul(qty).toDecimalPlaces(totalDec, rMode)
          : new Decimal(0);
      const bdiValue = totalWithBdi.minus(totalWithoutBdi);

      return {
        item,
        stageId: stage.id,
        itemCodePath: `${codePath}.${idx + 1}`,
        grossUnitPrice: grossPrice,
        discountPercent: discountPct,
        effectiveUnitPrice: effectivePrice,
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

    const childStages = (stageByParent.get(stage.id) ?? []).map((child, idx) =>
      buildNode(child, `${codePath}.${idx + 1}`, depth + 1)
    );

    let subNoBdi = new Decimal(0);
    let subWithBdi = new Decimal(0);
    let stageMissing = 0;

    for (const ci of computedItems) {
      subNoBdi = subNoBdi.plus(ci.totalWithoutBdi);
      subWithBdi = subWithBdi.plus(ci.totalWithBdi);
      if (ci.effectiveUnitPrice === null) stageMissing += 1;
    }
    for (const ch of childStages) {
      subNoBdi = subNoBdi.plus(ch.subtotalWithoutBdi);
      subWithBdi = subWithBdi.plus(ch.subtotalWithBdi);
      stageMissing += ch.missingPriceCount;
    }

    const node: ComputedStage = {
      stage,
      codePath,
      depth,
      items: computedItems,
      children: childStages,
      subtotalWithoutBdi: subNoBdi.toDecimalPlaces(totalDec, rMode),
      subtotalBdi: subWithBdi.minus(subNoBdi).toDecimalPlaces(totalDec, rMode),
      subtotalWithBdi: subWithBdi.toDecimalPlaces(totalDec, rMode),
      weightPercent: new Decimal(0),
      missingPriceCount: stageMissing,
    };
    return node;
  }

  const rootStages = (stageByParent.get(null) ?? []).map((st, idx) =>
    buildNode(st, String(idx + 1), 0)
  );

  let totalWithoutBdi = new Decimal(0);
  let totalWithBdi = new Decimal(0);
  for (const r of rootStages) {
    totalWithoutBdi = totalWithoutBdi.plus(r.subtotalWithoutBdi);
    totalWithBdi = totalWithBdi.plus(r.subtotalWithBdi);
  }
  totalWithoutBdi = totalWithoutBdi.toDecimalPlaces(totalDec, rMode);
  totalWithBdi = totalWithBdi.toDecimalPlaces(totalDec, rMode);
  const totalBdi = totalWithBdi.minus(totalWithoutBdi).toDecimalPlaces(totalDec, rMode);

  function populateWeights(nodes: ComputedStage[]) {
    for (const n of nodes) {
      n.weightPercent = totalWithBdi.gt(0)
        ? n.subtotalWithBdi.div(totalWithBdi).mul(100).toDecimalPlaces(2, rMode)
        : new Decimal(0);
      flatStages.push(n);
      for (const it of n.items) {
        it.weightPercent = totalWithBdi.gt(0)
          ? it.totalWithBdi.div(totalWithBdi).mul(100).toDecimalPlaces(2, rMode)
          : new Decimal(0);
        flatItems.push(it);
      }
      populateWeights(n.children);
    }
  }
  populateWeights(rootStages);

  const area = d(budget.areaM2);
  const costPerM2WithoutBdi = area.gt(0)
    ? totalWithoutBdi.div(area).toDecimalPlaces(totalDec, rMode)
    : new Decimal(0);
  const costPerM2WithBdi = area.gt(0)
    ? totalWithBdi.div(area).toDecimalPlaces(totalDec, rMode)
    : new Decimal(0);

  return {
    stagesTree: rootStages,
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
