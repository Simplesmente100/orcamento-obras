import type { ItemKind, PriceBaseDataset } from "../types";
import { d, normSearch } from "./decimal";
import {
  formatRegimeLabel,
  getDatasetKey,
  resolveOriginType,
} from "./universalBaseImporter";

export interface ReferenceSnapshotOption {
  /** Unique snapshot identifier: datasetKey + reference_key */
  snapshotId: string;
  datasetKey: string;
  source_key: string;
  label: string;
  reference_key: string;
  reference_code: string;
  uf: string;
  regime: string;
  origin_type: "OFFICIAL" | "DEMO" | "USER_IMPORT";
  imported_at: string;
  dataset: PriceBaseDataset;
}

export type ComparisonRowStatus =
  | "INCREASED"
  | "DECREASED"
  | "UNCHANGED"
  | "NEW"
  | "REMOVED";

export interface ReferenceComparisonRow {
  kind: ItemKind;
  code: string;
  description: string;
  unit: string;
  category: string;
  priceA: number | null;
  priceB: number | null;
  absDelta: number | null;
  pctDelta: number | null;
  status: ComparisonRowStatus;
}

export interface CompareReferencesOptions {
  referenceKeyA?: string;
  referenceKeyB?: string;
  region?: string;
  regime?: string;
  kind?: "ALL" | ItemKind;
  search?: string;
  topLimit?: number;
}

export interface ReferenceComparisonResult {
  labelA: string;
  labelB: string;
  referenceKeyA: string;
  referenceKeyB: string;
  region: string;
  regime: string;
  commonCount: number;
  newCount: number;
  removedCount: number;
  increasedCount: number;
  decreasedCount: number;
  unchangedCount: number;
  averagePctChange: number;
  rows: ReferenceComparisonRow[];
  newItems: ReferenceComparisonRow[];
  removedItems: ReferenceComparisonRow[];
  topIncreases: ReferenceComparisonRow[];
  topDecreases: ReferenceComparisonRow[];
}

/**
 * Extracts all selectable reference snapshots across all bases (both multi-reference
 * datasets and separately imported per-reference datasets) without losing history.
 */
export function listReferenceSnapshots(
  bases: PriceBaseDataset[]
): ReferenceSnapshotOption[] {
  const snapshots: ReferenceSnapshotOption[] = [];
  for (const ds of bases) {
    const datasetKey = getDatasetKey(ds);
    const origin_type = resolveOriginType(ds);
    const refs =
      ds.references.length > 0
        ? ds.references
        : [
            {
              reference_key: ds.reference_code ?? "default",
              reference_code: ds.reference_code ?? "Referência",
              region: ds.uf ?? ds.regions[0] ?? "BR",
              regime: ds.regime ?? ds.regimes[0] ?? "ALL",
              imported_at: ds.importedAt ?? "",
              status: origin_type,
            },
          ];

    for (const ref of refs) {
      const uf = ds.uf ?? ref.region ?? ds.regions[0] ?? "BR";
      const regime = ds.regime ?? ref.regime ?? ds.regimes[0] ?? "ALL";
      snapshots.push({
        snapshotId: `${datasetKey}@@${ref.reference_key}`,
        datasetKey,
        source_key: ds.source_key,
        label: `${ds.source_key.toUpperCase()} | ${uf} | ${ref.reference_code} | ${formatRegimeLabel(regime)}`,
        reference_key: ref.reference_key,
        reference_code: ref.reference_code,
        uf,
        regime,
        origin_type,
        imported_at: ref.imported_at || ds.importedAt || "",
        dataset: ds,
      });
    }
  }
  return snapshots;
}

interface ExtractedEntry {
  kind: ItemKind;
  code: string;
  description: string;
  unit: string;
  category: string;
  price: number | null;
}

