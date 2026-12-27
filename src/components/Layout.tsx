import React, { useState } from "react";
import {
  BarChart3,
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
  FileSpreadsheet,
  FolderKanban,
  HardHat,
  History,
  Layers,
  LayoutDashboard,
  Lock,
  Menu,
  Percent,
  Printer,
  ShoppingCart,
  Users,
  Wallet,
  X,
  AlertCircle,
} from "lucide-react";
import type { ActiveTab } from "../types";
import { useApp } from "../context/AppContext";
import { ROLE_LABELS, SAAS_PLANS } from "../lib/saasEngine";

interface NavItem {
  id: ActiveTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  group: "Principal" | "Engenharia" | "Controle" | "Sistema" | "SaaS & Conta";
}

const NAV_ITEMS: NavItem[] = [
  { id: "dashboard", label: "Dashboard", icon: LayoutDashboard, group: "Principal" },
  { id: "orcamentos", label: "Obras / Orçamentos", icon: FolderKanban, group: "Principal" },
  { id: "planilha", label: "Planilha EAP / WBS", icon: FileSpreadsheet, group: "Engenharia" },
  { id: "bim", label: "BIM / IFC (QTO)", icon: Boxes, group: "Engenharia" },
  { id: "composicoes", label: "Composições (CPU)", icon: Layers, group: "Engenharia" },
  { id: "bdi", label: "BDI (TCU 2622/2013)", icon: Calculator, group: "Engenharia" },
  { id: "encargos", label: "Encargos Sociais", icon: Percent, group: "Engenharia" },
  { id: "curva-abc", label: "Curva ABC", icon: BarChart3, group: "Controle" },
  { id: "cronograma", label: "Cronograma Físico-Fin.", icon: CalendarRange, group: "Controle" },
  { id: "gantt", label: "Gantt & Caminho Crítico", icon: CalendarClock, group: "Controle" },
  { id: "medicoes", label: "Medições, Aditivos & INCC", icon: ClipboardCheck, group: "Controle" },
  { id: "rdo", label: "Diário de Obra (RDO)", icon: ClipboardList, group: "Controle" },
  { id: "compras", label: "Compras & Cotações", icon: ShoppingCart, group: "Controle" },
  { id: "financeiro", label: "Financeiro da Obra", icon: Wallet, group: "Controle" },
  { id: "bases", label: "Bases de Dados", icon: Database, group: "Sistema" },
  { id: "relatorios", label: "Relatórios & Edital", icon: Printer, group: "Sistema" },
  { id: "empresa", label: "Empresa", icon: Building2, group: "Sistema" },
  { id: "conta-equipe", label: "Conta, Nuvem & Equipe", icon: Users, group: "SaaS & Conta" },
  { id: "planos", label: "Planos & Assinatura", icon: CreditCard, group: "SaaS & Conta" },
  { id: "auditoria", label: "Trilha de Auditoria", icon: History, group: "SaaS & Conta" },
];

