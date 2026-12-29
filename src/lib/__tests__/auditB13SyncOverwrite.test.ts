import { describe, expect, it, beforeEach } from "vitest";
import {
  resetRepositoryForTests,
  enqueueOutboxOp,
  getBudgetRecord,
  listOutboxOps,
  saveBudgetRecord,
} from "../budgetRepository";
import { processOutboxQueue, type SyncTransport } from "../syncEngine";
import type { Budget } from "../../types";

function makeBudget(id: string, name: string, updatedAt: string): Budget {
  return {
    id,
    name,
    client: "Cliente Teste",
    uf: "CE",
    bdiPadrao: 25,
    bdiDiferenciado: 15,
    encargosMode: "desonerado",
    defaultSourceKey: "SINAPI",
    stages: [],
    createdAt: "2026-12-29T10:00:00.000Z",
    updatedAt,
  };
}

describe("B13 — Preservação de edição feita durante o envio à nuvem", () => {
  beforeEach(async () => {
    await resetRepositoryForTests();
  });

  it("não sobrescreve edição v2 feita enquanto v1 ainda está em voo no processOutboxQueue", async () => {
    const id = "budget-b13-inflight";
    const v1 = makeBudget(id, "Versao 1", "2026-12-29T10:00:00.000Z");
    await saveBudgetRecord(v1, { markDirty: true, syncEnabled: true, baseRevision: 0 });
    await enqueueOutboxOp({ budgetId: id, kind: "upsert", baseRevision: 0 });

    const transport: SyncTransport = {
      upsert: async (_baseUrl, _token, budget) => {
        // Simula usuário editando para Versao 2 enquanto o envio de Versao 1 ainda não retornou
        const v2 = makeBudget(id, "Versao 2 Editada Em Voo", "2026-12-29T10:05:00.000Z");
        await saveBudgetRecord(v2, { markDirty: true, syncEnabled: true, baseRevision: 0 });
        return {
          ok: true,
          budget: {
            id: budget.id,
            name: budget.name,
            uf: budget.uf,
            default_source_key: budget.defaultSourceKey,
            default_regime: budget.encargosMode,
            version: 1,
            updated_at: "2026-12-29T10:01:00.000Z",
            payload: budget as unknown as Record<string, unknown>,
          },
        };
      },
      deleteBudget: async () => {},
      restoreBudget: async () => {
        throw new Error("not used");
      },
      purgeBudget: async () => {},
      syncAll: async () => {
        throw new Error("not used");
      },
    };

    const res = await processOutboxQueue({
      baseUrl: "http://localhost:8000",
      token: "tok",
      isOnline: () => true,
      transport,
    });

    expect(res.processed).toBe(1);
    const saved = await getBudgetRecord(id);
    expect(saved).not.toBeNull();
    // Versao 2 deve ser preservada e continuar dirty com baseRevision atualizada para 1
    expect(saved!.budget.name).toBe("Versao 2 Editada Em Voo");
    expect(saved!.meta.dirty).toBe(true);
    expect(saved!.meta.baseRevision).toBe(1);

    // Deve haver nova operação enfileirada na outbox para enviar a Versao 2
    const ops = await listOutboxOps();
    expect(ops.length).toBe(1);
    expect(ops[0].budgetId).toBe(id);
    expect(ops[0].baseRevision).toBe(1);
  });
});