function extractEntries(
  dataset: PriceBaseDataset,
  referenceKey: string,
  region?: string,
  regime?: string,
  kindFilter: "ALL" | ItemKind = "ALL"
): Map<string, ExtractedEntry> {
  const map = new Map<string, ExtractedEntry>();

  const matchesPriceFilter = (pRegion: string, pRegime: string) => {
    const regOk = !region || region === "ALL" || pRegion === region;
    const regimeOk = !regime || regime === "ALL" || pRegime === regime;
    return regOk && regimeOk;
  };

  if (kindFilter === "ALL" || kindFilter === "INSUMO") {
    const priceByCode = new Map<string, number>();
    for (const p of dataset.item_prices) {
      if (referenceKey && p.reference_key !== referenceKey) continue;
      if (p.unit_price === null || p.unit_price === "") continue;
      if (matchesPriceFilter(p.region, String(p.regime))) {
        const val = d(p.unit_price).toNumber();
        if (Number.isFinite(val)) priceByCode.set(p.code, val);
      }
    }
    // Fallback if strict region/regime had no rows for a code: accept any price in that ref
    for (const p of dataset.item_prices) {
      if (referenceKey && p.reference_key !== referenceKey) continue;
      if (priceByCode.has(p.code)) continue;
      if (p.unit_price === null || p.unit_price === "") continue;
      const val = d(p.unit_price).toNumber();
      if (Number.isFinite(val)) priceByCode.set(p.code, val);
    }

    for (const it of dataset.items) {
      if (referenceKey && it.reference_key !== referenceKey) continue;
      const key = `INSUMO::${it.code}`;
      map.set(key, {
        kind: "INSUMO",
        code: it.code,
        description: it.description,
        unit: it.unit,
        category: String(it.category || "OUTROS"),
        price: priceByCode.has(it.code) ? priceByCode.get(it.code)! : null,
      });
    }
  }

  if (kindFilter === "ALL" || kindFilter === "COMPOSICAO") {
    const priceByCode = new Map<string, number>();
    for (const p of dataset.composition_prices) {
      if (referenceKey && p.reference_key !== referenceKey) continue;
      if (p.base_unit_cost === null || p.base_unit_cost === "") continue;
      if (matchesPriceFilter(p.region, String(p.regime))) {
        const val = d(p.base_unit_cost).toNumber();
        if (Number.isFinite(val)) priceByCode.set(p.code, val);
      }
    }
    for (const p of dataset.composition_prices) {
      if (referenceKey && p.reference_key !== referenceKey) continue;
      if (priceByCode.has(p.code)) continue;
      if (p.base_unit_cost === null || p.base_unit_cost === "") continue;
      const val = d(p.base_unit_cost).toNumber();
      if (Number.isFinite(val)) priceByCode.set(p.code, val);
    }

    for (const comp of dataset.compositions) {
      if (referenceKey && comp.reference_key !== referenceKey) continue;
      const key = `COMPOSICAO::${comp.code}`;
      map.set(key, {
        kind: "COMPOSICAO",
        code: comp.code,
        description: comp.description,
        unit: comp.unit,
        category: String(comp.category || "SERVICO"),
        price: priceByCode.has(comp.code) ? priceByCode.get(comp.code)! : null,
      });
    }
  }

  return map;
}

/**
 * Compares two reference datasets (or two competence keys inside the same dataset)
 * and computes common items, new items, removed items, absolute & percentage variations,
 * top increases, top decreases, and average percentage change.
 */
