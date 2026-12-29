function makeStorage(): Storage {
  const store = new Map<string, string>();
  return {
    get length() { return store.size; },
    clear() { store.clear(); },
    getItem(k: string) { return store.has(k) ? store.get(k)! : null; },
    key(i: number) { return Array.from(store.keys())[i] ?? null; },
    removeItem(k: string) { store.delete(k); },
    setItem(k: string, v: string) { store.set(k, String(v)); },
  };
}
if (typeof globalThis.localStorage === "undefined") {
  (globalThis as unknown as { localStorage: Storage }).localStorage = makeStorage();
}
if (typeof globalThis.sessionStorage === "undefined") {
  (globalThis as unknown as { sessionStorage: Storage }).sessionStorage = makeStorage();
}

import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearEphemeralCloudTokens, hasPersistedCloudSessionHint, loadSaasState, saveSaasState } from "../storage";
import { canPerform } from "../saasEngine";
import { runFullBidirectionalSync, type SyncTransport } from "../syncEngine";
import { createDemoBudget } from "../../data/demoBudget";
import { saveBudgetRecord, listActiveBudgetRecords } from "../budgetRepository";
import type { CloudSession, SaasState } from "../../types";

describe("Grupo 1 — Sessão, permissões e equipe (U-002, U-003, U-004, U-011, U-012)", () => {
  beforeEach(() => {
    localStorage.clear();
    sessionStorage.clear();
  });

  it("U-003: VISUALIZADOR não vira OWNER ao perder tokens efêmeros e cair no modo local", () => {
    const viewerSession: CloudSession = {
      accessToken: "jwt-access-123",
      refreshToken: "jwt-refresh-456",
      userId: "u-viewer",
      email: "visualizador@obra.com.br",
      fullName: "Maria Visualizadora",
      organizationId: "org-1",
      organizationName: "Construtora Teste",
      role: "VISUALIZADOR",
      planKey: "PREMIUM",
      subscriptionStatus: "ACTIVE",
    };

    const initial = loadSaasState();
    const withViewer: SaasState = {
      ...initial,
      localRole: "OWNER",
      cloudSession: viewerSession,
    };
    saveSaasState(withViewer);

    clearEphemeralCloudTokens();
    sessionStorage.clear();

    expect(hasPersistedCloudSessionHint()).toBe(true);
    const reloaded = loadSaasState();
    expect(reloaded.cloudSession).toBeNull();
    expect(reloaded.localRole).toBe("VISUALIZADOR");
    expect(canPerform(reloaded.localRole, "budget:write")).toBe(false);
    expect(canPerform(reloaded.localRole, "budget:delete")).toBe(false);
    expect(canPerform(reloaded.localRole, "budget:read")).toBe(true);
  });

  it("U-004: sincronização em modo readOnly (VISUALIZADOR) baixa obras da equipe sem enviar demo local nem gerar conflito", async () => {
    const demo = createDemoBudget();
    await saveBudgetRecord(demo, {
      markDirty: false,
      syncEnabled: true,
      baseRevision: 0,
    });

    const serverBudget = {
      ...createDemoBudget(),
      id: "obra-equipe-001",
      name: "Obra Compartilhada da Equipe",
      cloudVersion: 3,
    };

    const syncAll = vi.fn<SyncTransport["syncAll"]>(async () => ({
      synced_at: "2026-12-29T12:00:00Z",
      pushed_ids: [],
      deleted_ids: [],
      conflicts: [],
      tombstones_applied: [],
      budgets: [
        {
          id: serverBudget.id,
          name: serverBudget.name,
          client: serverBudget.client,
          city: serverBudget.city,
          uf: serverBudget.uf,
          obra_type: serverBudget.obraType,
          area_m2: serverBudget.areaM2,
          bdi_padrao: serverBudget.bdiPadrao,
          bdi_diferenciado: serverBudget.bdiDiferenciado,
          total_com_bdi: 100000,
          version: 3,
          updated_at: "2026-12-29T12:00:00Z",
          deleted_at: null,
          payload: serverBudget,
        },
      ],
    }));

    const transport: SyncTransport = {
      upsert: vi.fn(),
      deleteBudget: vi.fn(),
      restoreBudget: vi.fn(),
      purgeBudget: vi.fn(),
      syncAll,
    };

    const result = await runFullBidirectionalSync({
      baseUrl: "https://api.example.test",
      token: "viewer-token",
      readOnly: true,
      isOnline: () => true,
      transport,
    });

    expect(syncAll).toHaveBeenCalledTimes(1);
    const callArg = syncAll.mock.calls[0][2];
    expect(callArg.budgets).toEqual([]);
    expect(callArg.deletedIds).toEqual([]);
    expect(result.conflicts).toHaveLength(0);

    const active = await listActiveBudgetRecords();
    expect(active.some((r) => r.id === "obra-equipe-001")).toBe(true);
  });
});
