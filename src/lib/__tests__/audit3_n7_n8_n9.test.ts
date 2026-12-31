import { describe, expect, it, beforeEach } from "vitest";
import {
  resetRepositoryForTests,
  enqueueOutboxOp,
  getBudgetRecord,
  listOutboxOps,
  listLocalRevisions,
  saveBudgetRecord,
  softDeleteBudgetLocal,
  restoreBudgetPreservingLocalEdits,
  setBudgetConflict,
} from "../budgetRepository";
import { processOutboxQueue, resolveBudgetConflict, type SyncTransport } from "../syncEngine";
import type { Budget } from "../../types";
import { createDemoBudget } from "../../data/demoBudget";

function makeBudget(id: string, name: string, updatedAt: string): Budget {
  return {
    ...createDemoBudget(),
    id,
    name,
    createdAt: "2026-12-29T10:00:00.000Z",
    updatedAt,
  };
}

function cloudRow(b: Budget, version: number) {
  return {
    id: b.id,
    name: b.name,
    uf: b.uf,
    default_source_key: b.defaultSourceKey,
    default_regime: b.defaultRegime,
    version,
    updated_at: "2026-12-30T10:01:00.000Z",
    payload: b,
  };
}

const tick = (ms = 20) => new Promise((r) => setTimeout(r, ms));

describe("Auditoria 3 — N7, N8, N9", () => {
  beforeEach(async () => {
    await resetRepositoryForTests();
  });

  it("N7: dois envios simultâneos da fila não geram conflito da pessoa com ela mesma", async () => {
    const id = "budget-n7";
    await saveBudgetRecord(makeBudget(id, "Versao 1", "2026-12-30T10:00:00.000Z"), { markDirty: true, syncEnabled: true, baseRevision: 1 });
    await enqueueOutboxOp({ budgetId: id, kind: "upsert", baseRevision: 1 });

    let serverVersion = 1;
    const calls: { name: string; base: number | undefined }[] = [];
    let release!: () => void;
    const gate = new Promise<void>((r) => (release = r));
    const transport = {
      upsert: async (_u: string, _t: string, budget: Budget, opts: { baseRevision?: number }) => {
        calls.push({ name: budget.name, base: opts.baseRevision });
        if (calls.length === 1) await gate;
        if (opts.baseRevision !== serverVersion) {
          return {
            ok: false,
            conflict: {
              detail: "conflito",
              code: "VERSION_CONFLICT",
              budget_id: id,
              base_revision: opts.baseRevision ?? 0,
              server_revision: serverVersion,
              server_updated_at: "2026-12-30T10:01:00.000Z",
              server_updated_by: null,
              server_budget: cloudRow(makeBudget(id, "Versao 1", "2026-12-30T10:00:00.000Z"), serverVersion),
            },
          };
        }
        serverVersion += 1;
        return { ok: true, budget: cloudRow(budget, serverVersion) };
      },
      deleteBudget: async () => {},
      restoreBudget: async () => { throw new Error("unused"); },
      purgeBudget: async () => {},
      syncAll: async () => { throw new Error("unused"); },
    } as unknown as SyncTransport;

    const cfg = { baseUrl: "http://x", token: "tok", isOnline: () => true, transport };
    const first = processOutboxQueue(cfg);
    await tick();
    // Nova edição enquanto o primeiro envio está em voo
    await saveBudgetRecord(makeBudget(id, "Versao 2", "2026-12-30T10:02:00.000Z"), { markDirty: true, baseRevision: 1 });
    await enqueueOutboxOp({ budgetId: id, kind: "upsert", baseRevision: 1 });
    const second = processOutboxQueue(cfg);
    await tick();
    release();
    await Promise.all([first, second]);
    await tick();

    const rec = await getBudgetRecord(id);
    expect(calls.map((c) => c.name)).toEqual(["Versao 1", "Versao 2"]);
    expect(calls[1].base).toBe(2);
    expect(rec!.meta.conflict).toBeNull();
    expect(rec!.budget.name).toBe("Versao 2");
    expect((await listOutboxOps()).length).toBe(0);
  });

  it("N8: excluir e restaurar com edição pendente envia o conteúdo local e guarda cópia no histórico", async () => {
    const id = "budget-n8";
    // Obra sincronizada (v1), depois editada offline (pendente)
    await saveBudgetRecord(makeBudget(id, "Original", "2026-12-30T10:00:00.000Z"), { markDirty: false, syncEnabled: true, baseRevision: 1 });
    await saveBudgetRecord(makeBudget(id, "Edicao pendente", "2026-12-30T10:05:00.000Z"), { markDirty: true, baseRevision: 1 });
    await enqueueOutboxOp({ budgetId: id, kind: "upsert", baseRevision: 1 });

    // Excluir (como deleteBudget faz)
    const before = await getBudgetRecord(id);
    await softDeleteBudgetLocal(id);
    if (before!.meta.baseRevision > 0) await enqueueOutboxOp({ budgetId: id, kind: "delete", baseRevision: before!.meta.baseRevision });

    // Restaurar (como restoreBudgetFromTrash faz hoje)
    await restoreBudgetPreservingLocalEdits(id);

    const sent: string[] = [];
    let serverDeleted = false;
    const transport = {
      upsert: async (_u: string, _t: string, budget: Budget) => {
        sent.push("upsert:" + budget.name);
        return { ok: true, budget: cloudRow(budget, 3) };
      },
      deleteBudget: async () => { sent.push("delete"); serverDeleted = true; },
      restoreBudget: async () => {
        sent.push("restore");
        serverDeleted = false;
        return cloudRow(makeBudget(id, "Original", "2026-12-30T10:00:00.000Z"), 3);
      },
      purgeBudget: async () => {},
      syncAll: async () => { throw new Error("unused"); },
    } as unknown as SyncTransport;
    void serverDeleted;
    await processOutboxQueue({ baseUrl: "http://x", token: "tok", isOnline: () => true, transport });

    const rec = await getBudgetRecord(id);
    expect(rec!.meta.deletedAt).toBeNull();
    expect(rec!.budget.name).toBe("Edicao pendente");
    expect(sent.some((s) => s === "upsert:Edicao pendente")).toBe(true);
    expect((await listLocalRevisions(id)).some((r) => r.budget.name === "Edicao pendente")).toBe(true);
  });

  it("N8: exclusão já enviada — restaurar mantém a edição local e a reenvia", async () => {
    const id = "budget-n8-sent";
    await saveBudgetRecord(makeBudget(id, "Original", "2026-12-30T10:00:00.000Z"), { markDirty: false, syncEnabled: true, baseRevision: 1 });
    await saveBudgetRecord(makeBudget(id, "Edicao pendente", "2026-12-30T10:05:00.000Z"), { markDirty: true, baseRevision: 1 });
    await enqueueOutboxOp({ budgetId: id, kind: "upsert", baseRevision: 1 });
    await softDeleteBudgetLocal(id);
    await enqueueOutboxOp({ budgetId: id, kind: "delete", baseRevision: 1 });
    const sent: string[] = [];
    const transport = {
      upsert: async (_u: string, _t: string, budget: Budget, opts: { baseRevision?: number }) => {
        sent.push("upsert:" + budget.name + ":" + opts.baseRevision);
        return { ok: true, budget: cloudRow(budget, 4) };
      },
      deleteBudget: async () => { sent.push("delete"); },
      restoreBudget: async () => {
        sent.push("restore");
        return cloudRow(makeBudget(id, "Original", "2026-12-30T10:00:00.000Z"), 3);
      },
      purgeBudget: async () => {},
      syncAll: async () => { throw new Error("unused"); },
    } as unknown as SyncTransport;
    const cfg = { baseUrl: "http://x", token: "tok", isOnline: () => true, transport };
    await processOutboxQueue(cfg); // exclusão enviada
    expect(sent).toEqual(["delete"]);
    await restoreBudgetPreservingLocalEdits(id);
    await processOutboxQueue(cfg);
    await processOutboxQueue(cfg);
    const rec = await getBudgetRecord(id);
    expect(rec!.meta.deletedAt).toBeNull();
    expect(rec!.budget.name).toBe("Edicao pendente");
    expect(sent).toEqual(["delete", "restore", "upsert:Edicao pendente:3"]);
  });
});

