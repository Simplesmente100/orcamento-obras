import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import type {
  ActiveTab,
  ApiConfig,
  AuditLogEntry,
  BillingCycle,
  BillingProvider,
  Budget,
  CloudSession,
  CloudSyncSummary,
  CompanySettings,
  PlanKey,
  PriceBaseDataset,
  SaasPermission,
  SaasState,
  TeamMember,
  UserRole,
} from "../types";
import { createDefaultCustomBase, DEMO_BASES } from "../data/demoBases";
import { createDemoBudget } from "../data/demoBudget";
import {
  loadActiveBudgetId,
  loadApiConfig,
  loadBudgets,
  loadBudgetsFromIdb,
  loadCompanySettings,
  loadCustomBase,
  loadCustomBaseFromIdb,
  loadSaasState,
  loadSaasStateFromIdb,
  saveActiveBudgetId,
  saveApiConfig,
  saveBudgets,
  saveCompanySettings,
  saveCustomBase,
  saveSaasState,
} from "../lib/storage";
import {
  deleteImportedBaseFromIdb,
  loadImportedBasesFromIdb,
  saveImportedBaseToIdb,
} from "../lib/sqliteImporter";
import {
  canPerform,
  checkPlanQuotas,
  createAuditEntry,
  type QuotaCheckResult,
} from "../lib/saasEngine";
import { fetchCloudMembers, syncCloudBudgets } from "../lib/saasApi";
import { fromCloudBudgetPayload } from "../lib/budgetSyncContract";
import { getDatasetKey } from "../lib/universalBaseImporter";

interface AppContextValue {
  activeTab: ActiveTab;
  setActiveTab: (tab: ActiveTab) => void;
  budgets: Budget[];
  activeBudget: Budget;
  setActiveBudgetId: (id: string) => void;
  createBudget: (budget: Budget) => void;
  updateBudget: (budget: Budget) => void;
  updateActiveBudget: (updater: (b: Budget) => Budget) => void;
  duplicateBudget: (id: string) => Budget | null;
  deleteBudget: (id: string) => void;
  importBudgetJson: (budget: Budget) => void;
  bases: PriceBaseDataset[];
  allBases: PriceBaseDataset[];
  customBase: PriceBaseDataset;
  updateCustomBase: (base: PriceBaseDataset) => void;
  importedBases: PriceBaseDataset[];
  addImportedBase: (base: PriceBaseDataset) => Promise<void>;
  removeImportedBase: (sourceKey: string) => Promise<void>;
  hasOnlyDemoBases: boolean;
  company: CompanySettings;
  updateCompany: (settings: CompanySettings) => void;
  apiConfig: ApiConfig;
  updateApiConfig: (config: ApiConfig) => void;
  // Fase 4 — SaaS Dual-Mode (Local + Nuvem)
  saas: SaasState;
  currentRole: UserRole;
  currentUserEmail: string;
  isCloudMode: boolean;
  quotaStatus: QuotaCheckResult;
  can: (permission: SaasPermission) => boolean;
  logAudit: (action: string, resourceType: string, details: string, resourceId?: string | null) => void;
  setLocalRole: (role: UserRole) => void;
  addLocalMember: (input: { email: string; displayName: string; role: UserRole }) => void;
  updateLocalMemberRole: (memberId: string, role: UserRole) => void;
  removeLocalMember: (memberId: string) => void;
  setTeamMembers: (members: TeamMember[]) => void;
  setPlanLocalOrCloud: (planKey: PlanKey, provider?: BillingProvider | null, cycle?: BillingCycle) => void;
  setCloudSession: (session: CloudSession | null) => void;
  mergeCloudAuditLogs: (cloudLogs: AuditLogEntry[]) => void;
  syncWithCloud: () => Promise<CloudSyncSummary>;
}

const AppContext = createContext<AppContextValue | null>(null);

