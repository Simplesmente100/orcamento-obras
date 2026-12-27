import React, { createContext, useContext, useEffect, useMemo, useState } from "react";
import type {
  ActiveTab,
  ApiConfig,
  Budget,
  CompanySettings,
  PriceBaseDataset,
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
  saveActiveBudgetId,
  saveApiConfig,
  saveBudgets,
  saveCompanySettings,
  saveCustomBase,
} from "../lib/storage";
import {
  deleteImportedBaseFromIdb,
  loadImportedBasesFromIdb,
  saveImportedBaseToIdb,
} from "../lib/sqliteImporter";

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
  }, []);

  useEffect(() => {
    saveBudgets(budgets);
  }, [budgets]);

  const activeBudget = useMemo(() => {
    return budgets.find((b) => b.id === activeBudgetId) ?? budgets[0];
  }, [budgets, activeBudgetId]);

  const setActiveBudgetId = (id: string) => {
    setActiveBudgetIdState(id);
    saveActiveBudgetId(id);
  };

  const createBudget = (budget: Budget) => {
    setBudgets((prev) => [budget, ...prev]);
    setActiveBudgetId(budget.id);
  };

  const updateBudget = (updated: Budget) => {
    const stamped = { ...updated, updatedAt: new Date().toISOString() };
    setBudgets((prev) => prev.map((b) => (b.id === stamped.id ? stamped : b)));
  };

  const updateActiveBudget = (updater: (b: Budget) => Budget) => {
    setBudgets((prev) =>
      prev.map((b) =>
        b.id === activeBudget.id
          ? { ...updater(b), updatedAt: new Date().toISOString() }
          : b
      )
    );
  };

  const duplicateBudget = (id: string): Budget | null => {
    const found = budgets.find((b) => b.id === id);
    if (!found) return null;
    const copy: Budget = {
      ...structuredClone(found),
      id: `orc-${Date.now()}`,
      name: `${found.name} (Cópia)`,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    setBudgets((prev) => [copy, ...prev]);
    setActiveBudgetId(copy.id);
    return copy;
  };

  const deleteBudget = (id: string) => {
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
  };

  const importBudgetJson = (budget: Budget) => {
    const imported: Budget = {
      ...budget,
      id: `orc-${Date.now()}`,
      updatedAt: new Date().toISOString(),
    };
    setBudgets((prev) => [imported, ...prev]);
    setActiveBudgetId(imported.id);
  };

  const updateCustomBase = (base: PriceBaseDataset) => {
    setCustomBaseState(base);
    saveCustomBase(base);
  };

  const addImportedBase = async (base: PriceBaseDataset) => {
    await saveImportedBaseToIdb(base);
    setImportedBases((prev) => {
      const filtered = prev.filter((b) => b.source_key !== base.source_key);
      return [base, ...filtered];
    });
  };

  const removeImportedBase = async (sourceKey: string) => {
    await deleteImportedBaseFromIdb(sourceKey);
    setImportedBases((prev) => prev.filter((b) => b.source_key !== sourceKey));
  };

  const updateCompany = (settings: CompanySettings) => {
    setCompanyState(settings);
    saveCompanySettings(settings);
  };

  const updateApiConfig = (config: ApiConfig) => {
    setApiConfigState(config);
    saveApiConfig(config);
  };

  const bases = useMemo<PriceBaseDataset[]>(() => {
    const importedKeys = new Set(importedBases.map((b) => b.source_key));
    const activeDemos = DEMO_BASES.filter((b) => !importedKeys.has(b.source_key));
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
