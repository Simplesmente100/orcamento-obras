/**
 * Seção 6 — Camada de Repositório Local Única (IndexedDB v2: orcaobras_repo_v2).
 *
 * Elimina divergências entre localStorage, IndexedDB e PostgreSQL:
 * - Fonte única local em IndexedDB (com migração automática e retrocompatível do localStorage v1).
 * - IDs estáveis (UUID) gerados no cliente para evitar duplicação.
 * - Metadados de sincronização por orçamento (syncEnabled, dirty, baseRevision, deletedAt, conflitos).
 * - Fila persistente de operações (outbox) com retry exponencial.
 * - Histórico local de revisões (com limite por orçamento) e snapshot de recuperação após falha.
 */
import type { Budget } from "../types";
import { notifyTabBudgetSaved } from "./tabSync";
import { evaluateBudgetEngine } from "./budgetEngine";

export const REPO_DB_NAME = "orcaobras_repo_v2";
export const REPO_DB_VERSION = 1;
export const LEGACY_LS_BUDGETS_KEY = "orcaobras_budgets_v1";
export const LEGACY_LS_MIGRATED_FLAG = "orcaobras_budgets_migrated_v2";
export const LEGACY_IDB_NAME = "orcaobras_app_state_v1";
export const RECOVERY_LS_EMERGENCY_KEY = "orcaobras_recovery_emergency_v2";
export const MAX_LOCAL_REVISIONS_PER_BUDGET = 25;

export interface ConflictDiffSummary {
  nameChanged: boolean;
  clientChanged: boolean;
  stageCountLocal: number;
  stageCountServer: number;
  itemCountLocal: number;
  itemCountServer: number;
  totalWithBdiLocal: number;
  totalWithBdiServer: number;
  totalDelta: number;
  localUpdatedAt: string;
  serverUpdatedAt: string;
  changedFields: string[];
}

export interface BudgetConflictRecord {
  budgetId: string;
  code: "VERSION_CONFLICT" | "DELETED_ON_SERVER";
  baseRevision: number;
  serverRevision: number;
  serverUpdatedAt: string;
  serverUpdatedBy: string | null;
  serverDeletedAt?: string | null;
  localBudget: Budget;
  serverBudget: Budget;
  diff: ConflictDiffSummary;
  detectedAt: string;
}

export interface BudgetSyncMeta {
  syncEnabled: boolean;
  dirty: boolean;
  baseRevision: number;
  localVersion: number;
  lastSyncedAt: string | null;
  deletedAt: string | null;
  lastError: string | null;
  conflict: BudgetConflictRecord | null;
  /** N8: há edição local ainda não confirmada pelo servidor (preservada ao excluir/restaurar). */
  unsyncedEdit?: boolean;
}

export interface StoredBudgetRecord {
  id: string;
  budget: Budget;
  meta: BudgetSyncMeta;
}

export type OutboxOperationKind = "upsert" | "delete" | "restore" | "purge";

export interface OutboxOperation {
  id: string;
  idempotencyKey: string;
  budgetId: string;
  kind: OutboxOperationKind;
  baseRevision: number;
  force?: boolean;
  createdAt: string;
  attempts: number;
  nextRetryAt: number;
  lastError: string | null;
}

export type LocalRevisionSource = "MANUAL" | "AUTO_SAVE" | "PRE_RESTORE" | "CONFLICT_BACKUP";

export interface LocalBudgetRevision {
  id: string;
  budgetId: string;
  version: number;
  revisionCode: string;
  source: LocalRevisionSource;
  label: string;
  notes: string;
  createdAt: string;
  totalDirect: number;
  totalWithBdi: number;
  stageCount: number;
  itemCount: number;
  budget: Budget;
}

export interface RecoverySnapshot {
  id: "active_draft";
  budgetId: string;
  budget: Budget;
  savedAt: string;
}

export function generateStableUuid(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
    return crypto.randomUUID();
  }
  const rand = () => Math.floor((1 + Math.random()) * 0x10000).toString(16).slice(1);
  return `${rand()}${rand()}-${rand()}-4${rand().slice(1)}-a${rand().slice(1)}-${rand()}${rand()}${rand()}`;
}

export function createDefaultSyncMeta(budget?: Partial<Budget>, syncEnabled = true): BudgetSyncMeta {
  const rev = typeof budget?.cloudVersion === "number" && budget.cloudVersion > 0 ? budget.cloudVersion : 0;
  return {
    syncEnabled,
    dirty: rev === 0,
    baseRevision: rev,
    localVersion: 1,
    lastSyncedAt: budget?.cloudSyncedAt ?? null,
    deletedAt: null,
    lastError: null,
    conflict: null,
  };
}

