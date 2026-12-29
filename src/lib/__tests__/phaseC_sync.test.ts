import "fake-indexeddb/auto";
import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import {
  listOutboxOps,
  resetRepositoryForTests,
  saveBudgetRecord,
  setBudgetConflict,
} from "../budgetRepository";
import { resolveBudgetConflict } from "../syncEngine";
import { getCurrentTabId, subscribeTabBudgetSaved } from "../tabSync";
import * as storage from "../storage";

describe("Fase C — A-SYNC-001 (BroadcastChannel), A-SYNC-004 (duplicate_local outbox) e A-SYNC-005 (storage legado)", () => {
  it("A-SYNC-001: recebe notificação de outra aba via BroadcastChannel e ignora mensagens da própria aba", async () => {
    const received: string[] = [];
    const unsub = subscribeTabBudgetSaved((msg) => received.push(msg.budgetId));

    const otherTabChannel = new BroadcastChannel("orcaobras-sync");
    otherTabChannel.postMessage({
      type: "budget_saved",
      budgetId: "bud-other-tab",
      updatedAt: "2026-12-28T23:00:00Z",
      localVersion: 3,
      senderTabId: "different-tab-id",
    });
    otherTabChannel.postMessage({
      type: "budget_saved",
      budgetId: "bud-same-tab",
      updatedAt: "2026-12-28T23:00:00Z",
      localVersion: 4,
      senderTabId: getCurrentTabId(),
    });

    await new Promise((r) => setTimeout(r, 30));
    otherTabChannel.close();
    unsub();

    expect(received).toEqual(["bud-other-tab"]);
  });

  it("A-SYNC-004: resolveBudgetConflict(..., 'duplicate_local') enfileira imediatamente upsert da cópia no outbox", async () => {
    await resetRepositoryForTests();
    const localBudget = createDemoBudget();
    const serverBudget = { ...structuredClone(localBudget), name: "Versão Servidor" };
    await saveBudgetRecord(localBudget, { markDirty: true, baseRevision: 1 });
    await setBudgetConflict(localBudget.id, {
      budgetId: localBudget.id,
      detectedAt: "2026-12-28T23:10:00Z",
      localBudget,
      serverBudget,
      baseRevision: 1,
      serverRevision: 2,
      serverUpdatedAt: "2026-12-28T23:10:00Z",
      serverUpdatedBy: "colega@obra.com",
      code: "VERSION_CONFLICT",
      diff: {
        localName: localBudget.name,
        serverName: serverBudget.name,
        localStagesCount: localBudget.stages.length,
        serverStagesCount: serverBudget.stages.length,
        localItemsCount: 0,
        serverItemsCount: 0,
        changedFields: ["name"],
      },
    });

    const res = await resolveBudgetConflict({ baseUrl: "https://api.example", token: "tok" }, localBudget.id, "duplicate_local");
    expect(res.duplicatedBudget).toBeTruthy();
    const ops = await listOutboxOps();
    const dupOp = ops.find((o) => o.budgetId === res.duplicatedBudget!.id && o.kind === "upsert");
    expect(dupOp).toBeTruthy();
  });

  it("A-SYNC-005: função legada saveBudgets foi removida de storage.ts", () => {
    expect("saveBudgets" in storage).toBe(false);
    expect("loadBudgetsFromIdb" in storage).toBe(false);
  });
});
