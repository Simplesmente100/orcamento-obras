import { describe, expect, it } from "vitest";
import {
  canPerform,
  checkPlanQuotas,
  computeCloudSyncPlan,
  createAuditEntry,
  exportAuditCsv,
  filterAuditLogs,
} from "../saasEngine";
import { createDemoBudget } from "../../data/demoBudget";

describe("Fase 4 — Plataforma SaaS Comercial (RBAC, Cotas, Auditoria e Sync)", () => {
  it("aplica matriz de permissões RBAC corretamente para todos os 5 papéis", () => {
    expect(canPerform("OWNER", "billing:manage")).toBe(true);
    expect(canPerform("OWNER", "budget:delete")).toBe(true);
    expect(canPerform("ADMIN", "team:manage")).toBe(true);
    expect(canPerform("ORCAMENTISTA", "budget:write")).toBe(true);
    expect(canPerform("ORCAMENTISTA", "billing:manage")).toBe(false);
    expect(canPerform("ORCAMENTISTA", "team:manage")).toBe(false);
    expect(canPerform("ENGENHEIRO_OBRA", "rdo:write")).toBe(true);
    expect(canPerform("ENGENHEIRO_OBRA", "budget:write")).toBe(false);
    expect(canPerform("VISUALIZADOR", "budget:read")).toBe(true);
    expect(canPerform("VISUALIZADOR", "budget:write")).toBe(false);
    expect(canPerform("VISUALIZADOR", "budget:delete")).toBe(false);
  });

  it("valida cotas dos planos FREE, PRO e EMPRESA", () => {
    const freeBlocked = checkPlanQuotas("FREE", {
      budgetsCount: 3,
      membersCount: 1,
      importedBasesCount: 2,
    });
    expect(freeBlocked.canCreateBudget).toBe(false);
    expect(freeBlocked.canInviteMember).toBe(false);
    expect(freeBlocked.canImportBase).toBe(false);
    expect(freeBlocked.warnings.length).toBe(3);

    const proOk = checkPlanQuotas("PRO", {
      budgetsCount: 5,
      membersCount: 3,
      importedBasesCount: 2,
    });
    expect(proOk.canCreateBudget).toBe(true);
    expect(proOk.canInviteMember).toBe(true);
    expect(proOk.warnings).toEqual([]);
  });

  it("registra, filtra e exporta trilha de auditoria em CSV", () => {
    const logs = [
      createAuditEntry({
        userEmail: "lucas@obra.com",
        userRole: "OWNER",
        action: "BUDGET_CREATE",
        resourceType: "budget",
        resourceId: "b-1",
        details: "Criada obra Escola Municipal",
        timestamp: "2026-03-10T12:00:00.000Z",
      }),
      createAuditEntry({
        userEmail: "ana@obra.com",
        userRole: "ORCAMENTISTA",
        action: "BASE_IMPORT_SQLITE",
        resourceType: "base",
        resourceId: "sinapi",
        details: "Importado sinapi.sqlite",
        timestamp: "2026-03-15T12:00:00.000Z",
      }),
    ];

    const onlyBudget = filterAuditLogs(logs, { action: "BUDGET_CREATE" });
    expect(onlyBudget).toHaveLength(1);
    expect(onlyBudget[0].resourceId).toBe("b-1");

    const byDate = filterAuditLogs(logs, { fromDate: "2026-03-12", toDate: "2026-03-20" });
    expect(byDate).toHaveLength(1);
    expect(byDate[0].action).toBe("BASE_IMPORT_SQLITE");

    const csv = exportAuditCsv(logs);
    expect(csv).toContain("Timestamp;Usuario;Papel;Acao");
    expect(csv).toContain("BUDGET_CREATE");
  });

  it("calcula plano de sincronização bidirecional Local <-> Nuvem com detecção de conflitos", () => {
    const localNew = { ...createDemoBudget(), id: "local-only", cloudVersion: 0 };
    const localModified = {
      ...createDemoBudget(),
      id: "shared-push",
      cloudVersion: 2,
      cloudSyncedAt: "2026-03-01T10:00:00.000Z",
      updatedAt: "2026-03-02T10:00:00.000Z",
    };
    const localConflict = {
      ...createDemoBudget(),
      id: "shared-conflict",
      cloudVersion: 1,
      cloudSyncedAt: "2026-03-01T10:00:00.000Z",
      updatedAt: "2026-03-03T10:00:00.000Z",
    };
    const cloudOnly = { ...createDemoBudget(), id: "cloud-only", name: "Obra da Nuvem" };

    const plan = computeCloudSyncPlan(
      [localNew, localModified, localConflict],
      [
        { id: "shared-push", name: localModified.name, version: 2, updated_at: "2026-03-01T10:00:00.000Z", payload: localModified },
        { id: "shared-conflict", name: localConflict.name, version: 3, updated_at: "2026-03-02T15:00:00.000Z", payload: localConflict },
        { id: "cloud-only", name: cloudOnly.name, version: 1, updated_at: "2026-03-02T12:00:00.000Z", payload: cloudOnly },
      ]
    );

    expect(plan.toPush.map((b) => b.id)).toEqual(["local-only", "shared-push"]);
    expect(plan.toPull.map((b) => b.id)).toEqual(["cloud-only"]);
    expect(plan.conflicts).toHaveLength(1);
    expect(plan.conflicts[0].budgetId).toBe("shared-conflict");
    expect(plan.mergedBudgets).toHaveLength(4);
  });
});
