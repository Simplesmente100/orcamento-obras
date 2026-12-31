/**
 * Seção 6 — Motor de Sincronização (Outbox com Retry Exponencial, Conflitos 409, Tombstones e Seletiva).
 */
import type { Budget } from "../types";
import { evaluateBudgetEngine } from "./budgetEngine";
import { fromCloudBudgetPayload } from "./budgetSyncContract";
import {
  generateStableUuid,
  getBudgetRecord,
  listAllBudgetRecords,
  listOutboxOps,
  removeOutboxOp,
  enqueueOutboxOp,
  saveBudgetRecord,
  saveLocalRevision,
  localDataBelongsToOrganization,
  localDataBelongsToSession,
  shouldKeepLocalAfterRestore,
  clearKeepLocalAfterRestore,
  setBudgetConflict,
  softDeleteBudgetLocal,
  updateOutboxOp,
  type BudgetConflictRecord,
  type ConflictDiffSummary,
  type OutboxOperation,
} from "./budgetRepository";
import {
  deleteCloudBudget,
  purgeCloudBudget,
  restoreCloudBudget,
  syncCloudBudgetsV2,
  upsertCloudBudget,
  type CloudConflictPayload,
} from "./saasApi";

export type GlobalSyncStatus =
  | "saved_local"
  | "syncing"
  | "synced"
  | "offline"
  | "error"
  | "conflict";

export interface SyncTransport {
  upsert: typeof upsertCloudBudget;
  deleteBudget: typeof deleteCloudBudget;
  restoreBudget: typeof restoreCloudBudget;
  purgeBudget: typeof purgeCloudBudget;
  syncAll: typeof syncCloudBudgetsV2;
}

export const defaultSyncTransport: SyncTransport = {
  upsert: upsertCloudBudget,
  deleteBudget: deleteCloudBudget,
  restoreBudget: restoreCloudBudget,
  purgeBudget: purgeCloudBudget,
  syncAll: syncCloudBudgetsV2,
};

export interface SyncContextConfig {
  baseUrl: string;
  token: string;
  /** Quando true (ex.: VISUALIZADOR), apenas baixa orçamentos da nuvem sem enviar alterações locais (U-004). */
  readOnly?: boolean;
  isOnline?: () => boolean;
  now?: () => number;
  transport?: SyncTransport;
}

export function computeBackoffMs(attempts: number): number {
  const exp = Math.min(Math.max(attempts, 0), 6);
  return Math.min(60_000, 1000 * Math.pow(2, exp));
}

export function computeConflictDiff(localBudget: Budget, serverBudget: Budget): ConflictDiffSummary {
  const localEngine = evaluateBudgetEngine(localBudget, [], {
    includeAbc: false,
    includeIntegrity: false,
    includeCompositions: false,
  });
  const serverEngine = evaluateBudgetEngine(serverBudget, [], {
    includeAbc: false,
    includeIntegrity: false,
    includeCompositions: false,
  });

  const stageCountLocal = localBudget.stages?.length ?? 0;
  const stageCountServer = serverBudget.stages?.length ?? 0;
  const itemCountLocal = (localBudget.stages ?? []).reduce((a, s) => a + (s.items?.length ?? 0), 0);
  const itemCountServer = (serverBudget.stages ?? []).reduce((a, s) => a + (s.items?.length ?? 0), 0);

  const totalWithBdiLocal = Number(localEngine.totals.sale.toFixed(2));
  const totalWithBdiServer = Number(serverEngine.totals.sale.toFixed(2));
  const totalDelta = Number((totalWithBdiLocal - totalWithBdiServer).toFixed(2));

  const changedFields: string[] = [];
  if (localBudget.name !== serverBudget.name) changedFields.push("Nome da obra");
  if ((localBudget.client || "") !== (serverBudget.client || "")) changedFields.push("Cliente");
  if (localBudget.bdiPadrao !== serverBudget.bdiPadrao) changedFields.push("BDI Padrão");
  if (localBudget.bdiDiferenciado !== serverBudget.bdiDiferenciado) changedFields.push("BDI Diferenciado");
  if (stageCountLocal !== stageCountServer) changedFields.push("Etapas");
  if (itemCountLocal !== itemCountServer) changedFields.push("Itens da planilha");
  if (Math.abs(totalDelta) >= 0.01) changedFields.push("Valor total com BDI");
  if ((localBudget.measurements?.length ?? 0) !== (serverBudget.measurements?.length ?? 0)) {
    changedFields.push("Medições");
  }
  if (changedFields.length === 0) {
    changedFields.push("Conteúdo / parâmetros internos");
  }

  return {
    nameChanged: localBudget.name !== serverBudget.name,
    clientChanged: (localBudget.client || "") !== (serverBudget.client || ""),
    stageCountLocal,
    stageCountServer,
    itemCountLocal,
    itemCountServer,
    totalWithBdiLocal,
    totalWithBdiServer,
    totalDelta,
    localUpdatedAt: localBudget.updatedAt,
    serverUpdatedAt: serverBudget.updatedAt,
    changedFields,
  };
}