// Fallback em memória caso IndexedDB esteja bloqueado no navegador
const memStores = {
  budgets: new Map<string, StoredBudgetRecord>(),
  outbox: new Map<string, OutboxOperation>(),
  revisions: new Map<string, LocalBudgetRevision>(),
  recovery: new Map<string, RecoverySnapshot>(),
  meta: new Map<string, unknown>(),
};

let cachedDbPromise: Promise<IDBDatabase | null> | null = null;

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined";
}

function openRepoDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  if (cachedDbPromise) return cachedDbPromise;
  cachedDbPromise = new Promise<IDBDatabase | null>((resolve) => {
    try {
      const req = indexedDB.open(REPO_DB_NAME, REPO_DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("budgets")) {
          db.createObjectStore("budgets", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("outbox")) {
          const os = db.createObjectStore("outbox", { keyPath: "id" });
          os.createIndex("by_budget", "budgetId", { unique: false });
        }
        if (!db.objectStoreNames.contains("revisions")) {
          const rs = db.createObjectStore("revisions", { keyPath: "id" });
          rs.createIndex("by_budget", "budgetId", { unique: false });
        }
        if (!db.objectStoreNames.contains("recovery")) {
          db.createObjectStore("recovery", { keyPath: "id" });
        }
        if (!db.objectStoreNames.contains("meta")) {
          db.createObjectStore("meta", { keyPath: "key" });
        }
      };
      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          cachedDbPromise = null;
        };
        resolve(db);
      };
      req.onerror = () => {
        cachedDbPromise = null;
        resolve(null);
      };
    } catch {
      cachedDbPromise = null;
      resolve(null);
    }
  });
  return cachedDbPromise;
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function storeGetAll<T>(storeName: "budgets" | "outbox" | "revisions" | "recovery"): Promise<T[]> {
  const db = await openRepoDb();
  if (!db) {
    return Array.from((memStores[storeName] as Map<string, unknown>).values()) as T[];
  }
  const tx = db.transaction(storeName, "readonly");
  return idbReq<T[]>(tx.objectStore(storeName).getAll());
}

async function storeGet<T>(storeName: "budgets" | "outbox" | "revisions" | "recovery", key: string): Promise<T | null> {
  const db = await openRepoDb();
  if (!db) {
    return ((memStores[storeName] as Map<string, unknown>).get(key) as T | undefined) ?? null;
  }
  const tx = db.transaction(storeName, "readonly");
  const val = await idbReq<T | undefined>(tx.objectStore(storeName).get(key));
  return val ?? null;
}

async function storePut<T extends { id: string }>(
  storeName: "budgets" | "outbox" | "revisions" | "recovery",
  value: T
): Promise<void> {
  const db = await openRepoDb();
  if (!db) {
    (memStores[storeName] as Map<string, unknown>).set(value.id, structuredClone(value));
    return;
  }
  const tx = db.transaction(storeName, "readwrite");
  await idbReq(tx.objectStore(storeName).put(value));
}

async function storeDelete(
  storeName: "budgets" | "outbox" | "revisions" | "recovery",
  key: string
): Promise<void> {
  const db = await openRepoDb();
  if (!db) {
    (memStores[storeName] as Map<string, unknown>).delete(key);
    return;
  }
  const tx = db.transaction(storeName, "readwrite");
  await idbReq(tx.objectStore(storeName).delete(key));
}

export async function getRepoMeta<T>(key: string): Promise<T | null> {
  const db = await openRepoDb();
  if (!db) {
    return (memStores.meta.get(key) as T | undefined) ?? null;
  }
  const tx = db.transaction("meta", "readonly");
  const row = await idbReq<{ key: string; value: T } | undefined>(tx.objectStore("meta").get(key));
  return row ? row.value : null;
}

export async function setRepoMeta<T>(key: string, value: T): Promise<void> {
  const db = await openRepoDb();
  if (!db) {
    memStores.meta.set(key, structuredClone(value));
    return;
  }
  const tx = db.transaction("meta", "readwrite");
  await idbReq(tx.objectStore("meta").put({ key, value }));
}

async function readLegacyIdbBudgets(): Promise<Budget[] | null> {
  if (!hasIndexedDb()) return null;
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(LEGACY_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("kv")) db.createObjectStore("kv");
      };
      req.onsuccess = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains("kv")) {
          db.close();
          resolve(null);
          return;
        }
        const tx = db.transaction("kv", "readonly");
        const getReq = tx.objectStore("kv").get(LEGACY_LS_BUDGETS_KEY);
        getReq.onsuccess = () => {
          const val = getReq.result;
          db.close();
          resolve(Array.isArray(val) ? (val as Budget[]) : null);
        };
        getReq.onerror = () => {
          db.close();
          resolve(null);
        };
      };
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

