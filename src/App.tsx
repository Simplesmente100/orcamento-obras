import React, { Suspense, lazy, useEffect, useMemo, useState } from "react";
import type { ActiveTab } from "./types";
import { AppProvider, useApp } from "./context/AppContext";
import { Layout } from "./components/Layout";
import { OnboardingChecklist } from "./components/OnboardingChecklist";
import { DashboardView } from "./components/DashboardView";
import { decodePortalSnapshot, extractPortalTokenFromHash, type ClientPortalSnapshot } from "./lib/clientPortal";
import {
  clearAuthSession,
  loadAuthSession,
  resolveAuthSurface,
  type AuthMode,
  type AuthSession,
  type AuthSurface,
} from "./lib/authSession";
import {
  applyThemeToDocument,
  cycleTheme,
  getStoredTheme,
  saveTheme,
  type ThemeMode,
} from "./lib/theme";
import {
  computeOnboardingChecklist,
  loadOnboardingState,
  saveOnboardingState,
  shouldAutoOpenWizard,
  type OnboardingProfile,
  type OnboardingState,
} from "./lib/onboarding";

const LandingView = lazy(() => import("./components/LandingView").then((m) => ({ default: m.LandingView })));
const AuthView = lazy(() => import("./components/AuthView").then((m) => ({ default: m.AuthView })));
const OnboardingWizard = lazy(() => import("./components/OnboardingWizard").then((m) => ({ default: m.OnboardingWizard })));
const HelpShortcutsModal = lazy(() => import("./components/HelpShortcutsModal").then((m) => ({ default: m.HelpShortcutsModal })));
const BudgetsView = lazy(() => import("./components/BudgetsView").then((m) => ({ default: m.BudgetsView })));
const PlanilhaView = lazy(() => import("./components/PlanilhaView").then((m) => ({ default: m.PlanilhaView })));
const IntegridadeView = lazy(() => import("./components/IntegridadeView").then((m) => ({ default: m.IntegridadeView })));
const BimImportView = lazy(() => import("./components/BimImportView").then((m) => ({ default: m.BimImportView })));
const ComposicoesView = lazy(() => import("./components/ComposicoesView").then((m) => ({ default: m.ComposicoesView })));
const BdiView = lazy(() => import("./components/BdiView").then((m) => ({ default: m.BdiView })));
const EncargosView = lazy(() => import("./components/EncargosView").then((m) => ({ default: m.EncargosView })));
const CurvaAbcView = lazy(() => import("./components/CurvaAbcView").then((m) => ({ default: m.CurvaAbcView })));
const CronogramaView = lazy(() => import("./components/CronogramaView").then((m) => ({ default: m.CronogramaView })));
const MedicoesView = lazy(() => import("./components/MedicoesView").then((m) => ({ default: m.MedicoesView })));
const GanttView = lazy(() => import("./components/GanttView").then((m) => ({ default: m.GanttView })));
const RdoView = lazy(() => import("./components/RdoView").then((m) => ({ default: m.RdoView })));
const ComprasView = lazy(() => import("./components/ComprasView").then((m) => ({ default: m.ComprasView })));
const FinanceiroView = lazy(() => import("./components/FinanceiroView").then((m) => ({ default: m.FinanceiroView })));
const BasesView = lazy(() => import("./components/BasesView").then((m) => ({ default: m.BasesView })));
const RelatoriosView = lazy(() => import("./components/RelatoriosView").then((m) => ({ default: m.RelatoriosView })));
const EmpresaView = lazy(() => import("./components/EmpresaView").then((m) => ({ default: m.EmpresaView })));
const ContaEquipeView = lazy(() => import("./components/ContaEquipeView").then((m) => ({ default: m.ContaEquipeView })));
const PlanosView = lazy(() => import("./components/PlanosView").then((m) => ({ default: m.PlanosView })));
const AuditoriaView = lazy(() => import("./components/AuditoriaView").then((m) => ({ default: m.AuditoriaView })));
const AutoAuditView = lazy(() => import("./components/AutoAuditView").then((m) => ({ default: m.AutoAuditView })));
const BaseComparatorView = lazy(() => import("./components/BaseComparatorView").then((m) => ({ default: m.BaseComparatorView })));
const AssistantView = lazy(() => import("./components/AssistantView").then((m) => ({ default: m.AssistantView })));
const CubParametricView = lazy(() => import("./components/CubParametricView").then((m) => ({ default: m.CubParametricView })));
const EvmView = lazy(() => import("./components/EvmView").then((m) => ({ default: m.EvmView })));
const BidComparisonView = lazy(() => import("./components/BidComparisonView").then((m) => ({ default: m.BidComparisonView })));
const ClientPortalView = lazy(() => import("./components/ClientPortalView").then((m) => ({ default: m.ClientPortalView })));

