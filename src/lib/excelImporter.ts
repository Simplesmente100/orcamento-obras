import { d, tryDecimal } from "./decimal";
import { normalizePriceStatus } from "./priceStatus";
import type {
  BudgetLineItem,
  BudgetStage,
  CompositionItem,
  ItemKind,
  PriceBaseDataset,
  PriceStatus,
  RegimeType,
} from "../types";

export interface ParsedWorkbookData {
  fileName: string;
  sheetNames: string[];
  sheets: Record<string, (string | number | null)[][]>;
}

export interface ColumnMapping {
  headerRowIndex: number;
  itemPathCol: number | null;
  sourceCol: number | null;
  codeCol: number | null;
  descriptionCol: number | null;
  unitCol: number | null;
  quantityCol: number | null;
  unitPriceCol: number | null;
  bdiCol: number | null;
  kindCol: number | null;
}

export type ReconciliationStatus =
  | "MATCHED_EXACT"
  | "MATCHED_PRICE_DIFF"
  | "MATCHED_MISSING_PRICE"
  | "NOT_FOUND";

export interface ImportedRowPreview {
  rowIndex: number;
  rowType: "STAGE" | "ITEM";
  itemPath: string;
  parentPath: string | null;
  level: number;
  sourceKey: string;
  code: string;
  description: string;
  unit: string;
  quantity: string;
  sheetUnitPrice: string | null;
  baseUnitPrice: string | null;
  basePriceStatus: PriceStatus;
  reconciliation: ReconciliationStatus;
  matchedKind: ItemKind;
  matchedReferenceKey: string;
  matchedRegion: string;
  matchedRegime: RegimeType;
  priceDiffPercent: string | null;
  useDifferentiatedBdi: boolean;
}

export interface ImportBudgetPreview {
  rows: ImportedRowPreview[];
  stagesCount: number;
  itemsCount: number;
  matchedCount: number;
  priceDiffCount: number;
  notFoundCount: number;
  missingPriceCount: number;
  warnings: string[];
}

export interface ImportBudgetOptions {
  defaultSourceKey: string;
  defaultReferenceKey: string;
  defaultRegion: string;
  defaultRegime: RegimeType;
  priceStrategy: "KEEP_SHEET" | "ADOPT_BASE";
  bases: PriceBaseDataset[];
}

export function parseDecimalValue(raw: unknown): string | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "number") {
    if (!Number.isFinite(raw)) return null;
    return d(raw).toString();
  }
  const s0 = String(raw).trim();
  if (!s0) return null;
  // Remove currency symbols, spaces, percent
  let s = s0.replace(/[R$\s%]/g, "");
  if (!s || s === "-" || s === "—") return null;

  // Handle Brazilian format vs US format:
  // If both "." and "," exist: whichever is last is the decimal separator
  const lastComma = s.lastIndexOf(",");
  const lastDot = s.lastIndexOf(".");
  if (lastComma >= 0 && lastDot >= 0) {
    if (lastComma > lastDot) {
      // 1.234,56 -> 1234.56
      s = s.replace(/\./g, "").replace(",", ".");
    } else {
      // 1,234.56 -> 1234.56
      s = s.replace(/,/g, "");
    }
  } else if (lastComma >= 0) {
    // 1234,56 -> 1234.56 (in PT-BR spreadsheets comma is decimal)
    s = s.replace(",", ".");
  } else if (lastDot >= 0) {
    // Only dots present: distinguish PT-BR thousands separators ("1.500", "12.345.678") from decimals ("0.500", "12.34")
    const dotCount = (s.match(/\./g) || []).length;
    if (dotCount > 1 && /^-?\d{1,3}(\.\d{3})+$/.test(s)) {
      s = s.replace(/\./g, "");
    } else if (dotCount === 1 && /^-?[1-9]\d{0,2}\.\d{3}$/.test(s)) {
      s = s.replace(".", "");
    }
  }

  const parsed = tryDecimal(s);
  return parsed ? parsed.toString() : null;
}

export async function parseSpreadsheetBuffer(
  data: ArrayBuffer | Uint8Array,
  fileName: string
): Promise<ParsedWorkbookData> {
  const { readSafeWorkbook } = await import("./safeSpreadsheet");
  const wb = await readSafeWorkbook(data, { fileName });
  return {
    fileName,
    sheetNames: wb.sheetNames,
    sheets: wb.sheetsAoa,
  };
}