function readLegacyLocalStorageBudgets(): Budget[] | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(LEGACY_LS_BUDGETS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as Budget[]) : null;
  } catch {
    return null;
  }
}

/**
 * Migra automaticamente os orçamentos legados do localStorage e do IDB v1 para o repositório único
 * orcaobras_repo_v2 (IndexedDB), resolvendo divergências pelo updatedAt mais recente e sem duplicar.
 */
export async function migrateLegacyBudgetsIfNeeded(): Promise<{
  migrated: boolean;
  count: number;
  sources: string[];
}> {
  const already = await getRepoMeta<string>("migrated_v1_at");
  const existing = await storeGetAll<StoredBudgetRecord>("budgets");
  if (already && existing.length > 0) {
    return { migrated: false, count: existing.length, sources: [] };
  }

  const lsBudgets = readLegacyLocalStorageBudgets();
  const idbBudgets = await readLegacyIdbBudgets();
  const sources: string[] = [];
  const merged = new Map<string, Budget>();

  const mergeList = (list: Budget[] | null, label: string) => {
    if (!list || list.length === 0) return;
    sources.push(label);
    for (const b of list) {
      if (!b || typeof b.id !== "string" || !b.id.trim()) continue;
      const prev = merged.get(b.id);
      if (!prev) {
        merged.set(b.id, b);
      } else {
        const prevTime = Date.parse(prev.updatedAt || "") || 0;
        const currTime = Date.parse(b.updatedAt || "") || 0;
        if (currTime >= prevTime) {
          merged.set(b.id, b);
        }
      }
    }
  };

  mergeList(lsBudgets, "localStorage");
  mergeList(idbBudgets, "legacyIndexedDB");

  for (const rec of existing) {
    const prev = merged.get(rec.id);
    if (!prev || (Date.parse(rec.budget.updatedAt || "") || 0) >= (Date.parse(prev.updatedAt || "") || 0)) {
      merged.set(rec.id, rec.budget);
    }
  }

  let count = 0;
  for (const budget of merged.values()) {
    const existingRec = existing.find((r) => r.id === budget.id);
    const rec: StoredBudgetRecord = existingRec
      ? { ...existingRec, budget }
      : {
          id: budget.id,
          budget,
          meta: createDefaultSyncMeta(budget, true),
        };
    await storePut("budgets", rec);
    count += 1;
  }

  await setRepoMeta("migrated_v1_at", new Date().toISOString());
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(LEGACY_LS_MIGRATED_FLAG, "1");
    }
  } catch {
    // ignore storage quota errors
  }

  return { migrated: sources.length > 0, count, sources };
}

export async function listAllBudgetRecords(): Promise<StoredBudgetRecord[]> {
  const all = await storeGetAll<StoredBudgetRecord>("budgets");
  return all.sort((a, b) => {
    const ta = Date.parse(a.budget.updatedAt || "") || 0;
    const tb = Date.parse(b.budget.updatedAt || "") || 0;
    return tb - ta;
  });
}

export async function listActiveBudgetRecords(): Promise<StoredBudgetRecord[]> {
  const all = await listAllBudgetRecords();
  return all.filter((r) => !r.meta.deletedAt);
}

export async function listTrashBudgetRecords(): Promise<StoredBudgetRecord[]> {
  const all = await listAllBudgetRecords();
  return all.filter((r) => Boolean(r.meta.deletedAt));
}

export async function getBudgetRecord(id: string): Promise<StoredBudgetRecord | null> {
  return storeGet<StoredBudgetRecord>("budgets", id);
}

export async function saveBudgetRecord(
  budget: Budget,
  options?: {
    markDirty?: boolean;
    syncEnabled?: boolean;
    baseRevision?: number;
    lastSyncedAt?: string | null;
    deletedAt?: string | null;
    clearConflict?: boolean;
    lastError?: string | null;
  }
): Promise<StoredBudgetRecord> {
  const existing = await getBudgetRecord(budget.id);
  const prevMeta = existing?.meta ?? createDefaultSyncMeta(budget, options?.syncEnabled ?? true);
  const nextMeta: BudgetSyncMeta = {
    syncEnabled: options?.syncEnabled !== undefined ? options.syncEnabled : prevMeta.syncEnabled,
    dirty: options?.markDirty !== undefined ? options.markDirty : true,
    baseRevision: options?.baseRevision !== undefined ? options.baseRevision : prevMeta.baseRevision,
    localVersion: prevMeta.localVersion + 1,
    lastSyncedAt: options?.lastSyncedAt !== undefined ? options.lastSyncedAt : prevMeta.lastSyncedAt,
    deletedAt: options?.deletedAt !== undefined ? options.deletedAt : prevMeta.deletedAt,
    lastError: options?.lastError !== undefined ? options.lastError : prevMeta.lastError,
    conflict: options?.clearConflict ? null : prevMeta.conflict,
    unsyncedEdit:
      options?.markDirty === false
        ? false
        : true,
  };
  const record: StoredBudgetRecord = {
    id: budget.id,
    budget: {
      ...budget,
      cloudVersion: nextMeta.baseRevision > 0 ? nextMeta.baseRevision : budget.cloudVersion,
      cloudSyncedAt: nextMeta.lastSyncedAt,
    },
    meta: nextMeta,
  };
  await storePut("budgets", record);
  notifyTabBudgetSaved(record.id, record.budget.updatedAt || new Date().toISOString(), record.meta.localVersion);
  return record;
}

