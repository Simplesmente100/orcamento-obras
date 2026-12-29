import Decimal from "decimal.js";
import type { PriceBaseDataset } from "../types";
import { normalizeUnit } from "./autoAudit";

export type MatchType = "EXATA" | "SUGERIDA" | "SOMENTE_A" | "SOMENTE_B";

export interface BaseComparisonRow {
  kind: "INSUMO" | "COMPOSICAO";
  matchType: MatchType;
  similarityScore: number; // 1 for exact, 0..1 for suggested, 0 for unmatched
  codeA: string | null;
  codeB: string | null;
  descriptionA: string | null;
  descriptionB: string | null;
  unitA: string | null;
  unitB: string | null;
  priceA: string | null;
  priceB: string | null;
  diffBrl: string | null;
  diffPercent: number | null;
}

export interface CoefficientDiffItem {
  compositionCodeA: string;
  compositionCodeB: string;
  compositionDescription: string;
  itemCode: string;
  itemDescription: string;
  unit: string;
  status: "SOMENTE_A" | "SOMENTE_B" | "COEF_DIFERENTE" | "IGUAL";
  coeffA: string | null;
  coeffB: string | null;
  diffPercent: number | null;
}

export interface BaseComparisonStats {
  totalRows: number;
  exactMatches: number;
  suggestedMatches: number;
  onlyACount: number;
  onlyBCount: number;
  higherInBCount: number;
  lowerInBCount: number;
  equalPriceCount: number;
  meanDiffPercent: number | null;
  medianDiffPercent: number | null;
  minDiffPercent: number | null;
  maxDiffPercent: number | null;
  compositionsWithCoeffDiffs: number;
}

export interface BaseComparisonReport {
  baseALabel: string;
  baseBLabel: string;
  baseAKey: string;
  baseBKey: string;
  itemRows: BaseComparisonRow[];
  compositionRows: BaseComparisonRow[];
  coefficientDiffs: CoefficientDiffItem[];
  stats: BaseComparisonStats;
  generatedAt: string;
}

const STOPWORDS = new Set(["de", "da", "do", "das", "dos", "em", "para", "com", "sem", "por", "e", "a", "o", "as", "os", "na", "no", "nas", "nos", "ou"]);

export function tokenizeNormalized(text: string): Set<string> {
  const clean = text
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
  const tokens = clean.split(/\s+/).filter((t) => t.length >= 2 && !STOPWORDS.has(t));
  return new Set(tokens);
}

export function jaccardSimilarity(a: Set<string>, b: Set<string>): number {
  if (a.size === 0 || b.size === 0) return 0;
  let inter = 0;
  for (const t of a) if (b.has(t)) inter++;
  const union = a.size + b.size - inter;
  return union > 0 ? inter / union : 0;
}

interface FlatEntry {
  code: string;
  description: string;
  unit: string;
  normUnit: string;
  tokens: Set<string>;
  price: string | null;
}

function buildPriceMap(entries: Array<{ code: string; price: string | null }>): Map<string, string | null> {
  const m = new Map<string, string | null>();
  for (const e of entries) {
    if (!m.has(e.code) || (e.price !== null && e.price !== "")) m.set(e.code, e.price);
  }
  return m;
}

function computeDiff(priceA: string | null, priceB: string | null): { diffBrl: string | null; diffPercent: number | null } {
  if (!priceA || !priceB) return { diffBrl: null, diffPercent: null };
  try {
    const a = new Decimal(priceA);
    const b = new Decimal(priceB);
    const diff = b.minus(a);
    const pct = a.gt(0) ? Number(diff.div(a).times(100).toFixed(2)) : null;
    return { diffBrl: diff.toDecimalPlaces(2).toFixed(2), diffPercent: pct };
  } catch {
    return { diffBrl: null, diffPercent: null };
  }
}

