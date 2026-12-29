import React, { useMemo, useState } from "react";
import { Download } from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useApp } from "../context/AppContext";
import type { AbcClass } from "../lib/curvaAbc";
import { evaluateBudgetEngine } from "../lib/budgetEngine";
import { formatBRL, formatNumber } from "../lib/decimal";
import { exportAbcOnlyToExcel } from "../lib/exportExcel";
import { useHydratedBases } from "../lib/cloudBaseHydrator";

export const CurvaAbcView: React.FC = () => {
  const { activeBudget, allBases, apiConfig, saas } = useApp();
  const { hydratedBases, isHydrating, usingCloudOfficial } = useHydratedBases(
    activeBudget,
    allBases,
    apiConfig.baseUrl,
    saas.cloudSession?.accessToken
  );
  const [mode, setMode] = useState<"INSUMOS" | "SERVICOS">("INSUMOS");
  const [classFilter, setClassFilter] = useState<"ALL" | AbcClass>("ALL");
  const [catFilter, setCatFilter] = useState<string>("ALL");

  const engine = useMemo(
    () =>
      evaluateBudgetEngine(activeBudget, hydratedBases, {
        includeAbc: true,
        includeIntegrity: false,
        includeCompositions: false,
      }),
    [activeBudget, hydratedBases]
  );
  const directCostDiff = engine.summary.totalWithoutBdi.minus(engine.abcInputs.totalCost);
  const abcInputs = engine.abcInputs;
  const abcServices = engine.abcServices;

  const current = mode === "INSUMOS" ? abcInputs : abcServices;

  const categories = useMemo(() => {
    const set = new Set(current.rows.map((r) => r.category));
    return Array.from(set).sort();
  }, [current]);

  const filteredRows = useMemo(() => {
    return current.rows.filter((r) => {
      if (classFilter !== "ALL" && r.abcClass !== classFilter) return false;
      if (catFilter !== "ALL" && r.category !== catFilter) return false;
      return true;
    });
  }, [current, classFilter, catFilter]);

  const chartData = useMemo(() => {
    return current.rows.slice(0, 15).map((r) => ({
      name: r.code,
      desc: r.description,
      custo: r.totalCost.toNumber(),
      acumulado: r.cumulativePercent.toNumber(),
    }));
  }, [current]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Curva ABC (Pareto de Insumos e Serviços)
          </h1>
          <p className="text-sm text-slate-500">
            Explosão analítica real dos insumos das composições + classificação A (≤80%), B (80–95%) e C (&gt;95%).
          </p>
        </div>
        <button
          onClick={() =>
            exportAbcOnlyToExcel(
              `Curva_ABC_${mode}_${activeBudget.name.slice(0, 20)}`,
              filteredRows
            )
          }
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800"
        >
          <Download className="h-4 w-4" />
          Exportar Curva ABC (.xlsx)
        </button>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-slate-50 px-4 py-2.5 text-xs text-slate-700">
        <span>
          <strong>Base analítica:</strong>{" "}
          {isHydrating
            ? "Carregando composições oficiais da SINAPI na nuvem..."
            : usingCloudOfficial
              ? "SINAPI oficial da nuvem (decomposição analítica completa)"
              : "Recorte local (conecte-se na nuvem para decompor todas as composições SINAPI)"}
        </span>
        {mode === "INSUMOS" && directCostDiff.abs().gt("0.01") && (
          <span className="text-amber-800">
            Diferença analítica vs custo direto ({formatBRL(engine.summary.totalWithoutBdi)}):{" "}
            <strong>{formatBRL(directCostDiff)}</strong> (arredondamento de coeficientes/itens auxiliares).
          </span>
        )}
      </div>

      {/* Mode & Filters */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4">
        <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1">
          <button
            onClick={() => {
              setMode("INSUMOS");
              setCatFilter("ALL");
            }}
            className={`rounded-md px-4 py-1.5 text-xs font-semibold ${
              mode === "INSUMOS" ? "bg-brand-600 text-white" : "text-slate-600"
            }`}
          >
            Curva ABC de Insumos ({abcInputs.rows.length})
          </button>
          <button
            onClick={() => {
              setMode("SERVICOS");
              setCatFilter("ALL");
            }}
            className={`rounded-md px-4 py-1.5 text-xs font-semibold ${
              mode === "SERVICOS" ? "bg-brand-600 text-white" : "text-slate-600"
            }`}
          >
            Curva ABC de Serviços ({abcServices.rows.length})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {(["ALL", "A", "B", "C"] as const).map((cls) => (
            <button
              key={cls}
              onClick={() => setClassFilter(cls)}
              className={`rounded-full px-3 py-1 text-xs font-semibold border ${
                classFilter === cls
                  ? "border-brand-600 bg-brand-600 text-white"
                  : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
              }`}
            >
              {cls === "ALL"
                ? `Todas (${current.rows.length})`
                : `Classe ${cls} (${current.counts[cls]})`}
            </button>
          ))}

          {mode === "INSUMOS" && (
            <select
              aria-label="Filtrar curva ABC por categoria"
              value={catFilter}
              onChange={(e) => setCatFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
            >
              <option value="ALL">Todas Categorias</option>
              {categories.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          )}
        </div>
      </div>

      {/* Pareto Chart */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-bold text-slate-800 mb-4">
          Gráfico de Pareto — Top 15 {mode === "INSUMOS" ? "Insumos" : "Serviços"} (Total:{" "}
          {formatBRL(current.totalCost)})
        </h2>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 10, right: 20, bottom: 10, left: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="name" tick={{ fontSize: 11 }} />
              <YAxis
                yAxisId="left"
                tick={{ fontSize: 11 }}
                tickFormatter={(v) => `R$ ${(v / 1000).toFixed(0)}k`}
              />
              <YAxis
                yAxisId="right"
                orientation="right"
                domain={[0, 100]}
                tick={{ fontSize: 11 }}
                tickFormatter={(v) => `${v}%`}
              />
              <Tooltip
                formatter={(value: number, name: string) =>
                  name === "acumulado" ? [`${value.toFixed(2)}%`, "% Acumulado"] : [formatBRL(value), "Custo Total"]
                }
              />
              <Bar yAxisId="left" dataKey="custo" fill="#2563eb" radius={[4, 4, 0, 0]} />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="acumulado"
                stroke="#dc2626"
                strokeWidth={2.5}
                dot={{ r: 3 }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 uppercase text-slate-600">
              <th className="px-3 py-3 w-10">#</th>
              <th className="px-3 py-3 w-28">Código / Fonte</th>
              <th className="px-3 py-3">Descrição</th>
              <th className="px-2 py-3">Categoria</th>
              <th className="px-2 py-3 text-center">Und</th>
              <th className="px-2 py-3 text-right">Qtd</th>
              <th className="px-2 py-3 text-right">Unitário</th>
              <th className="px-3 py-3 text-right">Total (R$)</th>
              <th className="px-2 py-3 text-right">%</th>
              <th className="px-2 py-3 text-right">% Acum.</th>
              <th className="px-3 py-3 text-center">Classe</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {filteredRows.map((r) => (
              <tr key={r.key} className="hover:bg-slate-50">
                <td className="px-3 py-2 text-slate-500">{r.rank}</td>
                <td className="px-3 py-2">
                  <div className="font-mono font-semibold text-slate-800">{r.code}</div>
                  <div className="text-[10px] text-slate-600 dark:text-slate-300">{r.source_key.toUpperCase()}</div>
                </td>
                <td className="px-3 py-2 text-slate-800 max-w-md">{r.description}</td>
                <td className="px-2 py-2 text-slate-600">{r.category}</td>
                <td className="px-2 py-2 text-center text-slate-600">{r.unit}</td>
                <td className="px-2 py-2 text-right tabular-nums">{formatNumber(r.quantity, 2)}</td>
                <td className="px-2 py-2 text-right tabular-nums">{formatBRL(r.unitPrice)}</td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums text-slate-900">
                  {formatBRL(r.totalCost)}
                </td>
                <td className="px-2 py-2 text-right tabular-nums">{formatNumber(r.percent, 2)}%</td>
                <td className="px-2 py-2 text-right tabular-nums font-medium">
                  {formatNumber(r.cumulativePercent, 2)}%
                </td>
                <td className="px-3 py-2 text-center">
                  <span
                    className={`inline-block rounded-full px-2.5 py-0.5 text-[11px] font-bold ${
                      r.abcClass === "A"
                        ? "bg-rose-100 text-rose-800"
                        : r.abcClass === "B"
                        ? "bg-amber-100 text-amber-800"
                        : "bg-emerald-100 text-emerald-800"
                    }`}
                  >
                    {r.abcClass}
                  </span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
};
