import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertCircle,
  ArrowLeftRight,
  BarChart3,
  Bot,
  Boxes,
  Building2,
  Calculator,
  CalendarClock,
  CalendarRange,
  ClipboardCheck,
  ClipboardList,
  Cloud,
  CloudOff,
  CreditCard,
  Database,
  Download,
  FileSearch,
  FileSpreadsheet,
  FolderKanban,
  Globe,
  HelpCircle,
  History,
  Layers,
  LayoutDashboard,
  Lock,
  LogOut,
  Menu,
  Monitor,
  Moon,
  Percent,
  Printer,
  RefreshCw,
  Ruler,
  Scale,
  Share2,
  ShieldCheck,
  ShoppingCart,
  Sun,
  Users,
  Wallet,
  WifiOff,
  X,
} from "lucide-react";
import type { ActiveTab } from "../types";
import { useApp } from "../context/AppContext";
import { ROLE_LABELS, SAAS_PLANS } from "../lib/saasEngine";
import type { ThemeMode } from "../lib/theme";
import { getThemeLabel } from "../lib/theme";
import { BrandLogo } from "./BrandLogo";
import { getNetworkStatusMeta, usePwaStatus } from "../lib/pwa";
import { getUserInitials, type AuthSession } from "../lib/authSession";
import { evaluateBudgetEngine } from "../lib/budgetEngine";
import { SyncCenterModal } from "./SyncCenterModal";

interface NavItem {
  id: ActiveTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  group: "Principal" | "Engenharia" | "Controle" | "Sistema" | "SaaS & Conta";
}

const NAV_ITEMS: NavItem[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, group: "Principal" },
  { id: "orcamentos", label: "Obras / Orçamentos", icon: FolderKanban, group: "Principal" },
  { id: "planilha", label: "Planilha Orçamentária", icon: FileSpreadsheet, group: "Engenharia" },
  { id: "integridade", label: "Painel de Integridade", icon: ShieldCheck, group: "Engenharia" },
  { id: "auditoria-auto", label: "Auditoria", icon: FileSearch, group: "Engenharia" },
  { id: "assistente", label: "Assistente", icon: Bot, group: "Engenharia" },
  { id: "parametrico-cub", label: "Paramétrico CUB", icon: Ruler, group: "Engenharia" },
  { id: "bim", label: "Quantitativos BIM/CAD", icon: Boxes, group: "Engenharia" },
  { id: "composicoes", label: "Composições", icon: Layers, group: "Engenharia" },
  { id: "bdi", label: "BDI", icon: Calculator, group: "Engenharia" },
  { id: "encargos", label: "Encargos Sociais", icon: Percent, group: "Engenharia" },
  { id: "curva-abc", label: "Curva ABC", icon: BarChart3, group: "Controle" },
  { id: "cronograma", label: "Cronograma", icon: CalendarClock, group: "Controle" },
  { id: "gantt", label: "Gantt", icon: CalendarRange, group: "Controle" },
  { id: "medicoes", label: "Medições e Aditivos", icon: ClipboardCheck, group: "Controle" },
  { id: "rdo", label: "Diário de Obra", icon: ClipboardList, group: "Controle" },
  { id: "compras", label: "Compras e Cotações", icon: ShoppingCart, group: "Controle" },
  { id: "financeiro", label: "Financeiro da Obra", icon: Wallet, group: "Controle" },
  { id: "evm", label: "Valor Agregado", icon: Activity, group: "Controle" },
  { id: "propostas", label: "Propostas / Concorrência", icon: Scale, group: "Controle" },
  { id: "bases", label: "Bases de Dados", icon: Database, group: "Sistema" },
  { id: "comparador-bases", label: "Comparador de Bases", icon: ArrowLeftRight, group: "Sistema" },
  { id: "relatorios", label: "Relatórios / Exportar", icon: Printer, group: "Sistema" },
  { id: "portal-cliente", label: "Portal do Cliente", icon: Share2, group: "Sistema" },
  { id: "empresa", label: "Empresa & API", icon: Building2, group: "Sistema" },
  { id: "conta-equipe", label: "Conta, Nuvem & Equipe", icon: Users, group: "SaaS & Conta" },
  { id: "planos", label: "Planos & Assinatura", icon: CreditCard, group: "SaaS & Conta" },
  { id: "auditoria", label: "Trilha de Auditoria", icon: History, group: "SaaS & Conta" },
];