function matchLists(
  kind: "INSUMO" | "COMPOSICAO",
  listA: FlatEntry[],
  listB: FlatEntry[],
  minSimilarity: number
): BaseComparisonRow[] {
  const bByCode = new Map<string, FlatEntry>();
  for (const b of listB) bByCode.set(b.code, b);

  const usedB = new Set<string>();
  const unmatchedA: FlatEntry[] = [];
  const rows: BaseComparisonRow[] = [];

  // 1. Exact code matches
  for (const a of listA) {
    const b = bByCode.get(a.code);
    if (b) {
      usedB.add(b.code);
      const { diffBrl, diffPercent } = computeDiff(a.price, b.price);
      rows.push({
        kind, matchType: "EXATA", similarityScore: 1,
        codeA: a.code, codeB: b.code, descriptionA: a.description, descriptionB: b.description,
        unitA: a.unit, unitB: b.unit, priceA: a.price, priceB: b.price, diffBrl, diffPercent,
      });
    } else {
      unmatchedA.push(a);
    }
  }

  // 2. Suggested matches by normalized description + compatible unit (indexed by normUnit for speed)
  const unmatchedBByUnit = new Map<string, FlatEntry[]>();
  for (const b of listB) {
    if (usedB.has(b.code)) continue;
    const arr = unmatchedBByUnit.get(b.normUnit) ?? [];
    arr.push(b);
    unmatchedBByUnit.set(b.normUnit, arr);
  }

  for (const a of unmatchedA) {
    const candidates = unmatchedBByUnit.get(a.normUnit) ?? [];
    // Cap candidate scan to keep very large bases snappy
    let best: { entry: FlatEntry; score: number } | null = null;
    const scanLimit = Math.min(candidates.length, 400);
    for (let i = 0; i < scanLimit; i++) {
      const c = candidates[i];
      if (usedB.has(c.code)) continue;
      const score = jaccardSimilarity(a.tokens, c.tokens);
      if (score >= minSimilarity && (!best || score > best.score)) {
        best = { entry: c, score };
      }
    }
    if (best) {
      usedB.add(best.entry.code);
      const { diffBrl, diffPercent } = computeDiff(a.price, best.entry.price);
      rows.push({
        kind, matchType: "SUGERIDA", similarityScore: Number(best.score.toFixed(3)),
        codeA: a.code, codeB: best.entry.code, descriptionA: a.description, descriptionB: best.entry.description,
        unitA: a.unit, unitB: best.entry.unit, priceA: a.price, priceB: best.entry.price, diffBrl, diffPercent,
      });
    } else {
      rows.push({
        kind, matchType: "SOMENTE_A", similarityScore: 0,
        codeA: a.code, codeB: null, descriptionA: a.description, descriptionB: null,
        unitA: a.unit, unitB: null, priceA: a.price, priceB: null, diffBrl: null, diffPercent: null,
      });
    }
  }

  // 3. Remaining only in B
  for (const b of listB) {
    if (usedB.has(b.code)) continue;
    rows.push({
      kind, matchType: "SOMENTE_B", similarityScore: 0,
      codeA: null, codeB: b.code, descriptionA: null, descriptionB: b.description,
      unitA: null, unitB: b.unit, priceA: null, priceB: b.price, diffBrl: null, diffPercent: null,
    });
  }

  return rows;
}