export const Layout: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const {
    activeTab,
    setActiveTab,
    budgets,
    activeBudget,
    setActiveBudgetId,
    hasOnlyDemoBases,
    company,
    saas,
    currentRole,
    isCloudMode,
  } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);

  const groups: Array<NavItem["group"]> = [
    "Principal",
    "Engenharia",
    "Controle",
    "Sistema",
    "SaaS & Conta",
  ];

  const activePlan = SAAS_PLANS[saas.cloudSession?.planKey ?? saas.planKey] ?? SAAS_PLANS.FREE;

  const sidebarContent = (
    <div className="flex h-full flex-col bg-slate-900 text-slate-100">
      <div className="flex items-center gap-3 border-b border-slate-800 px-5 py-4">
        <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-brand-600 text-white shadow-sm">
          <HardHat className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <div className="truncate text-base font-bold tracking-tight text-white">
            OrçaObras <span className="text-brand-400">Pro</span>
          </div>
          <div className="truncate text-[11px] text-slate-400">
            SaaS Engenharia • Multi-Bases
          </div>
        </div>
      </div>

      <nav className="flex-1 overflow-y-auto px-3 py-4 space-y-5">
        {groups.map((group) => (
          <div key={group}>
            <div className="px-3 pb-1.5 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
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
                    <span className="truncate">{item.label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        ))}
      </nav>

      <div className="border-t border-slate-800 p-4 text-xs text-slate-400 space-y-1.5">
        <div className="flex items-center justify-between gap-2">
          <span className="truncate font-medium text-slate-200">{company.razaoSocial}</span>
          <span className="shrink-0 rounded bg-brand-700/60 px-1.5 py-0.5 text-[10px] font-semibold text-brand-200">
            {activePlan.name}
          </span>
        </div>
        <div className="truncate text-[11px]">{company.cnpj}</div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50 text-slate-900">
      <aside className="no-print hidden w-64 shrink-0 lg:block">
        <div className="sticky top-0 h-screen">{sidebarContent}</div>
      </aside>

      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div className="fixed inset-0 bg-slate-900/60" onClick={() => setMobileOpen(false)} />
          <div className="relative z-10 w-64 max-w-[80vw]">
            <button
              onClick={() => setMobileOpen(false)}
              className="absolute right-3 top-3 rounded-md p-1 text-slate-400 hover:text-white"
              aria-label="Fechar menu"
            >
              <X className="h-5 w-5" />
            </button>
            {sidebarContent}
          </div>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 lg:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Abrir menu"
            >
              <Menu className="h-5 w-5" />
            </button>

            <div className="flex items-center gap-2 min-w-0">
              <span className="hidden text-xs font-medium text-slate-500 sm:inline">Obra ativa:</span>
              <select
                value={activeBudget.id}
                onChange={(e) => setActiveBudgetId(e.target.value)}
                className="max-w-[240px] sm:max-w-[340px] truncate rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm font-semibold text-slate-800 focus:border-brand-500 focus:outline-none"
              >
                {budgets.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.uf} • {b.defaultRegime === "DESONERADA" ? "Desonerada" : "Não Deson."})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 text-xs">
            <button
              onClick={() => setActiveTab("conta-equipe")}
              className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 font-medium border transition-colors ${
                isCloudMode
                  ? "bg-emerald-50 text-emerald-700 border-emerald-200 hover:bg-emerald-100"
                  : "bg-slate-100 text-slate-700 border-slate-200 hover:bg-slate-200"
              }`}
              title="Abrir Conta, Nuvem & Equipe"
            >
              {isCloudMode ? <Cloud className="h-3.5 w-3.5" /> : <CloudOff className="h-3.5 w-3.5" />}
              <span>{isCloudMode ? "Nuvem Conectada" : "Modo Local"}</span>
              <span className="hidden sm:inline text-slate-400">•</span>
              <span className="hidden sm:inline font-semibold">{currentRole}</span>
            </button>
            <span className="hidden rounded-full bg-slate-100 px-2.5 py-1 font-medium text-slate-700 xl:inline">
              Base: <strong>{activeBudget.defaultSourceKey.toUpperCase()}</strong> • {activeBudget.defaultRegion}
            </span>
            <span className="rounded-full bg-brand-50 px-2.5 py-1 font-semibold text-brand-700 border border-brand-200">
              BDI {activeBudget.bdiPadrao}%
            </span>
          </div>
        </header>

        {currentRole === "VISUALIZADOR" && (
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-indigo-200 bg-indigo-50 px-4 py-2 text-xs text-indigo-900 lg:px-6">
            <div className="flex items-center gap-2">
              <Lock className="h-4 w-4 shrink-0 text-indigo-600" />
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
          <div className="no-print flex flex-wrap items-center justify-between gap-2 border-b border-amber-200 bg-amber-50 px-4 py-2 text-xs text-amber-900 lg:px-6">
            <div className="flex items-center gap-2">
              <AlertCircle className="h-4 w-4 shrink-0 text-amber-600" />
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
    </div>
  );
};
