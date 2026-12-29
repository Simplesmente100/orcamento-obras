import type { ApiConfig, Budget, CompanySettings, PriceBaseDataset, SaasState } from "../types";
import { createDefaultSaasState } from "./saasEngine";

const KEYS = {
  BUDGETS: "orcaobras_budgets_v1",
  ACTIVE_BUDGET_ID: "orcaobras_active_budget_id_v1",
  CUSTOM_BASE: "orcaobras_custom_base_v1",
  COMPANY: "orcaobras_company_v1",
  API_CONFIG: "orcaobras_api_config_v1",
  SAAS_STATE: "orcaobras_saas_state_v1",
  SAAS_TOKENS_SESSION: "orcaobras_saas_tokens_ephemeral_v1",
  ENCARGOS_TABLES: "orcaobras_encargos_tables_v1",
};

const IDB_NAME = "orcaobras_app_state_v1";
const IDB_STORE = "kv";
const IDB_VERSION = 1;

export const DEFAULT_COMPANY: CompanySettings = {
  razaoSocial: "Engenharia & Orçamentos Modelo Ltda.",
  cnpj: "12.345.678/0001-90",
  endereco: "Av. Engenheiro Santana Júnior, 2500 - Sala 804",
  cidadeUf: "Fortaleza - CE",
  telefone: "(85) 3214-8800",
  email: "orcamentos@engenhariamodelo.com.br",
  responsavelTecnico: "Eng. Civil Lucas Moreira",
  responsavelTitulo: "Engenheiro Civil",
  creaCau: "CREA-CE 123456-D",
  artRrt: "",
  logoDataUrl: null,
};

/** API em nuvem publicada gratuitamente na Vercel (plano Hobby). */
export const DEFAULT_CLOUD_API_URL = "https://orcaobras-api.vercel.app";

export const DEFAULT_API_CONFIG: ApiConfig = {
  enabled: true,
  baseUrl: DEFAULT_CLOUD_API_URL,
};

