import type { Budget, PriceBaseDataset } from "../types";
import { calculateBudget } from "./budgetCalc";
import { d, Decimal, tryDecimal } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";

export type AbcClass = "A" | "B" | "C";

export interface AbcRow {
  rank: number;
  key: string;
  source_key: string;
  code: string;
  description: string;
  unit: string;
  category: string;
  quantity: Decimal;
  unitPrice: Decimal;
  totalCost: Decimal;
  percent: Decimal;
  cumulativePercent: Decimal;
  abcClass: AbcClass;
}

export interface AbcResult {
  rows: AbcRow[];
  totalCost: Decimal;
  counts: { A: number; B: number; C: number };
}

function classifyRows(
  entries: Array<{
    key: string;
    source_key: string;
    code: string;
    description: string;
    unit: string;
    category: string;
    quantity: Decimal;
    totalCost: Decimal;
  }>
): AbcResult {
  const sorted = [...entries]
    .filter((e) => e.totalCost.gt(0))
    .sort((a, b) => b.totalCost.comparedTo(a.totalCost));

  let grandTotal = new Decimal(0);
  for (const e of sorted) grandTotal = grandTotal.plus(e.totalCost);

  let cumulative = new Decimal(0);
  const counts = { A: 0, B: 0, C: 0 };

  const rows: AbcRow[] = sorted.map((e, idx) => {
    const pct = grandTotal.gt(0) ? e.totalCost.div(grandTotal).mul(100) : new Decimal(0);
    const prevCum = cumulative;
    cumulative = cumulative.plus(pct);

    let abcClass: AbcClass = "C";
    if (prevCum.lt(80)) {
      abcClass = "A";
    } else if (prevCum.lt(95)) {
      abcClass = "B";
    }
    counts[abcClass] += 1;

    const unitPrice = e.quantity.gt(0)
      ? e.totalCost.div(e.quantity).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    return {
      rank: idx + 1,
      key: e.key,
      source_key: e.source_key,
      code: e.code,
      description: e.description,
      unit: e.unit,
      category: e.category,
      quantity: e.quantity.toDecimalPlaces(4, Decimal.ROUND_HALF_UP),
      unitPrice,
      totalCost: e.totalCost.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      percent: pct.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      cumulativePercent: Decimal.min(cumulative, new Decimal(100)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      abcClass,
    };
  });

  return { rows, totalCost: grandTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP), counts };
}

/**
 * Curva ABC de Serviços (itens diretos da planilha orçamentária, com BDI).
 */
export function calculateAbcServices(budget: Budget): AbcResult {
  const summary = calculateBudget(budget);
  const map = new Map<
    string,
    {
      key: string;
      source_key: string;
      code: string;
      description: string;
      unit: string;
      category: string;
      quantity: Decimal;
      totalCost: Decimal;
    }
  >();

  for (const ci of summary.flatItems) {
    const key = `${ci.item.source_key}::${ci.item.code}`;
    const existing = map.get(key);
    const qty = d(ci.item.quantity);
    if (existing) {
      existing.quantity = existing.quantity.plus(qty);
      existing.totalCost = existing.totalCost.plus(ci.totalWithBdi);
    } else {
      map.set(key, {
        key,
        source_key: ci.item.source_key,
        code: ci.item.code,
        description: ci.item.description,
        unit: ci.item.unit,
        category: String(ci.item.category || "SERVICO"),
        quantity: qty,
        totalCost: ci.totalWithBdi,
      });
    }
  }

  return classifyRows(Array.from(map.values()));
}

/**
 * Explosão analítica de insumos a partir das composições da mesma fonte/referência/UF/regime.
 * Nunca mescla fontes diferentes automaticamente.
 */