function hydrateDemoFase3(list: Budget[]): Budget[] {
  const demo = createDemoBudget();
  return list.map((b) => {
    if (b.id !== "demo-residencia-140") return b;
    return {
      ...b,
      gantt: b.gantt ?? demo.gantt,
      rdoEntries: b.rdoEntries ?? demo.rdoEntries,
      suppliers: b.suppliers ?? demo.suppliers,
      requisitions: b.requisitions ?? demo.requisitions,
      purchaseOrders: b.purchaseOrders ?? demo.purchaseOrders,
      additives: b.additives ?? demo.additives,
      inccConfig: b.inccConfig ?? demo.inccConfig,
      expenses: b.expenses ?? demo.expenses,
      bidProposals: b.bidProposals ?? demo.bidProposals,
      winningProposalId: b.winningProposalId !== undefined ? b.winningProposalId : demo.winningProposalId,
    };
  });
}

export const AppProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [activeTab, setActiveTab] = useState<ActiveTab>("dashboard");

  const [budgets, setBudgets] = useState<Budget[]>(() => {
    const saved = loadBudgets();
    return saved && saved.length > 0 ? hydrateDemoFase3(saved) : [createDemoBudget()];
  });

  const [activeBudgetId, setActiveBudgetIdState] = useState<string>(() => {
    const savedId = loadActiveBudgetId();
    return savedId || budgets[0]?.id || "demo-residencia-140";
  });

  const [customBase, setCustomBaseState] = useState<PriceBaseDataset>(() => {
    return loadCustomBase() ?? createDefaultCustomBase();
  });

  const [importedBases, setImportedBases] = useState<PriceBaseDataset[]>([]);
  const [company, setCompanyState] = useState<CompanySettings>(() => loadCompanySettings());
  const [apiConfig, setApiConfigState] = useState<ApiConfig>(() => loadApiConfig());
  const [saas, setSaas] = useState<SaasState>(() => loadSaasState());

  useEffect(() => {
    loadImportedBasesFromIdb().then((list) => {
      if (list.length > 0) setImportedBases(list);
    });
    loadBudgetsFromIdb().then((idbBudgets) => {
      if (idbBudgets && idbBudgets.length > 0) {
        setBudgets(hydrateDemoFase3(idbBudgets));
      }
    });
    loadCustomBaseFromIdb().then((idbCustom) => {
      if (idbCustom) {
        setCustomBaseState(idbCustom);
      }
    });
    loadSaasStateFromIdb().then((idbSaas) => {
      if (idbSaas) {
        setSaas(idbSaas);
      }
    });
  }, []);

  useEffect(() => {
    saveBudgets(budgets);
  }, [budgets]);

  useEffect(() => {
    saveSaasState(saas);
  }, [saas]);

  const activeBudget = useMemo(() => {
    return budgets.find((b) => b.id === activeBudgetId) ?? budgets[0];
  }, [budgets, activeBudgetId]);

  const isCloudMode = Boolean(saas.cloudSession && apiConfig.baseUrl);
  const currentRole: UserRole = saas.cloudSession ? saas.cloudSession.role : saas.localRole;
  const currentUserEmail = saas.cloudSession ? saas.cloudSession.email : saas.localUserEmail;
  const activePlanKey: PlanKey = saas.cloudSession ? saas.cloudSession.planKey : saas.planKey;

  const quotaStatus = useMemo(
    () =>
      checkPlanQuotas(activePlanKey, {
        budgetsCount: budgets.length,
        membersCount: saas.members.length,
        importedBasesCount: importedBases.length,
      }),
    [activePlanKey, budgets.length, saas.members.length, importedBases.length]
  );

  const can = (permission: SaasPermission) => canPerform(currentRole, permission);

  const logAudit = (
    action: string,
    resourceType: string,
    details: string,
    resourceId?: string | null
  ) => {
    const entry = createAuditEntry({
      userEmail: currentUserEmail,
      userRole: currentRole,
      action,
      resourceType,
      resourceId: resourceId ?? null,
      details,
      origin: isCloudMode ? "CLOUD" : "LOCAL",
    });
    setSaas((prev) => ({
      ...prev,
      auditLogs: [entry, ...prev.auditLogs].slice(0, 500),
    }));
  };

  const setActiveBudgetId = (id: string) => {
    setActiveBudgetIdState(id);
    saveActiveBudgetId(id);
  };

  const createBudget = (budget: Budget) => {
    if (!can("budget:write")) return;
    setBudgets((prev) => [budget, ...prev]);
    setActiveBudgetId(budget.id);
    logAudit("BUDGET_CREATE", "budget", `Obra criada: ${budget.name} (${budget.uf})`, budget.id);
  };

  const updateBudget = (updated: Budget) => {
    if (!can("budget:write")) return;
    const stamped = { ...updated, updatedAt: new Date().toISOString() };
    setBudgets((prev) => prev.map((b) => (b.id === stamped.id ? stamped : b)));
  };

  const updateActiveBudget = (updater: (b: Budget) => Budget) => {
    if (!can("budget:write") && !can("rdo:write") && !can("measurement:write")) return;
    setBudgets((prev) =>
      prev.map((b) =>
        b.id === activeBudget.id
          ? { ...updater(b), updatedAt: new Date().toISOString() }
          : b
      )
    );
  };

  const duplicateBudget = (id: string): Budget | null => {
    if (!can("budget:write")) return null;
    const found = budgets.find((b) => b.id === id);
    if (!found) return null;
    const copy: Budget = {
      ...structuredClone(found),
      id: `orc-${Date.now()}`,
      name: `${found.name} (Cópia)`,
      cloudVersion: 0,
      cloudSyncedAt: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    setBudgets((prev) => [copy, ...prev]);
    setActiveBudgetId(copy.id);
    logAudit("BUDGET_DUPLICATE", "budget", `Obra duplicada a partir de ${found.name}`, copy.id);
    return copy;
  };

  const deleteBudget = (id: string) => {
    if (!can("budget:delete")) return;
    const target = budgets.find((b) => b.id === id);
    setBudgets((prev) => {
      const next = prev.filter((b) => b.id !== id);
      if (next.length === 0) {
        const demo = createDemoBudget();
        setActiveBudgetId(demo.id);
        return [demo];
      }
      if (activeBudgetId === id) {
        setActiveBudgetId(next[0].id);
      }
      return next;
    });
    if (target) {
      logAudit("BUDGET_DELETE", "budget", `Obra removida: ${target.name}`, id);
    }
  };

  const importBudgetJson = (budget: Budget) => {
    if (!can("budget:write")) return;
    const imported: Budget = {
      ...budget,
      id: `orc-${Date.now()}`,
      cloudVersion: 0,
      cloudSyncedAt: null,
      updatedAt: new Date().toISOString(),
    };
    setBudgets((prev) => [imported, ...prev]);
    setActiveBudgetId(imported.id);
    logAudit("BUDGET_IMPORT_JSON", "budget", `Backup JSON importado: ${imported.name}`, imported.id);
  };

  const updateCustomBase = (base: PriceBaseDataset) => {
    setCustomBaseState(base);
    saveCustomBase(base);
  };

  const addImportedBase = async (base: PriceBaseDataset) => {
    const normalized: PriceBaseDataset = {
      ...base,
      datasetKey: getDatasetKey(base),
    };
    await saveImportedBaseToIdb(normalized);
    setImportedBases((prev) => {
      const targetKey = getDatasetKey(normalized);
      const filtered = prev.filter((b) => getDatasetKey(b) !== targetKey);
      return [normalized, ...filtered];
    });
    logAudit(
      normalized.source_format === "SQLITE" ? "BASE_IMPORT_SQLITE" : "BASE_IMPORT_UNIVERSAL",
      "base",
      `Base importada (${normalized.source_format ?? "SQLITE"}): ${normalized.label} [${getDatasetKey(normalized)}]`,
      getDatasetKey(normalized)
    );
  };

  const removeImportedBase = async (datasetOrSourceKey: string) => {
    await deleteImportedBaseFromIdb(datasetOrSourceKey);
    setImportedBases((prev) =>
      prev.filter(
        (b) => getDatasetKey(b) !== datasetOrSourceKey && b.source_key !== datasetOrSourceKey
      )
    );
    logAudit("BASE_REMOVE", "base", `Base removida: ${datasetOrSourceKey}`, datasetOrSourceKey);
  };

  const updateCompany = (settings: CompanySettings) => {
    setCompanyState(settings);
    saveCompanySettings(settings);
  };

  const updateApiConfig = (config: ApiConfig) => {
    setApiConfigState(config);
    saveApiConfig(config);
  };

  const setLocalRole = (role: UserRole) => {
    setSaas((prev) => ({
      ...prev,
      localRole: role,
      auditLogs: [
        createAuditEntry({
          userEmail: prev.localUserEmail,
          userRole: role,
          action: "RBAC_ROLE_SWITCH",
          resourceType: "session",
          details: `Papel RBAC local alterado para ${role}.`,
          origin: "LOCAL",
        }),
        ...prev.auditLogs,
      ].slice(0, 500),
    }));
  };

  const addLocalMember = (input: { email: string; displayName: string; role: UserRole }) => {
    const member: TeamMember = {
      id: `mem-${Date.now()}`,
      email: input.email.trim().toLowerCase(),
      displayName: input.displayName.trim(),
      role: input.role,
      status: "ACTIVE",
      createdAt: new Date().toISOString(),
    };
    setSaas((prev) => ({
      ...prev,
      members: [...prev.members, member],
      auditLogs: [
        createAuditEntry({
          userEmail: currentUserEmail,
          userRole: currentRole,
          action: "MEMBER_INVITE",
          resourceType: "member",
          resourceId: member.id,
          details: `Membro adicionado: ${member.displayName} (${member.email}) como ${member.role}.`,
          origin: "LOCAL",
        }),
        ...prev.auditLogs,
      ].slice(0, 500),
    }));
  };

  const updateLocalMemberRole = (memberId: string, role: UserRole) => {
    setSaas((prev) => ({
      ...prev,
      members: prev.members.map((m) => (m.id === memberId ? { ...m, role } : m)),
      auditLogs: [
        createAuditEntry({
          userEmail: currentUserEmail,
          userRole: currentRole,
          action: "MEMBER_ROLE_CHANGE",
          resourceType: "member",
          resourceId: memberId,
          details: `Papel do membro atualizado para ${role}.`,
          origin: "LOCAL",
        }),
        ...prev.auditLogs,
      ].slice(0, 500),
    }));
  };

  const removeLocalMember = (memberId: string) => {
    setSaas((prev) => ({
      ...prev,
      members: prev.members.filter((m) => m.id !== memberId),
      auditLogs: [
        createAuditEntry({
          userEmail: currentUserEmail,
          userRole: currentRole,
          action: "MEMBER_REMOVE",
          resourceType: "member",
          resourceId: memberId,
          details: "Membro removido da equipe.",
          origin: "LOCAL",
        }),
        ...prev.auditLogs,
      ].slice(0, 500),
    }));
  };

  const setTeamMembers = (members: TeamMember[]) => {
    setSaas((prev) => ({ ...prev, members }));
  };

  const setPlanLocalOrCloud = (
    planKey: PlanKey,
    provider?: BillingProvider | null,
    cycle?: BillingCycle
  ) => {
    setSaas((prev) => ({
      ...prev,
      planKey,
      subscriptionStatus: "ACTIVE",
      billingProvider: provider ?? prev.billingProvider,
      billingCycle: cycle ?? prev.billingCycle,
      cloudSession: prev.cloudSession
        ? { ...prev.cloudSession, planKey, subscriptionStatus: "ACTIVE" }
        : null,
      auditLogs: [
        createAuditEntry({
          userEmail: currentUserEmail,
          userRole: currentRole,
          action: "BILLING_PLAN_CHANGE",
          resourceType: "subscription",
          details: `Plano alterado para ${planKey} (${provider ?? "LOCAL"}).`,
          origin: isCloudMode ? "CLOUD" : "LOCAL",
        }),
        ...prev.auditLogs,
      ].slice(0, 500),
    }));
  };

  const setCloudSession = (session: CloudSession | null) => {
    setSaas((prev) => ({
      ...prev,
      cloudSession: session,
      planKey: session ? session.planKey : prev.planKey,
      organizationName: session ? session.organizationName : prev.organizationName,
      auditLogs: [
        createAuditEntry({
          userEmail: session ? session.email : prev.localUserEmail,
          userRole: session ? session.role : prev.localRole,
          action: session ? "AUTH_LOGIN" : "AUTH_LOGOUT",
          resourceType: "session",
          details: session
            ? `Conectado à nuvem como ${session.email} (${session.organizationName}).`
            : "Sessão na nuvem encerrada; retornou ao Modo Local.",
          origin: session ? "CLOUD" : "LOCAL",
        }),
        ...prev.auditLogs,
      ].slice(0, 500),
    }));
    if (session && apiConfig.baseUrl) {
      void fetchCloudMembers(apiConfig.baseUrl, session.accessToken)
        .then((members) => setTeamMembers(members))
        .catch(() => {});
    }
  };

  const mergeCloudAuditLogs = (cloudLogs: AuditLogEntry[]) => {
    setSaas((prev) => {
      const seen = new Set(cloudLogs.map((c) => c.id));
      const localOnly = prev.auditLogs.filter((l) => l.origin === "LOCAL" && !seen.has(l.id));
      const combined = [...cloudLogs, ...localOnly].sort(
        (a, b) => Date.parse(b.timestamp) - Date.parse(a.timestamp)
      );
      return { ...prev, auditLogs: combined.slice(0, 500) };
    });
  };

  const syncWithCloud = async (): Promise<CloudSyncSummary> => {
    if (!saas.cloudSession || !apiConfig.baseUrl) {
      const localSummary: CloudSyncSummary = {
        syncedAt: new Date().toISOString(),
        pushedCount: 0,
        pulledCount: 0,
        conflicts: [],
        mode: "LOCAL",
      };
      setSaas((prev) => ({ ...prev, lastSync: localSummary }));
      return localSummary;
    }

    const res = await syncCloudBudgets(apiConfig.baseUrl, saas.cloudSession.accessToken, budgets);
    const localIds = new Set(budgets.map((b) => b.id));
    const syncedBudgets: Budget[] = res.budgets.map((cb) => fromCloudBudgetPayload(cb, res.synced_at));
    const pulledCount = syncedBudgets.filter((b) => !localIds.has(b.id)).length;

    if (syncedBudgets.length > 0) {
      setBudgets(syncedBudgets);
    }

    const summary: CloudSyncSummary = {
      syncedAt: res.synced_at,
      pushedCount: res.pushed_ids.length,
      pulledCount,
      conflicts: res.conflicts.map((c) => ({
        budgetId: c.budget_id,
        budgetName: c.name,
        localVersion: c.client_version,
        cloudVersion: c.server_version,
        localUpdatedAt: "",
        cloudUpdatedAt: res.synced_at,
      })),
      mode: "CLOUD",
    };

    setSaas((prev) => ({
      ...prev,
      lastSync: summary,
      auditLogs: [
        createAuditEntry({
          userEmail: currentUserEmail,
          userRole: currentRole,
          action: "BUDGET_SYNC",
          resourceType: "budget",
          details: `Sincronização concluída: ${summary.pushedCount} enviado(s), ${summary.pulledCount} baixado(s), ${summary.conflicts.length} conflito(s).`,
          origin: "CLOUD",
        }),
        ...prev.auditLogs,
      ].slice(0, 500),
    }));

    return summary;
  };

  const bases = useMemo<PriceBaseDataset[]>(() => {
    const importedDatasetKeys = new Set(importedBases.map((b) => getDatasetKey(b)));
    const activeDemos = DEMO_BASES.filter((b) => !importedDatasetKeys.has(getDatasetKey(b)));
    return [...importedBases, ...activeDemos, customBase];
  }, [importedBases, customBase]);

  const hasOnlyDemoBases = importedBases.length === 0 && !apiConfig.enabled;

  return (
    <AppContext.Provider
      value={{
        activeTab,
        setActiveTab,
        budgets,
        activeBudget,
        setActiveBudgetId,
        createBudget,
        updateBudget,
        updateActiveBudget,
        duplicateBudget,
        deleteBudget,
        importBudgetJson,
        bases,
        allBases: bases,
        customBase,
        updateCustomBase,
        importedBases,
        addImportedBase,
        removeImportedBase,
        hasOnlyDemoBases,
        company,
        updateCompany,
        apiConfig,
        updateApiConfig,
        saas,
        currentRole,
        currentUserEmail,
        isCloudMode,
        quotaStatus,
        can,
        logAudit,
        setLocalRole,
        addLocalMember,
        updateLocalMemberRole,
        removeLocalMember,
        setTeamMembers,
        setPlanLocalOrCloud,
        setCloudSession,
        mergeCloudAuditLogs,
        syncWithCloud,
      }}
    >
      {children}
    </AppContext.Provider>
  );
};

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error("useApp deve ser usado dentro de AppProvider");
  return ctx;
}