export async function setBudgetSyncEnabled(id: string, enabled: boolean): Promise<StoredBudgetRecord | null> {
  const existing = await getBudgetRecord(id);
  if (!existing) return null;
  const updated: StoredBudgetRecord = {
    ...existing,
    meta: {
      ...existing.meta,
      syncEnabled: enabled,
      dirty: enabled ? true : existing.meta.dirty,
    },
  };
  await storePut("budgets", updated);
  if (!enabled) {
    // Remove operações pendentes de upload deste orçamento quando marcado "Apenas local"
    const ops = await listOutboxOps();
    for (const op of ops) {
      if (op.budgetId === id && op.kind === "upsert") {
        await removeOutboxOp(op.id);
      }
    }
  }
  return updated;
}

export async function setBudgetConflict(id: string, conflict: BudgetConflictRecord | null): Promise<StoredBudgetRecord | null> {
  const existing = await getBudgetRecord(id);
  if (!existing) return null;
  const updated: StoredBudgetRecord = {
    ...existing,
    meta: {
      ...existing.meta,
      conflict,
      lastError: conflict ? "Conflito entre dispositivo local e servidor" : null,
    },
  };
  await storePut("budgets", updated);
  return updated;
}

export async function softDeleteBudgetLocal(
  id: string,
  deletedAtIso?: string,
  options?: { markDirty?: boolean }
): Promise<StoredBudgetRecord | null> {
  const existing = await getBudgetRecord(id);
  if (!existing) return null;
  const now = deletedAtIso ?? new Date().toISOString();
  // N8: lembra se havia edição local ainda não enviada antes da exclusão (a exclusão marca dirty=true).
  const hadPendingUpsert =
    options?.markDirty === false
      ? false
      : (await listOutboxOps()).some((op) => op.budgetId === id && op.kind === "upsert");
  const unsyncedEdit =
    options?.markDirty === false
      ? (existing.meta.unsyncedEdit ?? false)
      : Boolean(existing.meta.unsyncedEdit ?? existing.meta.dirty) || hadPendingUpsert || Boolean(existing.meta.conflict);
  const updated: StoredBudgetRecord = {
    ...existing,
    budget: { ...existing.budget, updatedAt: now },
    meta: {
      ...existing.meta,
      deletedAt: now,
      dirty: options?.markDirty ?? true,
      unsyncedEdit,
    },
  };
  await storePut("budgets", updated);
  return updated;
}

export async function restoreBudgetLocal(id: string): Promise<StoredBudgetRecord | null> {
  const existing = await getBudgetRecord(id);
  if (!existing) return null;
  const now = new Date().toISOString();
  const updated: StoredBudgetRecord = {
    ...existing,
    budget: { ...existing.budget, updatedAt: now },
    meta: {
      ...existing.meta,
      deletedAt: null,
      dirty: true,
    },
  };
  await storePut("budgets", updated);
  return updated;
}

export async function purgeBudgetLocal(id: string): Promise<void> {
  await storeDelete("budgets", id);
  const revs = await listLocalRevisions(id);
  for (const r of revs) {
    await storeDelete("revisions", r.id);
  }
}

// --- Outbox (fila persistente de sincronização) ---

export async function listOutboxOps(): Promise<OutboxOperation[]> {
  const ops = await storeGetAll<OutboxOperation>("outbox");
  return ops.sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}

export async function enqueueOutboxOp(input: {
  budgetId: string;
  kind: OutboxOperationKind;
  baseRevision: number;
  force?: boolean;
  idempotencyKey?: string;
}): Promise<OutboxOperation> {
  const existingOps = await listOutboxOps();

  // Coalescência inteligente: se já existe um upsert pendente para o mesmo budgetId, substitui pelo mais recente
  if (input.kind === "upsert") {
    for (const op of existingOps) {
      if (op.budgetId === input.budgetId && op.kind === "upsert") {
        await storeDelete("outbox", op.id);
      }
    }
  } else if (input.kind === "delete" || input.kind === "purge") {
    for (const op of existingOps) {
      if (op.budgetId === input.budgetId && (op.kind === "upsert" || op.kind === "restore")) {
        await storeDelete("outbox", op.id);
      }
    }
  }

  const op: OutboxOperation = {
    id: generateStableUuid(),
    idempotencyKey: input.idempotencyKey ?? `idem-${generateStableUuid()}`,
    budgetId: input.budgetId,
    kind: input.kind,
    baseRevision: input.baseRevision,
    force: input.force,
    createdAt: new Date().toISOString(),
    attempts: 0,
    nextRetryAt: 0,
    lastError: null,
  };
  await storePut("outbox", op);
  return op;
}

