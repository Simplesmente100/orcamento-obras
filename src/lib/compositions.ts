import type {
  CompositionItem,
  PriceBaseDataset,
  PriceStatus,
  RegimeType,
} from "../types";
import { d, Decimal, tryDecimal } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";

export interface CompositionTreeNode {
  item: CompositionItem;
  depth: number;
  unitCost: Decimal | null;
  priceStatus: PriceStatus;
  partialCost: Decimal;
  isCycle: boolean;
  children: CompositionTreeNode[];
}

export interface CompositionTreeResult {
  compositionCode: string;
  referenceKey: string;
  nodes: CompositionTreeNode[];
  calculatedUnitCost: Decimal;
  hasMissingPrices: boolean;
  hasCycle: boolean;
  cyclePath: string[];
}

/**
 * Checks whether adding candidateChildCode as a child of parentCode would create a circular reference.
 */
export function wouldCreateCycle(
  items: CompositionItem[],
  parentCode: string,
  candidateChildCode: string,
  referenceKey: string
): boolean {
  if (parentCode === candidateChildCode) return true;

  const adj = new Map<string, string[]>();
  for (const ci of items) {
    if (ci.reference_key !== referenceKey) continue;
    if (ci.item_type !== "COMPOSICAO") continue;
    const list = adj.get(ci.composition_code) ?? [];
    list.push(ci.item_code);
    adj.set(ci.composition_code, list);
  }

  const visited = new Set<string>();
  const stack = [candidateChildCode];

  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur === parentCode) return true;
    if (visited.has(cur)) continue;
    visited.add(cur);
    const next = adj.get(cur) ?? [];
    for (const n of next) {
      stack.push(n);
    }
  }

  return false;
}

/**
 * Resolves a composition recursively (multi-level tree) with cycle detection and exact Decimal.js bottom-up cost calculation.
 */