function normHeader(val: unknown): string {
  return String(val ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9% ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function detectHeaderAndColumns(
  rows: (string | number | null)[][]
): ColumnMapping {
  const maxScan = Math.min(rows.length, 30);
  let bestRow = 0;
  let bestScore = -1;
  let bestMap: ColumnMapping = {
    headerRowIndex: 0,
    itemPathCol: null,
    sourceCol: null,
    codeCol: null,
    descriptionCol: null,
    unitCol: null,
    quantityCol: null,
    unitPriceCol: null,
    bdiCol: null,
    kindCol: null,
  };

  for (let r = 0; r < maxScan; r++) {
    const row = rows[r] ?? [];
    const candidate: ColumnMapping = {
      headerRowIndex: r,
      itemPathCol: null,
      sourceCol: null,
      codeCol: null,
      descriptionCol: null,
      unitCol: null,
      quantityCol: null,
      unitPriceCol: null,
      bdiCol: null,
      kindCol: null,
    };
    let score = 0;

    for (let c = 0; c < row.length; c++) {
      const h = normHeader(row[c]);
      if (!h) continue;

      if (
        candidate.itemPathCol === null &&
        (h === "item" || h === "eap" || h === "wbs" || h.startsWith("item ") || h === "estrutura")
      ) {
        candidate.itemPathCol = c;
        score += 2;
      } else if (
        candidate.sourceCol === null &&
        (h === "fonte" || h === "banco" || h === "base" || h === "origem")
      ) {
        candidate.sourceCol = c;
        score += 2;
      } else if (
        candidate.codeCol === null &&
        (h === "codigo" || h === "cod" || h.startsWith("codigo ") || h === "code")
      ) {
        candidate.codeCol = c;
        score += 3;
      } else if (
        candidate.descriptionCol === null &&
        (h.includes("descricao") || h.includes("especificacao") || h === "servico" || h === "discriminacao")
      ) {
        candidate.descriptionCol = c;
        score += 3;
      } else if (
        candidate.unitCol === null &&
        (h === "und" || h === "un" || h === "unid" || h === "unidade" || h === "unit")
      ) {
        candidate.unitCol = c;
        score += 2;
      } else if (
        candidate.quantityCol === null &&
        (h === "qtd" || h === "qtde" || h === "quant" || h.includes("quantidade"))
      ) {
        candidate.quantityCol = c;
        score += 3;
      } else if (
        candidate.unitPriceCol === null &&
        ((h.includes("preco") || h.includes("valor") || h.includes("custo")) &&
          (h.includes("unit") || h.includes("s bdi") || h.includes("sem bdi")) &&
          !h.includes("c bdi") &&
          !h.includes("com bdi") &&
          !h.includes("total"))
      ) {
        candidate.unitPriceCol = c;
        score += 3;
      } else if (
        candidate.unitPriceCol === null &&
        (h === "valor unitario" || h === "preco unitario" || h === "custo unitario" || h === "preco" || h === "valor unit")
      ) {
        candidate.unitPriceCol = c;
        score += 2;
      } else if (candidate.bdiCol === null && (h === "bdi" || h.includes("bdi %") || h.includes("bdi"))) {
        candidate.bdiCol = c;
        score += 1;
      } else if (candidate.kindCol === null && (h === "tipo" || h === "classe" || h === "natureza")) {
        candidate.kindCol = c;
        score += 1;
      }
    }

    if (score > bestScore) {
      bestScore = score;
      bestRow = r;
      bestMap = candidate;
    }
  }

  bestMap.headerRowIndex = bestRow;
  return bestMap;
}

function cleanCodePath(raw: unknown): string {
  const s = String(raw ?? "").trim().replace(/\.$/, "");
  if (!s) return "";
  // Keep numeric dot paths like "1", "1.1", "01.02.003"
  if (/^\d+(\.\d+)*$/.test(s)) {
    return s
      .split(".")
      .map((part) => String(parseInt(part, 10)))
      .join(".");
  }
  return s;
}

function getParentPath(path: string): string | null {
  if (!path || !path.includes(".")) return null;
  const parts = path.split(".");
  parts.pop();
  return parts.join(".");
}

function isStopRow(description: string): boolean {
  const norm = normHeader(description);
  return (
    norm.startsWith("total geral") ||
    norm.startsWith("total sem bdi") ||
    norm.startsWith("total com bdi") ||
    norm.startsWith("total do orcamento") ||
    norm.startsWith("valor global") ||
    norm.startsWith("subtotal geral")
  );
}

function normalizeSourceKey(raw: string, fallback: string, bases: PriceBaseDataset[]): string {
  const cleaned = raw.trim().toLowerCase().replace(/[^a-z0-9_]/g, "");
  if (!cleaned) return fallback;
  const found = bases.find(
    (b) =>
      b.source_key.toLowerCase() === cleaned ||
      b.label.toLowerCase().includes(cleaned)
  );
  if (found) return found.source_key;
  if (cleaned.includes("sinapi")) return "sinapi";
  if (cleaned.includes("seinfra")) return "seinfra_ce";
  if (cleaned.includes("sicro")) return "sicro";
  if (cleaned.includes("orse")) return "orse";
  if (cleaned.includes("prop") || cleaned.includes("custom")) return "propria";
  return cleaned;
}

function reconcileWithBases(
  code: string,
  sourceKey: string,
  options: ImportBudgetOptions
): {
  status: ReconciliationStatus;
  kind: ItemKind;
  unitPrice: string | null;
  priceStatus: PriceStatus;
  referenceKey: string;
  region: string;
  regime: RegimeType;
  matchedUnit?: string;
} {
  const codeStr = code.trim();
  if (!codeStr) {
    return {
      status: "NOT_FOUND",
      kind: "COMPOSICAO",
      unitPrice: null,
      priceStatus: "MISSING",
      referenceKey: options.defaultReferenceKey,
      region: options.defaultRegion,
      regime: options.defaultRegime,
    };
  }

  // Prefer the dataset matching sourceKey; do NOT merge sources automatically
  const targetBase = options.bases.find(
    (b) => b.source_key.toLowerCase() === sourceKey.toLowerCase()
  );
  if (!targetBase) {
    return {
      status: "NOT_FOUND",
      kind: "COMPOSICAO",
      unitPrice: null,
      priceStatus: "MISSING",
      referenceKey: options.defaultReferenceKey,
      region: options.defaultRegion,
      regime: options.defaultRegime,
    };
  }

  // Pick matching reference_key or latest reference in that base
  const refObj =
    targetBase.references.find((r) => r.reference_key === options.defaultReferenceKey) ??
    targetBase.references[0];
  const refKey = refObj?.reference_key ?? options.defaultReferenceKey;
  const region = targetBase.regions.includes(options.defaultRegion)
    ? options.defaultRegion
    : targetBase.regions[0] ?? options.defaultRegion;
  const regime = targetBase.regimes.includes(options.defaultRegime)
    ? options.defaultRegime
    : targetBase.regimes[0] ?? options.defaultRegime;

  // Check compositions first
  const comp = targetBase.compositions.find(
    (c) => String(c.code).trim() === codeStr && (!refKey || c.reference_key === refKey)
  ) ?? targetBase.compositions.find((c) => String(c.code).trim() === codeStr);

  if (comp) {
    const cp =
      targetBase.composition_prices.find(
        (p) =>
          String(p.code).trim() === codeStr &&
          p.reference_key === comp.reference_key &&
          p.region === region &&
          p.regime === regime
      ) ??
      targetBase.composition_prices.find(
        (p) => String(p.code).trim() === codeStr && p.reference_key === comp.reference_key
      );
    const pStatus = normalizePriceStatus(cp?.price_status, cp?.base_unit_cost ?? null);
    return {
      status: cp?.base_unit_cost != null ? "MATCHED_EXACT" : "MATCHED_MISSING_PRICE",
      kind: "COMPOSICAO",
      unitPrice: cp?.base_unit_cost ?? null,
      priceStatus: pStatus,
      referenceKey: comp.reference_key,
      region: cp?.region ?? region,
      regime: (cp?.regime as RegimeType) ?? regime,
      matchedUnit: comp.unit,
    };
  }

  // Check items (insumos)
  const item = targetBase.items.find(
    (it) => String(it.code).trim() === codeStr && (!refKey || it.reference_key === refKey)
  ) ?? targetBase.items.find((it) => String(it.code).trim() === codeStr);

  if (item) {
    const ip =
      targetBase.item_prices.find(
        (p) =>
          String(p.code).trim() === codeStr &&
          p.reference_key === item.reference_key &&
          p.region === region &&
          p.regime === regime
      ) ??
      targetBase.item_prices.find(
        (p) => String(p.code).trim() === codeStr && p.reference_key === item.reference_key
      );
    const pStatus = normalizePriceStatus(ip?.price_status, ip?.unit_price ?? null);
    return {
      status: ip?.unit_price != null ? "MATCHED_EXACT" : "MATCHED_MISSING_PRICE",
      kind: "INSUMO",
      unitPrice: ip?.unit_price ?? null,
      priceStatus: pStatus,
      referenceKey: item.reference_key,
      region: ip?.region ?? region,
      regime: (ip?.regime as RegimeType) ?? regime,
      matchedUnit: item.unit,
    };
  }

  return {
    status: "NOT_FOUND",
    kind: "COMPOSICAO",
    unitPrice: null,
    priceStatus: "MISSING",
    referenceKey: refKey,
    region,
    regime,
  };
}

export function previewBudgetImport(
  rows: (string | number | null)[][],
  mapping: ColumnMapping,
  options: ImportBudgetOptions
): ImportBudgetPreview {
  const result: ImportedRowPreview[] = [];
  const warnings: string[] = [];

  if (mapping.descriptionCol === null) {
    warnings.push("Selecione a coluna de Descrição para iniciar a pré-visualização.");
    return {
      rows: [],
      stagesCount: 0,
      itemsCount: 0,
      matchedCount: 0,
      priceDiffCount: 0,
      notFoundCount: 0,
      missingPriceCount: 0,
      warnings,
    };
  }

  let stagesCount = 0;
  let itemsCount = 0;
  let matchedCount = 0;
  let priceDiffCount = 0;
  let notFoundCount = 0;
  let missingPriceCount = 0;

  for (let r = mapping.headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((cell) => cell === null || String(cell).trim() === "")) continue;

    const description = String(row[mapping.descriptionCol] ?? "").trim();
    if (!description || isStopRow(description)) continue;

    const rawPath = mapping.itemPathCol !== null ? cleanCodePath(row[mapping.itemPathCol]) : "";
    const code = mapping.codeCol !== null ? String(row[mapping.codeCol] ?? "").trim() : "";
    const unit = mapping.unitCol !== null ? String(row[mapping.unitCol] ?? "").trim() : "";
    const qtyStr = mapping.quantityCol !== null ? parseDecimalValue(row[mapping.quantityCol]) : null;
    const priceStr = mapping.unitPriceCol !== null ? parseDecimalValue(row[mapping.unitPriceCol]) : null;
    const rawSource = mapping.sourceCol !== null ? String(row[mapping.sourceCol] ?? "").trim() : "";
    const bdiStr = mapping.bdiCol !== null ? parseDecimalValue(row[mapping.bdiCol]) : null;

    // Heuristic for STAGE vs ITEM:
    // A row is a STAGE if it has no code AND no unit AND no quantity
    const isStage = !code && !unit && qtyStr === null;

    if (isStage) {
      const level = rawPath ? rawPath.split(".").length : 1;
      const parentPath = getParentPath(rawPath);
      stagesCount++;
      result.push({
        rowIndex: r,
        rowType: "STAGE",
        itemPath: rawPath || String(stagesCount),
        parentPath,
        level,
        sourceKey: options.defaultSourceKey,
        code: "",
        description,
        unit: "",
        quantity: "0",
        sheetUnitPrice: null,
        baseUnitPrice: null,
        basePriceStatus: "MISSING",
        reconciliation: "NOT_FOUND",
        matchedKind: "COMPOSICAO",
        matchedReferenceKey: options.defaultReferenceKey,
        matchedRegion: options.defaultRegion,
        matchedRegime: options.defaultRegime,
        priceDiffPercent: null,
        useDifferentiatedBdi: false,
      });
      continue;
    }

    const sourceKey = normalizeSourceKey(rawSource, options.defaultSourceKey, options.bases);
    const rec = reconcileWithBases(code, sourceKey, options);

    let reconciliation: ReconciliationStatus = rec.status;
    let priceDiffPercent: string | null = null;

    if (rec.status === "MATCHED_EXACT" && rec.unitPrice !== null && priceStr !== null) {
      const baseP = d(rec.unitPrice);
      const sheetP = d(priceStr);
      const diff = sheetP.minus(baseP).abs();
      if (diff.gt(d("0.01"))) {
        reconciliation = "MATCHED_PRICE_DIFF";
        priceDiffCount++;
        if (baseP.gt(0)) {
          priceDiffPercent = sheetP.minus(baseP).div(baseP).times(100).toFixed(2);
        }
      } else {
        matchedCount++;
      }
    } else if (rec.status === "MATCHED_EXACT") {
      matchedCount++;
    } else if (rec.status === "MATCHED_MISSING_PRICE") {
      missingPriceCount++;
    } else {
      notFoundCount++;
    }

    const parentPath = getParentPath(rawPath);
    itemsCount++;
    result.push({
      rowIndex: r,
      rowType: "ITEM",
      itemPath: rawPath,
      parentPath,
      level: rawPath ? rawPath.split(".").length : 2,
      sourceKey,
      code: code || `IMP-${itemsCount}`,
      description,
      unit: unit || rec.matchedUnit || "un",
      quantity: qtyStr ?? "1",
      sheetUnitPrice: priceStr,
      baseUnitPrice: rec.unitPrice,
      basePriceStatus:
        options.priceStrategy === "ADOPT_BASE"
          ? rec.priceStatus
          : priceStr !== null
          ? d(priceStr).eq(0)
            ? "PUBLISHED_ZERO"
            : "AVAILABLE"
          : rec.priceStatus,
      reconciliation,
      matchedKind: rec.kind,
      matchedReferenceKey: rec.referenceKey,
      matchedRegion: rec.region,
      matchedRegime: rec.regime,
      priceDiffPercent,
      useDifferentiatedBdi: bdiStr !== null && d(bdiStr).lt(d("18")),
    });
  }

  if (itemsCount === 0) {
    warnings.push("Nenhum item de serviço ou insumo foi identificado com o mapeamento atual.");
  }
  if (notFoundCount > 0) {
    warnings.push(`${notFoundCount} item(ns) não encontrado(s) nas bases carregadas — serão mantidos com o preço da planilha ou marcados como Sem Custo.`);
  }
  if (priceDiffCount > 0) {
    warnings.push(`${priceDiffCount} item(ns) com divergência de preço entre a planilha e a base oficial.`);
  }

  return {
    rows: result,
    stagesCount,
    itemsCount,
    matchedCount,
    priceDiffCount,
    notFoundCount,
    missingPriceCount,
    warnings,
  };
}

export function buildStagesFromImport(
  preview: ImportBudgetPreview,
  options: ImportBudgetOptions
): BudgetStage[] {
  const stages: BudgetStage[] = [];
  const stageByPath = new Map<string, BudgetStage>();
  let currentStage: BudgetStage | null = null;
  let orderCounter = 1;

  const ensureDefaultStage = (): BudgetStage => {
    if (!currentStage) {
      const st: BudgetStage = {
        id: `st-imp-${Date.now()}-${orderCounter++}`,
        parentId: null,
        name: "SERVIÇOS IMPORTADOS",
        order: stages.length + 1,
        items: [],
      };
      stages.push(st);
      currentStage = st;
    }
    return currentStage;
  };

  for (const row of preview.rows) {
    if (row.rowType === "STAGE") {
      const parentStage = row.parentPath ? stageByPath.get(row.parentPath) ?? null : null;
      const st: BudgetStage = {
        id: `st-imp-${Date.now()}-${orderCounter++}`,
        parentId: parentStage ? parentStage.id : null,
        name: row.description,
        order: stages.length + 1,
        items: [],
      };
      stages.push(st);
      if (row.itemPath) {
        stageByPath.set(row.itemPath, st);
      }
      currentStage = st;
    } else {
      const targetStage =
        (row.parentPath ? stageByPath.get(row.parentPath) : null) ??
        ensureDefaultStage();

      const adoptBase =
        options.priceStrategy === "ADOPT_BASE" && row.baseUnitPrice !== null;

      const finalUnitPrice = adoptBase
        ? row.baseUnitPrice
        : row.sheetUnitPrice ?? row.baseUnitPrice;

      const finalPriceStatus: PriceStatus = adoptBase
        ? row.basePriceStatus
        : finalUnitPrice !== null
        ? d(finalUnitPrice).eq(0)
          ? "PUBLISHED_ZERO"
          : "AVAILABLE"
        : "MISSING";

      const lineItem: BudgetLineItem = {
        id: `it-imp-${Date.now()}-${orderCounter++}`,
        kind: row.matchedKind,
        source_key: row.sourceKey,
        reference_key: row.matchedReferenceKey,
        region: row.matchedRegion,
        regime: row.matchedRegime,
        code: String(row.code),
        description: row.description,
        unit: row.unit,
        quantity: row.quantity,
        baseUnitPrice: row.baseUnitPrice ?? finalUnitPrice,
        priceStatus: finalPriceStatus,
        manualUnitPrice:
          !adoptBase &&
          row.sheetUnitPrice !== null &&
          row.baseUnitPrice !== null &&
          !d(row.sheetUnitPrice).eq(d(row.baseUnitPrice))
            ? row.sheetUnitPrice
            : null,
        useDifferentiatedBdi: row.useDifferentiatedBdi,
      };
      targetStage.items.push(lineItem);
    }
  }

  return stages;
}

/**
 * Imports compositions directly into the user's Custom Base (Base Própria).
 * Rows with code + description + unit + price become compositions (or composition items if grouped).
 */
export function importCompositionsToCustomBase(
  rows: (string | number | null)[][],
  mapping: ColumnMapping,
  customBase: PriceBaseDataset
): { updatedBase: PriceBaseDataset; importedCount: number } {
  if (mapping.descriptionCol === null) {
    return { updatedBase: customBase, importedCount: 0 };
  }

  const refKey = customBase.references[0]?.reference_key ?? "PROPRIA_2026";
  const region = customBase.regions[0] ?? "BR";
  const existingCodes = new Set(customBase.compositions.map((c) => String(c.code)));

  const newComps = [...customBase.compositions];
  const newPrices = [...customBase.composition_prices];
  const newCompItems: CompositionItem[] = [...customBase.composition_items];
  let importedCount = 0;

  for (let r = mapping.headerRowIndex + 1; r < rows.length; r++) {
    const row = rows[r];
    if (!row || row.every((c) => c === null || String(c).trim() === "")) continue;
    const desc = String(row[mapping.descriptionCol] ?? "").trim();
    if (!desc || isStopRow(desc)) continue;

    const unit = mapping.unitCol !== null ? String(row[mapping.unitCol] ?? "").trim() : "";
    const price = mapping.unitPriceCol !== null ? parseDecimalValue(row[mapping.unitPriceCol]) : null;
    if (!unit && price === null) continue; // skip stage headers

    const rawCode =
      mapping.codeCol !== null ? String(row[mapping.codeCol] ?? "").trim() : "";
    const code = rawCode || `CPU-IMP-${String(newComps.length + 1).padStart(3, "0")}`;
    if (existingCodes.has(code)) continue;
    existingCodes.add(code);

    newComps.push({
      reference_key: refKey,
      code,
      description: desc,
      description_norm: desc.toLowerCase(),
      unit: unit || "un",
      category: "IMPORTADA",
      status: "ACTIVE",
    });

    const pStatus: PriceStatus =
      price === null ? "MISSING" : d(price).eq(0) ? "PUBLISHED_ZERO" : "AVAILABLE";

    for (const regime of customBase.regimes) {
      newPrices.push({
        reference_key: refKey,
        code,
        region,
        regime,
        base_unit_cost: price,
        currency: "BRL",
        price_status: pStatus,
      });
    }

    importedCount++;
  }

  return {
    updatedBase: {
      ...customBase,
      compositions: newComps,
      composition_prices: newPrices,
      composition_items: newCompItems,
    },
    importedCount,
  };
}
