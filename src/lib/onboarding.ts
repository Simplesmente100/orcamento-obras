import type { ActiveTab, Budget, CompanySettings } from "../types";
import { DEFAULT_COMPANY } from "./storage";

export type AppSurface = "landing" | "app";
export type OnboardingProfile = "CONSTRUTORA" | "LICITACOES" | "AUTONOMO" | "ESCRITORIO";

export const ENTRY_STORAGE_KEY = "orcaobras_entered_app_v1";
export const ONBOARDING_STORAGE_KEY = "orcaobras_onboarding_v1";

export interface OnboardingCompletedActions {
  reviewedPlanilha?: boolean;
  validatedBdi?: boolean;
  ranAudit?: boolean;
  importedFile?: boolean;
  exportedReport?: boolean;
}

export interface OnboardingState {
  wizardCompleted: boolean;
  wizardSkipped: boolean;
  checklistDismissed: boolean;
  checklistCollapsed: boolean;
  profile?: OnboardingProfile;
  completedActions: OnboardingCompletedActions;
}

export const DEFAULT_ONBOARDING_STATE: OnboardingState = {
  wizardCompleted: false,
  wizardSkipped: false,
  checklistDismissed: false,
  checklistCollapsed: false,
  completedActions: {},
};

export interface ChecklistItem {
  id: "company" | "planilha" | "bdi" | "audit" | "import" | "export";
  title: string;
  description: string;
  completed: boolean;
  targetTab: ActiveTab;
  actionLabel: string;
}

export interface OnboardingChecklistResult {
  items: ChecklistItem[];
  completedCount: number;
  totalCount: number;
  percent: number;
  allDone: boolean;
}

/**
 * Resolves whether the user should land on the commercial Landing Page or directly in the App.
 * - Explicit ?app=1 or #app / #/app -> "app"
 * - Explicit ?landing=1 or #landing -> "landing"
 * - Returning user who already entered the app -> "app"
 * - First visit -> "landing"
 */
export function resolveInitialSurface(
  search: string,
  hash: string,
  hasEnteredBefore: boolean
): AppSurface {
  const params = new URLSearchParams(search.startsWith("?") ? search.slice(1) : search);
  const cleanHash = hash.toLowerCase().trim();

  if (params.get("landing") === "1" || cleanHash === "#landing" || cleanHash === "#/landing") {
    return "landing";
  }
  if (params.get("app") === "1" || cleanHash === "#app" || cleanHash === "#/app") {
    return "app";
  }
  return hasEnteredBefore ? "app" : "landing";
}

export function hasEnteredApp(storage?: Pick<Storage, "getItem"> | null): boolean {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    return store?.getItem(ENTRY_STORAGE_KEY) === "1";
  } catch {
    return false;
  }
}

export function markAppEntered(storage?: Pick<Storage, "setItem"> | null): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    store?.setItem(ENTRY_STORAGE_KEY, "1");
  } catch {
    // ignore
  }
}

export function loadOnboardingState(storage?: Pick<Storage, "getItem"> | null): OnboardingState {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    const raw = store?.getItem(ONBOARDING_STORAGE_KEY);
    if (!raw) return { ...DEFAULT_ONBOARDING_STATE, completedActions: {} };
    const parsed = JSON.parse(raw) as Partial<OnboardingState>;
    return {
      wizardCompleted: Boolean(parsed.wizardCompleted),
      wizardSkipped: Boolean(parsed.wizardSkipped),
      checklistDismissed: Boolean(parsed.checklistDismissed),
      checklistCollapsed: Boolean(parsed.checklistCollapsed),
      profile: parsed.profile,
      completedActions: {
        ...(parsed.completedActions ?? {}),
      },
    };
  } catch {
    return { ...DEFAULT_ONBOARDING_STATE, completedActions: {} };
  }
}

export function saveOnboardingState(
  state: OnboardingState,
  storage?: Pick<Storage, "setItem"> | null
): void {
  try {
    const store = storage ?? (typeof localStorage !== "undefined" ? localStorage : null);
    store?.setItem(ONBOARDING_STORAGE_KEY, JSON.stringify(state));
  } catch {
    // ignore
  }
}

export function shouldAutoOpenWizard(state: OnboardingState): boolean {
  return !state.wizardCompleted && !state.wizardSkipped;
}