interface LayoutProps {
  children: React.ReactNode;
  themeMode: ThemeMode;
  onCycleTheme: () => void;
  onOpenHelp: () => void;
  onGoToLanding: () => void;
  authSession?: AuthSession | null;
  onLogout?: () => void;
}

export const Layout: React.FC<LayoutProps> = ({
  children,
  themeMode,
  onCycleTheme,
  onOpenHelp,
  onGoToLanding,
  authSession,
  onLogout,
}) => {
  const {
    activeTab,
    setActiveTab,
    syncStatus,
    pendingSyncCount,
    conflicts,
    setSyncCenterOpen,
    recoverySnapshot,
    restoreRecoverySnapshot,
    dismissRecoverySnapshot,
    budgets,
    activeBudget,
    setActiveBudgetId,
    allBases,
    hasOnlyDemoBases,
    company,
    saas,
    currentRole,
    isCloudMode,
    cloudOrganizations,
    pendingInvites,
    switchOrganization,
  } = useApp();
  const [switchingOrg, setSwitchingOrg] = useState(false);
  const [mobileOpen, setMobileOpen] = useState(false);
  const integritySummary = useMemo(
    () =>
      evaluateBudgetEngine(activeBudget, allBases, {
        includeAbc: false,
        includeIntegrity: true,
        includeCompositions: true,
      }).integrityReport,
    [activeBudget, allBases]
  );
  const pwa = usePwaStatus();
  const netMeta = getNetworkStatusMeta(pwa.isOnline);

  const groups: Array<NavItem["group"]> = [
    "Principal",
    "Engenharia",
    "Controle",
    "Sistema",
    "SaaS & Conta",
  ];

  const activePlan = SAAS_PLANS[saas.cloudSession?.planKey ?? saas.planKey] ?? SAAS_PLANS.FREE;
  const ThemeIcon = themeMode === "dark" ? Moon : themeMode === "system" ? Monitor : Sun;

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-100">
      <div className="flex items-center justify-between gap-2 border-b border-slate-800 px-4 py-4">
        <BrandLogo variant="dark" size="md" showSubtitle subtitle="SaaS Engenharia • Multi-Bases" />
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {groups.map((group) => (
          <div key={group}>
            <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-300">
              {group}
            </div>
            <div className="space-y-0.5">
              {NAV_ITEMS.filter((i) => i.group === group).map((item) => {
                const Icon = item.icon;
                const active = activeTab === item.id;
                return (
                  <button
                    key={item.id}
                    onClick={() => {
                      setActiveTab(item.id);
                      setMobileOpen(false);
                    }}
                    className={`flex w-full items-center gap-3 rounded-lg px-3 py-2 text-sm font-medium transition-colors ${
                      active
                        ? "bg-brand-600 text-white shadow-sm"
                        : "text-slate-300 hover:bg-slate-800 hover:text-white"
                    }`}
                  >
                    <Icon className="h-4 w-4 shrink-0" />
                    <span className="flex-1 truncate text-left">{item.label}</span>
                    {item.id === "integridade" && (
                      integritySummary.blockerCount > 0 ? (
                        <span
                          className="rounded-full bg-rose-500 px-1.5 py-0.5 text-[10px] font-bold text-white"
                          title={`${integritySummary.blockerCount} bloqueio(s) de integridade`}
                        >
                          {integritySummary.blockerCount}
                        </span>
                      ) : integritySummary.warningCount > 0 ? (
                        <span
                          className="rounded-full bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-slate-950"
                          title={`${integritySummary.warningCount} alerta(s) de integridade`}
                        >
                          {integritySummary.warningCount}
                        </span>
                      ) : (
                        <span
                          className="rounded-full bg-emerald-500/20 px-1.5 py-0.5 text-[10px] font-bold text-emerald-300"
                          title="Orçamento íntegro"
                        >
                          OK
                        </span>
                      )
                    )}
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      {/* Sidebar quick footer links */}
      <div className="border-t border-slate-800 px-3 py-2.5 flex items-center gap-1.5">
        <button
          onClick={() => {
            setMobileOpen(false);
            onGoToLanding();
          }}
          className="flex flex-1 items-center justify-center gap-1.5 rounded-lg bg-slate-800/80 px-2.5 py-2 text-xs font-semibold text-slate-200 hover:bg-slate-800 hover:text-white transition-colors"
          title="Voltar para a Landing Page comercial"
        >
          <Globe className="h-3.5 w-3.5 text-amber-400" />
          <span>Site / Início</span>
        </button>
        <button
          onClick={onOpenHelp}
          className="flex items-center justify-center rounded-lg bg-slate-800/80 p-2 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
          title="Central de Ajuda & Atalhos (?)"
          aria-label="Abrir ajuda e atalhos"
        >
          <HelpCircle className="h-4 w-4" />
        </button>
        <button
          onClick={onCycleTheme}
          className="flex items-center justify-center rounded-lg bg-slate-800/80 p-2 text-slate-300 hover:bg-slate-800 hover:text-white transition-colors"
          title={`Alternar tema (${getThemeLabel(themeMode)})`}
          aria-label="Alternar tema"
        >
          <ThemeIcon className="h-4 w-4" />
        </button>
      </div>

      <div className="border-t border-slate-800 p-3.5 text-xs text-slate-400 space-y-2.5">
        {authSession && (
          <div className="flex items-center justify-between gap-2 rounded-lg bg-slate-800/70 px-2.5 py-2">
            <div className="flex min-w-0 items-center gap-2">
              <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-brand-600/90 text-[11px] font-bold text-white">
                {getUserInitials(authSession.name)}
              </div>
              <div className="min-w-0">
                <div className="truncate text-xs font-semibold text-slate-100">{authSession.name}</div>
                <div className="truncate text-[10px] text-slate-400">{authSession.email}</div>
              </div>
            </div>
            {onLogout && (
              <button
                type="button"
                onClick={() => {
                  setMobileOpen(false);
                  onLogout();
                }}
                className="inline-flex shrink-0 items-center gap-1 rounded-md border border-slate-700 bg-slate-900/80 px-2 py-1 text-[11px] font-semibold text-slate-200 transition-colors hover:border-red-500/50 hover:bg-red-950/60 hover:text-red-200"
                title="Sair da conta"
                aria-label="Sair"
              >
                <LogOut className="h-3.5 w-3.5" />
                <span>Sair</span>
              </button>
            )}
          </div>
        )}
        <div className="space-y-1.5 px-0.5">
          {isCloudMode && cloudOrganizations.length > 1 && saas.cloudSession ? (
            <div className="space-y-1">
              <label htmlFor="sidebar-org-switcher" className="block text-[10px] font-semibold uppercase tracking-wider text-slate-400">
                Empresa ativa
              </label>
              <select
                id="sidebar-org-switcher"
                aria-label="Trocar de empresa"
                disabled={switchingOrg}
                value={saas.cloudSession.organizationId}
                onChange={(e) => {
                  const targetOrgId = e.target.value;
                  if (!targetOrgId || targetOrgId === saas.cloudSession?.organizationId) return;
                  setSwitchingOrg(true);
                  void switchOrganization(targetOrgId).finally(() => setSwitchingOrg(false));
                }}
                className="w-full rounded-md border border-slate-700 bg-slate-800 px-2 py-1.5 text-xs font-medium text-slate-100 focus:border-brand-500 focus:outline-none disabled:opacity-60"
              >
                {cloudOrganizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name} ({org.role})
                  </option>
                ))}
              </select>
            </div>
          ) : (
            <div className="flex items-center justify-between gap-2">
              <span className="truncate font-medium text-slate-200">
                {saas.cloudSession?.organizationName || company.razaoSocial}
              </span>
              <span className="shrink-0 rounded bg-brand-700/60 px-1.5 py-0.5 text-[10px] font-semibold text-brand-200">
                {activePlan.name}
              </span>
            </div>
          )}
          {isCloudMode && pendingInvites.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setActiveTab("conta-equipe");
                setMobileOpen(false);
              }}
              className="w-full rounded-md border border-amber-500/40 bg-amber-500/15 px-2 py-1 text-left text-[11px] font-semibold text-amber-200 hover:bg-amber-500/25"
            >
              {pendingInvites.length} convite(s) pendente(s) — ver em Equipe
            </button>
          )}
          {company.cnpj && <div className="truncate text-[11px]">{company.cnpj}</div>}
        </div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900 dark:bg-slate-950 dark:text-slate-100">
      <aside className="no-print hidden w-64 shrink-0 lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-950/70 backdrop-blur-xs"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative z-10 flex h-full w-72 max-w-[85vw] flex-col shadow-2xl">
            <button
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-3.5 z-20 rounded-md bg-slate-800/90 p-1.5 text-slate-300 hover:text-white"
              aria-label="Fechar menu"
            >
              <X className="h-5 w-5" />
            </button>
            {sidebarContent}
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex flex-wrap items-center justify-between gap-2.5 border-b border-slate-200 bg-white/95 px-3 py-2.5 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-900/95 sm:px-4 lg:px-6">
          <div className="flex items-center gap-2.5 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800 lg:hidden"
              aria-label="Abrir menu"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-2 min-w-0">
              <span className="hidden text-xs font-medium text-slate-500 dark:text-slate-400 sm:inline">
                Obra ativa:
              </span>
              <select
                value={activeBudget.id}
                onChange={(e) => setActiveBudgetId(e.target.value)}
                aria-label="Selecionar orçamento ativo"
              className="max-w-[180px] sm:max-w-[300px] md:max-w-[340px] truncate rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-xs sm:text-sm font-semibold text-slate-800 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {budgets.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.uf} • {b.defaultRegime === "DESONERADA" ? "Desonerada" : "Não Deson."})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5 sm:gap-2 text-xs">
            {!pwa.isOnline && (
              <span
                className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-medium border bg-amber-50 text-amber-800 border-amber-300 dark:bg-amber-950/70 dark:text-amber-300 dark:border-amber-700"
                title={netMeta.description}
              >
                <WifiOff className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">{netMeta.shortLabel}</span>
              </span>
            )}

            <button
              type="button"
              onClick={() => setSyncCenterOpen(true)}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-semibold border transition-colors ${
                syncStatus === "conflict"
                  ? "bg-red-50 text-red-700 border-red-300 hover:bg-red-100 dark:bg-red-950/60 dark:text-red-300 dark:border-red-800"
                  : syncStatus === "error"
                    ? "bg-rose-50 text-rose-700 border-rose-300 hover:bg-rose-100 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800"
                    : syncStatus === "syncing"
                      ? "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800"
                      : syncStatus === "synced"
                        ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800"
                        : syncStatus === "offline"
                          ? "bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-700"
                          : "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700"
              }`}
              title="Abrir Central de Sincronização, Conflitos, Lixeira, Histórico e Backup"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${syncStatus === "syncing" ? "animate-spin" : ""}`} />
              <span className="hidden sm:inline">
                {syncStatus === "synced"
                  ? "Sincronizado"
                  : syncStatus === "syncing"
                    ? "Sincronizando..."
                    : syncStatus === "conflict"
                      ? `Conflito (${conflicts.length})`
                      : syncStatus === "offline"
                        ? "Offline"
                        : syncStatus === "error"
                          ? "Erro sync"
                          : "Salvo localmente"}
              </span>
              {pendingSyncCount > 0 && syncStatus !== "conflict" && (
                <span className="rounded-full bg-amber-500 px-1.5 py-0.2 text-[10px] font-bold text-white">
                  {pendingSyncCount}
                </span>
              )}
            </button>

            {pwa.canInstall && (
              <button
                onClick={() => void pwa.installApp()}
                className="inline-flex items-center gap-1.5 rounded-full bg-brand-600 px-2.5 py-1 font-semibold text-white hover:bg-brand-700 transition-colors shadow-sm"
                title="Instalar OrçaObras Pro como aplicativo (PWA Offline)"
              >
                <Download className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Instalar App</span>
              </button>
            )}
            <button
              onClick={() => setActiveTab("conta-equipe")}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium border transition-colors ${
                isCloudMode
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800"
                  : "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-200 dark:border-slate-700 dark:hover:bg-slate-700"
              }`}
              title="Abrir Conta, Nuvem & Equipe"
            >
              {isCloudMode ? <Cloud className="h-3.5 w-3.5" /> : <CloudOff className="h-3.5 w-3.5" />}
              <span className="hidden xs:inline sm:inline">{isCloudMode ? "Nuvem" : "Local"}</span>
              <span className="hidden md:inline text-slate-400">•</span>
              <span className="hidden md:inline font-semibold">{currentRole}</span>
            </button>

            <span className="hidden rounded-full bg-slate-100 px-2.5 py-1 font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300 xl:inline">
              Base: <strong>{activeBudget.defaultSourceKey.toUpperCase()}</strong> • {activeBudget.defaultRegion}
            </span>

            <span className="hidden sm:inline rounded-full bg-brand-50 px-2.5 py-1 font-mono font-semibold tabular-nums text-brand-700 border border-brand-200 dark:bg-brand-950 dark:text-brand-300 dark:border-brand-800">
              BDI {activeBudget.bdiPadrao}%
            </span>

            <button
              onClick={onCycleTheme}
              title={`Tema: ${getThemeLabel(themeMode)} (clique para alternar)`}
              aria-label="Alternar tema claro ou escuro"
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 transition-colors"
            >
              <ThemeIcon className="h-4 w-4" />
            </button>

            <button
              onClick={onOpenHelp}
              title="Central de Ajuda & Atalhos (?)"
              aria-label="Abrir Central de Ajuda"
              className="inline-flex items-center justify-center rounded-lg border border-slate-200 bg-white p-1.5 text-slate-600 hover:bg-slate-100 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700 transition-colors"
            >
              <HelpCircle className="h-4 w-4" />
            </button>
          </div>
        </header>

        {!pwa.isOnline && (
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-800 dark:bg-amber-950/60 dark:text-amber-200 lg:px-6">
            <div className="flex items-center gap-2">
              <WifiOff className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                <strong>Modo Offline Ativo:</strong> você está sem internet no canteiro. Planilhas, Medições e RDO continuam funcionando e salvando automaticamente no IndexedDB local.
              </span>
            </div>
          </div>
        )}

        {recoverySnapshot && (
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-blue-300 bg-blue-50 px-4 py-2 text-xs text-blue-900 dark:border-blue-800 dark:bg-blue-950/60 dark:text-blue-200 lg:px-6">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-blue-600 dark:text-blue-400" />
              <span>
                <strong>Recuperação após fechamento detectada:</strong> existe um rascunho mais recente de{" "}
                <strong>{recoverySnapshot.budget.name}</strong> salvo antes do fechamento anterior.
              </span>
            </div>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => void restoreRecoverySnapshot()}
                className="rounded-md bg-blue-600 px-2.5 py-1 font-semibold text-white hover:bg-blue-700"
              >
                Recuperar rascunho
              </button>
              <button
                type="button"
                onClick={() => void dismissRecoverySnapshot()}
                className="rounded-md border border-blue-300 bg-white px-2.5 py-1 font-semibold text-blue-800 hover:bg-blue-100"
              >
                Descartar
              </button>
            </div>
          </div>
        )}

        {currentRole === "VISUALIZADOR" && (
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50 px-4 py-2 text-xs text-indigo-900 dark:border-indigo-900/60 dark:bg-indigo-950/60 dark:text-indigo-200 lg:px-6">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 shrink-0 text-indigo-600 dark:text-indigo-400" />
              <span>
                <strong>Perfil {ROLE_LABELS[currentRole]}:</strong> modo somente leitura ativo (RBAC).
                Criação, edição e exclusão de obras estão bloqueadas.
              </span>
            </div>
            {!isCloudMode && (
              <button
                onClick={() => setActiveTab("conta-equipe")}
                className="rounded-md bg-indigo-600 px-2.5 py-1 font-semibold text-white hover:bg-indigo-700 transition-colors"
              >
                Trocar Papel
              </button>
            )}
          </div>
        )}

        {hasOnlyDemoBases && (
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 dark:border-amber-900/60 dark:bg-amber-950/40 dark:text-amber-200 lg:px-6">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
              <span>
                <strong>Modo Demonstração:</strong> utilizando bases ilustrativas SINAPI e SEINFRA/CE.
                Importe seus bancos <code>.sqlite</code> gerados pelo <code>extrator_multi_bases_v1_1</code> para usar preços oficiais.
              </span>
            </div>
            <button
              onClick={() => setActiveTab("bases")}
              className="rounded-md bg-amber-600 px-2.5 py-1 font-semibold text-white hover:bg-amber-700 transition-colors"
            >
              Importar SQLite
            </button>
          </div>
        )}

        <main className="flex-1 p-4 lg:p-6">{children}</main>
      </div>
      <SyncCenterModal />
    </div>
  );
};