function buildConflictRecord(localBudget: Budget, conflict: CloudConflictPayload): BudgetConflictRecord {
  const serverBudget = fromCloudBudgetPayload(conflict.server_budget, conflict.server_updated_at);
  return {
    budgetId: conflict.budget_id,
    code: conflict.code,
    baseRevision: conflict.base_revision,
    serverRevision: conflict.server_revision,
    serverUpdatedAt: conflict.server_updated_at,
    serverUpdatedBy: conflict.server_updated_by,
    serverDeletedAt: conflict.server_deleted_at ?? null,
    localBudget: structuredClone(localBudget),
    serverBudget,
    diff: computeConflictDiff(localBudget, serverBudget),
    detectedAt: new Date().toISOString(),
  };
}

/**
 * Backoff exponencial da fila outbox para proteger a cota gratuita do Neon (N-001):
 * 30s -> 60s -> 120s -> 300s -> 600s (teto de 10 min), pausando após 5 falhas seguidas.
 */
export const OUTBOX_BACKOFF_STEPS_MS = [30_000, 60_000, 120_000, 300_000, 600_000] as const;
export const OUTBOX_MAX_AUTO_RETRIES = OUTBOX_BACKOFF_STEPS_MS.length;

export function computeOutboxBackoffDelayMs(consecutiveFailures: number): number | null {
  if (consecutiveFailures < 0) return OUTBOX_BACKOFF_STEPS_MS[0];
  if (consecutiveFailures >= OUTBOX_MAX_AUTO_RETRIES) return null;
  return OUTBOX_BACKOFF_STEPS_MS[consecutiveFailures];
}

export function isPermanentSyncError(message: string | null | undefined): boolean {
  if (!message) return false;
  return /\b(400|401|403|404|409|413|422)\b|Limite de armazenamento|Sem permissão|não encontrado/i.test(message);
}

export interface ProcessOutboxResult {
  processed: number;
  failed: number;
  conflicts: BudgetConflictRecord[];
  offline: boolean;
  lastError: string | null;
}

/**
 * Processa a fila persistente (outbox) com retry exponencial, idempotência e captura de conflito 409.
 */
function organizationIdFromAccessToken(token: string): string | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4);
    const json = JSON.parse(atob(padded)) as { org_id?: unknown };
    return typeof json.org_id === "string" && json.org_id ? json.org_id : null;
  } catch {
    return null;
  }
}

function userIdFromAccessToken(token: string): string | null {
  try {
    const part = token.split(".")[1];
    if (!part) return null;
    const padded = part.replace(/-/g, "+").replace(/_/g, "/") + "===".slice((part.length + 3) % 4);
    const json = JSON.parse(atob(padded)) as { sub?: unknown };
    return typeof json.sub === "string" && json.sub ? json.sub : null;
  } catch {
    return null;
  }
}

async function tokenMatchesActiveLocalOrganization(token: string): Promise<boolean> {
  const orgId = organizationIdFromAccessToken(token);
  if (!orgId) return true;
  // N6: também exige que os dados locais sejam deste usuário; dados sem login não sobem sem decisão.
  return localDataBelongsToSession(userIdFromAccessToken(token), orgId);
}

