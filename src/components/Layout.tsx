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
  Database,
  FileSpreadsheet,
  FolderKanban,
  HardHat,
  Layers,
  LayoutDashboard,
  Menu,
  Percent,
  Printer,
  ShoppingCart,
  Wallet,
  X,
  AlertCircle,
} from "lucide-react";
import type { ActiveTab } from "../types";
import { useApp } from "../context/AppContext";

interface NavItem {
  id: ActiveTab;
  label: string;
  icon: React.ComponentType<{ className?: string }>;
  group: "Principal" | "Engenharia" | "Controle" | "Sistema";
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
  } = useApp();
  const [mobileOpen, setMobileOpen] = useState(false);

  const groups: Array<NavItem["group"]> = ["Principal", "Engenharia", "Controle", "Sistema"];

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
            Engenharia de Custos • Multi-Bases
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

      <div className="border-t border-slate-800 p-4 text-xs text-slate-400">
        <div className="truncate font-medium text-slate-200">{company.razaoSocial}</div>
        <div className="truncate text-[11px]">{company.cnpj}</div>
      </div>
    </div>
  );

  return (
    <div className="flex min-h-screen bg-slate-50">
      <aside className="no-print hidden w-64 shrink-0 lg:block sticky top-0 h-screen">
        {sidebarContent}
      </aside>

      {mobileOpen && (
        <div className="no-print fixed inset-0 z-50 flex lg:hidden">
          <div
            className="fixed inset-0 bg-slate-900/60"
            onClick={() => setMobileOpen(false)}
          />
          <div className="relative z-10 w-64 max-w-[85vw]">{sidebarContent}</div>
          <button
            onClick={() => setMobileOpen(false)}
            className="fixed right-4 top-4 z-20 rounded-full bg-slate-800 p-2 text-white"
            aria-label="Fechar menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>
      )}

      <div className="flex min-w-0 flex-1 flex-col">
        <header className="no-print sticky top-0 z-30 flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 bg-white px-4 py-3 shadow-sm lg:px-6">
          <div className="flex items-center gap-3 min-w-0">
            <button
              onClick={() => setMobileOpen(true)}
              className="rounded-lg border border-slate-200 p-2 text-slate-600 hover:bg-slate-100 lg:hidden"
              aria-label="Abrir menu"
            >
              <Menu className="h-5 w-5" />
            </button>
            <div className="flex items-center gap-2 min-w-0">
              <span className="hidden text-xs font-medium text-slate-500 sm:inline">
                Orçamento ativo:
              </span>
              <select
                value={activeBudget.id}
                onChange={(e) => setActiveBudgetId(e.target.value)}
                className="max-w-[260px] sm:max-w-[360px] truncate rounded-lg border border-slate-300 bg-slate-50 px-3 py-1.5 text-sm font-semibold text-slate-800 focus:border-brand-500 focus:outline-none focus:ring-2 focus:ring-brand-500/20"
              >
                {budgets.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name} ({b.uf} • {b.defaultRegime === "DESONERADA" ? "Desonerada" : "Não Deson."})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex items-center gap-2 text-xs">
            <span className="hidden rounded-full bg-slate-100 px-2.5 py-1 font-medium text-slate-700 md:inline">
              Base: <strong>{activeBudget.defaultSourceKey.toUpperCase()}</strong> • {activeBudget.defaultRegion}
            </span>
            <span className="rounded-full bg-brand-50 px-2.5 py-1 font-semibold text-brand-700 border border-brand-200">
              BDI {activeBudget.bdiPadrao}%
            </span>
          </div>
        </header>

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