export async function updateOutboxOp(op: OutboxOperation): Promise<void> {
  await storePut("outbox", op);
}

export async function removeOutboxOp(id: string): Promise<void> {
  await storeDelete("outbox", id);
}

// --- Revisões locais ---

export async function saveLocalRevision(
  budget: Budget,
  options?: {
    source?: LocalRevisionSource;
    label?: string;
    notes?: string;
  }
): Promise<LocalBudgetRevision> {
  const existing = await listLocalRevisions(budget.id);
  const engine = evaluateBudgetEngine(budget, [], {
    includeAbc: false,
    includeIntegrity: false,
    includeCompositions: false,
  });
  const stageCount = budget.stages?.length ?? 0;
  const itemCount = (budget.stages ?? []).reduce((acc, st) => acc + (st.items?.length ?? 0), 0);
  const source = options?.source ?? "AUTO_SAVE";
  const nextNum = existing.length + 1;
  const prefix = source === "MANUAL" ? "M" : source === "PRE_RESTORE" ? "P" : source === "CONFLICT_BACKUP" ? "C" : "L";

  const rev: LocalBudgetRevision = {
    id: generateStableUuid(),
    budgetId: budget.id,
    version: budget.cloudVersion ?? nextNum,
    revisionCode: `${prefix}${String(nextNum).padStart(2, "0")}`,
    source,
    label: options?.label?.trim() || `Snapshot local ${prefix}${String(nextNum).padStart(2, "0")}`,
    notes: options?.notes?.trim() || "",
    createdAt: new Date().toISOString(),
    totalDirect: Number(engine.totals.direct.toFixed(2)),
    totalWithBdi: Number(engine.totals.sale.toFixed(2)),
    stageCount,
    itemCount,
    budget: structuredClone(budget),
  };

  await storePut("revisions", rev);

  // Mantém no máximo MAX_LOCAL_REVISIONS_PER_BUDGET por orçamento (preserva manuais primeiro)
  const updated = [rev, ...existing];
  if (updated.length > MAX_LOCAL_REVISIONS_PER_BUDGET) {
    const excess = updated.length - MAX_LOCAL_REVISIONS_PER_BUDGET;
    const autoOldest = [...updated].reverse().filter((r) => r.source !== "MANUAL");
    const toRemove = autoOldest.slice(0, excess);
    for (const r of toRemove) {
      await storeDelete("revisions", r.id);
    }
  }

  return rev;
}

export async function listLocalRevisions(budgetId: string): Promise<LocalBudgetRevision[]> {
  const all = await storeGetAll<LocalBudgetRevision>("revisions");
  return all
    .filter((r) => r.budgetId === budgetId)
    .sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt));
}

// --- Snapshot de recuperação após falha / fechamento abrupto ---

export async function saveRecoverySnapshot(budget: Budget): Promise<RecoverySnapshot> {
  const snap: RecoverySnapshot = {
    id: "active_draft",
    budgetId: budget.id,
    budget: structuredClone(budget),
    savedAt: new Date().toISOString(),
  };
  await storePut("recovery", snap);
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(RECOVERY_LS_EMERGENCY_KEY, JSON.stringify(snap));
    }
  } catch {
    // ignore quota errors
  }
  return snap;
}

export function saveRecoverySnapshotSync(budget: Budget): void {
  try {
    if (typeof localStorage !== "undefined") {
      const snap: RecoverySnapshot = {
        id: "active_draft",
        budgetId: budget.id,
        budget,
        savedAt: new Date().toISOString(),
      };
      localStorage.setItem(RECOVERY_LS_EMERGENCY_KEY, JSON.stringify(snap));
    }
  } catch {
    // ignore
  }
}

export async function loadRecoverySnapshot(): Promise<RecoverySnapshot | null> {
  const idbSnap = await storeGet<RecoverySnapshot>("recovery", "active_draft");
  let lsSnap: RecoverySnapshot | null = null;
  try {
    if (typeof localStorage !== "undefined") {
      const raw = localStorage.getItem(RECOVERY_LS_EMERGENCY_KEY);
      if (raw) lsSnap = JSON.parse(raw) as RecoverySnapshot;
    }
  } catch {
    lsSnap = null;
  }
  if (!idbSnap) return lsSnap;
  if (!lsSnap) return idbSnap;
  return Date.parse(lsSnap.savedAt) > Date.parse(idbSnap.savedAt) ? lsSnap : idbSnap;
}