export function calculateAbcInputs(budget: Budget, bases: PriceBaseDataset[]): AbcResult {
  const summary = calculateBudget(budget);
  const baseMap = new Map<string, PriceBaseDataset>();
  for (const b of bases) baseMap.set(b.source_key, b);

  const acc = new Map<
    string,
    {
      key: string;
      source_key: string;
      code: string;
      description: string;
      unit: string;
      category: string;
      quantity: Decimal;
      totalCost: Decimal;
    }
  >();

  function addInput(
    source_key: string,
    code: string,
    description: string,
    unit: string,
    category: string,
    qty: Decimal,
    unitPrice: Decimal
  ) {
    if (qty.lte(0)) return;
    const key = `${source_key}::${code}`;
    const cost = qty.mul(unitPrice);
    const existing = acc.get(key);
    if (existing) {
      existing.quantity = existing.quantity.plus(qty);
      existing.totalCost = existing.totalCost.plus(cost);
    } else {
      acc.set(key, {
        key,
        source_key,
        code,
        description,
        unit,
        category,
        quantity: qty,
        totalCost: cost,
      });
    }
  }

  function findItemPrice(
    base: PriceBaseDataset,
    reference_key: string,
    code: string,
    region: string,
    regime: string
  ): Decimal | null {
    const p =
      base.item_prices.find(
        (ip) =>
          ip.reference_key === reference_key &&
          ip.code === code &&
          ip.region === region &&
          ip.regime === regime
      ) ??
      base.item_prices.find(
        (ip) => ip.code === code && ip.region === region && ip.regime === regime
      ) ??
      base.item_prices.find((ip) => ip.code === code);
    if (!p) return null;
    const st = normalizePriceStatus(p.price_status, p.unit_price);
    if (st !== "AVAILABLE" && st !== "PUBLISHED_ZERO") return null;
    return tryDecimal(p.unit_price);
  }

  function explodeComposition(
    base: PriceBaseDataset,
    reference_key: string,
    compCode: string,
    region: string,
    regime: string,
    parentQty: Decimal,
    depth: number
  ): boolean {
    if (depth > 5) return false;
    const children = base.composition_items.filter(
      (ci) =>
        ci.composition_code === compCode &&
        (ci.reference_key === reference_key || !reference_key)
    );
    if (children.length === 0) return false;

    for (const child of children) {
      const coeff = d(child.coefficient);
      const childQty = parentQty.mul(coeff);
      if (child.item_type === "COMPOSICAO") {
        const exploded = explodeComposition(
          base,
          reference_key,
          child.item_code,
          region,
          regime,
          childQty,
          depth + 1
        );
        if (!exploded) {
          const cp = base.composition_prices.find(
            (p) =>
              p.code === child.item_code &&
              p.region === region &&
              p.regime === regime
          );
          const price =
            tryDecimal(child.unit_price) ??
            (cp ? tryDecimal(cp.base_unit_cost) : null) ??
            new Decimal(0);
          addInput(
            base.source_key,
            child.item_code,
            child.description,
            child.unit,
            String(child.category || "SERVICO"),
            childQty,
            price
          );
        }
      } else {
        const itemMeta = base.items.find((it) => it.code === child.item_code);
        const price =
          tryDecimal(child.unit_price) ??
          findItemPrice(base, reference_key, child.item_code, region, regime) ??
          new Decimal(0);
        addInput(
          base.source_key,
          child.item_code,
          itemMeta?.description || child.description,
          itemMeta?.unit || child.unit,
          String(child.category || itemMeta?.category || "MATERIAL"),
          childQty,
          price
        );
      }
    }
    return true;
  }

  for (const ci of summary.flatItems) {
    const qty = d(ci.item.quantity);
    if (qty.lte(0)) continue;
    const base = baseMap.get(ci.item.source_key);

    if (ci.item.kind === "COMPOSICAO" && base) {
      const exploded = explodeComposition(
        base,
        ci.item.reference_key,
        ci.item.code,
        ci.item.region,
        ci.item.regime,
        qty,
        0
      );
      if (!exploded && ci.effectiveUnitPrice !== null) {
        addInput(
          ci.item.source_key,
          ci.item.code,
          ci.item.description,
          ci.item.unit,
          String(ci.item.category || "SERVICO"),
          qty,
          ci.effectiveUnitPrice
        );
      }
    } else if (ci.effectiveUnitPrice !== null) {
      addInput(
        ci.item.source_key,
        ci.item.code,
        ci.item.description,
        ci.item.unit,
        String(ci.item.category || "MATERIAL"),
        qty,
        ci.effectiveUnitPrice
      );
    }
  }

  return classifyRows(Array.from(acc.values()));
}
