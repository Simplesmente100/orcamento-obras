import React from "react";
import {
  ArrowRight,
  Building,
  Calculator,
  Database,
  FileSpreadsheet,
  FolderPlus,
  TrendingUp,
  AlertTriangle,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { calculateBudget } from "../lib/budgetCalc";
import { d, Decimal, formatBRL, formatNumber } from "../lib/decimal";

export const DashboardView: React.FC = () => {
  const { budgets, activeBudget, setActiveBudgetId, setActiveTab, bases, importedBases } = useApp();

  const summaries = budgets.map((b) => ({
    budget: b,
    summary: calculateBudget(b),
  }));

  const totalPortfolio = summaries.reduce(
    (acc, s) => acc.plus(s.summary.totalWithBdi),
    new Decimal(0)
  );
  const totalArea = summaries.reduce((acc, s) => acc.plus(d(s.budget.areaM2)), new Decimal(0));
  const avgCostPerM2 = totalArea.gt(0)
    ? totalPortfolio.div(totalArea).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  const activeSummary = calculateBudget(activeBudget);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Painel de Engenharia de Custos
          </h1>
          <p className="text-sm text-slate-500">
            Visão geral das obras orçadas, indicadores financeiros e bases oficiais integradas.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setActiveTab("orcamentos")}
            className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700"
          >
            <FolderPlus className="h-4 w-4" />
            Nova Obra
          </button>
          <button
            onClick={() => setActiveTab("planilha")}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-slate-50"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Abrir Planilha Ativa
          </button>
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Obras / Orçamentos
            </span>
            <Building className="h-5 w-5 text-brand-600" />
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900">{budgets.length}</div>
          <div className="mt-1 text-xs text-slate-500">
            Área total: {formatNumber(totalArea, 2)} m²
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Valor Total Orçado (c/ BDI)
            </span>
            <TrendingUp className="h-5 w-5 text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {formatBRL(totalPortfolio)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Ativo: {formatBRL(activeSummary.totalWithBdi)}
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Média Global R$/m²
            </span>
            <Calculator className="h-5 w-5 text-indigo-600" />
          </div>
          <div className="mt-2 text-2xl font-bold tabular-nums text-slate-900">
            {formatBRL(avgCostPerM2)}/m²
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Obra ativa: {formatBRL(activeSummary.costPerM2WithBdi)}/m²
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Bases Carregadas
            </span>
            <Database className="h-5 w-5 text-amber-600" />
          </div>
          <div className="mt-2 text-3xl font-bold text-slate-900">{bases.length}</div>
          <div className="mt-1 text-xs text-slate-500">
            {importedBases.length > 0
              ? `${importedBases.length} SQLite oficial(is) importada(s)`
              : "Bases demonstrativas + Base Própria"}
          </div>
        </div>
      </div>

      {/* Active Budget Breakdown + Quick Actions */}
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
        <div className="lg:col-span-2 rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Resumo por Etapa — {activeBudget.name}
              </h2>
              <p className="text-xs text-slate-500">
                {activeBudget.client} • {activeBudget.city}/{activeBudget.uf} •{" "}
                {formatNumber(activeBudget.areaM2, 2)} m²
              </p>
            </div>
            <button
              onClick={() => setActiveTab("planilha")}
              className="inline-flex items-center gap-1 text-xs font-semibold text-brand-600 hover:text-brand-700"
            >
              Editar Planilha <ArrowRight className="h-3.5 w-3.5" />
            </button>
          </div>

          {activeSummary.missingPriceCount > 0 && (
            <div className="mt-3 flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-800">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-600" />
              <span>
                Há <strong>{activeSummary.missingPriceCount}</strong> item(ns) sem preço na base neste orçamento.
                Revise na Planilha EAP para informar preço manual ou trocar a competência.
              </span>
            </div>
          )}

          <div className="mt-4 space-y-3">
            {activeSummary.stagesTree.map((st) => (
              <div key={st.stage.id} className="space-y-1">
                <div className="flex items-center justify-between text-sm">
                  <span className="font-medium text-slate-800">
                    <span className="mr-2 font-mono text-xs text-slate-400">{st.codePath}</span>
                    {st.stage.name}
                  </span>
                  <div className="flex items-center gap-3 tabular-nums">
                    <span className="text-xs text-slate-500">{formatNumber(st.weightPercent, 1)}%</span>
                    <span className="font-semibold text-slate-900">{formatBRL(st.subtotalWithBdi)}</span>
                  </div>
                </div>
                <div className="h-2 w-full overflow-hidden rounded-full bg-slate-100">
                  <div
                    className="h-full rounded-full bg-brand-600"
                    style={{ width: `${Math.min(100, st.weightPercent.toNumber())}%` }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="mt-5 grid grid-cols-3 gap-3 rounded-lg bg-slate-50 p-3 text-center">
            <div>
              <div className="text-[11px] font-medium text-slate-500">Total s/ BDI</div>
              <div className="text-sm font-bold tabular-nums text-slate-800">
                {formatBRL(activeSummary.totalWithoutBdi)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">BDI ({activeBudget.bdiPadrao}%)</div>
              <div className="text-sm font-bold tabular-nums text-brand-700">
                {formatBRL(activeSummary.totalBdi)}
              </div>
            </div>
            <div>
              <div className="text-[11px] font-medium text-slate-500">Total c/ BDI</div>
              <div className="text-sm font-bold tabular-nums text-emerald-700">
                {formatBRL(activeSummary.totalWithBdi)}
              </div>
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-bold text-slate-900">Ações Rápidas</h2>
            <div className="mt-3 grid grid-cols-1 gap-2">
              {[
                { label: "Calculadora de BDI (TCU 2622/2013)", tab: "bdi" as const },
                { label: "Explodir Curva ABC de Insumos", tab: "curva-abc" as const },
                { label: "Cronograma Físico-Financeiro (Curva S)", tab: "cronograma" as const },
                { label: "Lançar Boletim de Medição", tab: "medicoes" as const },
                { label: "Importar SQLite do Extrator Multi-Bases", tab: "bases" as const },
                { label: "Exportar Planilha Excel (.xlsx) / PDF", tab: "relatorios" as const },
              ].map((a) => (
                <button
                  key={a.tab}
                  onClick={() => setActiveTab(a.tab)}
                  className="flex items-center justify-between rounded-lg border border-slate-200 px-3 py-2.5 text-left text-sm font-medium text-slate-700 hover:border-brand-300 hover:bg-brand-50 hover:text-brand-800 transition-colors"
                >
                  <span>{a.label}</span>
                  <ArrowRight className="h-4 w-4 text-slate-400" />
                </button>
              ))}
            </div>
          </div>

          <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
            <h2 className="text-base font-bold text-slate-900">Orçamentos Recentes</h2>
            <div className="mt-3 space-y-2">
              {summaries.slice(0, 4).map(({ budget, summary }) => (
                <button
                  key={budget.id}
                  onClick={() => {
                    setActiveBudgetId(budget.id);
                    setActiveTab("planilha");
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-slate-100 p-2.5 text-left hover:bg-slate-50"
                >
                  <div className="min-w-0 pr-2">
                    <div className="truncate text-sm font-semibold text-slate-800">{budget.name}</div>
                    <div className="text-xs text-slate-500">
                      {budget.city}/{budget.uf} • {budget.defaultSourceKey.toUpperCase()}
                    </div>
                  </div>
                  <div className="shrink-0 text-right">
                    <div className="text-sm font-bold tabular-nums text-slate-900">
                      {formatBRL(summary.totalWithBdi)}
                    </div>
                    <div className="text-[11px] text-slate-500">
                      {formatBRL(summary.costPerM2WithBdi)}/m²
                    </div>
                  </div>
                </button>
              ))}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