export function comparePriceBases(
  baseA: PriceBaseDataset,
  baseB: PriceBaseDataset,
  options?: { minSimilarity?: number; maxRowsPerKind?: number }
): BaseComparisonReport {
  const minSimilarity = options?.minSimilarity ?? 0.5;
  const maxRows = options?.maxRowsPerKind ?? 5000;

  const itemPricesA = buildPriceMap(baseA.item_prices.map((p) => ({ code: p.code, price: p.unit_price })));
  const itemPricesB = buildPriceMap(baseB.item_prices.map((p) => ({ code: p.code, price: p.unit_price })));
  const compPricesA = buildPriceMap(baseA.composition_prices.map((p) => ({ code: p.code, price: p.base_unit_cost })));
  const compPricesB = buildPriceMap(baseB.composition_prices.map((p) => ({ code: p.code, price: p.base_unit_cost })));

  const itemsA: FlatEntry[] = baseA.items.slice(0, maxRows).map((i) => ({
    code: i.code, description: i.description, unit: i.unit, normUnit: normalizeUnit(i.unit),
    tokens: tokenizeNormalized(i.description), price: itemPricesA.get(i.code) ?? null,
  }));
  const itemsB: FlatEntry[] = baseB.items.slice(0, maxRows).map((i) => ({
    code: i.code, description: i.description, unit: i.unit, normUnit: normalizeUnit(i.unit),
    tokens: tokenizeNormalized(i.description), price: itemPricesB.get(i.code) ?? null,
  }));

  const compsA: FlatEntry[] = baseA.compositions.slice(0, maxRows).map((c) => ({
    code: c.code, description: c.description, unit: c.unit, normUnit: normalizeUnit(c.unit),
    tokens: tokenizeNormalized(c.description), price: compPricesA.get(c.code) ?? null,
  }));
  const compsB: FlatEntry[] = baseB.compositions.slice(0, maxRows).map((c) => ({
    code: c.code, description: c.description, unit: c.unit, normUnit: normalizeUnit(c.unit),
    tokens: tokenizeNormalized(c.description), price: compPricesB.get(c.code) ?? null,
  }));

  const itemRows = matchLists("INSUMO", itemsA, itemsB, minSimilarity);
  const compositionRows = matchLists("COMPOSICAO", compsA, compsB, minSimilarity);

  // Coefficient comparison for matched compositions
  const cpuMapA = new Map<string, typeof baseA.composition_items>();
  for (const ci of baseA.composition_items) {
    const arr = cpuMapA.get(ci.composition_code) ?? [];
    arr.push(ci);
    cpuMapA.set(ci.composition_code, arr);
  }
  const cpuMapB = new Map<string, typeof baseB.composition_items>();
  for (const ci of baseB.composition_items) {
    const arr = cpuMapB.get(ci.composition_code) ?? [];
    arr.push(ci);
    cpuMapB.set(ci.composition_code, arr);
  }

  const coefficientDiffs: CoefficientDiffItem[] = [];
  const compsWithDiffs = new Set<string>();

  for (const row of compositionRows) {
    if (!row.codeA || !row.codeB) continue;
    const listA = cpuMapA.get(row.codeA) ?? [];
    const listB = cpuMapB.get(row.codeB) ?? [];
    if (listA.length === 0 && listB.length === 0) continue;

    const mapB = new Map<string, (typeof listB)[number]>();
    for (const b of listB) mapB.set(b.item_code, b);
    const seenB = new Set<string>();

    for (const a of listA) {
      const b = mapB.get(a.item_code);
      if (!b) {
        compsWithDiffs.add(row.codeA);
        coefficientDiffs.push({
          compositionCodeA: row.codeA, compositionCodeB: row.codeB,
          compositionDescription: row.descriptionA || row.descriptionB || "",
          itemCode: a.item_code, itemDescription: a.description, unit: a.unit,
          status: "SOMENTE_A", coeffA: a.coefficient, coeffB: null, diffPercent: null,
        });
      } else {
        seenB.add(b.item_code);
        const na = Number(a.coefficient);
        const nb = Number(b.coefficient);
        const isDiff = Math.abs(na - nb) > 1e-6;
        if (isDiff) compsWithDiffs.add(row.codeA);
        const pct = na > 0 ? Number((((nb - na) / na) * 100).toFixed(2)) : null;
        coefficientDiffs.push({
          compositionCodeA: row.codeA, compositionCodeB: row.codeB,
          compositionDescription: row.descriptionA || row.descriptionB || "",
          itemCode: a.item_code, itemDescription: a.description, unit: a.unit,
          status: isDiff ? "COEF_DIFERENTE" : "IGUAL",
          coeffA: a.coefficient, coeffB: b.coefficient, diffPercent: pct,
        });
      }
    }

    for (const b of listB) {
      if (seenB.has(b.item_code)) continue;
      compsWithDiffs.add(row.codeA);
      coefficientDiffs.push({
        compositionCodeA: row.codeA, compositionCodeB: row.codeB,
        compositionDescription: row.descriptionA || row.descriptionB || "",
        itemCode: b.item_code, itemDescription: b.description, unit: b.unit,
        status: "SOMENTE_B", coeffA: null, coeffB: b.coefficient, diffPercent: null,
      });
    }
  }

  // Statistics across all rows
  const allRows = [...compositionRows, ...itemRows];
  const pcts = allRows.map((r) => r.diffPercent).filter((v): v is number => v !== null).sort((a, b) => a - b);
  const meanDiffPercent = pcts.length > 0 ? Number((pcts.reduce((s, v) => s + v, 0) / pcts.length).toFixed(2)) : null;
  const medianDiffPercent = pcts.length > 0 ? Number((pcts.length % 2 === 1 ? pcts[(pcts.length - 1) / 2] : (pcts[pcts.length / 2 - 1] + pcts[pcts.length / 2]) / 2).toFixed(2)) : null;

  const stats: BaseComparisonStats = {
    totalRows: allRows.length,
    exactMatches: allRows.filter((r) => r.matchType === "EXATA").length,
    suggestedMatches: allRows.filter((r) => r.matchType === "SUGERIDA").length,
    onlyACount: allRows.filter((r) => r.matchType === "SOMENTE_A").length,
    onlyBCount: allRows.filter((r) => r.matchType === "SOMENTE_B").length,
    higherInBCount: pcts.filter((v) => v > 0.01).length,
    lowerInBCount: pcts.filter((v) => v < -0.01).length,
    equalPriceCount: pcts.filter((v) => Math.abs(v) <= 0.01).length,
    meanDiffPercent,
    medianDiffPercent,
    minDiffPercent: pcts.length > 0 ? pcts[0] : null,
    maxDiffPercent: pcts.length > 0 ? pcts[pcts.length - 1] : null,
    compositionsWithCoeffDiffs: compsWithDiffs.size,
  };

  return {
    baseALabel: baseA.label,
    baseBLabel: baseB.label,
    baseAKey: baseA.datasetKey || baseA.source_key,
    baseBKey: baseB.datasetKey || baseB.source_key,
    itemRows,
    compositionRows,
    coefficientDiffs,
    stats,
    generatedAt: new Date().toISOString(),
  };
}