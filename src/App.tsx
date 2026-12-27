import React, { useEffect, useMemo, useState } from "react";
import type { ActiveTab } from "./types";
import { AppProvider, useApp } from "./context/AppContext";
import { Layout } from "./components/Layout";
import { LandingView } from "./components/LandingView";
import { OnboardingWizard } from "./components/OnboardingWizard";
import { OnboardingChecklist } from "./components/OnboardingChecklist";
import { HelpShortcutsModal } from "./components/HelpShortcutsModal";
import { DashboardView } from "./components/DashboardView";
import { BudgetsView } from "./components/BudgetsView";
import { PlanilhaView } from "./components/PlanilhaView";
import { BimImportView } from "./components/BimImportView";
import { ComposicoesView } from "./components/ComposicoesView";
import { BdiView } from "./components/BdiView";
import { EncargosView } from "./components/EncargosView";
import { CurvaAbcView } from "./components/CurvaAbcView";
import { CronogramaView } from "./components/CronogramaView";
import { MedicoesView } from "./components/MedicoesView";
import { GanttView } from "./components/GanttView";
import { RdoView } from "./components/RdoView";
import { ComprasView } from "./components/ComprasView";
import { FinanceiroView } from "./components/FinanceiroView";
import { BasesView } from "./components/BasesView";
import { RelatoriosView } from "./components/RelatoriosView";
import { EmpresaView } from "./components/EmpresaView";
import { ContaEquipeView } from "./components/ContaEquipeView";
import { PlanosView } from "./components/PlanosView";
import { AuditoriaView } from "./components/AuditoriaView";
import {
  applyThemeToDocument,
  cycleTheme,
  getStoredTheme,
  saveTheme,
  type ThemeMode,
} from "./lib/theme";
import {
  computeOnboardingChecklist,
  hasEnteredApp,
  loadOnboardingState,
  markAppEntered,
  resolveInitialSurface,
  saveOnboardingState,
  shouldAutoOpenWizard,
  type AppSurface,
  type OnboardingProfile,
  type OnboardingState,
} from "./lib/onboarding";