export function compareReferences(
  baseA: PriceBaseDataset,
  baseB: PriceBaseDataset,
  options: CompareReferencesOptions = {}
): ReferenceComparisonResult {
  const refKeyA = options.referenceKeyA ?? baseA.references[0]?.reference_key ?? "";
  const refKeyB = options.referenceKeyB ?? baseB.references[0]?.reference_key ?? "";
  const region = options.region ?? "ALL";
  const regime = options.regime ?? "ALL";
  const kind = options.kind ?? "ALL";
  const searchNorm = options.search ? normSearch(options.search) : "";
  const topLimit = Math.max(1, options.topLimit ?? 10);

  const mapA = extractEntries(baseA, refKeyA, region, regime, kind);
  const mapB = extractEntries(baseB, refKeyB, region, regime, kind);

  const allKeys = new Set<string>([...mapA.keys(), ...mapB.keys()]);
  const rows: ReferenceComparisonRow[] = [];
  const newItems: ReferenceComparisonRow[] = [];
  const removedItems: ReferenceComparisonRow[] = [];

  let commonCount = 0;
  let increasedCount = 0;
  let decreasedCount = 0;
  let unchangedCount = 0;
  let pctSum = d(0);
  let pctCount = 0;

  for (const key of allKeys) {
    const a = mapA.get(key);
    const b = mapB.get(key);
    const sample = b ?? a!;

    if (searchNorm) {
      const hay = normSearch(`${sample.code} ${sample.description}`);
      if (!hay.includes(searchNorm)) continue;
    }

    if (!a && b) {
      const row: ReferenceComparisonRow = {
        kind: b.kind,
        code: b.code,
        description: b.description,
        unit: b.unit,
        category: b.category,
        priceA: null,
        priceB: b.price,
        absDelta: null,
        pctDelta: null,
        status: "NEW",
      };
      rows.push(row);
      newItems.push(row);
      continue;
    }

    if (a && !b) {
      const row: ReferenceComparisonRow = {
        kind: a.kind,
        code: a.code,
        description: a.description,
        unit: a.unit,
        category: a.category,
        priceA: a.price,
        priceB: null,
        absDelta: null,
        pctDelta: null,
        status: "REMOVED",
      };
      rows.push(row);
      removedItems.push(row);
      continue;
    }

    // Common item
    commonCount += 1;
    const pA = a!.price;
    const pB = b!.price;
    let absDelta: number | null = null;
    let pctDelta: number | null = null;
    let status: ComparisonRowStatus = "UNCHANGED";

    if (pA !== null && pB !== null) {
      const dA = d(pA);
      const dB = d(pB);
      const diff = dB.minus(dA);
      absDelta = Number(diff.toFixed(4));
      if (!dA.isZero()) {
        const pct = diff.div(dA).mul(100);
        pctDelta = Number(pct.toFixed(2));
        pctSum = pctSum.plus(pct);
        pctCount += 1;
      }
      if (diff.gt(0)) {
        status = "INCREASED";
        increasedCount += 1;
      } else if (diff.lt(0)) {
        status = "DECREASED";
        decreasedCount += 1;
      } else {
        status = "UNCHANGED";
        unchangedCount += 1;
      }
    } else {
      unchangedCount += 1;
    }

    rows.push({
      kind: b!.kind,
      code: b!.code,
      description: b!.description,
      unit: b!.unit,
      category: b!.category,
      priceA: pA,
      priceB: pB,
      absDelta,
      pctDelta,
      status,
    });
  }

  const topIncreases = rows
    .filter((r) => r.status === "INCREASED" && r.pctDelta !== null)
    .sort((x, y) => {
      const diff = (y.pctDelta ?? 0) - (x.pctDelta ?? 0);
      if (diff !== 0) return diff;
      return (y.absDelta ?? 0) - (x.absDelta ?? 0);
    })
    .slice(0, topLimit);

  const topDecreases = rows
    .filter((r) => r.status === "DECREASED" && r.pctDelta !== null)
    .sort((x, y) => {
      const diff = (x.pctDelta ?? 0) - (y.pctDelta ?? 0);
      if (diff !== 0) return diff;
      return (x.absDelta ?? 0) - (y.absDelta ?? 0);
    })
    .slice(0, topLimit);

  const averagePctChange =
    pctCount > 0 ? Number(pctSum.div(pctCount).toFixed(2)) : 0;

  return {
    labelA: `${baseA.label} (${refKeyA})`,
    labelB: `${baseB.label} (${refKeyB})`,
    referenceKeyA: refKeyA,
    referenceKeyB: refKeyB,
    region,
    regime,
    commonCount,
    newCount: newItems.length,
    removedCount: removedItems.length,
    increasedCount,
    decreasedCount,
    unchangedCount,
    averagePctChange,
    rows,
    newItems,
    removedItems,
    topIncreases,
    topDecreases,
  };
}
