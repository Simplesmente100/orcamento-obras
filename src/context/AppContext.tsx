import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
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
  PaymentMethod,
  PlanKey,
  PriceBaseDataset,
  SaasState,
  SaasPermission,
  TeamMember,
  UserRole,
} from "../types";
import { DEMO_BASES, createDefaultCustomBase } from "../data/demoBases";
import { createDemoBudget } from "../data/demoBudget";
import {
  broadcastCloudSessionUpdated,
  broadcastOrgSwitchPrepare,
  requestCloudSessionFromOtherTabs,
  subscribeTabBudgetSaved,
  subscribeTabCloudSession,
} from "../lib/tabSync";
import {
  hasPersistedCloudSessionHint,
  LEGACY_FICTIONAL_COMPANY_NAME,
  loadActiveBudgetId,
  loadApiConfig,
  loadCompanySettings,
  loadCustomBase,
  loadCustomBaseFromIdb,
  loadSaasState,
  loadSaasStateFromIdb,
  saveActiveBudgetId,
  saveApiConfig,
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
import {
  acceptMyPendingInvite,
  fetchCloudMembers,
  listCloudOrganizations,
  listMyPendingInvites,
  refreshCloudSession,
  restoreCloudRevision,
  switchCloudOrganization,
  type CloudOrganizationSummary,
  type CloudPendingInvite,
} from "../lib/saasApi";
import { fromCloudBudgetPayload } from "../lib/budgetSyncContract";
import { getDatasetKey } from "../lib/universalBaseImporter";
import {
  getActiveLocalOrganizationId,
  alignLocalDataForSession,
  resolveAnonymousLocalData,
  localDataBelongsToSession,
  localDataBelongsToOrganization,
  setActiveLocalOrganizationId,
  swapLocalDataForOrganization,
  clearRecoverySnapshot,
  enqueueOutboxOp,
  generateStableUuid,
  getBudgetRecord,
  listActiveBudgetRecords,
  listLocalRevisions,
  listOutboxOps,
  listTrashBudgetRecords,
  loadRecoverySnapshot,
  migrateLegacyBudgetsIfNeeded,
  purgeBudgetLocal,
  restoreBudgetLocal,
  restoreBudgetPreservingLocalEdits,
  saveBudgetRecord,
  saveLocalRevision,
  saveRecoverySnapshot,
  saveRecoverySnapshotSync,
  setBudgetSyncEnabled,
  softDeleteBudgetLocal,
  type BudgetConflictRecord,
  type BudgetSyncMeta,
  type OutboxOperation,
  type RecoverySnapshot,
  type StoredBudgetRecord,
} from "../lib/budgetRepository";
import {
  deriveGlobalSyncStatus,
  computeOutboxBackoffDelayMs,
  isPermanentSyncError,
  processOutboxQueue,
  resolveBudgetConflict,
  runFullBidirectionalSync,
  type ConflictResolutionChoice,
  type GlobalSyncStatus,
} from "../lib/syncEngine";
import type { BackupEnvelope } from "../lib/backupManager";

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
  cloudOrganizations: CloudOrganizationSummary[];
  pendingInvites: CloudPendingInvite[];
  switchOrganization: (organizationId: string) => Promise<void>;
  acceptPendingInvite: (invitationId: string) => Promise<void>;
  prepareLocalDataBeforeOrganizationChange: () => Promise<void>;
  refreshOrganizationsAndInvites: () => Promise<void>;
  mergeCloudAuditLogs: (cloudLogs: AuditLogEntry[]) => void;
  syncWithCloud: () => Promise<CloudSyncSummary>;
  // Seção 6 — Armazenamento Único (IndexedDB), Autosave, Outbox, Conflitos, Lixeira, Seletiva, Histórico e Backup
  syncStatus: GlobalSyncStatus;
  syncError: string | null;
  isOnline: boolean;
  pendingSyncCount: number;
  budgetRecords: StoredBudgetRecord[];
  trashRecords: StoredBudgetRecord[];
  outboxOps: OutboxOperation[];
  conflicts: BudgetConflictRecord[];
  getBudgetSyncMeta: (budgetId: string) => BudgetSyncMeta | null;
  syncCenterOpen: boolean;
  setSyncCenterOpen: (open: boolean) => void;
  toggleBudgetSync: (budgetId: string, enabled: boolean) => Promise<void>;
  restoreBudgetFromTrash: (budgetId: string) => Promise<void>;
  purgeBudgetPermanently: (budgetId: string) => Promise<void>;
  resolveConflict: (budgetId: string, choice: ConflictResolutionChoice) => Promise<void>;
  createManualVersionSnapshot: (budgetId: string, label: string, notes?: string) => Promise<void>;
  restoreLocalVersion: (budgetId: string, revisionId: string) => Promise<void>;
  restoreCloudVersion: (budgetId: string, revisionId: string) => Promise<void>;
  restoreFromBackupEnvelope: (
    envelope: BackupEnvelope,
    mode: "merge" | "replace",
    confirmOverwrite: boolean
  ) => Promise<{ added: number; updated: number; skipped: number }>;
  recoverySnapshot: RecoverySnapshot | null;
  restoreRecoverySnapshot: () => Promise<void>;
  dismissRecoverySnapshot: () => Promise<void>;
  refreshRepositoryState: () => Promise<void>;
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
  const [budgets, setBudgets] = useState<Budget[]>(() => [createDemoBudget()]);
  const [budgetRecords, setBudgetRecords] = useState<StoredBudgetRecord[]>([]);
  const [trashRecords, setTrashRecords] = useState<StoredBudgetRecord[]>([]);
  const [outboxOps, setOutboxOps] = useState<OutboxOperation[]>([]);
  const [repoReady, setRepoReady] = useState(false);

  const [activeBudgetId, setActiveBudgetIdState] = useState<string>(() => {
    return loadActiveBudgetId() || "demo-residencia-140";
  });

  const [customBase, setCustomBaseState] = useState<PriceBaseDataset>(() => {
    return loadCustomBase() ?? createDefaultCustomBase();
  });

  const [importedBases, setImportedBases] = useState<PriceBaseDataset[]>([]);
  const [company, setCompanyState] = useState<CompanySettings>(() => loadCompanySettings());
  const [apiConfig, setApiConfigState] = useState<ApiConfig>(() => loadApiConfig());
  const [saas, setSaas] = useState<SaasState>(() => loadSaasState());
  const [cloudOrganizations, setCloudOrganizations] = useState<CloudOrganizationSummary[]>([]);
  const [pendingInvites, setPendingInvites] = useState<CloudPendingInvite[]>([]);

  // Seção 6 — Estados de sincronização e recuperação
  const [isOnline, setIsOnline] = useState<boolean>(() =>
    typeof navigator === "undefined" ? true : navigator.onLine
  );
  const [isSyncing, setIsSyncing] = useState(false);
  const [syncError, setSyncError] = useState<string | null>(null);
  const [syncCenterOpen, setSyncCenterOpen] = useState(false);
  const [recoverySnapshot, setRecoverySnapshot] = useState<RecoverySnapshot | null>(null);

  const dirtyQueueRef = useRef<Map<string, Budget>>(new Map());
  const autosaveTimerRef = useRef<number | null>(null);
  const activeBudgetRef = useRef<Budget | null>(null);

  const refreshRepositoryState = useCallback(async () => {
    const [activeRecs, trashRecs, ops] = await Promise.all([
      listActiveBudgetRecords(),
      listTrashBudgetRecords(),
      listOutboxOps(),
    ]);
    if (activeRecs.length > 0) {
      const hydrated = hydrateDemoFase3(activeRecs.map((r) => r.budget));
      setBudgets(hydrated);
      setBudgetRecords(
        activeRecs.map((r, idx) => ({
          ...r,
          budget: hydrated[idx],
        }))
      );
    } else {
      const demo = createDemoBudget();
      const savedDemo = await saveBudgetRecord(demo, { markDirty: false, syncEnabled: true, baseRevision: 0 });
      setBudgets([savedDemo.budget]);
      setBudgetRecords([savedDemo]);
    }
    setTrashRecords(trashRecs);
    setOutboxOps(ops);
  }, []);

  // Inicialização única: migração automática localStorage/IDB v1 -> IndexedDB v2 + crash recovery
  useEffect(() => {
    let cancelled = false;
    (async () => {
      await migrateLegacyBudgetsIfNeeded();
      const [activeRecs, trashRecs, ops, snap] = await Promise.all([
        listActiveBudgetRecords(),
        listTrashBudgetRecords(),
        listOutboxOps(),
        loadRecoverySnapshot(),
      ]);
      if (cancelled) return;

      if (activeRecs.length > 0) {
        const hydrated = hydrateDemoFase3(activeRecs.map((r) => r.budget));
        setBudgets(hydrated);
        setBudgetRecords(activeRecs.map((r, idx) => ({ ...r, budget: hydrated[idx] })));
      } else {
        const demo = createDemoBudget();
        const saved = await saveBudgetRecord(demo, { markDirty: false, syncEnabled: true, baseRevision: 0 });
        if (!cancelled) {
          setBudgets([saved.budget]);
          setBudgetRecords([saved]);
        }
      }
      setTrashRecords(trashRecs);
      setOutboxOps(ops);

      // Verifica se há snapshot de recuperação mais novo que o salvo no IndexedDB
      if (snap) {
        const matching = activeRecs.find((r) => r.id === snap.budgetId);
        const snapTime = Date.parse(snap.savedAt) || 0;
        const storedTime = matching ? Date.parse(matching.budget.updatedAt || "") || 0 : 0;
        if (snapTime > storedTime + 1500) {
          setRecoverySnapshot(snap);
        } else {
          await clearRecoverySnapshot();
        }
      }
      setRepoReady(true);
    })();

    loadImportedBasesFromIdb().then((list) => {
      if (!cancelled && list.length > 0) setImportedBases(list);
    });
    loadCustomBaseFromIdb().then((idbCustom) => {
      if (!cancelled && idbCustom) setCustomBaseState(idbCustom);
    });
    loadSaasStateFromIdb().then((idbSaas) => {
      if (!cancelled && idbSaas) setSaas(idbSaas);
    });

    const unsubscribeTabSync = subscribeTabBudgetSaved(async () => {
      if (cancelled) return;
      const [latestActive, latestTrash, latestOps] = await Promise.all([
        listActiveBudgetRecords(),
        listTrashBudgetRecords(),
        listOutboxOps(),
      ]);
      if (cancelled) return;
      setBudgets(latestActive.map((r) => r.budget));
      setBudgetRecords(latestActive);
      setTrashRecords(latestTrash);
      setOutboxOps(latestOps);
    });

    return () => {
      cancelled = true;
      unsubscribeTabSync();
    };
  }, []);

  useEffect(() => {
    saveSaasState(saas);
  }, [saas]);

  const activeBudget = useMemo(() => {
    return budgets.find((b) => b.id === activeBudgetId) ?? budgets[0];
  }, [budgets, activeBudgetId]);

  activeBudgetRef.current = activeBudget ?? null;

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
    resourceId: string | null = null
  ) => {
    const entry = createAuditEntry({
      userEmail: currentUserEmail,
      userRole: currentRole,
      action,
      resourceType,
      resourceId,
      details,
      origin: isCloudMode ? "CLOUD" : "LOCAL",
    });
    setSaas((prev) => ({
      ...prev,
      auditLogs: [entry, ...prev.auditLogs].slice(0, 500),
    }));
  };

  // Flush imediato de alterações pendentes para IndexedDB + Outbox
  const flushDirtyBudgets = useCallback(async () => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const sessionOrg = saas.cloudSession?.organizationId ?? null;
    if (sessionOrg && !(await localDataBelongsToOrganization(sessionOrg))) {
      // B9: esta aba ainda tem dados em memória de outra empresa; não gravar nem enviar.
      dirtyQueueRef.current.clear();
      return;
    }
    const entries = Array.from(dirtyQueueRef.current.values());
    if (entries.length === 0) return;
    dirtyQueueRef.current.clear();

    for (const budget of entries) {
      const existing = await getBudgetRecord(budget.id);
      const syncEnabled = existing ? existing.meta.syncEnabled : true;
      const baseRevision = existing ? existing.meta.baseRevision : budget.cloudVersion ?? 0;
      await saveBudgetRecord(budget, {
        markDirty: true,
        syncEnabled,
        baseRevision,
      });
      if (syncEnabled) {
        await enqueueOutboxOp({
          budgetId: budget.id,
          kind: "upsert",
          baseRevision,
        });
      }
    }
    await clearRecoverySnapshot();
    await refreshRepositoryState();

    // Dispara envio em segundo plano se estiver online e autenticado na nuvem
    if (saas.cloudSession && apiConfig.baseUrl && (typeof navigator === "undefined" || navigator.onLine)) {
      try {
        setIsSyncing(true);
        const res = await processOutboxQueue({
          baseUrl: apiConfig.baseUrl,
          token: saas.cloudSession.accessToken,
        });
        setSyncError(res.lastError);
        await refreshRepositoryState();
      } catch (err) {
        setSyncError(err instanceof Error ? err.message : "Erro ao sincronizar fila");
      } finally {
        setIsSyncing(false);
      }
    }
  }, [apiConfig.baseUrl, refreshRepositoryState, saas.cloudSession]);

  const scheduleAutosave = useCallback(
    (budget: Budget) => {
      const sessionOrg = cloudSessionRef.current?.organizationId ?? null;
      void (async () => {
        if (!(await localDataBelongsToOrganization(sessionOrg))) return;
        dirtyQueueRef.current.set(budget.id, budget);
        void saveRecoverySnapshot(budget);
        if (autosaveTimerRef.current !== null) {
          window.clearTimeout(autosaveTimerRef.current);
        }
        autosaveTimerRef.current = window.setTimeout(() => {
          void flushDirtyBudgets();
        }, 600);
      })();
    },
    [flushDirtyBudgets]
  );

  // Listeners de visibilitychange, beforeunload, online/offline e retomada automática do outbox
  useEffect(() => {
    const handleVisibility = () => {
      if (document.visibilityState === "hidden") {
        if (activeBudgetRef.current && dirtyQueueRef.current.size > 0) {
          const sessionOrg = cloudSessionRef.current?.organizationId ?? null;
          void localDataBelongsToOrganization(sessionOrg).then((belongs) => {
            if (belongs && activeBudgetRef.current) saveRecoverySnapshotSync(activeBudgetRef.current);
          });
        }
        void flushDirtyBudgets();
      }
    };
    const handleBeforeUnload = () => {
      if (activeBudgetRef.current && dirtyQueueRef.current.size > 0) {
        saveRecoverySnapshotSync(activeBudgetRef.current);
      }
      void flushDirtyBudgets();
    };
    const handleOnline = () => {
      setIsOnline(true);
      if (saas.cloudSession && apiConfig.baseUrl) {
        void processOutboxQueue({
          baseUrl: apiConfig.baseUrl,
          token: saas.cloudSession.accessToken,
        }).then((res) => {
          setSyncError(res.lastError);
          void refreshRepositoryState();
        });
      }
    };
    const handleOffline = () => {
      setIsOnline(false);
    };

    document.addEventListener("visibilitychange", handleVisibility);
    window.addEventListener("beforeunload", handleBeforeUnload);
    window.addEventListener("online", handleOnline);
    window.addEventListener("offline", handleOffline);
    return () => {
      document.removeEventListener("visibilitychange", handleVisibility);
      window.removeEventListener("beforeunload", handleBeforeUnload);
      window.removeEventListener("online", handleOnline);
      window.removeEventListener("offline", handleOffline);
    };
  }, [apiConfig.baseUrl, flushDirtyBudgets, refreshRepositoryState, saas.cloudSession]);

  // N-001: retry exponencial da outbox (30s -> 60s -> 120s -> 300s -> 600s),
  // pausado com aba oculta/ociosa e interrompido em erros permanentes/4xx para preservar cota do Neon.
  const outboxRetryAttemptsRef = useRef(0);
  useEffect(() => {
    if (outboxOps.length === 0 || !isOnline) {
      outboxRetryAttemptsRef.current = 0;
    }
  }, [outboxOps.length, isOnline]);

  useEffect(() => {
    if (
      !repoReady ||
      !isCloudMode ||
      !isOnline ||
      outboxOps.length === 0 ||
      !saas.cloudSession ||
      !canPerform(saas.cloudSession.role, "budget:write") ||
      isPermanentSyncError(syncError)
    ) {
      return;
    }

    const delayMs = computeOutboxBackoffDelayMs(outboxRetryAttemptsRef.current);
    if (delayMs === null) return;

    const timer = window.setTimeout(() => {
      if (isSyncing || (typeof document !== "undefined" && document.hidden)) return;
      setIsSyncing(true);
      void processOutboxQueue({
        baseUrl: apiConfig.baseUrl,
        token: saas.cloudSession!.accessToken,
      })
        .then((res) => {
          if (res.failed > 0 || res.lastError) {
            outboxRetryAttemptsRef.current += 1;
          } else {
            outboxRetryAttemptsRef.current = 0;
          }
          setSyncError(res.lastError);
          return refreshRepositoryState();
        })
        .finally(() => setIsSyncing(false));
    }, delayMs);

    return () => window.clearTimeout(timer);
  }, [
    apiConfig.baseUrl,
    isCloudMode,
    isOnline,
    isSyncing,
    outboxOps.length,
    refreshRepositoryState,
    repoReady,
    saas.cloudSession,
    syncError,
  ]);

  const setActiveBudgetId = (id: string) => {
    setActiveBudgetIdState(id);
    saveActiveBudgetId(id);
  };

  const createBudget = (budget: Budget) => {
    if (!can("budget:write")) return;
    const stable: Budget = {
      ...budget,
      id: budget.id && budget.id.trim() ? budget.id : generateStableUuid(),
      updatedAt: new Date().toISOString(),
    };
    setBudgets((prev) => [stable, ...prev]);
    setActiveBudgetId(stable.id);
    scheduleAutosave(stable);
    logAudit("BUDGET_CREATE", "budget", `Obra criada: ${stable.name} (${stable.uf})`, stable.id);
  };

  const updateBudget = (updated: Budget) => {
    if (!can("budget:write")) return;
    const stamped = { ...updated, updatedAt: new Date().toISOString() };
    setBudgets((prev) => prev.map((b) => (b.id === stamped.id ? stamped : b)));
    scheduleAutosave(stamped);
  };

  const updateActiveBudget = (updater: (b: Budget) => Budget) => {
    if (!can("budget:write") && !can("rdo:write") && !can("measurement:write")) return;
    setBudgets((prev) =>
      prev.map((b) => {
        if (b.id !== activeBudget.id) return b;
        const next = { ...updater(b), updatedAt: new Date().toISOString() };
        scheduleAutosave(next);
        return next;
      })
    );
  };

  const duplicateBudget = (id: string): Budget | null => {
    if (!can("budget:write")) return null;
    const found = budgets.find((b) => b.id === id);
    if (!found) return null;
    const now = new Date().toISOString();
    const copy: Budget = {
      ...structuredClone(found),
      id: generateStableUuid(),
      name: `${found.name} (Cópia)`,
      cloudVersion: 0,
      cloudSyncedAt: null,
      createdAt: now,
      updatedAt: now,
    };
    setBudgets((prev) => [copy, ...prev]);
    setActiveBudgetId(copy.id);
    scheduleAutosave(copy);
    logAudit("BUDGET_DUPLICATE", "budget", `Obra duplicada a partir de ${found.name}`, copy.id);
    return copy;
  };

  const deleteBudget = (id: string) => {
    if (!can("budget:delete")) return;
    const target = budgets.find((b) => b.id === id);
    dirtyQueueRef.current.delete(id);

    void (async () => {
      const rec = await softDeleteBudgetLocal(id);
      if (rec && rec.meta.syncEnabled && rec.meta.baseRevision > 0) {
        await enqueueOutboxOp({
          budgetId: id,
          kind: "delete",
          baseRevision: rec.meta.baseRevision,
        });
      }
      await refreshRepositoryState();
      if (saas.cloudSession && apiConfig.baseUrl && (typeof navigator === "undefined" || navigator.onLine)) {
        await processOutboxQueue({
          baseUrl: apiConfig.baseUrl,
          token: saas.cloudSession.accessToken,
        });
        await refreshRepositoryState();
      }
    })();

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
      logAudit("BUDGET_DELETE", "budget", `Obra movida para a lixeira: ${target.name}`, id);
    }
  };

  const importBudgetJson = (budget: Budget) => {
    if (!can("budget:write")) return;
    const imported: Budget = {
      ...budget,
      id: generateStableUuid(),
      cloudVersion: 0,
      cloudSyncedAt: null,
      updatedAt: new Date().toISOString(),
    };
    setBudgets((prev) => [imported, ...prev]);
    setActiveBudgetId(imported.id);
    scheduleAutosave(imported);
    logAudit("BUDGET_IMPORT_JSON", "budget", `Backup JSON importado: ${imported.name}`, imported.id);
  };

  const toggleBudgetSync = async (budgetId: string, enabled: boolean) => {
    const rec = await setBudgetSyncEnabled(budgetId, enabled);
    if (rec && enabled && !rec.meta.deletedAt) {
      await enqueueOutboxOp({
        budgetId,
        kind: "upsert",
        baseRevision: rec.meta.baseRevision,
      });
    }
    await refreshRepositoryState();
    logAudit(
      "BUDGET_SYNC_MODE",
      "budget",
      enabled ? "Sincronização em nuvem ativada" : "Definido como apenas local",
      budgetId
    );
  };

  const restoreBudgetFromTrash = async (budgetId: string) => {
    // N8: preserva edição local pendente e agenda o envio correto (conteúdo local, não a versão antiga).
    await restoreBudgetPreservingLocalEdits(budgetId);
    await refreshRepositoryState();
    if (saas.cloudSession && apiConfig.baseUrl && isOnline) {
      await processOutboxQueue({
        baseUrl: apiConfig.baseUrl,
        token: saas.cloudSession.accessToken,
      });
      await refreshRepositoryState();
    }
    logAudit("BUDGET_RESTORE", "budget", "Orçamento restaurado da lixeira", budgetId);
  };

  const purgeBudgetPermanently = async (budgetId: string) => {
    const rec = await getBudgetRecord(budgetId);
    await purgeBudgetLocal(budgetId);
    if (rec && rec.meta.syncEnabled && rec.meta.baseRevision > 0) {
      await enqueueOutboxOp({
        budgetId,
        kind: "purge",
        baseRevision: rec.meta.baseRevision,
      });
    }
    await refreshRepositoryState();
    if (saas.cloudSession && apiConfig.baseUrl && isOnline) {
      await processOutboxQueue({
        baseUrl: apiConfig.baseUrl,
        token: saas.cloudSession.accessToken,
      });
      await refreshRepositoryState();
    }
    logAudit("BUDGET_PURGE", "budget", "Orçamento excluído permanentemente da lixeira", budgetId);
  };

  const resolveConflict = async (budgetId: string, choice: ConflictResolutionChoice) => {
    if (!saas.cloudSession || !apiConfig.baseUrl) return;
    setIsSyncing(true);
    try {
      await resolveBudgetConflict(
        {
          baseUrl: apiConfig.baseUrl,
          token: saas.cloudSession.accessToken,
        },
        budgetId,
        choice
      );
      setSyncError(null);
      await refreshRepositoryState();
      logAudit("BUDGET_CONFLICT_RESOLVED", "budget", `Conflito resolvido (${choice})`, budgetId);
    } finally {
      setIsSyncing(false);
    }
  };

  const createManualVersionSnapshot = async (budgetId: string, label: string, notes = "") => {
    const rec = await getBudgetRecord(budgetId);
    if (!rec) return;
    await saveLocalRevision(rec.budget, {
      source: "MANUAL",
      label: label || "Snapshot manual",
      notes,
    });
    logAudit("BUDGET_LOCAL_SNAPSHOT", "budget", `Snapshot local criado: ${label}`, budgetId);
  };

  const restoreLocalVersion = async (budgetId: string, revisionId: string) => {
    const revs = await listLocalRevisions(budgetId);
    const target = revs.find((r) => r.id === revisionId);
    const current = await getBudgetRecord(budgetId);
    if (!target || !current) return;
    await saveLocalRevision(current.budget, {
      source: "PRE_RESTORE",
      label: `Pré-restauração antes de ${target.revisionCode}`,
    });
    const restored: Budget = {
      ...structuredClone(target.budget),
      id: budgetId,
      updatedAt: new Date().toISOString(),
    };
    await saveBudgetRecord(restored, {
      markDirty: true,
      baseRevision: current.meta.baseRevision,
    });
    if (current.meta.syncEnabled) {
      await enqueueOutboxOp({
        budgetId,
        kind: "upsert",
        baseRevision: current.meta.baseRevision,
      });
    }
    await refreshRepositoryState();
    logAudit("BUDGET_LOCAL_RESTORE", "budget", `Versão local restaurada: ${target.revisionCode}`, budgetId);
  };

  const restoreCloudVersion = async (budgetId: string, revisionId: string) => {
    if (!saas.cloudSession || !apiConfig.baseUrl) return;
    setIsSyncing(true);
    try {
      const updated = await restoreCloudRevision(
        apiConfig.baseUrl,
        saas.cloudSession.accessToken,
        budgetId,
        revisionId
      );
      const syncedAt = new Date().toISOString();
      const restored = fromCloudBudgetPayload(updated, syncedAt);
      await saveBudgetRecord(restored, {
        markDirty: false,
        baseRevision: updated.version,
        lastSyncedAt: syncedAt,
        clearConflict: true,
      });
      await refreshRepositoryState();
      logAudit("BUDGET_CLOUD_RESTORE", "budget", "Versão na nuvem restaurada", budgetId);
    } finally {
      setIsSyncing(false);
    }
  };

  const restoreFromBackupEnvelope = async (
    envelope: BackupEnvelope,
    mode: "merge" | "replace",
    confirmOverwrite: boolean
  ): Promise<{ added: number; updated: number; skipped: number }> => {
    const existingActive = await listActiveBudgetRecords();
    const existingTrash = await listTrashBudgetRecords();
    const existingMap = new Map<string, StoredBudgetRecord>(
      [...existingActive, ...existingTrash].map((r) => [r.id, r])
    );

    if (mode === "replace" && !confirmOverwrite) {
      throw new Error("Confirmação explícita obrigatória para sobrescrever orçamentos existentes.");
    }

    let added = 0;
    let updated = 0;
    let skipped = 0;

    for (const entry of envelope.data.budgets) {
      const existing = existingMap.get(entry.id);
      if (existing) {
        if (!confirmOverwrite) {
          skipped += 1;
          continue;
        }
        await saveLocalRevision(existing.budget, {
          source: "PRE_RESTORE",
          label: "Backup pré-restauração de arquivo",
        });
        await saveBudgetRecord(entry.payload, {
          markDirty: true,
          syncEnabled: entry.sync_enabled ?? existing.meta.syncEnabled,
          baseRevision: existing.meta.baseRevision,
          deletedAt: entry.deleted_at ?? null,
        });
        updated += 1;
      } else {
        await saveBudgetRecord(entry.payload, {
          markDirty: true,
          syncEnabled: entry.sync_enabled ?? true,
          baseRevision: 0,
          deletedAt: entry.deleted_at ?? null,
        });
        added += 1;
      }
    }

    if (envelope.data.company) {
      setCompanyState(envelope.data.company);
      saveCompanySettings(envelope.data.company);
    }

    await refreshRepositoryState();
    logAudit(
      "BACKUP_RESTORE_LOCAL",
      "backup",
      `Backup restaurado (${mode}): ${added} adicionado(s), ${updated} atualizado(s), ${skipped} ignorado(s).`,
      null
    );
    return { added, updated, skipped };
  };

  const restoreRecoverySnapshot = async () => {
    if (!recoverySnapshot) return;
    const snapBudget = { ...recoverySnapshot.budget, updatedAt: new Date().toISOString() };
    await saveBudgetRecord(snapBudget, { markDirty: true });
    await clearRecoverySnapshot();
    setRecoverySnapshot(null);
    await refreshRepositoryState();
    setActiveBudgetId(snapBudget.id);
    logAudit("RECOVERY_SNAPSHOT_RESTORED", "budget", `Rascunho recuperado: ${snapBudget.name}`, snapBudget.id);
  };

  const dismissRecoverySnapshot = async () => {
    await clearRecoverySnapshot();
    setRecoverySnapshot(null);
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
    // U-003: se o usuário tem sessão em nuvem ou último papel restrito (VISUALIZADOR), não permitir auto-elevação local.
    if (saas.cloudSession || (saas.localRole === "VISUALIZADOR" && role !== "VISUALIZADOR")) {
      return;
    }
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

  const runAutoSyncForSession = useCallback(
    async (session: CloudSession) => {
      if (!apiConfig.baseUrl || (typeof navigator !== "undefined" && !navigator.onLine)) return;
      const readOnly = !canPerform(session.role, "budget:write");
      setIsSyncing(true);
      try {
        const beforeIds = new Set(budgets.map((b) => b.id));
        const result = await runFullBidirectionalSync({
          baseUrl: apiConfig.baseUrl,
          token: session.accessToken,
          readOnly,
        });
        setSyncError(result.error);
        await refreshRepositoryState();
        const afterActive = await listActiveBudgetRecords();
        const pulledCount = afterActive.filter((r) => !beforeIds.has(r.id)).length;
        const summary: CloudSyncSummary = {
          syncedAt: result.syncedAt,
          pushedCount: result.pushedIds.length,
          pulledCount,
          conflicts: result.conflicts.map((c) => ({
            budgetId: c.budgetId,
            budgetName: c.localBudget.name,
            localVersion: c.baseRevision,
            cloudVersion: c.serverRevision,
            localUpdatedAt: c.localBudget.updatedAt,
            cloudUpdatedAt: c.serverUpdatedAt,
          })),
          mode: "CLOUD",
        };
        setSaas((prev) => ({ ...prev, lastSync: summary }));
      } catch (err) {
        setSyncError(err instanceof Error ? err.message : "Erro ao sincronizar com a nuvem");
      } finally {
        setIsSyncing(false);
      }
    },
    [apiConfig.baseUrl, budgets, refreshRepositoryState]
  );

  const cloudSessionRef = useRef<CloudSession | null>(saas.cloudSession);
  useEffect(() => {
    cloudSessionRef.current = saas.cloudSession;
  }, [saas.cloudSession]);

  // U-002 & U-011: restaurar sessão em nuvem entre abas (BroadcastChannel) ou via cookie HttpOnly (/refresh)
  const sessionRestoreAttemptedRef = useRef(false);
  useEffect(() => {
    const unsub = subscribeTabCloudSession(
      (incoming) => {
        const previous = cloudSessionRef.current;
        const previousOrg = previous?.organizationId ?? null;
        const nextOrg = incoming?.organizationId ?? null;
        if (previousOrg && nextOrg && previousOrg !== nextOrg) {
          // B9: outra aba trocou de empresa. Descarta edições em memória da empresa anterior
          // (já gravadas no prepare) e recarrega os dados locais da empresa nova.
          dirtyQueueRef.current.clear();
          void refreshRepositoryState();
        }
        // N6: outra aba saiu, entrou com outra conta ou a sessão mudou de usuário.
        if ((previous?.userId ?? null) !== (incoming?.userId ?? null) || previousOrg !== nextOrg) {
          if (!incoming) dirtyQueueRef.current.clear();
          void alignLocalDataWithSession(incoming).then(() => {
            if (incoming && apiConfig.baseUrl) void runAutoSyncForSession(incoming);
          });
        }
        setSaas((prev) => {
          if (incoming && prev.cloudSession?.accessToken === incoming.accessToken) return prev;
          if (!incoming && !prev.cloudSession) return prev;
          return {
            ...prev,
            cloudSession: incoming,
            localRole: incoming ? incoming.role : prev.localRole,
            localUserEmail: incoming ? incoming.email : prev.localUserEmail,
            planKey: incoming ? incoming.planKey : prev.planKey,
            organizationName: incoming ? incoming.organizationName : prev.organizationName,
          };
        });
      },
      () => cloudSessionRef.current,
      () => {
        void persistDirtyQueueLocally();
      }
    );

    if (!sessionRestoreAttemptedRef.current && !saas.cloudSession && apiConfig.baseUrl) {
      sessionRestoreAttemptedRef.current = true;
      void (async () => {
        const fromTab = await requestCloudSessionFromOtherTabs(180);
        if (fromTab) {
          setSaas((prev) => ({
            ...prev,
            cloudSession: fromTab,
            localRole: fromTab.role,
            localUserEmail: fromTab.email,
            planKey: fromTab.planKey,
            organizationName: fromTab.organizationName,
          }));
          void alignLocalDataWithSession(fromTab);
          return;
        }
        if (!hasPersistedCloudSessionHint()) return;
        const doRefresh = async () => {
          try {
            const refreshed = await refreshCloudSession(apiConfig.baseUrl);
            setSaas((prev) => ({
              ...prev,
              cloudSession: refreshed,
              localRole: refreshed.role,
              localUserEmail: refreshed.email,
              planKey: refreshed.planKey,
              organizationName: refreshed.organizationName,
            }));
            broadcastCloudSessionUpdated(refreshed);
            void alignLocalDataWithSession(refreshed).then(() => runAutoSyncForSession(refreshed));
          } catch {
            // Cookie ausente ou expirado — permanece no modo local com o último papel preservado (U-003).
          }
        };
        const navLocks = typeof navigator !== "undefined" ? (navigator as Navigator & { locks?: { request: (name: string, cb: () => Promise<void>) => Promise<void> } }).locks : undefined;
        if (navLocks?.request) {
          await navLocks.request("orcaobras_cloud_refresh", doRefresh);
        } else {
          await doRefresh();
        }
      })();
    }

    return unsub;
  }, [apiConfig.baseUrl, runAutoSyncForSession, saas.cloudSession]);

  const refreshOrganizationsAndInvites = useCallback(async () => {
    const sess = cloudSessionRef.current;
    if (!sess || !apiConfig.baseUrl) {
      setCloudOrganizations([]);
      setPendingInvites([]);
      return;
    }
    const [orgsRes, invitesRes] = await Promise.allSettled([
      listCloudOrganizations(apiConfig.baseUrl, sess.accessToken),
      listMyPendingInvites(apiConfig.baseUrl, sess.accessToken),
    ]);
    if (orgsRes.status === "fulfilled") {
      setCloudOrganizations(orgsRes.value.organizations ?? []);
    }
    if (invitesRes.status === "fulfilled") {
      setPendingInvites(invitesRes.value ?? []);
    }
  }, [apiConfig.baseUrl]);

  useEffect(() => {
    if (!saas.cloudSession || !apiConfig.baseUrl) {
      setCloudOrganizations([]);
      setPendingInvites([]);
      return;
    }
    void refreshOrganizationsAndInvites();
  }, [apiConfig.baseUrl, refreshOrganizationsAndInvites, saas.cloudSession]);

  const setCloudSession = (session: CloudSession | null) => {
    setSaas((prev) => ({
      ...prev,
      cloudSession: session,
      // U-003: manter localRole sincronizado com o papel real da nuvem (nunca elevar VISUALIZADOR para OWNER)
      localRole: session ? session.role : prev.localRole,
      localUserEmail: session ? session.email : prev.localUserEmail,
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
    broadcastCloudSessionUpdated(session);
    if (session) {
      // U-001: preencher dados iniciais da empresa com o cadastro da conta, sem dados fictícios
      setCompanyState((prev) => {
        const isFictional =
          !prev.razaoSocial.trim() || prev.razaoSocial === LEGACY_FICTIONAL_COMPANY_NAME;
        if (!isFictional) return prev;
        const next: CompanySettings = {
          ...prev,
          razaoSocial: session.organizationName || "",
          email: prev.email && prev.email !== "orcamentos@engenhariamodelo.com.br" ? prev.email : session.email,
          responsavelTecnico:
            prev.responsavelTecnico && prev.responsavelTecnico !== "Eng. Civil Lucas Moreira"
              ? prev.responsavelTecnico
              : session.fullName || "",
          cnpj: prev.cnpj === "12.345.678/0001-90" ? "" : prev.cnpj,
          creaCau: prev.creaCau === "CREA-CE 123456-D" ? "" : prev.creaCau,
          endereco: prev.endereco === "Av. Engenheiro Santana Júnior, 2500 - Sala 804" ? "" : prev.endereco,
          telefone: prev.telefone === "(85) 3214-8800" ? "" : prev.telefone,
        };
        saveCompanySettings(next);
        return next;
      });
    }
    if (session && apiConfig.baseUrl) {
      void fetchCloudMembers(apiConfig.baseUrl, session.accessToken)
        .then((members) => setTeamMembers(members))
        .catch(() => {});
    }
    // N6: separa os dados locais por usuário+empresa antes de qualquer sincronização.
    void alignLocalDataWithSession(session).then((ready) => {
      if (ready && session && apiConfig.baseUrl) {
        // U-004: sincronizar imediatamente após entrar na nuvem para trazer as obras da equipe
        void runAutoSyncForSession(session);
      }
    });
  };

  const localAlignChainRef = useRef<Promise<unknown>>(Promise.resolve());
  const alignLocalDataWithSession = (session: CloudSession | null): Promise<boolean> => {
    const run = async (): Promise<boolean> => {
      if (!session && cloudSessionRef.current) {
        // Sessão encerrada nesta aba: pede às outras abas que gravem edições pendentes e
        // grava as desta aba, ainda pertencentes à conta anterior, antes de arquivar.
        broadcastOrgSwitchPrepare();
        await new Promise((resolve) => window.setTimeout(resolve, 250));
        await persistDirtyQueueLocally();
      }
      const transition = await alignLocalDataForSession(
        session ? { userId: session.userId, organizationId: session.organizationId } : null
      );
      let changed = transition.changed;
      if (transition.needsAnonymousDecision && session) {
        const count = transition.anonymousCount;
        const send =
          typeof window !== "undefined" &&
          window.confirm(
            `Há ${count} obra(s) criada(s) neste navegador sem login. Deseja enviá-las para a conta ${session.email} (${session.organizationName})?\n\nOK: enviar para esta conta.\nCancelar: manter separadas, sem enviar.`
          );
        await resolveAnonymousLocalData({ userId: session.userId, organizationId: session.organizationId }, Boolean(send));
        changed = true;
      }
      if (changed) {
        dirtyQueueRef.current.clear();
        await refreshRepositoryState();
      }
      return true;
    };
    const next = localAlignChainRef.current.then(run, run);
    localAlignChainRef.current = next.catch(() => undefined);
    return next;
  };

  const persistDirtyQueueLocally = async () => {
    if (autosaveTimerRef.current !== null) {
      window.clearTimeout(autosaveTimerRef.current);
      autosaveTimerRef.current = null;
    }
    const sessionOrg = cloudSessionRef.current?.organizationId ?? null;
    if (!(await localDataBelongsToOrganization(sessionOrg))) {
      dirtyQueueRef.current.clear();
      return;
    }
    const entries = Array.from(dirtyQueueRef.current.values());
    dirtyQueueRef.current.clear();
    for (const budget of entries) {
      const existing = await getBudgetRecord(budget.id);
      const syncEnabled = existing ? existing.meta.syncEnabled : true;
      const baseRevision = existing ? existing.meta.baseRevision : budget.cloudVersion ?? 0;
      await saveBudgetRecord(budget, {
        markDirty: true,
        syncEnabled,
        baseRevision,
      });
      if (syncEnabled) {
        await enqueueOutboxOp({
          budgetId: budget.id,
          kind: "upsert",
          baseRevision,
        });
      }
    }
  };

  const syncCurrentOrganizationBeforeSwitch = async () => {
    const session = cloudSessionRef.current;
    if (!session || !apiConfig.baseUrl) return;
    await persistDirtyQueueLocally();
    if (!isOnline || (typeof navigator !== "undefined" && !navigator.onLine)) return;
    if (!canPerform(session.role, "budget:write")) return;
    try {
      await processOutboxQueue({
        baseUrl: apiConfig.baseUrl,
        token: session.accessToken,
      });
      await runFullBidirectionalSync({
        baseUrl: apiConfig.baseUrl,
        token: session.accessToken,
      });
    } catch {
      // Pendências que não subirem ficam guardadas no arquivo local desta empresa.
    }
  };

  const applyOrganizationSwitch = async (previousOrganizationId: string, nextSession: CloudSession) => {
    await swapLocalDataForOrganization(previousOrganizationId, nextSession.organizationId);
    await refreshRepositoryState();
    const active = await listActiveBudgetRecords();
    if (active.length === 0) {
      const demo = createDemoBudget();
      setBudgets([demo]);
      setActiveBudgetIdState(demo.id);
    } else {
      setBudgets(active.map((r) => r.budget));
      setActiveBudgetIdState(active[0].id);
    }
    setCloudSession(nextSession);
    if (apiConfig.baseUrl) {
      void runAutoSyncForSession(nextSession);
    }
  };

  const switchOrganization = async (organizationId: string): Promise<void> => {
    const current = cloudSessionRef.current;
    if (!current || !apiConfig.baseUrl) {
      throw new Error("Conecte-se à nuvem para trocar de empresa.");
    }
    if (organizationId === current.organizationId) return;
    await prepareLocalDataBeforeOrganizationChange();
    const previousOrganizationId = current.organizationId;
    const nextSession = await switchCloudOrganization(
      apiConfig.baseUrl,
      current.accessToken,
      organizationId
    );
    await applyOrganizationSwitch(previousOrganizationId, nextSession);
  };

  const prepareLocalDataBeforeOrganizationChange = async (): Promise<void> => {
    broadcastOrgSwitchPrepare();
    await new Promise((resolve) => window.setTimeout(resolve, 250));
    await syncCurrentOrganizationBeforeSwitch();
  };

  const acceptPendingInvite = async (invitationId: string): Promise<void> => {
    const current = cloudSessionRef.current;
    if (!current || !apiConfig.baseUrl) {
      throw new Error("Faça login na nuvem para aceitar convites.");
    }
    await prepareLocalDataBeforeOrganizationChange();
    const previousOrganizationId = current.organizationId;
    const nextSession = await acceptMyPendingInvite(
      apiConfig.baseUrl,
      current.accessToken,
      invitationId
    );
    await applyOrganizationSwitch(previousOrganizationId, nextSession);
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
    await flushDirtyBudgets();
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

    setIsSyncing(true);
    try {
      const beforeIds = new Set(budgets.map((b) => b.id));
      const result = await runFullBidirectionalSync({
        baseUrl: apiConfig.baseUrl,
        token: saas.cloudSession.accessToken,
        readOnly: !can("budget:write"),
      });
      setSyncError(result.error);
      await refreshRepositoryState();

      const afterActive = await listActiveBudgetRecords();
      const pulledCount = afterActive.filter((r) => !beforeIds.has(r.id)).length;

      const summary: CloudSyncSummary = {
        syncedAt: result.syncedAt,
        pushedCount: result.pushedIds.length,
        pulledCount,
        conflicts: result.conflicts.map((c) => ({
          budgetId: c.budgetId,
          budgetName: c.localBudget.name,
          localVersion: c.baseRevision,
          cloudVersion: c.serverRevision,
          localUpdatedAt: c.localBudget.updatedAt,
          cloudUpdatedAt: c.serverUpdatedAt,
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
            details: `Sincronização concluída: ${summary.pushedCount} enviado(s), ${summary.pulledCount} baixado(s), ${summary.conflicts.length} conflito(s), ${result.tombstonesApplied.length} exclusão(ões) aplicada(s).`,
            origin: "CLOUD",
          }),
          ...prev.auditLogs,
        ].slice(0, 500),
      }));

      return summary;
    } catch (err) {
      const msg = err instanceof Error ? err.message : "Erro ao sincronizar com a nuvem";
      setSyncError(msg);
      throw err;
    } finally {
      setIsSyncing(false);
    }
  };

  const budgetMetaById = useMemo(() => {
    const map = new Map<string, BudgetSyncMeta>();
    for (const r of budgetRecords) map.set(r.id, r.meta);
    for (const r of trashRecords) map.set(r.id, r.meta);
    return map;
  }, [budgetRecords, trashRecords]);

  const getBudgetSyncMeta = useCallback(
    (budgetId: string): BudgetSyncMeta | null => budgetMetaById.get(budgetId) ?? null,
    [budgetMetaById]
  );

  const conflicts = useMemo<BudgetConflictRecord[]>(() => {
    return budgetRecords
      .map((r) => r.meta.conflict)
      .filter((c): c is BudgetConflictRecord => Boolean(c));
  }, [budgetRecords]);

  const pendingSyncCount = useMemo(() => {
    const dirtyIds = new Set<string>();
    for (const r of budgetRecords) {
      if (r.meta.syncEnabled && r.meta.dirty) dirtyIds.add(r.id);
    }
    for (const op of outboxOps) {
      dirtyIds.add(op.budgetId);
    }
    return dirtyIds.size;
  }, [budgetRecords, outboxOps]);

  const syncStatus = useMemo<GlobalSyncStatus>(
    () =>
      deriveGlobalSyncStatus({
        isOnline,
        isSyncing,
        hasCloudSession: isCloudMode,
        conflictsCount: conflicts.length,
        pendingCount: pendingSyncCount,
        lastError: syncError,
        hasSyncedAtLeastOnce: Boolean(saas.lastSync && saas.lastSync.mode === "CLOUD"),
      }),
    [conflicts.length, isCloudMode, isOnline, isSyncing, pendingSyncCount, saas.lastSync, syncError]
  );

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
        cloudOrganizations,
        pendingInvites,
        switchOrganization,
        acceptPendingInvite,
        prepareLocalDataBeforeOrganizationChange,
        refreshOrganizationsAndInvites,
        mergeCloudAuditLogs,
        syncWithCloud,
        syncStatus,
        syncError,
        isOnline,
        pendingSyncCount,
        budgetRecords,
        trashRecords,
        outboxOps,
        conflicts,
        getBudgetSyncMeta,
        syncCenterOpen,
        setSyncCenterOpen,
        toggleBudgetSync,
        restoreBudgetFromTrash,
        purgeBudgetPermanently,
        resolveConflict,
        createManualVersionSnapshot,
        restoreLocalVersion,
        restoreCloudVersion,
        restoreFromBackupEnvelope,
        recoverySnapshot,
        restoreRecoverySnapshot,
        dismissRecoverySnapshot,
        refreshRepositoryState,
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