const AppShell: React.FC = () => {
  const { activeTab, setActiveTab, company, activeBudget, budgets, importedBases } = useApp();

  const [surface, setSurface] = useState<AppSurface>(() => {
    if (typeof window === "undefined") return "landing";
    return resolveInitialSurface(
      window.location.search,
      window.location.hash,
      hasEnteredApp()
    );
  });

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getStoredTheme());
  const [onboarding, setOnboarding] = useState<OnboardingState>(() => loadOnboardingState());
  const [wizardOpen, setWizardOpen] = useState<boolean>(false);
  const [helpOpen, setHelpOpen] = useState<boolean>(false);

  // Apply theme & listen to system color scheme when in "system" mode
  useEffect(() => {
    applyThemeToDocument(themeMode);
    saveTheme(themeMode);

    if (themeMode !== "system" || typeof window === "undefined" || !window.matchMedia) {
      return;
    }
    const mq = window.matchMedia("(prefers-color-scheme: dark)");
    const listener = () => applyThemeToDocument("system", mq.matches);
    mq.addEventListener?.("change", listener);
    return () => mq.removeEventListener?.("change", listener);
  }, [themeMode]);

  // Persist onboarding state
  useEffect(() => {
    saveOnboardingState(onboarding);
  }, [onboarding]);

  // Auto-open onboarding wizard on first entry into the App surface
  useEffect(() => {
    if (surface === "app" && shouldAutoOpenWizard(onboarding)) {
      setWizardOpen(true);
    }
  }, [surface, onboarding]);

  // Track organic milestone visits for real checklist progress
  useEffect(() => {
    if (surface !== "app") return;
    setOnboarding((prev) => {
      const nextActions = { ...prev.completedActions };
      let changed = false;

      if (activeTab === "planilha" && !nextActions.reviewedPlanilha) {
        nextActions.reviewedPlanilha = true;
        changed = true;
      } else if (activeTab === "bdi" && !nextActions.validatedBdi) {
        nextActions.validatedBdi = true;
        changed = true;
      } else if (activeTab === "relatorios" && !nextActions.ranAudit) {
        nextActions.ranAudit = true;
        nextActions.exportedReport = true;
        changed = true;
      } else if ((activeTab === "bases" || activeTab === "bim") && importedBases.length > 0 && !nextActions.importedFile) {
        nextActions.importedFile = true;
        changed = true;
      }

      if (!changed) return prev;
      return { ...prev, completedActions: nextActions };
    });
  }, [surface, activeTab, importedBases.length]);

  // Global "?" shortcut to open Help modal (outside text inputs) and Esc to close
  useEffect(() => {
    if (surface !== "app") return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape" && helpOpen) {
        setHelpOpen(false);
        return;
      }
      if (e.key !== "?" || e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName?.toUpperCase();
      if (
        tag === "INPUT" ||
        tag === "TEXTAREA" ||
        tag === "SELECT" ||
        target?.isContentEditable
      ) {
        return;
      }
      e.preventDefault();
      setHelpOpen((prev) => !prev);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [surface, helpOpen]);

  const checklist = useMemo(
    () =>
      computeOnboardingChecklist({
        company,
        activeBudget,
        budgets,
        importedBasesCount: importedBases.length,
        state: onboarding,
      }),
    [company, activeBudget, budgets, importedBases.length, onboarding]
  );

  const handleCycleTheme = () => {
    setThemeMode((prev) => cycleTheme(prev));
  };

  const handleEnterApp = (initialTab?: ActiveTab) => {
    markAppEntered();
    if (initialTab) {
      setActiveTab(initialTab);
    }
    setSurface("app");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleGoToLanding = () => {
    setSurface("landing");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleCompleteWizard = (options: {
    profile: OnboardingProfile;
    navigateTo?: ActiveTab;
  }) => {
    setOnboarding((prev) => ({
      ...prev,
      wizardCompleted: true,
      wizardSkipped: false,
      profile: options.profile,
    }));
    setWizardOpen(false);
    if (options.navigateTo) {
      setActiveTab(options.navigateTo);
    }
  };

  const handleSkipWizard = () => {
    setOnboarding((prev) => ({
      ...prev,
      wizardSkipped: true,
    }));
    setWizardOpen(false);
  };

  if (surface === "landing") {
    return (
      <LandingView
        onEnterApp={handleEnterApp}
        themeMode={themeMode}
        onCycleTheme={handleCycleTheme}
      />
    );
  }

  const checklistBanner = !onboarding.checklistDismissed ? (
    <OnboardingChecklist
      checklist={checklist}
      collapsed={onboarding.checklistCollapsed}
      onToggleCollapse={() =>
        setOnboarding((prev) => ({
          ...prev,
          checklistCollapsed: !prev.checklistCollapsed,
        }))
      }
      onDismiss={() =>
        setOnboarding((prev) => ({
          ...prev,
          checklistDismissed: true,
        }))
      }
      onNavigate={(tab) => setActiveTab(tab)}
      onOpenWizard={() => setWizardOpen(true)}
    />
  ) : null;

  const renderActiveView = () => {
    switch (activeTab) {
      case "dashboard":
        return <DashboardView onboardingBanner={checklistBanner} />;
      case "orcamentos":
        return <BudgetsView />;
      case "planilha":
        return <PlanilhaView />;
      case "bim":
        return <BimImportView />;
      case "composicoes":
        return <ComposicoesView />;
      case "bdi":
        return <BdiView />;
      case "encargos":
        return <EncargosView />;
      case "curva-abc":
        return <CurvaAbcView />;
      case "cronograma":
        return <CronogramaView />;
      case "gantt":
        return <GanttView />;
      case "medicoes":
        return <MedicoesView />;
      case "rdo":
        return <RdoView />;
      case "compras":
        return <ComprasView />;
      case "financeiro":
        return <FinanceiroView />;
      case "bases":
        return <BasesView />;
      case "relatorios":
        return <RelatoriosView />;
      case "empresa":
        return <EmpresaView />;
      case "conta-equipe":
        return <ContaEquipeView />;
      case "planos":
        return <PlanosView />;
      case "auditoria":
        return <AuditoriaView />;
      default:
        return <DashboardView onboardingBanner={checklistBanner} />;
    }
  };

  return (
    <>
      <Layout
        themeMode={themeMode}
        onCycleTheme={handleCycleTheme}
        onOpenHelp={() => setHelpOpen(true)}
        onGoToLanding={handleGoToLanding}
      >
        {renderActiveView()}
      </Layout>

      <OnboardingWizard
        open={wizardOpen}
        onComplete={handleCompleteWizard}
        onSkip={handleSkipWizard}
      />

      <HelpShortcutsModal
        open={helpOpen}
        onClose={() => setHelpOpen(false)}
        onReopenOnboarding={() => setWizardOpen(true)}
        onRestoreChecklist={() => {
          setOnboarding((prev) => ({
            ...prev,
            checklistDismissed: false,
            checklistCollapsed: false,
          }));
          setActiveTab("dashboard");
        }}
        onGoToLanding={handleGoToLanding}
      />
    </>
  );
};

export default function App() {
  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}
