import { describe, expect, it, beforeEach } from "vitest";
import {
  resetRepositoryForTests,
  alignLocalDataForSession,
  resolveAnonymousLocalData,
  setActiveLocalOrganizationId,
  listAllBudgetRecords,
  saveBudgetRecord,
  enqueueOutboxOp,
  listOutboxOps,
  swapLocalDataForOrganization,
} from "../budgetRepository";
import { processOutboxQueue, runFullBidirectionalSync, type SyncTransport } from "../syncEngine";
import { createDemoBudget } from "../../data/demoBudget";
import type { Budget } from "../../types";

function makeBudget(id: string, name: string): Budget {
  return { ...createDemoBudget(), id, name, updatedAt: "2026-12-30T10:00:00.000Z" };
}

function token(org: string, sub: string) {
  const payload = btoa(JSON.stringify({ org_id: org, sub })).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/g, "");
  return "h." + payload + ".s";
}

function countingTransport(sent: string[]): SyncTransport {
  return {
    upsert: async (_u: string, _t: string, b: Budget) => {
      sent.push(b.id);
      return { ok: true, budget: { id: b.id, name: b.name, uf: b.uf, default_source_key: b.defaultSourceKey, default_regime: b.defaultRegime, version: 1, updated_at: b.updatedAt, payload: b } };
    },
    deleteBudget: async () => {},
    restoreBudget: async () => { throw new Error("unused"); },
    purgeBudget: async () => {},
    syncAll: async (_u: string, _t: string, payload: { budgets: { budget: Budget }[] }) => {
      for (const b of payload.budgets) sent.push(b.budget.id);
      return { synced_at: "2026-12-30T10:06:00.000Z", pushed_ids: [], deleted_ids: [], budgets: [], conflicts: [] };
    },
  } as unknown as SyncTransport;
}

describe("Auditoria 3 — N6 separação por usuário e empresa", () => {
  beforeEach(async () => {
    await resetRepositoryForTests();
  });

  it("sair da conta A e entrar com a conta B não leva as obras de A para B", async () => {
    await alignLocalDataForSession({ userId: "user-a", organizationId: "org-a" });
    await saveBudgetRecord(makeBudget("obra-a", "Obra da conta A"), { markDirty: true, syncEnabled: true, baseRevision: 0 });
    await enqueueOutboxOp({ budgetId: "obra-a", kind: "upsert", baseRevision: 0 });

    // logout
    await alignLocalDataForSession(null);
    expect((await listAllBudgetRecords()).map((r) => r.id)).not.toContain("obra-a");

    // login conta B
    const t = await alignLocalDataForSession({ userId: "user-b", organizationId: "org-b" });
    expect(t.needsAnonymousDecision).toBe(false);
    const sent: string[] = [];
    const cfg = { baseUrl: "http://x", token: token("org-b", "user-b"), isOnline: () => true, transport: countingTransport(sent) };
    await processOutboxQueue(cfg);
    await runFullBidirectionalSync(cfg);
    expect(sent).not.toContain("obra-a");

    // A volta: recupera suas obras e pendências
    await alignLocalDataForSession(null);
    await alignLocalDataForSession({ userId: "user-a", organizationId: "org-a" });
    expect((await listAllBudgetRecords()).map((r) => r.id)).toContain("obra-a");
    expect((await listOutboxOps()).map((o) => o.budgetId)).toContain("obra-a");
  });

  it("outra conta da mesma empresa também não recebe os dados locais da anterior", async () => {
    await alignLocalDataForSession({ userId: "user-a", organizationId: "org-x" });
    await saveBudgetRecord(makeBudget("obra-local-a", "Só local de A"), { markDirty: true, syncEnabled: false, baseRevision: 0 });
    await alignLocalDataForSession(null);
    await alignLocalDataForSession({ userId: "user-b", organizationId: "org-x" });
    expect((await listAllBudgetRecords()).map((r) => r.id)).not.toContain("obra-local-a");
  });

  it("sessão expirada (sem logout explícito) seguida de outra conta: dados anteriores ficam arquivados", async () => {
    await alignLocalDataForSession({ userId: "user-a", organizationId: "org-a" });
    await saveBudgetRecord(makeBudget("obra-a", "Obra da conta A"), { markDirty: true, syncEnabled: true, baseRevision: 1 });
    // outra aba entra direto com B sem passar por logout
    await alignLocalDataForSession({ userId: "user-b", organizationId: "org-b" });
    expect((await listAllBudgetRecords()).map((r) => r.id)).not.toContain("obra-a");
    const sent: string[] = [];
    await runFullBidirectionalSync({ baseUrl: "http://x", token: token("org-a", "user-a"), isOnline: () => true, transport: countingTransport(sent) });
    expect(sent).toEqual([]);
  });

  it("obras criadas sem login só vão para a conta se o usuário aceitar", async () => {
    await saveBudgetRecord(makeBudget("obra-anon", "Obra sem login"), { markDirty: true, syncEnabled: true, baseRevision: 0 });
    const t = await alignLocalDataForSession({ userId: "user-b", organizationId: "org-b" });
    expect(t.needsAnonymousDecision).toBe(true);
    const sent: string[] = [];
    await runFullBidirectionalSync({ baseUrl: "http://x", token: token("org-b", "user-b"), isOnline: () => true, transport: countingTransport(sent) });
    expect(sent).not.toContain("obra-anon");

    await resolveAnonymousLocalData({ userId: "user-b", organizationId: "org-b" }, false);
    expect((await listAllBudgetRecords()).map((r) => r.id)).not.toContain("obra-anon");
    await runFullBidirectionalSync({ baseUrl: "http://x", token: token("org-b", "user-b"), isOnline: () => true, transport: countingTransport(sent) });
    expect(sent).not.toContain("obra-anon");
  });

  it("obras criadas sem login são mantidas quando o usuário aceita", async () => {
    await saveBudgetRecord(makeBudget("obra-anon", "Obra sem login"), { markDirty: true, syncEnabled: true, baseRevision: 0 });
    await alignLocalDataForSession({ userId: "user-b", organizationId: "org-b" });
    await resolveAnonymousLocalData({ userId: "user-b", organizationId: "org-b" }, true);
    expect((await listAllBudgetRecords()).map((r) => r.id)).toContain("obra-anon");
    const sent: string[] = [];
    await runFullBidirectionalSync({ baseUrl: "http://x", token: token("org-b", "user-b"), isOnline: () => true, transport: countingTransport(sent) });
    expect(sent).toContain("obra-anon");
  });

  it("dados antigos marcados só pela empresa continuam com a mesma empresa (B9)", async () => {
    await setActiveLocalOrganizationId("org-a");
    await saveBudgetRecord(makeBudget("obra-antiga", "Obra antiga"), { markDirty: false, syncEnabled: true, baseRevision: 1 });
    const t = await alignLocalDataForSession({ userId: "user-a", organizationId: "org-a" });
    expect(t.needsAnonymousDecision).toBe(false);
    expect((await listAllBudgetRecords()).map((r) => r.id)).toContain("obra-antiga");
    await swapLocalDataForOrganization("org-a", "org-b");
    expect((await listAllBudgetRecords()).map((r) => r.id)).not.toContain("obra-antiga");
    await swapLocalDataForOrganization("org-b", "org-a");
    expect((await listAllBudgetRecords()).map((r) => r.id)).toContain("obra-antiga");
  });
});