export async function clearRecoverySnapshot(): Promise<void> {
  await storeDelete("recovery", "active_draft");
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.removeItem(RECOVERY_LS_EMERGENCY_KEY);
    }
  } catch {
    // ignore
  }
}

const ACTIVE_LOCAL_ORG_KEY = "active_local_org_id";

interface OrgLocalArchive {
  budgets: StoredBudgetRecord[];
  outbox: OutboxOperation[];
  revisions: LocalBudgetRevision[];
  recovery: RecoverySnapshot[];
}

function orgArchiveKey(organizationId: string): string {
  return `org_local_archive:${organizationId}`;
}

const ACTIVE_LOCAL_USER_KEY = "active_local_user_id";
const ANON_ARCHIVE_KEY = "anon_local_archive";

function userOrgArchiveKey(userId: string, organizationId: string): string {
  return `user_org_local_archive:${userId}:${organizationId}`;
}

export async function getActiveLocalUserId(): Promise<string | null> {
  return getRepoMeta<string>(ACTIVE_LOCAL_USER_KEY);
}

async function setActiveLocalOwner(userId: string | null, organizationId: string | null): Promise<void> {
  await setRepoMeta(ACTIVE_LOCAL_USER_KEY, userId);
  await setRepoMeta(ACTIVE_LOCAL_ORG_KEY, organizationId);
}

function archiveHasUserContent(archive: OrgLocalArchive): boolean {
  return archive.budgets.some(
    (r) => !(r.meta.baseRevision === 0 && !r.meta.dirty && (r.budget.id === "budget-demo-residencia-140m2" || r.budget.name.includes("(Demo)")))
  ) || archive.outbox.length > 0;
}

async function archiveCurrentUnderOwner(userId: string | null, organizationId: string | null): Promise<void> {
  const current = await readActiveLocalArchive();
  if (userId && organizationId) {
    await setRepoMeta(userOrgArchiveKey(userId, organizationId), current);
  } else if (organizationId) {
    // legado
    await setRepoMeta(orgArchiveKey(organizationId), current);
  } else {
    await setRepoMeta(ANON_ARCHIVE_KEY, current);
  }
}

const EMPTY_ARCHIVE: OrgLocalArchive = { budgets: [], outbox: [], revisions: [], recovery: [] };

async function loadArchiveForOwner(userId: string, organizationId: string): Promise<OrgLocalArchive> {
  const own = await getRepoMeta<OrgLocalArchive>(userOrgArchiveKey(userId, organizationId));
  if (own) return own;
  const legacy = await getRepoMeta<OrgLocalArchive>(orgArchiveKey(organizationId));
  if (legacy) {
    await setRepoMeta(orgArchiveKey(organizationId), null);
    return legacy;
  }
  return EMPTY_ARCHIVE;
}

export interface LocalSessionTransition {
  needsAnonymousDecision: boolean;
  anonymousCount: number;
  changed: boolean;
}

export async function alignLocalDataForSession(
  session: { userId: string; organizationId: string } | null
): Promise<LocalSessionTransition> {
  const activeOrg = await getActiveLocalOrganizationId();
  const activeUser = await getActiveLocalUserId();

  if (!session) {
    if (!activeOrg && !activeUser) {
      return { needsAnonymousDecision: false, anonymousCount: 0, changed: false };
    }
    await archiveCurrentUnderOwner(activeUser, activeOrg);
    const anon = (await getRepoMeta<OrgLocalArchive>(ANON_ARCHIVE_KEY)) ?? EMPTY_ARCHIVE;
    await replaceActiveLocalArchive(anon);
    await setRepoMeta(ANON_ARCHIVE_KEY, null);
    await setActiveLocalOwner(null, null);
    return { needsAnonymousDecision: false, anonymousCount: 0, changed: true };
  }

  if (activeOrg === session.organizationId && (activeUser === session.userId || !activeUser)) {
    if (activeUser !== session.userId) await setActiveLocalOwner(session.userId, session.organizationId);
    return { needsAnonymousDecision: false, anonymousCount: 0, changed: false };
  }

  if (!activeOrg && !activeUser) {
    const current = await readActiveLocalArchive();
    if (archiveHasUserContent(current)) {
      return {
        needsAnonymousDecision: true,
        anonymousCount: current.budgets.filter((r) => !r.meta.deletedAt).length,
        changed: false,
      };
    }
    const target = await loadArchiveForOwner(session.userId, session.organizationId);
    await replaceActiveLocalArchive(target);
    await setActiveLocalOwner(session.userId, session.organizationId);
    return { needsAnonymousDecision: false, anonymousCount: 0, changed: true };
  }

  await archiveCurrentUnderOwner(activeUser, activeOrg);
  const target = await loadArchiveForOwner(session.userId, session.organizationId);
  await replaceActiveLocalArchive(target);
  await setActiveLocalOwner(session.userId, session.organizationId);
  return { needsAnonymousDecision: false, anonymousCount: 0, changed: true };
}

