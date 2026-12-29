import type { Budget, CompositionItem, PriceBaseDataset } from "../types";
import { calculateBudget } from "./budgetCalc";
import { d, Decimal, tryDecimal } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";

export type AbcClass = "A" | "B" | "C";

export interface AbcCompositeIdentity {
  source_key: string;
  code: string;
  reference_key?: string;
  region?: string;
  regime?: string;
  unit: string;
}

export interface AbcInputEntry {
  key?: string;
  source_key: string;
  code: string;
  reference_key?: string;
  region?: string;
  regime?: string;
  description: string;
  unit: string;
  category: string;
  quantity: Decimal;
  totalCost: Decimal;
}

export interface AbcRow {
  rank: number;
  key: string;
  source_key: string;
  code: string;
  reference_key: string;
  region: string;
  regime: string;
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
  zeroCostCount: number;
}

/**
 * Chave composta canônica de identidade do item na Curva ABC:
 * (source_key, code, reference_key, region/uf, regime, unit).
 * Impede mesclagem indevida de itens com mesmo código em bases, referências, UFs, regimes ou unidades distintas.
 */
export function buildAbcCompositeKey(identity: AbcCompositeIdentity): string {
  const norm = (v?: string) => String(v ?? "").trim().toUpperCase();
  return [
    norm(identity.source_key),
    norm(identity.code),
    norm(identity.reference_key),
    norm(identity.region),
    norm(identity.regime),
    norm(identity.unit),
  ].join("::");
}

/**
 * Função única e pura de cálculo e classificação da Curva ABC (usada pela UI, Excel e PDF).
 *
 * Regras determinísticas:
 * - Itens de custo zero (<= 0) são contabilizados em zeroCostCount e excluídos da curva Pareto.
 * - Ordenação determinística: custo total decrescente; em empates: source_key, code, unit, description crescentes.
 * - Cortes canônicos (idênticos às fórmulas do Excel):
 *   - Classe A: primeiro item (rank 1) ou % acumulado <= 80.00%
 *   - Classe B: % acumulado > 80.00% e <= 95.00%
 *   - Classe C: % acumulado > 95.00%
 */
export function computeAbcCurve(entries: AbcInputEntry[]): AbcResult {
  const zeroCostCount = entries.filter((e) => e.totalCost.lte(0)).length;
  const sorted = [...entries]
    .filter((e) => e.totalCost.gt(0))
    .sort((a, b) => {
      const cmpCost = b.totalCost.comparedTo(a.totalCost);
      if (cmpCost !== 0) return cmpCost;
      const cmpSrc = (a.source_key ?? "").localeCompare(b.source_key ?? "");
      if (cmpSrc !== 0) return cmpSrc;
      const cmpCode = (a.code ?? "").localeCompare(b.code ?? "");
      if (cmpCode !== 0) return cmpCode;
      const cmpUnit = (a.unit ?? "").localeCompare(b.unit ?? "");
      if (cmpUnit !== 0) return cmpUnit;
      return (a.description ?? "").localeCompare(b.description ?? "");
    });

  let grandTotal = new Decimal(0);
  for (const e of sorted) grandTotal = grandTotal.plus(e.totalCost);

  let cumulative = new Decimal(0);
  const counts = { A: 0, B: 0, C: 0 };

  const rows: AbcRow[] = sorted.map((e, idx) => {
    const pct = grandTotal.gt(0) ? e.totalCost.div(grandTotal).mul(100) : new Decimal(0);
    cumulative = cumulative.plus(pct);
    const cappedCum = Decimal.min(cumulative, new Decimal(100));
    const roundedCum = cappedCum.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

    let abcClass: AbcClass = "C";
    if (idx === 0 || roundedCum.lte(80)) {
      abcClass = "A";
    } else if (roundedCum.lte(95)) {
      abcClass = "B";
    }
    counts[abcClass] += 1;

    const unitPrice = e.quantity.gt(0)
      ? e.totalCost.div(e.quantity).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    const key =
      e.key ??
      buildAbcCompositeKey({
        source_key: e.source_key,
        code: e.code,
        reference_key: e.reference_key,
        region: e.region,
        regime: e.regime,
        unit: e.unit,
      });

    return {
      rank: idx + 1,
      key,
      source_key: e.source_key,
      code: e.code,
      reference_key: e.reference_key ?? "",
      region: e.region ?? "",
      regime: e.regime ?? "",
      description: e.description,
      unit: e.unit,
      category: e.category,
      quantity: e.quantity.toDecimalPlaces(4, Decimal.ROUND_HALF_UP),
      unitPrice,
      totalCost: e.totalCost.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      percent: pct.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
      cumulativePercent: roundedCum,
      abcClass,
    };
  });

  return {
    rows,
    totalCost: grandTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    counts,
    zeroCostCount,
  };
}

