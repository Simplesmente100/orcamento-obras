import type {
  Budget,
  BudgetLineItem,
  PriceChangeRecord,
} from "../types";
import { Decimal, tryDecimal } from "./decimal";

export interface ManualPriceChangeInput {
  newPrice: string;
  changedBy: string;
  justification: string;
  referenceSource: string;
  changedAt?: string;
}

export interface RestoreOfficialPriceInput {
  changedBy: string;
  justification?: string;
  referenceSource?: string;
  changedAt?: string;
}

export interface ManualPriceItemEntry {
  stageId: string;
  stageName: string;
  item: BudgetLineItem;
  officialPrice: Decimal | null;
  currentManualPrice: Decimal | null;
  deltaValue: Decimal | null;
  deltaPercent: Decimal | null;
  isCurrentlyManual: boolean;
  latestRecord: PriceChangeRecord | null;
  history: PriceChangeRecord[];
}

export interface ManualPriceSummary {
  /** Itens com preço manual ativo ou histórico de alterações */
  items: ManualPriceItemEntry[];
  /** Total de itens atualmente com preço manual ativo */
  activeManualCount: number;
  /** Total de registros de alteração em todo o orçamento */
  totalChangeRecords: number;
}

function generateChangeId(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return "pch-" + crypto.randomUUID();
  }
  return "pch-" + Date.now() + "-" + Math.random().toString(36).slice(2, 8);
}

export function buildDefaultReferenceSource(item: BudgetLineItem): string {
  const parts = [
    item.source_key ? item.source_key.toUpperCase() : "BASE",
    item.reference_key || "",
    item.region || "",
  ].filter(Boolean);
  return parts.join(" ");
}

/**
 * Aplica alteração de preço manual em um item do orçamento, registrando trilha
 * completa com preço original, novo preço, autor, data/hora, justificativa e fonte.
 */
export function applyManualPriceChange(
  item: BudgetLineItem,
  input: ManualPriceChangeInput
): BudgetLineItem {
  const parsedNew = tryDecimal(input.newPrice);
  if (parsedNew === null || !parsedNew.isFinite() || parsedNew.lt(0)) {
    throw new Error("Preço manual inválido: informe um valor numérico maior ou igual a zero.");
  }

  const normalizedNew = parsedNew.toFixed(2);
  const originalPrice = item.manualUnitPrice ?? item.baseUnitPrice ?? null;
  const changedAt = input.changedAt ?? new Date().toISOString();
  const changedBy = (input.changedBy || "usuario@local").trim();
  const justification = (input.justification || "").trim() || "Ajuste manual de preço unitário";
  const referenceSource = (input.referenceSource || "").trim() || "Cotação / ajuste manual";

  const record: PriceChangeRecord = {
    id: generateChangeId(),
    originalPrice,
    newPrice: normalizedNew,
    changedAt,
    changedBy,
    justification,
    referenceSource,
    action: "MANUAL_OVERRIDE",
  };

  const prevHistory = Array.isArray(item.priceHistory) ? item.priceHistory : [];

  return {
    ...item,
    manualUnitPrice: normalizedNew,
    priceHistory: [...prevHistory, record],
  };
}

/**
 * Restaura o preço oficial da base em 1 clique, limpando manualUnitPrice
 * e registrando o evento RESTORE_OFFICIAL no histórico do item.
 */
export function restoreOfficialPrice(
  item: BudgetLineItem,
  input: RestoreOfficialPriceInput
): BudgetLineItem {
  const originalPrice = item.manualUnitPrice ?? item.baseUnitPrice ?? null;
  const changedAt = input.changedAt ?? new Date().toISOString();
  const changedBy = (input.changedBy || "usuario@local").trim();
  const justification =
    (input.justification || "").trim() || "Restaurado para o preço oficial da base";
  const referenceSource =
    (input.referenceSource || "").trim() || buildDefaultReferenceSource(item);

  const record: PriceChangeRecord = {
    id: generateChangeId(),
    originalPrice,
    newPrice: null,
    changedAt,
    changedBy,
    justification,
    referenceSource,
    action: "RESTORE_OFFICIAL",
  };

  const prevHistory = Array.isArray(item.priceHistory) ? item.priceHistory : [];

  return {
    ...item,
    manualUnitPrice: null,
    priceHistory: [...prevHistory, record],
  };
}

/**
 * Normaliza o histórico de preços de um item (para persistência/sync).
 */
export function normalizePriceHistory(
  history: PriceChangeRecord[] | undefined | null
): PriceChangeRecord[] {
  if (!Array.isArray(history)) return [];
  return history
    .filter((r): r is PriceChangeRecord => Boolean(r && typeof r === "object"))
    .map((r, idx) => ({
      id: typeof r.id === "string" && r.id ? r.id : "pch-norm-" + idx,
      originalPrice: r.originalPrice != null ? String(r.originalPrice) : null,
      newPrice: r.newPrice != null ? String(r.newPrice) : null,
      changedAt: typeof r.changedAt === "string" && r.changedAt ? r.changedAt : new Date(0).toISOString(),
      changedBy: typeof r.changedBy === "string" && r.changedBy ? r.changedBy : "usuario@local",
      justification: typeof r.justification === "string" ? r.justification : "",
      referenceSource: typeof r.referenceSource === "string" ? r.referenceSource : "",
      action: r.action === "RESTORE_OFFICIAL" ? "RESTORE_OFFICIAL" : "MANUAL_OVERRIDE",
    }));
}

/**
 * Consolida todos os itens com preço manual ativo ou histórico de alterações no orçamento.
 */
export function getManualPriceSummary(budget: Budget): ManualPriceSummary {
  const entries: ManualPriceItemEntry[] = [];
  let activeManualCount = 0;
  let totalChangeRecords = 0;

  for (const stage of budget.stages ?? []) {
    for (const item of stage.items ?? []) {
      const history = normalizePriceHistory(item.priceHistory);
      const manualDec = tryDecimal(item.manualUnitPrice);
      const isCurrentlyManual = manualDec !== null;

      if (!isCurrentlyManual && history.length === 0) continue;

      if (isCurrentlyManual) activeManualCount += 1;
      totalChangeRecords += history.length;

      const officialDec = tryDecimal(item.baseUnitPrice);
      let deltaValue: Decimal | null = null;
      let deltaPercent: Decimal | null = null;

      if (isCurrentlyManual && officialDec !== null) {
        deltaValue = manualDec.minus(officialDec);
        if (officialDec.gt(0)) {
          deltaPercent = deltaValue
            .div(officialDec)
            .mul(100)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
        }
      }

      entries.push({
        stageId: stage.id,
        stageName: stage.name,
        item,
        officialPrice: officialDec,
        currentManualPrice: manualDec,
        deltaValue,
        deltaPercent,
        isCurrentlyManual,
        latestRecord: history.length > 0 ? history[history.length - 1] : null,
        history,
      });
    }
  }

  return {
    items: entries,
    activeManualCount,
    totalChangeRecords,
  };
}
