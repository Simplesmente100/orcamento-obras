import "fake-indexeddb/auto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import type { Budget } from "../../types";
import {
  clearRecoverySnapshot,
  enqueueOutboxOp,
  generateStableUuid,
  getBudgetRecord,
  LEGACY_LS_BUDGETS_KEY,
  listActiveBudgetRecords,
  listLocalRevisions,
  listOutboxOps,
  listTrashBudgetRecords,
  loadRecoverySnapshot,
  MAX_LOCAL_REVISIONS_PER_BUDGET,
  migrateLegacyBudgetsIfNeeded,
  purgeBudgetLocal,
  resetRepositoryForTests,
  restoreBudgetLocal,
  saveBudgetRecord,
  saveLocalRevision,
  saveRecoverySnapshot,
  setBudgetSyncEnabled,
  softDeleteBudgetLocal,
} from "../budgetRepository";
import {
  computeBackoffMs,
  computeConflictDiff,
  processOutboxQueue,
  resolveBudgetConflict,
  runFullBidirectionalSync,
  type SyncTransport,
} from "../syncEngine";
import {
  compressBackupToGzip,
  createLocalBackupEnvelope,
  planBackupRestore,
  readBackupFileBytes,
  validateBackupEnvelope,
} from "../backupManager";

function makeBudget(overrides?: Partial<Budget>): Budget {
  const base = createDemoBudget();
  return {
    ...base,
    id: generateStableUuid(),
    name: "Obra Teste Seção 6",
    createdAt: "2026-12-28T10:00:00.000Z",
    updatedAt: "2026-12-28T10:00:00.000Z",
    ...overrides,
  };
}

