import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Building2,
  Calculator,
  CheckCircle2,
  RefreshCw,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  Pie,
  PieChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useApp } from "../context/AppContext";
import {
  CUB_TYPOLOGIES,
  DEFAULT_EXTRA_CUB_ITEMS,
  DEFAULT_MACRO_STAGES,
  UF_CUB_FACTORS,
  calculateCubParametric,
  generateAnalyticalBudgetFromCub,
  getSuggestedCubM2,
  normalizeStagePercents,
  type CubMacroStageConfig,
  type ExtraCubItem,
} from "../lib/cubParametric";
import { formatBRL, formatNumber } from "../lib/decimal";

export const CubParametricView: React.FC = () => {
  const { createBudget, setActiveBudgetId, setActiveTab, logAudit } = useApp();

  const [obraName, setObraName] = useState("Residência Unifamiliar — Estudo Paramétrico");
  const [client, setClient] = useState("Cliente / Incorporadora");
  const [areaM2, setAreaM2] = useState("220.00");
  const [uf, setUf] = useState("CE");
  const [typologyCode, setTypologyCode] = useState("R1-N");
  const [referenceMonth, setReferenceMonth] = useState("2026-12");
  const [cubOverride, setCubOverride] = useState<string>("");
  const [bdiPercent, setBdiPercent] = useState("22.12");
  const [stages, setStages] = useState<CubMacroStageConfig[]>(() =>
    DEFAULT_MACRO_STAGES.map((s) => ({ ...s }))
  );
  const [extraItems, setExtraItems] = useState<ExtraCubItem[]>(() =>
    DEFAULT_EXTRA_CUB_ITEMS.map((e) => ({ ...e }))
  );
  const [chartType, setChartType] = useState<"bar" | "pie">("bar");

  const input = useMemo(
    () => ({
      obraName,
      client,
      areaM2,
      uf,
      typologyCode,
      referenceMonth,
      cubValueOverride: cubOverride.trim() ? cubOverride : null,
      bdiPercent,
      stages,
      extraItems,
    }),
    [obraName, client, areaM2, uf, typologyCode, referenceMonth, cubOverride, bdiPercent, stages, extraItems]
  );

  const calc = useMemo(() => calculateCubParametric(input), [input]);
  const suggestedCub = useMemo(() => getSuggestedCubM2(typologyCode, uf), [typologyCode, uf]);

  const chartData = useMemo(
    () =>
      calc.stageBreakdown.map((st) => ({
        name: st.name.length > 22 ? st.name.slice(0, 21) + "…" : st.name,
        fullName: st.name,
        valor: st.withBdi.toNumber(),
        percent: st.percent.toNumber(),
        color: st.color,
      })),
    [calc.stageBreakdown]
  );

  const handleStagePercentChange = (id: string, value: string) => {
    setStages((prev) => prev.map((s) => (s.id === id ? { ...s, percent: value } : s)));
  };

  const handleToggleExtra = (id: string) => {
    setExtraItems((prev) => prev.map((e) => (e.id === id ? { ...e, enabled: !e.enabled } : e)));
  };

  const handleExtraValueChange = (id: string, value: string) => {
    setExtraItems((prev) => prev.map((e) => (e.id === id ? { ...e, value } : e)));
  };

  const handleGenerateAnalytical = () => {
    const newBudget = generateAnalyticalBudgetFromCub(input, calc);
    createBudget(newBudget);
    setActiveBudgetId(newBudget.id);
    logAudit(
      "CUB_GENERATE_BUDGET",
      "budget",
      `Orçamento analítico gerado via CUB ${typologyCode} (${uf}) — ${formatBRL(calc.totalEstimated)}`,
      newBudget.id
    );
    setActiveTab("planilha");
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Orçamento Paramétrico por CUB-SINDUSCON
            </h1>
            <span className="rounded-full bg-brand-100 px-2.5 py-0.5 text-[11px] font-semibold text-brand-800 dark:bg-brand-900/40 dark:text-brand-300">
              NBR 12.721
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Estime custos rapidamente por área construída, UF e tipologia CUB-SINDUSCON, e converta em Orçamento Analítico (EAP) com 1 clique.
          </p>
        </div>

        <button
          onClick={handleGenerateAnalytical}
          disabled={!calc.isStageSumValid || calc.areaM2.lte(0)}
          className="inline-flex items-center gap-2 rounded-xl bg-brand-600 px-4 py-2.5 text-sm font-semibold text-white shadow-sm transition hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
        >
          <Sparkles className="h-4 w-4" />
          Gerar Orçamento Analítico (EAP)
          <ArrowRight className="h-4 w-4" />
        </button>
      </div>

      {/* Reference Disclaimer */}
      <div className="flex items-start gap-2.5 rounded-xl border border-amber-200 bg-amber-50/80 px-4 py-3 text-xs text-amber-900 dark:border-amber-800/60 dark:bg-amber-950/30 dark:text-amber-200">
        <Building2 className="mt-0.5 h-4 w-4 shrink-0 text-amber-600 dark:text-amber-400" />
        <div>
          <strong>Referência de mercado editável:</strong> Os índices CUB-SINDUSCON pré-carregados servem como referência estimativa por UF e tipologia. Para orçamento oficial, informe no campo <em>Valor CUB (R$/m²)</em> o índice publicado pelo {calc.ufInfo.sinduscon} no mês desejado.
        </div>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Custo Direto (CUB)
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {formatBRL(calc.directCost)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {formatNumber(calc.areaM2)} m² × {formatBRL(calc.effectiveCubM2)}/m²
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Itens Fora do CUB
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {formatBRL(calc.extraCubTotal)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {extraItems.filter((e) => e.enabled).length} item(ns) NBR 12.721
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            BDI ({formatNumber(calc.bdiPercent)}%)
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {formatBRL(calc.bdiValue)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Sobre subtotal direto + extras
          </p>
        </div>

        <div className="rounded-xl border border-brand-200 bg-brand-50/60 p-4 shadow-sm dark:border-brand-800/60 dark:bg-brand-950/30">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-brand-700 dark:text-brand-300">
            Total Estimado
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-brand-900 dark:text-brand-100">
            {formatBRL(calc.totalEstimated)}
          </p>
          <p className="mt-0.5 text-[11px] text-brand-700/80 dark:text-brand-300/80">
            {calc.typology.code} • {calc.ufInfo.sinduscon}
          </p>
        </div>

        <div className="col-span-2 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-1">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Custo/m² Final
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {formatBRL(calc.finalCostPerM2)}/m²
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Com extras + BDI incluídos
          </p>
        </div>
      </div>

      {/* Parameters + Extra CUB */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="space-y-4 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          <div className="flex items-center gap-2 border-b border-slate-200 pb-3 dark:border-slate-800">
            <Calculator className="h-4 w-4 text-brand-600 dark:text-brand-400" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Parâmetros da Estimativa Paramétrica
            </h2>
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Nome da Obra / Estudo
              </label>
              <input
                type="text"
                value={obraName}
                onChange={(e) => setObraName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Cliente
              </label>
              <input
                type="text"
                value={client}
                onChange={(e) => setClient(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Área Construída (m²)
              </label>
              <input
                type="number"
                step="0.01"
                min="1"
                value={areaM2}
                onChange={(e) => setAreaM2(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                UF / SINDUSCON
              </label>
              <select
                value={uf}
                onChange={(e) => setUf(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {UF_CUB_FACTORS.map((u) => (
                  <option key={u.uf} value={u.uf}>
                    {u.uf} — {u.name} ({u.sinduscon})
                  </option>
                ))}
              </select>
            </div>

            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Padrão / Tipologia CUB-SINDUSCON
              </label>
              <select
                value={typologyCode}
                onChange={(e) => setTypologyCode(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                {CUB_TYPOLOGIES.map((t) => (
                  <option key={t.code} value={t.code}>
                    [{t.category}] {t.label}
                  </option>
                ))}
              </select>
              <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">
                {calc.typology.description}
              </p>
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                Mês de Referência
              </label>
              <input
                type="month"
                value={referenceMonth}
                onChange={(e) => setReferenceMonth(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 flex items-center justify-between text-xs font-medium text-slate-600 dark:text-slate-300">
                <span>Valor CUB Editável (R$/m²)</span>
                {cubOverride.trim() && (
                  <button
                    type="button"
                    onClick={() => setCubOverride("")}
                    className="inline-flex items-center gap-1 text-[11px] text-brand-600 hover:underline dark:text-brand-400"
                  >
                    <RotateCcw className="h-3 w-3" />
                    Restaurar ({formatBRL(suggestedCub)})
                  </button>
                )}
              </label>
              <input
                type="number"
                step="0.01"
                placeholder={suggestedCub.toFixed(2)}
                value={cubOverride}
                onChange={(e) => setCubOverride(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>

            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600 dark:text-slate-300">
                BDI Opcional (%)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                value={bdiPercent}
                onChange={(e) => setBdiPercent(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm tabular-nums text-slate-900 focus:border-brand-500 focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>
        </div>

        {/* NBR 12.721 Extra-CUB items */}
        <div className="space-y-3 rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
          <div className="border-b border-slate-200 pb-3 dark:border-slate-800">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Itens Fora do CUB (NBR 12.721)
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              Serviços não inclusos no cálculo padrão do CUB-SINDUSCON.
            </p>
          </div>

          <div className="space-y-2.5">
            {extraItems.map((ext) => (
              <div
                key={ext.id}
                className={`rounded-lg border p-3 transition ${
                  ext.enabled
                    ? "border-brand-300 bg-brand-50/40 dark:border-brand-700/60 dark:bg-brand-950/20"
                    : "border-slate-200 bg-slate-50/50 dark:border-slate-800 dark:bg-slate-800/40"
                }`}
              >
                <div className="flex items-start justify-between gap-2">
                  <label className="flex cursor-pointer items-start gap-2.5">
                    <input
                      type="checkbox"
                      checked={ext.enabled}
                      onChange={() => handleToggleExtra(ext.id)}
                      className="mt-0.5 h-4 w-4 rounded border-slate-300 text-brand-600 focus:ring-brand-500"
                    />
                    <div>
                      <span className="block text-xs font-semibold text-slate-800 dark:text-slate-100">
                        {ext.name}
                      </span>
                      <span className="block text-[11px] text-slate-500 dark:text-slate-400">
                        {ext.description}
                      </span>
                    </div>
                  </label>

                  <input
                    type="number"
                    step="100"
                    min="0"
                    disabled={!ext.enabled}
                    value={ext.value}
                    onChange={(e) => handleExtraValueChange(ext.id, e.target.value)}
                    className="w-28 rounded-md border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs tabular-nums text-slate-900 disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                  />
                </div>
              </div>
            ))}
          </div>
        </div>
      </div>

      {/* Macro-Stage Breakdown Table + Chart */}
      <div className="grid gap-5 lg:grid-cols-12">
        <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-7">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
                Rateio por Macro-Etapas da Obra
              </h2>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Percentuais editáveis sobre o custo direto CUB.
              </p>
            </div>
            <div className="flex items-center gap-2">
              <span
                className={`inline-flex items-center gap-1 rounded-full px-2.5 py-1 font-mono text-xs font-semibold tabular-nums ${
                  calc.isStageSumValid
                    ? "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300"
                    : "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300"
                }`}
              >
                {calc.isStageSumValid ? (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                ) : (
                  <AlertTriangle className="h-3.5 w-3.5" />
                )}
                Soma: {formatNumber(calc.stagePercentSum)}%
              </span>
              {!calc.isStageSumValid && (
                <button
                  type="button"
                  onClick={() => setStages((prev) => normalizeStagePercents(prev))}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-100 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                >
                  <RefreshCw className="h-3 w-3" />
                  Normalizar 100%
                </button>
              )}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full min-w-[540px] border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-400">
                  <th className="px-3 py-2">Macro-Etapa</th>
                  <th className="px-3 py-2 text-right">Peso (%)</th>
                  <th className="px-3 py-2 text-right">Custo Direto</th>
                  <th className="px-3 py-2 text-right">Com BDI</th>
                  <th className="px-3 py-2 text-right">R$/m²</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {calc.stageBreakdown.map((st, idx) => (
                  <tr key={st.id} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                    <td className="px-3 py-2 font-medium text-slate-800 dark:text-slate-200">
                      <span className="mr-2 inline-block h-2.5 w-2.5 rounded-full" style={{ backgroundColor: st.color }} />
                      {idx + 1}. {st.name}
                    </td>
                    <td className="px-3 py-1.5 text-right">
                      <input
                        type="number"
                        step="0.5"
                        min="0"
                        max="100"
                        value={stages[idx]?.percent ?? "0"}
                        onChange={(e) => handleStagePercentChange(st.id, e.target.value)}
                        className="w-20 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs tabular-nums text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                      />
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-700 dark:text-slate-300">
                      {formatBRL(st.directCost)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-slate-100">
                      {formatBRL(st.withBdi)}
                    </td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500 dark:text-slate-400">
                      {formatBRL(st.costPerM2)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>

        {/* Distribution Chart */}
        <div className="flex flex-col rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900 lg:col-span-5">
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Distribuição de Custos (com BDI)
            </h2>
            <div className="flex rounded-lg border border-slate-200 p-0.5 text-xs dark:border-slate-700">
              <button
                type="button"
                onClick={() => setChartType("bar")}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  chartType === "bar"
                    ? "bg-brand-600 text-white"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                Barras
              </button>
              <button
                type="button"
                onClick={() => setChartType("pie")}
                className={`rounded-md px-2.5 py-1 font-medium ${
                  chartType === "pie"
                    ? "bg-brand-600 text-white"
                    : "text-slate-600 dark:text-slate-300"
                }`}
              >
                Pizza
              </button>
            </div>
          </div>

          <div className="h-[340px] w-full flex-1">
            <ResponsiveContainer width="100%" height="100%">
              {chartType === "bar" ? (
                <BarChart data={chartData} layout="vertical" margin={{ top: 4, right: 16, left: 8, bottom: 4 }}>
                  <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.2} />
                  <XAxis
                    type="number"
                    tick={{ fontSize: 10, fill: "#64748b" }}
                    tickFormatter={(v) => `R$ ${(Number(v) / 1000).toFixed(0)}k`}
                  />
                  <YAxis type="category" dataKey="name" width={125} tick={{ fontSize: 10, fill: "#64748b" }} />
                  <Tooltip
                    formatter={(val) => [formatBRL(Number(val)), "Estimado (c/ BDI)"]}
                    contentStyle={{ borderRadius: 10, fontSize: 12 }}
                  />
                  <Bar dataKey="valor" radius={[0, 4, 4, 0]}>
                    {chartData.map((entry, index) => (
                      <Cell key={index} fill={entry.color} />
                    ))}
                  </Bar>
                </BarChart>
              ) : (
                <PieChart>
                  <Pie
                    data={chartData}
                    dataKey="valor"
                    nameKey="fullName"
                    cx="50%"
                    cy="50%"
                    innerRadius={55}
                    outerRadius={110}
                    paddingAngle={2}
                  >
                    {chartData.map((entry, index) => (
                      <Cell key={index} fill={entry.color} />
                    ))}
                  </Pie>
                  <Tooltip formatter={(val) => [formatBRL(Number(val)), "Com BDI"]} />
                </PieChart>
              )}
            </ResponsiveContainer>
          </div>
        </div>
      </div>
    </div>
  );
};
