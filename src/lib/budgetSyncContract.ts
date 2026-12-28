import type { Budget, BudgetLineItem, BudgetStage } from "../types";
import type { CloudBudgetRecord } from "./saasEngine";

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
  };
}

function normalizeLineItemForCloud(item: BudgetLineItem): BudgetLineItem {
  return {
    ...item,
    baseUnitPrice: item.baseUnitPrice ?? null,
    manualUnitPrice: item.manualUnitPrice ?? null,
    priceStatus: item.priceStatus ?? "MISSING",
    useDifferentiatedBdi: Boolean(item.useDifferentiatedBdi),
    quantity: item.quantity ?? "0",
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

/**
 * Converte um Budget do frontend para o contrato explícito de sincronização com o backend FastAPI.
 * Preserva fielmente baseUnitPrice, manualUnitPrice, priceStatus, bdiPadrao, bdiDiferenciado,
 * useDifferentiatedBdi, quantity, stages, items e msProjectSchedule.
 */
export function toCloudBudgetPayload(budget: Budget): CloudBudgetSyncItemPayload {
  const normalizedStages = (budget.stages ?? []).map(normalizeStageForCloud);

  return {
    id: budget.id,
    name: budget.name,
    uf: budget.uf || budget.defaultRegion || "CE",
    default_source_key: budget.defaultSourceKey || "sinapi",
    default_regime: budget.defaultRegime || "SEM_DESONERACAO",
    version: budget.cloudVersion ?? 0,
    payload: {
      ...budget,
      stages: normalizedStages,
      bdiPadrao: budget.bdiPadrao,
      bdiDiferenciado: budget.bdiDiferenciado,
      bdi_padrao: budget.bdiPadrao,
      bdi_diferenciado: budget.bdiDiferenciado,
      sync_contract_version: "1.1",
    },
  };
}

/**
 * Reconstrói um Budget do frontend a partir do registro devolvido pelo backend.
 * Garante round-trip fiel sem perder manualUnitPrice, baseUnitPrice, BDI ou cronograma MS Project.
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
    cloudVersion: record.version,
    cloudSyncedAt: syncedAt ?? record.updated_at,
  };
}