describe("Auditoria 3 — N9", () => {
  beforeEach(async () => {
    await resetRepositoryForTests();
  });

  async function setupConflict(id: string) {
    // Conflito detectado com a cópia local "Antes"
    await saveBudgetRecord(makeBudget(id, "Antes", "2026-12-30T10:00:00.000Z"), { markDirty: true, syncEnabled: true, baseRevision: 1 });
    const server = makeBudget(id, "Servidor", "2026-12-30T10:03:00.000Z");
    await setBudgetConflict(id, {
      budgetId: id,
      code: "VERSION_CONFLICT",
      baseRevision: 1,
      serverRevision: 2,
      serverUpdatedAt: "2026-12-30T10:03:00.000Z",
      serverUpdatedBy: null,
      localBudget: makeBudget(id, "Antes", "2026-12-30T10:00:00.000Z"),
      serverBudget: server,
      diff: {} as never,
      detectedAt: "2026-12-30T10:03:00.000Z",
    });
    // Edição posterior, sem conexão
    await saveBudgetRecord(makeBudget(id, "Depois", "2026-12-30T10:10:00.000Z"), { markDirty: true });
  }

  it("N9: manter servidor guarda no histórico a cópia local atual", async () => {
    const id = "budget-n9-server";
    await setupConflict(id);
    await resolveBudgetConflict({ baseUrl: "http://x", token: "tok" }, id, "keep_server");
    const revs = await listLocalRevisions(id);
    const backup = revs.find((r) => r.source === "CONFLICT_BACKUP");
    expect(backup?.budget.name).toBe("Depois");
    expect((await getBudgetRecord(id))!.budget.name).toBe("Servidor");
  });

  it("N9: manter local envia a cópia local atual", async () => {
    const id = "budget-n9-local";
    await setupConflict(id);
    const sent: string[] = [];
    const transport = {
      upsert: async (_u: string, _t: string, budget: Budget) => {
        sent.push(budget.name);
        return { ok: true, budget: cloudRow(budget, 3) };
      },
    } as unknown as SyncTransport;
    await resolveBudgetConflict({ baseUrl: "http://x", token: "tok", transport }, id, "keep_local");
    expect(sent).toEqual(["Depois"]);
    expect((await getBudgetRecord(id))!.budget.name).toBe("Depois");
  });
});