async function processOutboxQueueUnlocked(config: SyncContextConfig): Promise<ProcessOutboxResult> {
  const isOnline = config.isOnline ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const nowFn = config.now ?? (() => Date.now());
  const transport = config.transport ?? defaultSyncTransport;

  if (!isOnline()) {
    return { processed: 0, failed: 0, conflicts: [], offline: true, lastError: null };
  }

  // B9: outra aba pode ter trocado de empresa; não enviar dados locais de uma empresa com o token de outra.
  if (!(await tokenMatchesActiveLocalOrganization(config.token))) {
    return { processed: 0, failed: 0, conflicts: [], offline: false, lastError: null };
  }

  const ops = await listOutboxOps();
  const now = nowFn();
  let processed = 0;
  let failed = 0;
  let lastError: string | null = null;
  const conflicts: BudgetConflictRecord[] = [];

  for (const op of ops) {
    if (op.nextRetryAt > now) {
      continue;
    }

    try {
      if (op.kind === "upsert") {
        const rec = await getBudgetRecord(op.budgetId);
        if (!rec || !rec.meta.syncEnabled || rec.meta.deletedAt) {
          await removeOutboxOp(op.id);
          continue;
        }
        const sentLocalVersion = rec.meta.localVersion;
        const sentUpdatedAt = rec.budget.updatedAt;
        const res = await transport.upsert(config.baseUrl, config.token, rec.budget, {
          baseRevision: op.baseRevision,
          idempotencyKey: op.idempotencyKey,
          force: op.force,
        });
        if (res.ok) {
          const syncedAt = new Date().toISOString();
          const latest = await getBudgetRecord(op.budgetId);
          const editedInFlight =
            latest !== null &&
            (Boolean(latest.meta.deletedAt) ||
              latest.meta.localVersion !== sentLocalVersion ||
              latest.budget.updatedAt !== sentUpdatedAt);

          if (editedInFlight && latest) {
            // B13: preserva edição feita durante o envio; atualiza baseRevision e reagenda envio
            await saveBudgetRecord(latest.budget, {
              markDirty: true,
              baseRevision: res.budget.version,
              lastSyncedAt: syncedAt,
              deletedAt: latest.meta.deletedAt,
              clearConflict: true,
              lastError: null,
            });
            await removeOutboxOp(op.id);
            if (!latest.meta.deletedAt) {
              await enqueueOutboxOp({
                budgetId: latest.id,
                kind: "upsert",
                baseRevision: res.budget.version,
              });
            }
            processed += 1;
          } else {
            const merged = fromCloudBudgetPayload(res.budget, syncedAt);
            await saveBudgetRecord(merged, {
              markDirty: false,
              baseRevision: res.budget.version,
              lastSyncedAt: syncedAt,
              clearConflict: true,
              lastError: null,
            });
            await removeOutboxOp(op.id);
            processed += 1;
          }
        } else {
          const latest = await getBudgetRecord(op.budgetId);
          const conflictRec = buildConflictRecord(latest?.budget ?? rec.budget, res.conflict);
          await setBudgetConflict(rec.id, conflictRec);
          await removeOutboxOp(op.id);
          conflicts.push(conflictRec);
        }
      } else if (op.kind === "delete") {
        try {
          await transport.deleteBudget(config.baseUrl, config.token, op.budgetId);
        } catch (err) {
          const status = (err as Error & { status?: number }).status;
          if (status !== 404) throw err;
        }
        const delRec = await getBudgetRecord(op.budgetId);
        if (delRec?.meta.deletedAt) {
          await softDeleteBudgetLocal(op.budgetId, delRec.meta.deletedAt, { markDirty: false });
        }
        await removeOutboxOp(op.id);
        processed += 1;
      } else if (op.kind === "restore") {
        const restored = await transport.restoreBudget(config.baseUrl, config.token, op.budgetId);
        const syncedAt = new Date().toISOString();
        if (await shouldKeepLocalAfterRestore(op.budgetId)) {
          // N8: a obra tinha edição local pendente; mantém o conteúdo local e reenvia em seguida.
          await clearKeepLocalAfterRestore(op.budgetId);
          const localNow = await getBudgetRecord(op.budgetId);
          await removeOutboxOp(op.id);
          if (localNow && !localNow.meta.deletedAt) {
            await saveBudgetRecord(localNow.budget, {
              markDirty: true,
              baseRevision: restored.version,
              lastSyncedAt: syncedAt,
              deletedAt: null,
              clearConflict: true,
              lastError: null,
            });
            await enqueueOutboxOp({ budgetId: op.budgetId, kind: "upsert", baseRevision: restored.version });
          }
          processed += 1;
          continue;
        }
        const merged = fromCloudBudgetPayload(restored, syncedAt);
        await saveBudgetRecord(merged, {
          markDirty: false,
          baseRevision: restored.version,
          lastSyncedAt: syncedAt,
          deletedAt: null,
          clearConflict: true,
          lastError: null,
        });
        await removeOutboxOp(op.id);
        processed += 1;
      } else if (op.kind === "purge") {
        try {
          await transport.purgeBudget(config.baseUrl, config.token, op.budgetId);
        } catch (err) {
          const status = (err as Error & { status?: number }).status;
          if (status !== 404) throw err;
        }
        await removeOutboxOp(op.id);
        processed += 1;
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro de comunicação com o servidor";
      const nextAttempts = op.attempts + 1;
      const updatedOp: OutboxOperation = {
        ...op,
        attempts: nextAttempts,
        nextRetryAt: now + computeBackoffMs(nextAttempts),
        lastError: msg,
      };
      await updateOutboxOp(updatedOp);
      failed += 1;
      lastError = msg;
    }
  }

  return { processed, failed, conflicts, offline: false, lastError };
}

export interface FullSyncResult {
  syncedAt: string;
  pushedIds: string[];
  deletedPropagated: string[];
  tombstonesApplied: string[];
  conflicts: BudgetConflictRecord[];
  offline: boolean;
  error: string | null;
}

/**
 * Sincronização bidirecional completa:
 * 1. Drena a fila outbox;
 * 2. Envia apenas orçamentos com syncEnabled=true (sincronização seletiva) + tombstones locais;
 * 3. Aplica tombstones recebidos do servidor;
 * 4. Atualiza orçamentos novos/atualizados da nuvem sem duplicação e registra conflitos.
 */
async function runFullBidirectionalSyncUnlocked(config: SyncContextConfig): Promise<FullSyncResult> {
  const isOnline = config.isOnline ?? (() => (typeof navigator === "undefined" ? true : navigator.onLine));
  const transport = config.transport ?? defaultSyncTransport;

  if (!isOnline()) {
    return {
      syncedAt: new Date().toISOString(),
      pushedIds: [],
      deletedPropagated: [],
      tombstonesApplied: [],
      conflicts: [],
      offline: true,
      error: null,
    };
  }

  if (!(await tokenMatchesActiveLocalOrganization(config.token))) {
    return {
      syncedAt: new Date().toISOString(),
      pushedIds: [],
      deletedPropagated: [],
      tombstonesApplied: [],
      conflicts: [],
      offline: false,
      error: null,
    };
  }

  const outboxRes = config.readOnly
    ? { processed: 0, succeeded: 0, conflicts: [] as BudgetConflictRecord[], failed: 0, remaining: 0, lastError: null }
    : await processOutboxQueueUnlocked(config);
  const allRecords = await listAllBudgetRecords();

  const isUntouchedDemo = (r: (typeof allRecords)[number]) =>
    r.meta.baseRevision === 0 &&
    !r.meta.dirty &&
    (r.budget.id === "budget-demo-residencia-140m2" || r.budget.name.includes("(Demo)"));

  const syncableActive = config.readOnly
    ? []
    : allRecords.filter(
        (r) => r.meta.syncEnabled && !r.meta.deletedAt && !r.meta.conflict && !isUntouchedDemo(r)
      );
  // N1: envia apenas exclusões locais pendentes (dirty=true); tombstones já aplicados/recebidos não são reenviados
  const syncableDeleted = config.readOnly
    ? []
    : allRecords.filter((r) => r.meta.syncEnabled && Boolean(r.meta.deletedAt) && r.meta.dirty);

  const snapshotBeforeSync = new Map(
    allRecords.map((r) => [
      r.id,
      {
        localVersion: r.meta.localVersion,
        updatedAt: r.budget.updatedAt,
        baseRevision: r.meta.baseRevision,
      },
    ])
  );

  const res = await transport.syncAll(config.baseUrl, config.token, {
    budgets: syncableActive.map((r) => ({ budget: r.budget, baseRevision: r.meta.baseRevision })),
    deletedIds: syncableDeleted.map((r) => ({
      id: r.id,
      deletedAt: r.meta.deletedAt,
      baseRevision: r.meta.baseRevision,
    })),
    idempotencyKey: `sync-${generateStableUuid()}`,
  });

  const conflicts: BudgetConflictRecord[] = [...outboxRes.conflicts];
  const tombstonesApplied: string[] = [];

  // Marca como sincronizados os tombstones que o servidor confirmou ter propagado
  for (const delId of res.deleted_ids ?? []) {
    const localRec = allRecords.find((r) => r.id === delId);
    if (localRec && localRec.meta.deletedAt && localRec.meta.dirty) {
      await softDeleteBudgetLocal(delId, localRec.meta.deletedAt, { markDirty: false });
    }
  }

  // Aplica tombstones vindos do servidor (exclusões feitas em outros dispositivos) sem marcar dirty=true (N1)
  if (Array.isArray(res.deleted_budgets)) {
    for (const tomb of res.deleted_budgets) {
      const localRec = allRecords.find((r) => r.id === tomb.id);
      if (localRec && localRec.meta.syncEnabled) {
        if (!localRec.meta.deletedAt) {
          await softDeleteBudgetLocal(tomb.id, tomb.deleted_at ?? res.synced_at, { markDirty: false });
          tombstonesApplied.push(tomb.id);
        } else if (localRec.meta.dirty) {
          await softDeleteBudgetLocal(tomb.id, tomb.deleted_at ?? localRec.meta.deletedAt, { markDirty: false });
        }
      }
    }
  }

  // Registra conflitos devolvidos pelo /sync (ignora demo local não editado: versão da nuvem vence)
  const conflictIds = new Set<string>(conflicts.map((c) => c.budgetId));
  for (const c of res.conflicts ?? []) {
    const localRec = allRecords.find((r) => r.id === c.budget_id);
    if (localRec && isUntouchedDemo(localRec) && c.server_budget) {
      const serverMerged = fromCloudBudgetPayload(c.server_budget, c.server_updated_at ?? res.synced_at);
      await saveBudgetRecord(serverMerged, {
        markDirty: false,
        syncEnabled: true,
        baseRevision: c.server_version,
        lastSyncedAt: res.synced_at,
        deletedAt: null,
        clearConflict: true,
        lastError: null,
      });
      continue;
    }
    if (localRec && c.server_budget) {
      const conflictRec = buildConflictRecord(localRec.budget, {
        detail: "Conflito de versão detectado durante sincronização.",
        code: c.code ?? "VERSION_CONFLICT",
        budget_id: c.budget_id,
        base_revision: c.client_version,
        server_revision: c.server_version,
        server_updated_at: c.server_updated_at ?? res.synced_at,
        server_updated_by: c.server_updated_by ?? null,
        server_deleted_at: c.server_deleted_at ?? null,
        server_budget: c.server_budget,
      });
      await setBudgetConflict(localRec.id, conflictRec);
      conflicts.push(conflictRec);
      conflictIds.add(localRec.id);
    }
  }

  // Atualiza/mescla orçamentos ativos retornados pelo servidor (sem sobrescrever "Apenas local", conflitos ou edições em voo)
  const pushedIdSet = new Set(res.pushed_ids ?? []);
  for (const cloudRow of res.budgets ?? []) {
    if (conflictIds.has(cloudRow.id)) continue;
    const localRec = allRecords.find((r) => r.id === cloudRow.id);
    if (localRec && !localRec.meta.syncEnabled) continue;
    const latest = await getBudgetRecord(cloudRow.id);
    const snap = snapshotBeforeSync.get(cloudRow.id);
    const editedInFlight =
      latest !== null &&
      snap !== undefined &&
      (Boolean(latest.meta.deletedAt) ||
        latest.meta.localVersion !== snap.localVersion ||
        latest.budget.updatedAt !== snap.updatedAt);
    if (editedInFlight && latest) {
      // N2: se o servidor trouxe versão nova de outro aparelho (não é um push nosso) E a cópia local mudou em voo,
      // ambas as cópias mudaram -> registra conflito em vez de adotar a revisão nova e sobrescrever o outro aparelho.
      const serverChangedRemotely = !pushedIdSet.has(cloudRow.id) && cloudRow.version !== snap.baseRevision;
      if (serverChangedRemotely) {
        const conflictRec = buildConflictRecord(latest.budget, {
          detail: "Ambas as cópias (local e servidor) mudaram durante a sincronização.",
          code: "VERSION_CONFLICT",
          budget_id: cloudRow.id,
          base_revision: snap.baseRevision,
          server_revision: cloudRow.version,
          server_updated_at: cloudRow.updated_at ?? res.synced_at,
          server_updated_by: (cloudRow as { updated_by_email?: string | null }).updated_by_email ?? null,
          server_deleted_at: null,
          server_budget: cloudRow,
        });
        await setBudgetConflict(latest.id, conflictRec);
        conflicts.push(conflictRec);
        conflictIds.add(latest.id);
        continue;
      }

      // B13: apenas a cópia local mudou em voo (ou o servidor confirmou o nosso próprio push) -> preserva edição local
      await saveBudgetRecord(latest.budget, {
        markDirty: true,
        syncEnabled: true,
        baseRevision: cloudRow.version,
        lastSyncedAt: res.synced_at,
        deletedAt: latest.meta.deletedAt,
        clearConflict: true,
        lastError: null,
      });
      if (!latest.meta.deletedAt) {
        await enqueueOutboxOp({
          budgetId: latest.id,
          kind: "upsert",
          baseRevision: cloudRow.version,
        });
      }
      continue;
    }
    const merged = fromCloudBudgetPayload(cloudRow, res.synced_at);
    await saveBudgetRecord(merged, {
      markDirty: false,
      syncEnabled: true,
      baseRevision: cloudRow.version,
      lastSyncedAt: res.synced_at,
      deletedAt: null,
      clearConflict: true,
      lastError: null,
    });
  }

  return {
    syncedAt: res.synced_at,
    pushedIds: res.pushed_ids ?? [],
    deletedPropagated: res.deleted_ids ?? [],
    tombstonesApplied,
    conflicts,
    offline: false,
    error: outboxRes.lastError,
  };
}


/**
 * N7: um envio por vez, também entre abas (Web Locks quando disponível).
 * O segundo envio só começa depois que o primeiro termina e usa a versão/baseRevision atual.
 */
const SYNC_LOCK_NAME = "orcaobras_sync_outbox_lock";
let syncChain: Promise<unknown> = Promise.resolve();

function withSyncLock<T>(fn: () => Promise<T>): Promise<T> {
  const run = async (): Promise<T> => {
    const locks =
      typeof navigator !== "undefined"
        ? (navigator as Navigator & {
            locks?: { request: <R>(name: string, cb: () => Promise<R>) => Promise<R> };
          }).locks
        : undefined;
    if (locks?.request) return await locks.request(SYNC_LOCK_NAME, fn);
    return fn();
  };
  const next = syncChain.then(run, run);
  syncChain = next.then(
    () => undefined,
    () => undefined
  );
  return next;
}

export async function processOutboxQueue(config: SyncContextConfig): Promise<ProcessOutboxResult> {
  return withSyncLock(() => processOutboxQueueUnlocked(config));
}

export async function runFullBidirectionalSync(config: SyncContextConfig): Promise<FullSyncResult> {
  return withSyncLock(() => runFullBidirectionalSyncUnlocked(config));
}

export type ConflictResolutionChoice = "keep_local" | "keep_server" | "duplicate_local";

/**
 * Resolve conflito entre dispositivo local e servidor:
 * - keep_local: envia versão local com force=true (servidor arquiva cópia CONFLICT_BACKUP).
 * - keep_server: arquiva cópia local nas revisões locais e aceita versão do servidor.
 * - duplicate_local: cria cópia local com novo UUID e aceita versão do servidor no ID original.
 */
async function resolveBudgetConflictUnlocked(
  config: SyncContextConfig,
  budgetId: string,
  choice: ConflictResolutionChoice
): Promise<{ resolvedBudget: Budget; duplicatedBudget?: Budget }> {
  const transport = config.transport ?? defaultSyncTransport;
  const rec = await getBudgetRecord(budgetId);
  if (!rec || !rec.meta.conflict) {
    throw new Error("Nenhum conflito ativo encontrado para este orçamento.");
  }

  const conflict = rec.meta.conflict;
  // N9: usa sempre o registro atual, que pode ter sido editado depois de o conflito ser detectado.
  const currentLocalBudget = rec.budget ?? conflict.localBudget;

  if (choice === "keep_local") {
    const res = await transport.upsert(config.baseUrl, config.token, currentLocalBudget, {
      baseRevision: conflict.serverRevision,
      idempotencyKey: `resolve-local-${generateStableUuid()}`,
      force: true,
    });
    if (!res.ok) {
      throw new Error("Não foi possível forçar a versão local no servidor.");
    }
    const syncedAt = new Date().toISOString();
    const merged = fromCloudBudgetPayload(res.budget, syncedAt);
    await saveBudgetRecord(merged, {
      markDirty: false,
      baseRevision: res.budget.version,
      lastSyncedAt: syncedAt,
      deletedAt: null,
      clearConflict: true,
      lastError: null,
    });
    return { resolvedBudget: merged };
  }

  if (choice === "keep_server") {
    await saveLocalRevision(currentLocalBudget, {
      source: "CONFLICT_BACKUP",
      label: `Cópia local antes de aceitar servidor (v${conflict.serverRevision})`,
    });
    await saveBudgetRecord(conflict.serverBudget, {
      markDirty: false,
      baseRevision: conflict.serverRevision,
      lastSyncedAt: conflict.serverUpdatedAt,
      deletedAt: conflict.serverDeletedAt ?? null,
      clearConflict: true,
      lastError: null,
    });
    return { resolvedBudget: conflict.serverBudget };
  }

  // duplicate_local
  const now = new Date().toISOString();
  const copyBudget: Budget = {
    ...structuredClone(currentLocalBudget),
    id: generateStableUuid(),
    name: `${conflict.localBudget.name} (Cópia de Conflito)`,
    cloudVersion: undefined,
    cloudSyncedAt: null,
    createdAt: now,
    updatedAt: now,
  };
  await saveBudgetRecord(copyBudget, {
    markDirty: true,
    syncEnabled: true,
    baseRevision: 0,
    lastSyncedAt: null,
    deletedAt: null,
    clearConflict: true,
  });
  await enqueueOutboxOp({
    budgetId: copyBudget.id,
    kind: "upsert",
    baseRevision: 0,
  });

  await saveBudgetRecord(conflict.serverBudget, {
    markDirty: false,
    baseRevision: conflict.serverRevision,
    lastSyncedAt: conflict.serverUpdatedAt,
    deletedAt: conflict.serverDeletedAt ?? null,
    clearConflict: true,
    lastError: null,
  });

  return { resolvedBudget: conflict.serverBudget, duplicatedBudget: copyBudget };
}

export function deriveGlobalSyncStatus(input: {
  isOnline: boolean;
  isSyncing: boolean;
  hasCloudSession: boolean;
  conflictsCount: number;
  pendingCount: number;
  lastError: string | null;
  hasSyncedAtLeastOnce: boolean;
}): GlobalSyncStatus {
  if (input.isSyncing) return "syncing";
  if (input.conflictsCount > 0) return "conflict";
  if (!input.isOnline) return "offline";
  if (input.lastError) return "error";
  if (!input.hasCloudSession) return "saved_local";
  if (input.pendingCount > 0) return "saved_local";
  return input.hasSyncedAtLeastOnce ? "synced" : "saved_local";
}

/** N7/N9: resolver conflito também espera o envio em andamento, para ler o registro atual. */
export async function resolveBudgetConflict(
  config: SyncContextConfig,
  budgetId: string,
  choice: ConflictResolutionChoice
): Promise<{ resolvedBudget: Budget; duplicatedBudget?: Budget }> {
  return withSyncLock(() => resolveBudgetConflictUnlocked(config, budgetId, choice));
}
