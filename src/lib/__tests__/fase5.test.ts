import { describe, expect, it } from "vitest";
import {
  THEME_STORAGE_KEY,
  cycleTheme,
  getStoredTheme,
  getThemeLabel,
  resolveTheme,
  saveTheme,
} from "../theme";
import {
  DEFAULT_ONBOARDING_STATE,
  ENTRY_STORAGE_KEY,
  ONBOARDING_STORAGE_KEY,
  computeOnboardingChecklist,
  hasEnteredApp,
  loadOnboardingState,
  markAppEntered,
  resolveInitialSurface,
  saveOnboardingState,
  shouldAutoOpenWizard,
} from "../onboarding";
import { DEFAULT_COMPANY } from "../storage";
import { createDemoBudget } from "../../data/demoBudget";

function createMemoryStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, v);
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
    key: (idx: number) => Array.from(map.keys())[idx] ?? null,
    get length() {
      return map.size;
    },
  };
}

describe("Fase 5 — Theme system (light / dark / system)", () => {
  it("persists and resolves light, dark and system modes accurately", () => {
    const store = createMemoryStorage();
    expect(getStoredTheme(store)).toBe("light");

    saveTheme("dark", store);
    expect(store.getItem(THEME_STORAGE_KEY)).toBe("dark");
    expect(getStoredTheme(store)).toBe("dark");
    expect(resolveTheme("dark", false)).toBe("dark");
    expect(resolveTheme("light", true)).toBe("light");

    expect(resolveTheme("system", true)).toBe("dark");
    expect(resolveTheme("system", false)).toBe("light");
  });

  it("cycles theme modes in order and returns Portuguese labels", () => {
    expect(cycleTheme("light")).toBe("dark");
    expect(cycleTheme("dark")).toBe("system");
    expect(cycleTheme("system")).toBe("light");

    expect(getThemeLabel("light")).toBe("Modo Claro");
    expect(getThemeLabel("dark")).toBe("Modo Escuro");
    expect(getThemeLabel("system")).toBe("Sistema");
  });
});

describe("Fase 5 — Landing vs App surface resolution", () => {
  it("shows landing on first visit and respects explicit ?app=1, #app, ?landing=1 overrides", () => {
    expect(resolveInitialSurface("", "", false)).toBe("landing");
    expect(resolveInitialSurface("", "", true)).toBe("app");
    expect(resolveInitialSurface("?app=1", "", false)).toBe("app");
    expect(resolveInitialSurface("", "#app", false)).toBe("app");
    expect(resolveInitialSurface("", "#/app", false)).toBe("app");
    expect(resolveInitialSurface("?landing=1", "", true)).toBe("landing");
    expect(resolveInitialSurface("", "#landing", true)).toBe("landing");
  });

  it("persists app entry flag in storage", () => {
    const store = createMemoryStorage();
    expect(hasEnteredApp(store)).toBe(false);
    markAppEntered(store);
    expect(store.getItem(ENTRY_STORAGE_KEY)).toBe("1");
    expect(hasEnteredApp(store)).toBe(true);
  });
});

describe("Fase 5 — Onboarding state & real checklist progress", () => {
  it("persists wizard state and controls auto-open behavior", () => {
    const store = createMemoryStorage();
    const initial = loadOnboardingState(store);
    expect(initial).toEqual(DEFAULT_ONBOARDING_STATE);
    expect(shouldAutoOpenWizard(initial)).toBe(true);

    const skipped = { ...initial, wizardSkipped: true };
    saveOnboardingState(skipped, store);
    expect(store.getItem(ONBOARDING_STORAGE_KEY)).toContain('"wizardSkipped":true');
    expect(shouldAutoOpenWizard(loadOnboardingState(store))).toBe(false);

    const completed = { ...initial, wizardCompleted: true, profile: "LICITACOES" as const };
    saveOnboardingState(completed, store);
    expect(shouldAutoOpenWizard(loadOnboardingState(store))).toBe(false);
    expect(loadOnboardingState(store).profile).toBe("LICITACOES");
  });

  it("computes real progress across all 6 milestones", () => {
    const demo = createDemoBudget();

    // Baseline: default company, demo budget, no actions
    const baseChecklist = computeOnboardingChecklist({
      company: { ...DEFAULT_COMPANY },
      activeBudget: demo,
      budgets: [demo],
      importedBasesCount: 0,
      state: { ...DEFAULT_ONBOARDING_STATE, completedActions: {} },
    });
    expect(baseChecklist.totalCount).toBe(6);
    expect(baseChecklist.completedCount).toBe(0);
    expect(baseChecklist.percent).toBe(0);
    expect(baseChecklist.allDone).toBe(false);

    // Partially completed: custom company + imported SQLite + custom BDI
    const midChecklist = computeOnboardingChecklist({
      company: { ...DEFAULT_COMPANY, razaoSocial: "Construtora Alfa Engenharia Ltda." },
      activeBudget: { ...demo, bdiParams: { ...demo.bdiParams, obraType: "RODOVIAS_FERROVIAS" } },
      budgets: [demo],
      importedBasesCount: 1,
      state: { ...DEFAULT_ONBOARDING_STATE, completedActions: {} },
    });
    expect(midChecklist.completedCount).toBe(3);
    expect(midChecklist.percent).toBe(50);
    expect(midChecklist.items.find((i) => i.id === "company")?.completed).toBe(true);
    expect(midChecklist.items.find((i) => i.id === "bdi")?.completed).toBe(true);
    expect(midChecklist.items.find((i) => i.id === "import")?.completed).toBe(true);

    // All 6 milestones completed
    const fullChecklist = computeOnboardingChecklist({
      company: { ...DEFAULT_COMPANY, razaoSocial: "Construtora Alfa Engenharia Ltda." },
      activeBudget: { ...demo, bdiParams: { ...demo.bdiParams, obraType: "RODOVIAS_FERROVIAS" } },
      budgets: [demo],
      importedBasesCount: 1,
      state: {
        ...DEFAULT_ONBOARDING_STATE,
        wizardCompleted: true,
        completedActions: {
          reviewedPlanilha: true,
          validatedBdi: true,
          ranAudit: true,
          importedFile: true,
          exportedReport: true,
        },
      },
    });
    expect(fullChecklist.completedCount).toBe(6);
    expect(fullChecklist.percent).toBe(100);
    expect(fullChecklist.allDone).toBe(true);
  });
});