export interface ComputeChecklistInput {
  company: CompanySettings;
  activeBudget: Budget;
  budgets: Budget[];
  importedBasesCount: number;
  state: OnboardingState;
}

export function computeOnboardingChecklist(
  input: ComputeChecklistInput
): OnboardingChecklistResult {
  const { company, activeBudget, budgets, importedBasesCount, state } = input;
  const actions = state.completedActions ?? {};

  const companyConfigured =
    company.razaoSocial.trim() !== DEFAULT_COMPANY.razaoSocial ||
    company.responsavelTecnico.trim() !== DEFAULT_COMPANY.responsavelTecnico ||
    company.creaCau.trim() !== DEFAULT_COMPANY.creaCau ||
    Boolean(company.logoDataUrl);

  const hasCustomBudgetOrMemoryEdit =
    budgets.length > 1 ||
    budgets.some((b) =>
      b.stages.some((st) =>
        st.items.some(
          (it) =>
            (it.memoryLines && it.memoryLines.length > 0 && b.id !== "demo-residencia-140") ||
            Boolean(it.memorialDescritivo && b.id !== "demo-residencia-140")
        )
      )
    );
  const planilhaReviewed = Boolean(actions.reviewedPlanilha) || hasCustomBudgetOrMemoryEdit;

  const bdiValidated =
    Boolean(actions.validatedBdi) ||
    activeBudget.bdiParams.obraType !== "EDIFICIOS" ||
    activeBudget.id !== "demo-residencia-140";

  const auditRan = Boolean(actions.ranAudit);

  const hasBimLinkedItem = budgets.some((b) =>
    b.stages.some((st) =>
      st.items.some((it) =>
        (it.memoryLines ?? []).some((m) => (m.location ?? "").toUpperCase().includes("[BIM]") || (m.notes ?? "").toUpperCase().includes("[BIM]"))
      )
    )
  );
  const importedAny =
    importedBasesCount > 0 || Boolean(actions.importedFile) || hasBimLinkedItem;

  const exportedAny = Boolean(actions.exportedReport);

  const items: ChecklistItem[] = [
    {
      id: "company",
      title: "Configurar dados do escritório / empresa",
      description: "Defina razão social, responsável técnico, CREA/CAU e logotipo para cabeçalhos de edital.",
      completed: companyConfigured,
      targetTab: "empresa",
      actionLabel: "Configurar",
    },
    {
      id: "planilha",
      title: "Revisar Planilha EAP e Memória de Cálculo",
      description: "Edite quantidades inline, use Ctrl+Z/Ctrl+Y e abra a gaveta MC de um serviço.",
      completed: planilhaReviewed,
      targetTab: "planilha",
      actionLabel: "Abrir Planilha",
    },
    {
      id: "bdi",
      title: "Validar BDI (Acórdão TCU 2622/2013)",
      description: "Confira as faixas referenciais do TCU e o regime desonerado ou não desonerado.",
      completed: bdiValidated,
      targetTab: "bdi",
      actionLabel: "Abrir BDI",
    },
    {
      id: "audit",
      title: "Rodar Auditoria Pré-Licitação (CAIXA / TCU)",
      description: "Verifique nota de conformidade, itens sem preço, cronograma 100% e alertas de edital.",
      completed: auditRan,
      targetTab: "relatorios",
      actionLabel: "Auditar",
    },
    {
      id: "import",
      title: "Importar Excel, BIM (.ifc) ou Base .sqlite",
      description: "Traga sua planilha de obra, quantitativo IFC ou banco oficial do extrator-multi-bases.",
      completed: importedAny,
      targetTab: "bases",
      actionLabel: "Importar",
    },
    {
      id: "export",
      title: "Exportar Excel com Fórmulas ou PDF Vetorial",
      description: "Gere o pacote completo de licitação com fórmulas nativas do Excel ou cadernos em PDF.",
      completed: exportedAny,
      targetTab: "relatorios",
      actionLabel: "Exportar",
    },
  ];

  const completedCount = items.filter((i) => i.completed).length;
  const totalCount = items.length;
  const percent = totalCount > 0 ? Math.round((completedCount / totalCount) * 100) : 0;

  return {
    items,
    completedCount,
    totalCount,
    percent,
    allDone: completedCount === totalCount,
  };
}