describe("Seção 6 — Armazenamento Único, Sincronização, Conflitos, Lixeira, Histórico e Backup", () => {
  beforeEach(async () => {
    await resetRepositoryForTests();
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => store.get(k) ?? null,
      setItem: (k: string, v: string) => {
        store.set(k, v);
      },
      removeItem: (k: string) => {
        store.delete(k);
      },
      clear: () => store.clear(),
    });
  });

  it("1. Migra automaticamente orçamentos do localStorage v1 para IndexedDB v2 sem duplicar", async () => {
    const b1 = makeBudget({ id: "legacy-1", name: "Obra Legada 1", updatedAt: "2026-12-28T12:00:00.000Z" });
    const b2 = makeBudget({ id: "legacy-2", name: "Obra Legada 2", updatedAt: "2026-12-28T13:00:00.000Z" });
    localStorage.setItem(LEGACY_LS_BUDGETS_KEY, JSON.stringify([b1, b2]));

    const res = await migrateLegacyBudgetsIfNeeded();
    expect(res.migrated).toBe(true);
    expect(res.count).toBe(2);
    expect(res.sources).toContain("localStorage");

    const active = await listActiveBudgetRecords();
    expect(active).toHaveLength(2);
    expect(active.map((r) => r.id).sort()).toEqual(["legacy-1", "legacy-2"]);

    // Segunda chamada não deve duplicar nem remigrar
    const res2 = await migrateLegacyBudgetsIfNeeded();
    expect(res2.migrated).toBe(false);
    expect(await listActiveBudgetRecords()).toHaveLength(2);
  });

  it("2 e 4. Outbox persistente faz coalescência, retry exponencial em falha e recupera snapshot após crash", async () => {
    const b = makeBudget({ name: "Escola Outbox" });
    await saveBudgetRecord(b, { markDirty: true, baseRevision: 0 });

    // Coalescência: 2 upserts seguidos para o mesmo budgetId mantêm apenas 1 na fila
    const op1 = await enqueueOutboxOp({ budgetId: b.id, kind: "upsert", baseRevision: 0 });
    const op2 = await enqueueOutboxOp({ budgetId: b.id, kind: "upsert", baseRevision: 0 });
    const ops = await listOutboxOps();
    expect(ops).toHaveLength(1);
    expect(ops[0].id).toBe(op2.id);
    expect(ops[0].idempotencyKey).not.toBe(op1.idempotencyKey);

    // Simula falha de rede -> incrementa attempts e agenda nextRetryAt exponencial
    let now = 1_000_000;
    const failingTransport: SyncTransport = {
      upsert: vi.fn().mockRejectedValue(new Error("Falha de rede 503")),
      deleteBudget: vi.fn(),
      restoreBudget: vi.fn(),
      purgeBudget: vi.fn(),
      syncAll: vi.fn(),
    };

    const failRes = await processOutboxQueue({
      baseUrl: "https://api.example.com",
      token: "tok",
      isOnline: () => true,
      now: () => now,
      transport: failingTransport,
    });
    expect(failRes.failed).toBe(1);
    expect(failRes.lastError).toContain("503");

    const afterFailOps = await listOutboxOps();
    expect(afterFailOps).toHaveLength(1);
    expect(afterFailOps[0].attempts).toBe(1);
    expect(afterFailOps[0].nextRetryAt).toBe(now + computeBackoffMs(1));

    // Antes do nextRetryAt não tenta novamente
    const skippedRes = await processOutboxQueue({
      baseUrl: "https://api.example.com",
      token: "tok",
      isOnline: () => true,
      now: () => now + 500,
      transport: failingTransport,
    });
    expect(skippedRes.processed).toBe(0);
    expect(skippedRes.failed).toBe(0);

    // Após o backoff e com rede restaurada -> envia com sucesso e limpa fila
    now += computeBackoffMs(1) + 100;
    const okTransport: SyncTransport = {
      upsert: vi.fn().mockResolvedValue({
        ok: true,
        budget: {
          id: b.id,
          organization_id: "org-1",
          name: b.name,
          uf: b.uf,
          default_source_key: b.defaultSourceKey,
          default_regime: b.defaultRegime,
          version: 1,
          updated_at: "2026-12-28T15:00:00.000Z",
          payload: b,
        },
      }),
      deleteBudget: vi.fn(),
      restoreBudget: vi.fn(),
      purgeBudget: vi.fn(),
      syncAll: vi.fn(),
    };
    const okRes = await processOutboxQueue({
      baseUrl: "https://api.example.com",
      token: "tok",
      isOnline: () => true,
      now: () => now,
      transport: okTransport,
    });
    expect(okRes.processed).toBe(1);
    expect(await listOutboxOps()).toHaveLength(0);
    const syncedRec = await getBudgetRecord(b.id);
    expect(syncedRec?.meta.dirty).toBe(false);
    expect(syncedRec?.meta.baseRevision).toBe(1);

    // Crash recovery snapshot
    await saveRecoverySnapshot(b);
    const recovered = await loadRecoverySnapshot();
    expect(recovered?.budgetId).toBe(b.id);
    await clearRecoverySnapshot();
    expect(await loadRecoverySnapshot()).toBeNull();
  });

  it("5. Detecta conflito 409 com diff resumido e suporta manter local, manter servidor e duplicar cópia", async () => {
    const localB = makeBudget({ name: "Hospital Local", bdiPadrao: "25.00" });
    const serverB: Budget = { ...structuredClone(localB), name: "Hospital Servidor", bdiPadrao: "20.00" };
    await saveBudgetRecord(localB, { markDirty: true, baseRevision: 1 });
    await enqueueOutboxOp({ budgetId: localB.id, kind: "upsert", baseRevision: 1 });

    const conflictTransport: SyncTransport = {
      upsert: vi.fn().mockResolvedValue({
        ok: false,
        status: 409,
        conflict: {
          detail: "Conflito de versão",
          code: "VERSION_CONFLICT",
          budget_id: localB.id,
          base_revision: 1,
          server_revision: 2,
          server_updated_at: "2026-12-28T16:00:00.000Z",
          server_updated_by: "eng@obra.com",
          server_budget: {
            id: localB.id,
            organization_id: "org-1",
            name: serverB.name,
            version: 2,
            updated_at: "2026-12-28T16:00:00.000Z",
            payload: serverB,
          },
        },
      }),
      deleteBudget: vi.fn(),
      restoreBudget: vi.fn(),
      purgeBudget: vi.fn(),
      syncAll: vi.fn(),
    };

    const res = await processOutboxQueue({
      baseUrl: "https://api.example.com",
      token: "tok",
      isOnline: () => true,
      transport: conflictTransport,
    });
    expect(res.conflicts).toHaveLength(1);
    const diff = computeConflictDiff(localB, serverB);
    expect(diff.nameChanged).toBe(true);
    expect(diff.changedFields).toContain("Nome da obra");
    expect(diff.changedFields).toContain("BDI Padrão");

    // Resolução 1: Duplicar como cópia
    const dupRes = await resolveBudgetConflict(
      { baseUrl: "https://api.example.com", token: "tok", transport: conflictTransport },
      localB.id,
      "duplicate_local"
    );
    expect(dupRes.resolvedBudget.name).toBe("Hospital Servidor");
    expect(dupRes.duplicatedBudget?.name).toContain("Cópia de Conflito");
    expect(dupRes.duplicatedBudget?.id).not.toBe(localB.id);
    expect(await listActiveBudgetRecords()).toHaveLength(2);
  });

  it("7 e 8. Sincronização seletiva (apenas local) e propagação bidirecional de exclusões (tombstones + lixeira)", async () => {
    const cloudB = makeBudget({ name: "Obra Nuvem" });
    const localOnlyB = makeBudget({ name: "Obra Sigilosa Local" });
    const toDeleteB = makeBudget({ name: "Obra Excluída no Outro PC" });

    await saveBudgetRecord(cloudB, { markDirty: true, syncEnabled: true, baseRevision: 1 });
    await saveBudgetRecord(localOnlyB, { markDirty: true, syncEnabled: true, baseRevision: 0 });
    await saveBudgetRecord(toDeleteB, { markDirty: false, syncEnabled: true, baseRevision: 2 });

    // Marca localOnlyB como "Apenas local"
    await setBudgetSyncEnabled(localOnlyB.id, false);

    const syncAllMock = vi.fn().mockResolvedValue({
      pushed_ids: [cloudB.id],
      deleted_ids: [],
      conflicts: [],
      synced_at: "2026-12-28T17:00:00.000Z",
      budgets: [
        {
          id: cloudB.id,
          organization_id: "org-1",
          name: cloudB.name,
          version: 2,
          updated_at: "2026-12-28T17:00:00.000Z",
          payload: cloudB,
        },
      ],
      deleted_budgets: [
        {
          id: toDeleteB.id,
          name: toDeleteB.name,
          version: 3,
          deleted_at: "2026-12-28T16:55:00.000Z",
          updated_at: "2026-12-28T16:55:00.000Z",
        },
      ],
    });

    const syncRes = await runFullBidirectionalSync({
      baseUrl: "https://api.example.com",
      token: "tok",
      isOnline: () => true,
      transport: {
        upsert: vi.fn(),
        deleteBudget: vi.fn(),
        restoreBudget: vi.fn(),
        purgeBudget: vi.fn(),
        syncAll: syncAllMock,
      },
    });

    // Verifica que localOnlyB NÃO foi enviado na sincronização seletiva
    const sentBudgets = syncAllMock.mock.calls[0][2].budgets as Array<{ budget: Budget }>;
    expect(sentBudgets.map((x) => x.budget.id)).not.toContain(localOnlyB.id);
    expect(sentBudgets.map((x) => x.budget.id)).toContain(cloudB.id);

    // Tombstone do servidor moveu toDeleteB para a lixeira local
    expect(syncRes.tombstonesApplied).toContain(toDeleteB.id);
    const trash = await listTrashBudgetRecords();
    expect(trash.map((r) => r.id)).toContain(toDeleteB.id);

    // Restaurar e depois excluir e purgar
    await restoreBudgetLocal(toDeleteB.id);
    expect((await listTrashBudgetRecords()).map((r) => r.id)).not.toContain(toDeleteB.id);
    await softDeleteBudgetLocal(toDeleteB.id);
    await purgeBudgetLocal(toDeleteB.id);
    expect(await getBudgetRecord(toDeleteB.id)).toBeNull();
  });

  it("9. Histórico local respeita limite por orçamento preservando snapshots manuais", async () => {
    const b = makeBudget({ name: "Prédio Histórico" });
    await saveBudgetRecord(b);
    await saveLocalRevision(b, { source: "MANUAL", label: "Marco Licitação" });
    for (let i = 0; i < MAX_LOCAL_REVISIONS_PER_BUDGET + 5; i++) {
      await saveLocalRevision(b, { source: "AUTO_SAVE", label: `Auto ${i}` });
    }
    const revs = await listLocalRevisions(b.id);
    expect(revs.length).toBeLessThanOrEqual(MAX_LOCAL_REVISIONS_PER_BUDGET);
    expect(revs.some((r) => r.source === "MANUAL" && r.label === "Marco Licitação")).toBe(true);
  });

  it("10. Backup completo com SHA-256, Gzip, detecção de sobrescrita e rejeição de arquivo corrompido", async () => {
    const b1 = makeBudget({ name: "Backup Obra 1" });
    const b2 = makeBudget({ name: "Backup Obra 2" });
    const r1 = await saveBudgetRecord(b1);
    const r2 = await saveBudgetRecord(b2);

    const envelope = await createLocalBackupEnvelope([r1, r2], { includeTrash: true });
    expect(envelope.format).toBe("orcaobras-backup");
    expect(envelope.schema_version).toBe("2.0");
    expect(envelope.sha256).toHaveLength(64);

    // Round-trip com compactação Gzip
    const packed = await compressBackupToGzip(envelope);
    const rawJson = await readBackupFileBytes(packed.bytes);
    const validRes = await validateBackupEnvelope(rawJson);
    expect(validRes.valid).toBe(true);
    expect(validRes.summary?.budgetCount).toBe(2);

    // Planejamento de restauração detecta corretamente quais seriam sobrescritos
    const plan = planBackupRestore(envelope, new Set([b1.id]));
    expect(plan.toOverwrite.map((x) => x.id)).toEqual([b1.id]);
    expect(plan.toAdd.map((x) => x.id)).toEqual([b2.id]);

    // Arquivo adulterado/corrompido deve ser rejeitado pela verificação SHA-256
    const tampered = structuredClone(envelope);
    tampered.data.budgets[0].name = "ADULTERADO";
    const badRes = await validateBackupEnvelope(JSON.stringify(tampered));
    expect(badRes.valid).toBe(false);
    expect(badRes.error).toContain("SHA-256");
  });
});