function openStateDb(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openStateDb();
  if (!db) return null;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readonly");
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbSet<T>(key: string, value: T): Promise<void> {
  const db = await openStateDb();
  if (!db) return;
  return new Promise((resolve) => {
    try {
      const tx = db.transaction(IDB_STORE, "readwrite");
      const store = tx.objectStore(IDB_STORE);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export function loadBudgets(): Budget[] | null {
  try {
    const raw = localStorage.getItem(KEYS.BUDGETS);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

export function loadActiveBudgetId(): string | null {
  return localStorage.getItem(KEYS.ACTIVE_BUDGET_ID);
}

export function saveActiveBudgetId(id: string): void {
  localStorage.setItem(KEYS.ACTIVE_BUDGET_ID, id);
}

export function loadCustomBase(): PriceBaseDataset | null {
  try {
    const raw = localStorage.getItem(KEYS.CUSTOM_BASE);
    if (!raw) return null;
    return JSON.parse(raw) as PriceBaseDataset;
  } catch {
    return null;
  }
}

export function saveCustomBase(base: PriceBaseDataset): void {
  void idbSet(KEYS.CUSTOM_BASE, base);
  try {
    localStorage.setItem(KEYS.CUSTOM_BASE, JSON.stringify(base));
  } catch {
    // IndexedDB holds the full copy
  }
}

export async function loadCustomBaseFromIdb(): Promise<PriceBaseDataset | null> {
  const fromIdb = await idbGet<PriceBaseDataset>(KEYS.CUSTOM_BASE);
  if (fromIdb) return fromIdb;
  const fromLs = loadCustomBase();
  if (fromLs) {
    await idbSet(KEYS.CUSTOM_BASE, fromLs);
    return fromLs;
  }
  return null;
}

export function loadCompanySettings(): CompanySettings {
  try {
    const raw = localStorage.getItem(KEYS.COMPANY);
    if (!raw) return DEFAULT_COMPANY;
    return { ...DEFAULT_COMPANY, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_COMPANY;
  }
}

export function saveCompanySettings(settings: CompanySettings): void {
  localStorage.setItem(KEYS.COMPANY, JSON.stringify(settings));
}

export function loadApiConfig(): ApiConfig {
  try {
    const raw = localStorage.getItem(KEYS.API_CONFIG);
    if (!raw) return DEFAULT_API_CONFIG;
    const stored = JSON.parse(raw) as Partial<ApiConfig>;
    // Configuração antiga padrão (API local desativada em http://localhost:8000) passa a usar a API em nuvem.
    const storedUrl = (stored.baseUrl ?? "").trim().replace(/\/+$/, "");
    if (!stored.enabled && (!storedUrl || storedUrl === "http://localhost:8000" || storedUrl === "http://127.0.0.1:8000")) {
      return DEFAULT_API_CONFIG;
    }
    return { ...DEFAULT_API_CONFIG, ...stored };
  } catch {
    return DEFAULT_API_CONFIG;
  }
}

export function saveApiConfig(config: ApiConfig): void {
  localStorage.setItem(KEYS.API_CONFIG, JSON.stringify(config));
}

let inMemoryCloudTokens: { accessToken: string; refreshToken: string } | null = null;

function saveEphemeralCloudTokens(tokens: { accessToken: string; refreshToken: string } | null): void {
  inMemoryCloudTokens = tokens;
  try {
    if (typeof sessionStorage === "undefined") return;
    if (tokens && (tokens.accessToken || tokens.refreshToken)) {
      sessionStorage.setItem(KEYS.SAAS_TOKENS_SESSION, JSON.stringify(tokens));
    } else {
      sessionStorage.removeItem(KEYS.SAAS_TOKENS_SESSION);
    }
  } catch {
    // ignore
  }
}

export function clearEphemeralCloudTokens(): void {
  inMemoryCloudTokens = null;
  try {
    sessionStorage.removeItem(KEYS.SAAS_TOKENS_SESSION);
  } catch {
    // ignore
  }
}

function loadEphemeralCloudTokens(): { accessToken: string; refreshToken: string } | null {
  if (inMemoryCloudTokens) return inMemoryCloudTokens;
  try {
    if (typeof sessionStorage === "undefined") return null;
    const raw = sessionStorage.getItem(KEYS.SAAS_TOKENS_SESSION);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { accessToken?: string; refreshToken?: string };
    if (parsed && (parsed.accessToken || parsed.refreshToken)) {
      inMemoryCloudTokens = {
        accessToken: parsed.accessToken || "",
        refreshToken: parsed.refreshToken || "",
      };
      return inMemoryCloudTokens;
    }
  } catch {
    // ignore
  }
  return null;
}

function stripTokensForPersistentStorage(state: SaasState): SaasState {
  if (!state.cloudSession) return state;
  return {
    ...state,
    cloudSession: {
      ...state.cloudSession,
      accessToken: "",
      refreshToken: "",
    },
  };
}

function rehydrateCloudTokens(state: SaasState): SaasState {
  if (!state.cloudSession) return state;
  // Migra tokens legados que possam existir em localStorage e limpa do armazenamento persistente
  if (state.cloudSession.accessToken || state.cloudSession.refreshToken) {
    saveEphemeralCloudTokens({
      accessToken: state.cloudSession.accessToken,
      refreshToken: state.cloudSession.refreshToken,
    });
    try {
      localStorage.setItem(KEYS.SAAS_STATE, JSON.stringify(stripTokensForPersistentStorage(state)));
    } catch {
      // ignore
    }
    return state;
  }
  const ephem = loadEphemeralCloudTokens();
  if (!ephem) {
    // U-003: nunca elevar o papel para OWNER ao cair no modo local sem token;
    // preserva o último papel conhecido da sessão em nuvem (menor privilégio).
    return {
      ...state,
      localRole: state.cloudSession.role ?? state.localRole,
      localUserEmail: state.cloudSession.email || state.localUserEmail,
      cloudSession: null,
    };
  }
  return {
    ...state,
    cloudSession: {
      ...state.cloudSession,
      accessToken: ephem.accessToken,
      refreshToken: ephem.refreshToken,
    },
  };
}

export function hasPersistedCloudSessionHint(): boolean {
  try {
    const raw = localStorage.getItem(KEYS.SAAS_STATE);
    if (!raw) return false;
    const parsed = JSON.parse(raw) as Partial<SaasState>;
    return Boolean(parsed && parsed.cloudSession && parsed.cloudSession.email);
  } catch {
    return false;
  }
}

export function loadSaasState(): SaasState {
  try {
    const raw = localStorage.getItem(KEYS.SAAS_STATE);
    if (!raw) return createDefaultSaasState();
    const merged: SaasState = { ...createDefaultSaasState(), ...JSON.parse(raw) };
    return rehydrateCloudTokens(merged);
  } catch {
    return createDefaultSaasState();
  }
}

export function saveSaasState(state: SaasState): void {
  if (state.cloudSession && (state.cloudSession.accessToken || state.cloudSession.refreshToken)) {
    saveEphemeralCloudTokens({
      accessToken: state.cloudSession.accessToken,
      refreshToken: state.cloudSession.refreshToken,
    });
  } else {
    saveEphemeralCloudTokens(null);
  }
  const safeState = stripTokensForPersistentStorage(state);
  void idbSet(KEYS.SAAS_STATE, safeState);
  try {
    localStorage.setItem(KEYS.SAAS_STATE, JSON.stringify(safeState));
  } catch {
    // IndexedDB holds the full copy
  }
}

export async function loadSaasStateFromIdb(): Promise<SaasState | null> {
  const fromIdb = await idbGet<SaasState>(KEYS.SAAS_STATE);
  if (fromIdb) return rehydrateCloudTokens({ ...createDefaultSaasState(), ...fromIdb });
  return null;
}

export function loadEncargosTables<T>(fallback: T[]): T[] {
  try {
    const raw = localStorage.getItem(KEYS.ENCARGOS_TABLES);
    if (!raw) return fallback;
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.length > 0 ? (parsed as T[]) : fallback;
  } catch {
    return fallback;
  }
}

export function saveEncargosTables<T>(tables: T[]): void {
  try {
    localStorage.setItem(KEYS.ENCARGOS_TABLES, JSON.stringify(tables));
  } catch {
    // ignore
  }
}