export function resolveCompositionTree(
  base: PriceBaseDataset,
  compositionCode: string,
  referenceKey: string,
  region: string,
  regime: RegimeType | string,
  maxDepth = 15
): CompositionTreeResult {
  const compItemsByCode = new Map<string, CompositionItem[]>();
  for (const ci of base.composition_items) {
    if (ci.reference_key !== referenceKey) continue;
    const list = compItemsByCode.get(ci.composition_code) ?? [];
    list.push(ci);
    compItemsByCode.set(ci.composition_code, list);
  }
  for (const list of compItemsByCode.values()) {
    list.sort((a, b) => a.sequence_no - b.sequence_no);
  }

  const itemPriceMap = new Map<string, { price: string | null; status: string }>();
  for (const ip of base.item_prices) {
    if (ip.reference_key === referenceKey && ip.region === region && ip.regime === regime) {
      itemPriceMap.set(ip.code, { price: ip.unit_price, status: String(ip.price_status) });
    }
  }

  const compPriceMap = new Map<string, { price: string | null; status: string }>();
  for (const cp of base.composition_prices) {
    if (cp.reference_key === referenceKey && cp.region === region && cp.regime === regime) {
      compPriceMap.set(cp.code, { price: cp.base_unit_cost, status: String(cp.price_status) });
    }
  }

  let hasMissingPrices = false;
  let hasCycle = false;
  let cyclePath: string[] = [];

  function expand(
    parentCode: string,
    depth: number,
    ancestors: string[]
  ): { nodes: CompositionTreeNode[]; total: Decimal } {
    const childrenItems = compItemsByCode.get(parentCode) ?? [];
    const nodes: CompositionTreeNode[] = [];
    let total = new Decimal(0);

    for (const ci of childrenItems) {
      const coeff = d(ci.coefficient);

      if (ci.item_type === "COMPOSICAO") {
        // Cycle detection
        if (ancestors.includes(ci.item_code) || depth >= maxDepth) {
          hasCycle = true;
          if (cyclePath.length === 0) {
            cyclePath = [...ancestors, ci.item_code];
          }
          nodes.push({
            item: ci,
            depth,
            unitCost: null,
            priceStatus: "MISSING",
            partialCost: new Decimal(0),
            isCycle: true,
            children: [],
          });
          continue;
        }

        const subItems = compItemsByCode.get(ci.item_code) ?? [];
        if (subItems.length > 0) {
          const subRes = expand(ci.item_code, depth + 1, [...ancestors, ci.item_code]);
          const unitCost = subRes.total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
          const partialCost = unitCost.mul(coeff).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
          total = total.plus(partialCost);
          nodes.push({
            item: ci,
            depth,
            unitCost,
            priceStatus: unitCost.isZero() ? "PUBLISHED_ZERO" : "AVAILABLE",
            partialCost: partialCost.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
            isCycle: false,
            children: subRes.nodes,
          });
          continue;
        }

        // Auxiliary composition without child breakdown in dataset: fall back to published price or explicit unit_price
        const explicit = tryDecimal(ci.unit_price);
        if (explicit !== null) {
          const partial = explicit.mul(coeff).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
          total = total.plus(partial);
          nodes.push({
            item: ci,
            depth,
            unitCost: explicit,
            priceStatus: explicit.isZero() ? "PUBLISHED_ZERO" : "AVAILABLE",
            partialCost: partial.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
            isCycle: false,
            children: [],
          });
          continue;
        }

        const cp = compPriceMap.get(ci.item_code);
        const st = normalizePriceStatus(cp?.status, cp?.price);
        const dec = st === "AVAILABLE" || st === "PUBLISHED_ZERO" ? tryDecimal(cp?.price) : null;
        if (dec === null) hasMissingPrices = true;
        const partial = dec !== null ? dec.mul(coeff).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : new Decimal(0);
        total = total.plus(partial);
        nodes.push({
          item: ci,
          depth,
          unitCost: dec,
          priceStatus: st,
          partialCost: partial.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
          isCycle: false,
          children: [],
        });
      } else {
        // Leaf INSUMO
        const explicit = tryDecimal(ci.unit_price);
        let unitCost: Decimal | null = explicit;
        let status: PriceStatus = "MISSING";

        if (explicit !== null) {
          status = explicit.isZero() ? "PUBLISHED_ZERO" : "AVAILABLE";
        } else {
          const ip = itemPriceMap.get(ci.item_code);
          status = normalizePriceStatus(ip?.status, ip?.price);
          if (status === "AVAILABLE" || status === "PUBLISHED_ZERO") {
            unitCost = tryDecimal(ip?.price);
          }
        }

        if (unitCost === null) hasMissingPrices = true;
        const partial = unitCost !== null ? unitCost.mul(coeff).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : new Decimal(0);
        total = total.plus(partial);

        nodes.push({
          item: ci,
          depth,
          unitCost,
          priceStatus: status,
          partialCost: partial.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
          isCycle: false,
          children: [],
        });
      }
    }

    return { nodes, total };
  }

  const root = expand(compositionCode, 0, [compositionCode]);

  return {
    compositionCode,
    referenceKey,
    nodes: root.nodes,
    calculatedUnitCost: root.total.toDecimalPlaces(2, Decimal.ROUND_HALF_UP),
    hasMissingPrices,
    hasCycle,
    cyclePath,
  };
}

/**
 * Recalculates all composition_prices in a custom base bottom-up using exact Decimal.js.
 */
export function recalculateCustomBaseCompositions(base: PriceBaseDataset): PriceBaseDataset {
  const refKey = base.references[0]?.reference_key ?? "PROPRIA|BR|ALL";
  const nextPrices = [...base.composition_prices];

  for (const comp of base.compositions) {
    const regions = base.regions.length > 0 ? base.regions : ["CE"];
    const regimes: RegimeType[] = base.regimes.length > 0 ? base.regimes : ["SEM_DESONERACAO"];

    for (const region of regions) {
      for (const regime of regimes) {
        const tree = resolveCompositionTree(base, comp.code, comp.reference_key || refKey, region, regime);
        if (tree.nodes.length === 0) continue; // Keep existing price if composition has no analytical items

        const costStr = tree.calculatedUnitCost.toFixed(2);
        const existingIdx = nextPrices.findIndex(
          (cp) =>
            cp.code === comp.code &&
            cp.reference_key === (comp.reference_key || refKey) &&
            cp.region === region &&
            cp.regime === regime
        );

        const updatedEntry = {
          reference_key: comp.reference_key || refKey,
          code: comp.code,
          region,
          regime,
          locality_key: "",
          locality: region,
          base_unit_cost: costStr,
          currency: "BRL",
          price_status: tree.calculatedUnitCost.isZero() ? ("PUBLISHED_ZERO" as PriceStatus) : ("AVAILABLE" as PriceStatus),
          as_percent: null,
        };

        if (existingIdx >= 0) {
          nextPrices[existingIdx] = updatedEntry;
        } else if (region === regions[0] && regime === regimes[0]) {
          nextPrices.push(updatedEntry);
        }
      }
    }
  }

  return {
    ...base,
    composition_prices: nextPrices,
  };
}