export async function resolveAnonymousLocalData(
  session: { userId: string; organizationId: string },
  sendToAccount: boolean
): Promise<void> {
  const target = await loadArchiveForOwner(session.userId, session.organizationId);
  if (sendToAccount) {
    const anon = await readActiveLocalArchive();
    const ids = new Set(target.budgets.map((r) => r.id));
    const merged: OrgLocalArchive = {
      budgets: [...target.budgets, ...anon.budgets.filter((r) => !ids.has(r.id))],
      outbox: [...target.outbox, ...anon.outbox.filter((op) => !ids.has(op.budgetId))],
      revisions: [...target.revisions, ...anon.revisions.filter((r) => !ids.has(r.budgetId))],
      recovery: target.recovery.length > 0 ? target.recovery : anon.recovery,
    };
    await replaceActiveLocalArchive(merged);
  } else {
    const anon = await readActiveLocalArchive();
    await setRepoMeta(ANON_ARCHIVE_KEY, anon);
    await replaceActiveLocalArchive(target);
  }
  await setActiveLocalOwner(session.userId, session.organizationId);
}

export async function localDataBelongsToSession(userId: string | null, organizationId: string | null): Promise<boolean> {
  if (!organizationId) return true;
  const activeOrg = await getActiveLocalOrganizationId();
  const activeUser = await getActiveLocalUserId();
  if (!activeOrg && !activeUser) return false;
  if (activeOrg && activeOrg !== organizationId) return false;
  if (activeUser && userId && activeUser !== userId) return false;
  return true;
}


export async function getActiveLocalOrganizationId(): Promise<string | null> {
  return getRepoMeta<string>(ACTIVE_LOCAL_ORG_KEY);
}

export async function setActiveLocalOrganizationId(organizationId: string): Promise<void> {
  await setRepoMeta(ACTIVE_LOCAL_ORG_KEY, organizationId);
}

/** True quando os dados locais ativos pertencem à empresa informada (ou ainda não foram marcados). */
export async function localDataBelongsToOrganization(organizationId: string | null | undefined): Promise<boolean> {
  if (!organizationId) return true;
  const active = await getActiveLocalOrganizationId();
  return !active || active === organizationId;
}

function readEmergencyRecovery(): RecoverySnapshot | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const raw = localStorage.getItem(RECOVERY_LS_EMERGENCY_KEY);
    return raw ? (JSON.parse(raw) as RecoverySnapshot) : null;
  } catch {
    return null;
  }
}

async function readActiveLocalArchive(): Promise<OrgLocalArchive> {
  const [budgets, outbox, revisions, recovery] = await Promise.all([
    storeGetAll<StoredBudgetRecord>("budgets"),
    storeGetAll<OutboxOperation>("outbox"),
    storeGetAll<LocalBudgetRevision>("revisions"),
    storeGetAll<RecoverySnapshot>("recovery"),
  ]);
  const emergency = readEmergencyRecovery();
  const mergedRecovery = [...recovery];
  if (emergency) {
    const idx = mergedRecovery.findIndex((snap) => snap.id === emergency.id);
    if (idx === -1) mergedRecovery.push(emergency);
    else if (Date.parse(emergency.savedAt) >= Date.parse(mergedRecovery[idx].savedAt)) {
      mergedRecovery[idx] = emergency;
    }
  }
  return { budgets, outbox, revisions, recovery: mergedRecovery };
}

async function replaceActiveLocalArchive(archive: OrgLocalArchive): Promise<void> {
  const current = await readActiveLocalArchive();
  for (const r of current.budgets) await storeDelete("budgets", r.id);
  for (const op of current.outbox) await storeDelete("outbox", op.id);
  for (const rev of current.revisions) await storeDelete("revisions", rev.id);
  for (const snap of current.recovery) await storeDelete("recovery", snap.id);
  for (const r of archive.budgets) await storePut("budgets", r);
  for (const op of archive.outbox) await storePut("outbox", op);
  for (const rev of archive.revisions) await storePut("revisions", rev);
  for (const snap of archive.recovery) await storePut("recovery", snap);
  try {
    if (typeof localStorage !== "undefined") {
      const restored = archive.recovery.find((snap) => snap.id === "active_draft") ?? archive.recovery[0];
      if (restored) localStorage.setItem(RECOVERY_LS_EMERGENCY_KEY, JSON.stringify(restored));
      else localStorage.removeItem(RECOVERY_LS_EMERGENCY_KEY);
    }
  } catch {
    // ignore
  }
}