const ViewSkeleton: React.FC = () => (
  <div className="animate-pulse space-y-4 p-2">
    <div className="flex items-center justify-between">
      <div className="space-y-2">
        <div className="h-6 w-56 rounded-lg bg-slate-200 dark:bg-slate-800" />
        <div className="h-3.5 w-80 rounded bg-slate-200/70 dark:bg-slate-800/70" />
      </div>
      <div className="h-9 w-36 rounded-lg bg-slate-200 dark:bg-slate-800" />
    </div>
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {[0, 1, 2, 3].map((i) => (
        <div key={i} className="h-24 rounded-xl bg-slate-200/80 dark:bg-slate-800/80" />
      ))}
    </div>
    <div className="h-64 rounded-xl bg-slate-200/70 dark:bg-slate-800/70" />
  </div>
);

const AppShell: React.FC = () => {
  const { activeTab, setActiveTab, company, activeBudget, budgets, importedBases, setCloudSession , saas } = useApp();
  const [trialExpiredBlocked, setTrialExpiredBlocked] = useState(false);

  useEffect(() => {
    const onTrialExpired = () => setTrialExpiredBlocked(true);
    window.addEventListener("orcaobras:trial-expired", onTrialExpired);
    return () => window.removeEventListener("orcaobras:trial-expired", onTrialExpired);
  }, []);

  const [portalSnapshot, setPortalSnapshot] = useState<ClientPortalSnapshot | null>(() => {
    if (typeof window === "undefined") return null;
    const token = extractPortalTokenFromHash(window.location.hash);
    return token ? decodePortalSnapshot(token) : null;
  });

  useEffect(() => {
    const onHashChange = () => {
      const token = extractPortalTokenFromHash(window.location.hash);
      setPortalSnapshot(token ? decodePortalSnapshot(token) : null);
    };
    window.addEventListener("hashchange", onHashChange);
    return () => window.removeEventListener("hashchange", onHashChange);
  }, []);

  const [authSession, setAuthSession] = useState<AuthSession | null>(() => loadAuthSession());

  const initialResolved = useMemo(() => {
    if (typeof window === "undefined") {
      return { surface: "landing" as AuthSurface, authMode: "login" as AuthMode };
    }
    return resolveAuthSurface(window.location.search, window.location.hash, loadAuthSession());
  }, []);

  const [surface, setSurface] = useState<AuthSurface>(initialResolved.surface);
  const [authMode, setAuthMode] = useState<AuthMode>(initialResolved.authMode);

  const [themeMode, setThemeMode] = useState<ThemeMode>(() => getStoredTheme());
  const [onboarding, setOnboarding] = useState<OnboardingState>(() => loadOnboardingState());
  const [wizardOpen, setWizardOpen] = useState<boolean>(false);
  const [helpOpen, setHelpOpen] = useState<boolean>(false);

  const handleExitPortal = () => {
    if (typeof window !== "undefined") {
      window.history.replaceState(null, "", window.location.pathname + window.location.search);
    }
    setPortalSnapshot(null);
    setSurface(authSession ? "app" : "landing");
  };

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

  // Auto-open onboarding wizard on first entry into the App surface (only when authenticated)
  useEffect(() => {
    if (surface === "app" && authSession && shouldAutoOpenWizard(onboarding)) {
      setWizardOpen(true);
    }
  }, [surface, authSession, onboarding]);

  // Track organic milestone visits for real checklist progress
  useEffect(() => {
    if (surface !== "app" || !authSession) return;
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
  }, [surface, authSession, activeTab, importedBases.length]);

  // Global "?" shortcut to open Help modal (outside text inputs) and Esc to close
  useEffect(() => {
    if (surface !== "app" || !authSession) return;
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
  }, [surface, authSession, helpOpen]);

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

  const handleOpenAuth = (mode: AuthMode) => {
    setAuthMode(mode);
    setSurface("auth");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleAuthenticated = (session: AuthSession) => {
    setAuthSession(session);
    setActiveTab("dashboard");
    setSurface("app");
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleLogout = () => {
    clearAuthSession();
    setCloudSession(null);
    setAuthSession(null);
    setWizardOpen(false);
    setHelpOpen(false);
    setSurface("landing");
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

  // Shared Client Portal link (#portal=...) always works read-only without login
  if (portalSnapshot) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-slate-100 dark:bg-slate-950 flex items-center justify-center text-slate-500 text-sm">Carregando Portal do Cliente...</div>}>
        <ClientPortalView standaloneSnapshot={portalSnapshot} onExitStandalone={handleExitPortal} />
      </Suspense>
    );
  }

  // Dedicated Auth Screen (Login / Register / Forgot Password)
  if (surface === "auth") {
    return (
      <Suspense fallback={<div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-300 text-sm">Carregando acesso...</div>}>
        <AuthView
          initialMode={authMode}
          themeMode={themeMode}
          onCycleTheme={handleCycleTheme}
          onBackToLanding={handleGoToLanding}
          onAuthenticated={handleAuthenticated}
        />
      </Suspense>
    );
  }

  // Strict Public Gate: unauthenticated users ALWAYS see LandingView, never the workspace
  if (surface === "landing" || !authSession) {
    return (
      <Suspense fallback={<div className="min-h-screen bg-slate-950 flex items-center justify-center text-slate-300 text-sm">Carregando OrçaObras Pro...</div>}>
        <LandingView
          onOpenAuth={handleOpenAuth}
          onEnterAppIfAuthenticated={authSession ? () => setSurface("app") : undefined}
          themeMode={themeMode}
          onCycleTheme={handleCycleTheme}
        />
      </Suspense>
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
      case "integridade":
        return <IntegridadeView />;
      case "parametrico-cub":
        return <CubParametricView />;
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
      case "evm":
        return <EvmView />;
      case "propostas":
        return <BidComparisonView />;
      case "bases":
        return <BasesView />;
      case "relatorios":
        return <RelatoriosView />;
      case "portal-cliente":
        return <ClientPortalView />;
      case "empresa":
        return <EmpresaView />;
      case "conta-equipe":
        return <ContaEquipeView />;
      case "planos":
        return <PlanosView />;
      case "assistente":
        return <AssistantView />;
      case "comparador-bases":
        return <BaseComparatorView />;
      case "auditoria-auto":
        return <AutoAuditView />;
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
        authSession={authSession}
        onLogout={handleLogout}
      >
        {saas.cloudSession?.subscriptionStatus === "TRIALING" && !saas.cloudSession?.trialExpired && !trialExpiredBlocked && (
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200">
            <span>
              <strong>Teste Grátis:</strong> {saas.cloudSession.trialDaysRemaining ?? 7} dia(s) restante(s) no Plano Premium.
            </span>
            <button
              type="button"
              onClick={() => setActiveTab("planos")}
              className="rounded-lg bg-brand-600 px-3 py-1 text-xs font-semibold text-white hover:bg-brand-700"
            >
              Assinar Plano Premium
            </button>
          </div>
        )}

        {(Boolean(saas.cloudSession?.trialExpired) || trialExpiredBlocked) && activeTab !== "planos" ? (
          <div className="mx-auto my-12 max-w-lg rounded-2xl border border-red-200 bg-white p-8 text-center shadow-sm dark:border-red-900/50 dark:bg-slate-900">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              Período de teste encerrado
            </h2>
            <p className="mt-2 text-sm text-slate-600 dark:text-slate-400">
              Seu teste grátis de 7 dias no OrçaObras Pro terminou. Assine o <strong>Plano Premium</strong> para reativar imediatamente o acesso às suas obras e à base SINAPI 27 UFs.
            </p>
            <div className="mt-6 flex flex-wrap items-center justify-center gap-3">
              <button
                type="button"
                onClick={() => setActiveTab("planos")}
                className="rounded-xl bg-brand-600 px-5 py-2.5 text-sm font-semibold text-white hover:bg-brand-700"
              >
                Assinar Plano Premium
              </button>
              <button
                type="button"
                onClick={handleLogout}
                className="rounded-xl border border-slate-300 px-4 py-2.5 text-sm font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
              >
                Sair
              </button>
            </div>
          </div>
        ) : (
          <Suspense fallback={<ViewSkeleton />}>{renderActiveView()}</Suspense>
        )}
      </Layout>

      {wizardOpen && (
        <Suspense fallback={null}>
          <OnboardingWizard
            open={wizardOpen}
            onComplete={handleCompleteWizard}
            onSkip={handleSkipWizard}
          />
        </Suspense>
      )}

      {helpOpen && (
        <Suspense fallback={null}>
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
        </Suspense>
      )}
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
