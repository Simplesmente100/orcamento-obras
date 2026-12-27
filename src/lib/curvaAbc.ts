import type { Budget, CompositionItem, PriceBaseDataset } from "../types";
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
 * Explosão analítica recursiva multi-nível de insumos a partir das composições
 * da mesma fonte/referência/UF/regime, com proteção contra referências circulares.
 * Nunca mescla fontes diferentes automaticamente.
 */
export function calculateAbcInputs(budget: Budget, bases: PriceBaseDataset[]): AbcResult {
  const summary = calculateBudget(budget);
  const baseMap = new Map<string, PriceBaseDataset>();
  const compIndexByBase = new Map<string, Map<string, CompositionItem[]>>();

  for (const b of bases) {
    baseMap.set(b.source_key, b);
    const cMap = new Map<string, CompositionItem[]>();
    for (const ci of b.composition_items) {
      const k = `${ci.reference_key}::${ci.composition_code}`;
      const list = cMap.get(k) ?? [];
      list.push(ci);
      cMap.set(k, list);
    }
    compIndexByBase.set(b.source_key, cMap);
  }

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

  function explodeComposition(
    base: PriceBaseDataset,
    compIndex: Map<string, CompositionItem[]>,
    referenceKey: string,
    region: string,
    regime: string,
    compCode: string,
    parentQty: Decimal,
    visited: Set<string>,
    depth: number
  ): boolean {
    if (depth > 15 || visited.has(compCode)) return false;
    const children = compIndex.get(`${referenceKey}::${compCode}`) ?? [];
    if (children.length === 0) return false;

    const nextVisited = new Set(visited);
    nextVisited.add(compCode);

    for (const ch of children) {
      const childQty = parentQty.mul(d(ch.coefficient));
      if (ch.item_type === "COMPOSICAO") {
        const exploded = explodeComposition(
          base,
          compIndex,
          referenceKey,
          region,
          regime,
          ch.item_code,
          childQty,
          nextVisited,
          depth + 1
        );
        if (!exploded) {
          // Auxiliary composition without deeper analytical breakdown or blocked by cycle
          const explicit = tryDecimal(ch.unit_price);
          if (explicit !== null) {
            addInput(
              base.source_key,
              ch.item_code,
              ch.description,
              ch.unit,
              String(ch.category || "SERVICO"),
              childQty,
              explicit
            );
          } else {
            const cp = base.composition_prices.find(
              (p) =>
                p.code === ch.item_code &&
                p.reference_key === referenceKey &&
                p.region === region &&
                p.regime === regime
            );
            const st = normalizePriceStatus(cp?.price_status, cp?.base_unit_cost);
            const dec = st === "AVAILABLE" || st === "PUBLISHED_ZERO" ? tryDecimal(cp?.base_unit_cost) : null;
            if (dec !== null) {
              addInput(
                base.source_key,
                ch.item_code,
                ch.description,
                ch.unit,
                String(ch.category || "SERVICO"),
                childQty,
                dec
              );
            }
          }
        }
      } else {
        const explicit = tryDecimal(ch.unit_price);
        let unitPrice: Decimal | null = explicit;
        if (unitPrice === null) {
          const ip = base.item_prices.find(
            (p) =>
              p.code === ch.item_code &&
              p.reference_key === referenceKey &&
              p.region === region &&
              p.regime === regime
          );
          const st = normalizePriceStatus(ip?.price_status, ip?.unit_price);
          if (st === "AVAILABLE" || st === "PUBLISHED_ZERO") {
            unitPrice = tryDecimal(ip?.unit_price);
          }
        }
        if (unitPrice !== null) {
          const baseItem = base.items.find(
            (bi) => bi.code === ch.item_code && bi.reference_key === referenceKey
          );
          addInput(
            base.source_key,
            ch.item_code,
            baseItem?.description ?? ch.description,
            baseItem?.unit ?? ch.unit,
            String(baseItem?.category ?? ch.category ?? "MATERIAL"),
            childQty,
            unitPrice
          );
        }
      }
    }
    return true;
  }

  for (const ci of summary.flatItems) {
    const qty = d(ci.item.quantity);
    if (qty.lte(0)) continue;

    if (ci.item.kind === "INSUMO") {
      if (ci.effectiveUnitPrice !== null) {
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
      continue;
    }

    const base = baseMap.get(ci.item.source_key);
    const compIndex = compIndexByBase.get(ci.item.source_key);
    const exploded =
      base && compIndex
        ? explodeComposition(
            base,
            compIndex,
            ci.item.reference_key,
            ci.item.region,
            ci.item.regime,
            ci.item.code,
            qty,
            new Set<string>(),
            0
          )
        : false;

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
  }

  return classifyRows(Array.from(acc.values()));
}