/**
 * B9: guarda os dados locais da empresa atual (inclusive pendências, conflitos e obras só locais)
 * e carrega o arquivo local da empresa de destino, sem apagar nada.
 */
export async function swapLocalDataForOrganization(
  fromOrganizationId: string,
  toOrganizationId: string
): Promise<void> {
  if (!fromOrganizationId || !toOrganizationId || fromOrganizationId === toOrganizationId) {
    if (toOrganizationId) await setActiveLocalOrganizationId(toOrganizationId);
    return;
  }
  const activeUser = await getActiveLocalUserId();
  await archiveCurrentUnderOwner(activeUser, fromOrganizationId);
  const target = activeUser
    ? await loadArchiveForOwner(activeUser, toOrganizationId)
    : ((await getRepoMeta<OrgLocalArchive>(orgArchiveKey(toOrganizationId))) ?? EMPTY_ARCHIVE);
  await replaceActiveLocalArchive(target);
  await setActiveLocalOrganizationId(toOrganizationId);
}

/**
 * N8: restaura a obra da lixeira preservando edição local ainda não enviada.
 * - Guarda cópia do conteúdo local no histórico.
 * - Se a exclusão ainda não foi enviada, cancela a exclusão pendente e agenda o envio do conteúdo local.
 * - Se a exclusão já foi enviada, agenda a restauração; o motor mantém o conteúdo local e o reenvia depois.
 */
export async function restoreBudgetPreservingLocalEdits(id: string): Promise<StoredBudgetRecord | null> {
  const before = await getBudgetRecord(id);
  if (!before) return null;
  const ops = await listOutboxOps();
  const pendingUpsert = ops.some((op) => op.budgetId === id && op.kind === "upsert");
  const hadLocalEdit =
    Boolean(before.meta.deletedAt) &&
    (before.meta.unsyncedEdit === true ||
      pendingUpsert ||
      (before.meta.unsyncedEdit === undefined && before.meta.dirty && before.meta.baseRevision === 0));
  const preserve = hadLocalEdit && before.meta.syncEnabled;
  if (preserve) {
    await saveLocalRevision(before.budget, {
      source: "PRE_RESTORE",
      label: "Cópia local ao restaurar da lixeira",
      notes: "Edição local ainda não enviada, preservada na restauração.",
    });
  }
  const restored = await restoreBudgetLocal(id);
  if (!restored) return null;
  if (!restored.meta.syncEnabled) return restored;
  if (preserve) {
    const deletePending = ops.some((op) => op.budgetId === id && op.kind === "delete");
    if (deletePending || restored.meta.baseRevision === 0) {
      for (const op of ops) {
        if (op.budgetId === id && op.kind === "delete") await storeDelete("outbox", op.id);
      }
      await enqueueOutboxOp({ budgetId: id, kind: "upsert", baseRevision: restored.meta.baseRevision });
    } else {
      await enqueueOutboxOp({ budgetId: id, kind: "restore", baseRevision: restored.meta.baseRevision });
      await setRepoMeta(restoreKeepLocalKey(id), true);
    }
    const marked = await getBudgetRecord(id);
    if (marked) {
      await storePut("budgets", { ...marked, meta: { ...marked.meta, dirty: true, unsyncedEdit: true } });
    }
  } else {
    await enqueueOutboxOp({
      budgetId: id,
      kind: restored.meta.baseRevision > 0 ? "restore" : "upsert",
      baseRevision: restored.meta.baseRevision,
    });
  }
  return getBudgetRecord(id);
}

function restoreKeepLocalKey(id: string): string {
  return "restore_keep_local:" + id;
}

export async function shouldKeepLocalAfterRestore(id: string): Promise<boolean> {
  return (await getRepoMeta<boolean>(restoreKeepLocalKey(id))) === true;
}

export async function clearKeepLocalAfterRestore(id: string): Promise<void> {
  await setRepoMeta(restoreKeepLocalKey(id), false);
}

/** Utilitário exclusivo para isolamento de testes automatizados. */
export async function resetRepositoryForTests(): Promise<void> {
  memStores.budgets.clear();
  memStores.outbox.clear();
  memStores.revisions.clear();
  memStores.recovery.clear();
  memStores.meta.clear();
  if (cachedDbPromise) {
    const db = await cachedDbPromise;
    db?.close();
    cachedDbPromise = null;
  }
  if (hasIndexedDb()) {
    await new Promise<void>((resolve) => {
      const req = indexedDB.deleteDatabase(REPO_DB_NAME);
      req.onsuccess = () => resolve();
      req.onerror = () => resolve();
      req.onblocked = () => resolve();
    });
  }
}
