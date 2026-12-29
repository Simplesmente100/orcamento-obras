import type {
  Budget,
  BudgetCompletionStatus,
  BudgetLineItem,
  BudgetStage,
} from "../types";
import type { CloudBudgetRecord } from "./saasEngine";
import { evaluateBudgetEngine } from "./budgetEngine";
import { normalizeMeasurementsList } from "./measurements";
import { normalizePriceHistory } from "./priceHistory";
import { MAX_CLOUD_THUMBNAIL_CHARS } from "./rdoPhotoStore";

export interface CloudBudgetSyncItemPayload {
  id: string;
  name: string;
  uf: string;
  default_source_key: string;
  default_regime: string;
  version: number;
  payload: Budget & {
    bdi_padrao: string;
    bdi_diferenciado: string;
    sync_contract_version: string;
    engine_totals: {
      total_without_bdi: string;
      total_bdi: string;
      total_with_bdi: string;
      item_count: number;
      manual_price_count: number;
    };
  };
}

function normalizeLineItemForCloud(item: BudgetLineItem): BudgetLineItem {
  const history = normalizePriceHistory(item.priceHistory);
  return {
    ...item,
    baseUnitPrice: item.baseUnitPrice ?? null,
    manualUnitPrice: item.manualUnitPrice ?? null,
    priceStatus: item.priceStatus ?? "MISSING",
    useDifferentiatedBdi: Boolean(item.useDifferentiatedBdi),
    quantity: item.quantity ?? "0",
    ...(history.length > 0 ? { priceHistory: history } : item.priceHistory ? { priceHistory: [] } : {}),
  };
}

function normalizeStageForCloud(stage: BudgetStage): BudgetStage {
  return {
    ...stage,
    id: stage.id,
    name: stage.name,
    order: stage.order,
    parentId: stage.parentId ?? null,
    items: Array.isArray(stage.items) ? stage.items.map(normalizeLineItemForCloud) : [],
  };
}

function sanitizeRdoForCloud(entries: Budget["rdoEntries"]): Budget["rdoEntries"] {
  if (!Array.isArray(entries)) return entries;
  return entries.map((rdo) => ({
    ...rdo,
    photos: (rdo.photos ?? []).map((p) => ({
      ...p,
      // Full compressed photos stay in local IndexedDB (orcaobras_media_v1) to fit Neon Free
      dataUrl: p.cloudUrl ? "" : p.storedInIdb ? "" : p.dataUrl.length > MAX_CLOUD_THUMBNAIL_CHARS ? "" : p.dataUrl,
      thumbnailDataUrl:
        p.thumbnailDataUrl && p.thumbnailDataUrl.length <= MAX_CLOUD_THUMBNAIL_CHARS
          ? p.thumbnailDataUrl
          : undefined,
      storedInIdb: p.storedInIdb ?? (p.dataUrl.length > MAX_CLOUD_THUMBNAIL_CHARS ? true : undefined),
    })),
  }));
}

function normalizeCompletionStatus(
  value: unknown
): BudgetCompletionStatus | undefined {
  if (value === "DRAFT" || value === "READY" || value === "FINALIZED") {
    return value;
  }
  return undefined;
}

/**
 * Converte um Budget do frontend para o contrato explícito de sincronização com o backend FastAPI.
 * Usa o motor único (evaluateBudgetEngine) e preserva fielmente baseUnitPrice, manualUnitPrice,
 * priceHistory, completionStatus, bdiPadrao, bdiDiferenciado, stages, items e msProjectSchedule.
 */
export function toCloudBudgetPayload(budget: Budget): CloudBudgetSyncItemPayload {
  const normalizedStages = (budget.stages ?? []).map(normalizeStageForCloud);
  const normalizedBudget: Budget = {
    ...budget,
    stages: normalizedStages,
    rdoEntries: sanitizeRdoForCloud(budget.rdoEntries),
    completionStatus: normalizeCompletionStatus(budget.completionStatus) ?? "DRAFT",
    finalizedAt: budget.finalizedAt ?? null,
    finalizedBy: budget.finalizedBy ?? null,
  };

  const engine = evaluateBudgetEngine(normalizedBudget, [], {
    includeAbc: false,
    includeIntegrity: false,
    includeCompositions: false,
  });

  return {
    id: budget.id,
    name: budget.name,
    uf: budget.uf || budget.defaultRegion || "CE",
    default_source_key: budget.defaultSourceKey || "sinapi",
    default_regime: budget.defaultRegime || "SEM_DESONERACAO",
    version: budget.cloudVersion ?? 0,
    payload: {
      ...normalizedBudget,
      bdiPadrao: budget.bdiPadrao,
      bdiDiferenciado: budget.bdiDiferenciado,
      bdi_padrao: budget.bdiPadrao,
      bdi_diferenciado: budget.bdiDiferenciado,
      sync_contract_version: "2.1",
      engine_totals: {
        total_without_bdi: engine.totals.direct.toFixed(2),
        total_bdi: engine.totals.bdi.toFixed(2),
        total_with_bdi: engine.totals.sale.toFixed(2),
        item_count: engine.totals.itemCount,
        manual_price_count: engine.totals.manualPriceCount,
      },
    },
  };
}

/**
 * Reconstrói um Budget do frontend a partir do registro devolvido pelo backend.
 * Garante round-trip fiel sem perder manualUnitPrice, priceHistory, completionStatus,
 * baseUnitPrice, BDI ou cronograma MS Project.
 */
export function fromCloudBudgetPayload(
  record: CloudBudgetRecord & {
    uf?: string;
    default_source_key?: string;
    default_regime?: string;
  },
  syncedAt?: string
): Budget {
  const raw = (record.payload ?? {}) as Partial<Budget> & Record<string, unknown>;
  const stages = Array.isArray(raw.stages) ? raw.stages.map(normalizeStageForCloud) : [];
  const measurements = normalizeMeasurementsList(Array.isArray(raw.measurements) ? raw.measurements : []);

  const bdiPadrao =
    typeof raw.bdiPadrao === "string"
      ? raw.bdiPadrao
      : typeof raw.bdi_padrao === "string" || typeof raw.bdi_padrao === "number"
        ? String(raw.bdi_padrao)
        : "22.12";

  const bdiDiferenciado =
    typeof raw.bdiDiferenciado === "string"
      ? raw.bdiDiferenciado
      : typeof raw.bdi_diferenciado === "string" || typeof raw.bdi_diferenciado === "number"
        ? String(raw.bdi_diferenciado)
        : "14.02";

  const completionStatus = normalizeCompletionStatus(raw.completionStatus);

  return {
    ...(raw as Budget),
    id: record.id,
    name: raw.name || record.name,
    uf: raw.uf || record.uf || "CE",
    defaultSourceKey: raw.defaultSourceKey || record.default_source_key || "sinapi",
    defaultRegime: (raw.defaultRegime || record.default_regime || "SEM_DESONERACAO") as Budget["defaultRegime"],
    bdiPadrao,
    bdiDiferenciado,
    stages,
    measurements,
    ...(completionStatus ? { completionStatus } : {}),
    finalizedAt: typeof raw.finalizedAt === "string" ? raw.finalizedAt : null,
    finalizedBy: typeof raw.finalizedBy === "string" ? raw.finalizedBy : null,
    cloudVersion: record.version,
    cloudSyncedAt: syncedAt ?? record.updated_at,
  };
}
