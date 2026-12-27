import type { ApiConfig, Budget, CompanySettings, PriceBaseDataset } from "../types";

const KEYS = {
  BUDGETS: "orcaobras_v1_budgets",
  ACTIVE_BUDGET_ID: "orcaobras_v1_active_budget",
  CUSTOM_BASE: "orcaobras_v1_custom_base",
  COMPANY: "orcaobras_v1_company",
  API_CONFIG: "orcaobras_v1_api_config",
};

export const DEFAULT_COMPANY: CompanySettings = {
  razaoSocial: "Construtora & Engenharia Modelo Ltda.",
  cnpj: "12.345.678/0001-90",
  endereco: "Av. Santos Dumont, 2450 - Aldeota",
  cidadeUf: "Fortaleza / CE",
  telefone: "(85) 3200-4500",
  email: "orcamentos@engenhariamodelo.com.br",
  responsavelTecnico: "Eng. Civil Lucas Moreira",
  creaCau: "CREA-CE 123456-D",
  logoDataUrl: null,
};

export const DEFAULT_API_CONFIG: ApiConfig = {
  enabled: false,
  baseUrl: "http://localhost:8000",
};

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

export function saveBudgets(budgets: Budget[]): void {
  localStorage.setItem(KEYS.BUDGETS, JSON.stringify(budgets));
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
  localStorage.setItem(KEYS.CUSTOM_BASE, JSON.stringify(base));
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
    return { ...DEFAULT_API_CONFIG, ...JSON.parse(raw) };
  } catch {
    return DEFAULT_API_CONFIG;
  }
}

export function saveApiConfig(config: ApiConfig): void {
  localStorage.setItem(KEYS.API_CONFIG, JSON.stringify(config));
}