/**
 * Curva ABC de Serviços (itens diretos da planilha orçamentária, com BDI).
 */
export function calculateAbcServices(budget: Budget): AbcResult {
  const summary = calculateBudget(budget);
  const map = new Map<string, AbcInputEntry>();

  for (const ci of summary.flatItems) {
    const refKey = ci.item.reference_key || budget.defaultReferenceKey || "";
    const region = ci.item.region || budget.defaultRegion || budget.uf || "";
    const regime = String(ci.item.regime || budget.defaultRegime || "");
    const key = buildAbcCompositeKey({
      source_key: ci.item.source_key,
      code: ci.item.code,
      reference_key: refKey,
      region,
      regime,
      unit: ci.item.unit,
    });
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
        reference_key: refKey,
        region,
        regime,
        description: ci.item.description,
        unit: ci.item.unit,
        category: String(ci.item.category || "SERVICO"),
        quantity: qty,
        totalCost: ci.totalWithBdi,
      });
    }
  }

  return computeAbcCurve(Array.from(map.values()));
}

/**
 * Explosão analítica recursiva multi-nível de insumos a partir das composições
 * da mesma fonte/referência/UF/regime, com proteção contra referências circulares.
 * Nunca mescla fontes, referências, UFs, regimes ou unidades diferentes automaticamente.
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

  const acc = new Map<string, AbcInputEntry>();

  function addInput(
    source_key: string,
    code: string,
    reference_key: string,
    region: string,
    regime: string,
    description: string,
    unit: string,
    category: string,
    qty: Decimal,
    unitPrice: Decimal
  ) {
    const key = buildAbcCompositeKey({
      source_key,
      code,
      reference_key,
      region,
      regime,
      unit,
    });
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
        reference_key,
        region,
        regime,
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
          const explicit = tryDecimal(ch.unit_price);
          if (explicit !== null) {
            addInput(
              base.source_key,
              ch.item_code,
              referenceKey,
              region,
              regime,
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
                referenceKey,
                region,
                regime,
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
          const meta = base.items.find((i) => i.code === ch.item_code && i.reference_key === referenceKey);
          addInput(
            base.source_key,
            ch.item_code,
            referenceKey,
            region,
            regime,
            meta?.description || ch.description,
            meta?.unit || ch.unit,
            String(meta?.category || ch.category || "MATERIAL"),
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

    const refKey = ci.item.reference_key || budget.defaultReferenceKey || "";
    const region = ci.item.region || budget.defaultRegion || budget.uf || "";
    const regime = String(ci.item.regime || budget.defaultRegime || "");

    const base = baseMap.get(ci.item.source_key);
    const compIndex = compIndexByBase.get(ci.item.source_key);

    if (ci.item.kind === "COMPOSICAO" && base && compIndex) {
      const exploded = explodeComposition(
        base,
        compIndex,
        refKey,
        region,
        regime,
        ci.item.code,
        qty,
        new Set(),
        0
      );
      if (exploded) continue;
    }

    if (ci.effectiveUnitPrice !== null) {
      addInput(
        ci.item.source_key,
        ci.item.code,
        refKey,
        region,
        regime,
        ci.item.description,
        ci.item.unit,
        String(ci.item.category || (ci.item.kind === "INSUMO" ? "MATERIAL" : "SERVICO")),
        qty,
        ci.effectiveUnitPrice
      );
    }
  }

  return computeAbcCurve(Array.from(acc.values()));
}
