import { describe, expect, it, beforeEach } from "vitest";
import {
  clearLocalBudgetsForOrgSwitch,
  enqueueOutboxOp,
  resetRepositoryForTests,
  getBudgetRecord,
  listAllBudgetRecords,
  listOutboxOps,
  saveBudgetRecord,
  softDeleteBudgetLocal,
} from "../budgetRepository";
import { runFullBidirectionalSync, type SyncTransport } from "../syncEngine";
import { createDemoBudget } from "../../data/demoBudget";
import type { Budget } from "../../types";

function makeBudget(id: string, name: string, updatedAt: string): Budget {
  return {
    ...createDemoBudget(),
    id,
    name,
    createdAt: "2026-12-29T10:00:00.000Z",
    updatedAt,
  };
}

describe("Reauditoria N1 (cliente) e N2 — Sync tombstones e conflito em voo", () => {
  beforeEach(async () => {
    await resetRepositoryForTests();
  });

  it("N1: cliente não reenvia tombstones já recebidos do servidor nem já propagados", async () => {
    const idServerDel = "budget-n1-server-del";
    const idLocalDel = "budget-n1-local-del";
    await saveBudgetRecord(makeBudget(idServerDel, "Obra Deletada Remoto", "2026-12-30T10:00:00.000Z"), {
      markDirty: false,
      syncEnabled: true,
      baseRevision: 1,
    });
    await saveBudgetRecord(makeBudget(idLocalDel, "Obra Deletada Local", "2026-12-30T10:00:00.000Z"), {
      markDirty: false,
      syncEnabled: true,
      baseRevision: 1,
    });
    await softDeleteBudgetLocal(idLocalDel, "2026-12-30T10:05:00.000Z");

    const sentDeletedIdsPerCall: string[][] = [];

    const transport: SyncTransport = {
      upsert: async () => { throw new Error("not used"); },
      deleteBudget: async () => {},
      restoreBudget: async () => { throw new Error("not used"); },
      purgeBudget: async () => {},
      syncAll: async (_baseUrl, _token, payload) => {
        sentDeletedIdsPerCall.push(payload.deletedIds.map((d) => d.id));
        return {
          synced_at: "2026-12-30T10:06:00.000Z",
          pushed_ids: [],
          deleted_ids: payload.deletedIds.map((d) => d.id),
          deleted_budgets: [
            { id: idServerDel, name: "Obra Deletada Remoto", version: 2, deleted_at: "2026-12-30T10:05:30.000Z", updated_at: "2026-12-30T10:05:30.000Z" },
            { id: idLocalDel, name: "Obra Deletada Local", version: 2, deleted_at: "2026-12-30T10:05:00.000Z", updated_at: "2026-12-30T10:05:00.000Z" },
          ],
          budgets: [],
          conflicts: [],
        };
      },
    };

    // 1º sync: envia apenas idLocalDel e recebe tombstone de idServerDel
    await runFullBidirectionalSync({
      baseUrl: "http://localhost:8000",
      token: "tok",
      isOnline: () => true,
      transport,
    });
    expect(sentDeletedIdsPerCall[0]).toEqual([idLocalDel]);

    // 2º sync: NÃO pode reenviar nenhum dos dois tombstones já aplicados
    await runFullBidirectionalSync({
      baseUrl: "http://localhost:8000",
      token: "tok",
      isOnline: () => true,
      transport,
    });
    expect(sentDeletedIdsPerCall[1]).toEqual([]);
  });

  it("N2: edição local em voo + versão nova de outro aparelho no servidor abre conflito sem sobrescrever", async () => {
    const id = "budget-n2-conflict";
    const v1 = makeBudget(id, "Versao 1 Comum", "2026-12-30T10:00:00.000Z");
    await saveBudgetRecord(v1, { markDirty: false, syncEnabled: true, baseRevision: 1 });

    const serverV2 = makeBudget(id, "Versao 2 Outro Aparelho", "2026-12-30T10:02:00.000Z");

    const transport: SyncTransport = {
      upsert: async () => { throw new Error("not used"); },
      deleteBudget: async () => {},
      restoreBudget: async () => { throw new Error("not used"); },
      purgeBudget: async () => {},
      syncAll: async () => {
        // Enquanto o sync está em voo, usuário edita localmente
        const localEdit = makeBudget(id, "Versao Local Em Voo", "2026-12-30T10:03:00.000Z");
        await saveBudgetRecord(localEdit, { markDirty: true, syncEnabled: true, baseRevision: 1 });
        // Servidor retorna versão 2 vinda de outro aparelho (não está em pushed_ids)
        return {
          synced_at: "2026-12-30T10:04:00.000Z",
          pushed_ids: [],
          deleted_ids: [],
          deleted_budgets: [],
          budgets: [
            {
              id,
              name: serverV2.name,
              uf: serverV2.uf,
              default_source_key: serverV2.defaultSourceKey,
              default_regime: serverV2.defaultRegime,
              version: 2,
              updated_at: "2026-12-30T10:02:00.000Z",
              updated_by_email: "outro@empresa.com",
              payload: serverV2,
            },
          ],
          conflicts: [],
        };
      },
    };

    const res = await runFullBidirectionalSync({
      baseUrl: "http://localhost:8000",
      token: "tok",
      isOnline: () => true,
      transport,
    });

    expect(res.conflicts.length).toBe(1);
    expect(res.conflicts[0].budgetId).toBe(id);
    expect(res.conflicts[0].serverRevision).toBe(2);
    expect(res.conflicts[0].localBudget.name).toBe("Versao Local Em Voo");
    expect(res.conflicts[0].serverBudget.name).toBe("Versao 2 Outro Aparelho");

    const saved = await getBudgetRecord(id);
    expect(saved?.meta.conflict).not.toBeNull();
    // NÃO deve enfileirar upsert automático com baseRevision=2 que sobrescreveria o outro aparelho
    const ops = await listOutboxOps();
    expect(ops.length).toBe(0);
  });

  it("N2 + B13: edição local em voo sobre push próprio (em pushed_ids) preserva edição e reagenda sem conflito", async () => {
    const id = "budget-n2-b13-own-push";
    const v1 = makeBudget(id, "Meu Push v1", "2026-12-30T10:00:00.000Z");
    await saveBudgetRecord(v1, { markDirty: true, syncEnabled: true, baseRevision: 1 });

    const transport: SyncTransport = {
      upsert: async () => { throw new Error("not used"); },
      deleteBudget: async () => {},
      restoreBudget: async () => { throw new Error("not used"); },
      purgeBudget: async () => {},
      syncAll: async () => {
        const localEdit = makeBudget(id, "Minha Edicao v2 Em Voo", "2026-12-30T10:03:00.000Z");
        await saveBudgetRecord(localEdit, { markDirty: true, syncEnabled: true, baseRevision: 1 });
        return {
          synced_at: "2026-12-30T10:04:00.000Z",
          pushed_ids: [id],
          deleted_ids: [],
          deleted_budgets: [],
          budgets: [
            {
              id,
              name: v1.name,
              uf: v1.uf,
              default_source_key: v1.defaultSourceKey,
              default_regime: v1.defaultRegime,
              version: 2,
              updated_at: "2026-12-30T10:01:00.000Z",
              payload: v1,
            },
          ],
          conflicts: [],
        };
      },
    };

    const res = await runFullBidirectionalSync({
      baseUrl: "http://localhost:8000",
      token: "tok",
      isOnline: () => true,
      transport,
    });

    expect(res.conflicts.length).toBe(0);
    const saved = await getBudgetRecord(id);
    expect(saved?.budget.name).toBe("Minha Edicao v2 Em Voo");
    expect(saved?.meta.baseRevision).toBe(2);
    expect(saved?.meta.dirty).toBe(true);
    const ops = await listOutboxOps();
    expect(ops.length).toBe(1);
    expect(ops[0].baseRevision).toBe(2);
  });

  it("B9: clearLocalBudgetsForOrgSwitch limpa obras e outbox locais ao trocar de empresa", async () => {
    const bOrgA = makeBudget("bud-org-a", "Obra Empresa A", "2026-12-30T10:00:00.000Z");
    await saveBudgetRecord(bOrgA, { markDirty: true, syncEnabled: true, baseRevision: 1 });
    await enqueueOutboxOp({ budgetId: bOrgA.id, kind: "upsert", baseRevision: 1 });

    expect((await listAllBudgetRecords()).length).toBe(1);
    expect((await listOutboxOps()).length).toBe(1);

    await clearLocalBudgetsForOrgSwitch();

    expect((await listAllBudgetRecords()).length).toBe(0);
    expect((await listOutboxOps()).length).toBe(0);
  });
});
