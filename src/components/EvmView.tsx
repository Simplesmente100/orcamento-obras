import React, { useMemo, useState } from "react";
import {
  Activity,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
  TrendingDown,
  TrendingUp,
} from "lucide-react";
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { useApp } from "../context/AppContext";
import { resolveEffectiveSchedule } from "../lib/schedule";
import {
  calculateEvm,
  exportEvmToExcel,
  exportEvmToPdf,
  type EvmAcMode,
  type EvmEacFormula,
  type EvmHealth,
} from "../lib/evm";
import { formatBRL, formatNumber } from "../lib/decimal";

const HEALTH_BADGE: Record<EvmHealth, { label: string; cls: string }> = {
  SAUDAVEL: {
    label: "Saudável (≥ 0,98)",
    cls: "bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-300",
  },
  ATENCAO: {
    label: "Atenção (0,90–0,97)",
    cls: "bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300",
  },
  CRITICO: {
    label: "Crítico (< 0,90)",
    cls: "bg-rose-100 text-rose-800 dark:bg-rose-900/40 dark:text-rose-300",
  },
  SEM_DADOS: {
    label: "Sem dados",
    cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
  },
};

export const EvmView: React.FC = () => {
  const { activeBudget, company } = useApp();
  const effSchedule = useMemo(() => resolveEffectiveSchedule(activeBudget), [activeBudget]);
  const totalPeriods = Math.max(1, effSchedule.months);
  const defaultPeriod = Math.min(totalPeriods, Math.max(1, (activeBudget.measurements ?? []).length));

  const [periodIndex, setPeriodIndex] = useState<number>(defaultPeriod);
  const [acMode, setAcMode] = useState<EvmAcMode>("PAID_ONLY");
  const [eacFormula, setEacFormula] = useState<EvmEacFormula>("TYPICAL");
  const [exporting, setExporting] = useState<"excel" | "pdf" | null>(null);

  const safePeriod = Math.min(totalPeriods, Math.max(1, periodIndex));

  const evm = useMemo(
    () =>
      calculateEvm(activeBudget, {
        periodIndex: safePeriod,
        acMode,
        eacFormula,
      }),
    [activeBudget, safePeriod, acMode, eacFormula]
  );

  const chartData = useMemo(
    () =>
      evm.series.map((pt) => ({
        name: pt.label,
        PV: pt.pvCumulative.toNumber(),
        EV: pt.evCumulative ? pt.evCumulative.toNumber() : null,
        AC: pt.acCumulative ? pt.acCumulative.toNumber() : null,
        EAC: pt.eacProjected ? pt.eacProjected.toNumber() : null,
      })),
    [evm.series]
  );

  const handleExportExcel = async () => {
    setExporting("excel");
    try {
      await exportEvmToExcel(activeBudget, evm);
    } finally {
      setExporting(null);
    }
  };

  const handleExportPdf = async () => {
    setExporting("pdf");
    try {
      await exportEvmToPdf(activeBudget, evm, company);
    } finally {
      setExporting(null);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <div className="flex items-center gap-2">
            <h1 className="text-xl font-bold text-slate-900 dark:text-slate-100">
              Análise de Valor Agregado (EVM)
            </h1>
            <span className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${HEALTH_BADGE[evm.overallHealth].cls}`}>
              {HEALTH_BADGE[evm.overallHealth].label}
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Controle integrado de prazo (SPI/IDP) e custo (CPI/IDC) com projeção de término (EAC/ENT) baseado na EAP, Cronograma, Medições e Financeiro.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleExportExcel}
            disabled={exporting !== null}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            {exporting === "excel" ? "Gerando..." : "Exportar Excel"}
          </button>
          <button
            onClick={handleExportPdf}
            disabled={exporting !== null}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white hover:bg-brand-700"
          >
            <FileText className="h-4 w-4" />
            {exporting === "pdf" ? "Gerando..." : "Exportar PDF"}
          </button>
        </div>
      </div>

      {/* Controls Bar */}
      <div className="grid gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 sm:grid-cols-3">
        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
            Período de Referência (Data-Status)
          </label>
          <select
            value={safePeriod}
            onChange={(e) => setPeriodIndex(Number(e.target.value))}
            className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            {Array.from({ length: totalPeriods }, (_, i) => i + 1).map((m) => (
              <option key={m} value={m}>
                Mês {m} de {totalPeriods}
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
            Fonte do Custo Real (AC / CR)
          </label>
          <select
            value={acMode}
            onChange={(e) => setAcMode(e.target.value as EvmAcMode)}
            className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="PAID_ONLY">Somente Despesas Pagas</option>
            <option value="PAID_PLUS_COMMITTED">Pago + Comprometido (OCs)</option>
            <option value="MEASURED_FALLBACK">Fallback p/ Valor Medido se CR = 0</option>
          </select>
        </div>

        <div>
          <label className="mb-1 block text-xs font-semibold text-slate-600 dark:text-slate-300">
            Fórmula de Projeção (EAC / ENT)
          </label>
          <select
            value={eacFormula}
            onChange={(e) => setEacFormula(e.target.value as EvmEacFormula)}
            className="w-full rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm font-medium text-slate-900 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          >
            <option value="TYPICAL">Típica: BAC / CPI ({formatBRL(evm.eacTypical)})</option>
            <option value="ATYPICAL">Atípica: AC + (BAC − EV) ({formatBRL(evm.eacAtypical)})</option>
            <option value="COMBINED">Combinada: AC + (BAC − EV) / (CPI×SPI) ({formatBRL(evm.eacCombined)})</option>
          </select>
        </div>
      </div>

      {/* Executive Diagnosis */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          {evm.scheduleHealth === "SAUDAVEL" ? (
            <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
          ) : (
            <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-amber-500" />
          )}
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Diagnóstico de Prazo (SPI / IDP)
            </p>
            <p className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-100">
              {evm.scheduleDiagnosis}
            </p>
          </div>
        </div>

        <div className="flex items-start gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          {evm.costHealth === "SAUDAVEL" ? (
            <TrendingUp className="mt-0.5 h-5 w-5 shrink-0 text-emerald-500" />
          ) : (
            <TrendingDown className="mt-0.5 h-5 w-5 shrink-0 text-rose-500" />
          )}
          <div>
            <p className="text-xs font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Diagnóstico de Custo (CPI / IDC)
            </p>
            <p className="mt-1 text-sm font-medium text-slate-800 dark:text-slate-100">
              {evm.costDiagnosis}
            </p>
            <p className="mt-1 text-[11px] text-slate-500 dark:text-slate-400">{evm.acSourceNote}</p>
          </div>
        </div>
      </div>

      {/* KPI Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-5">
        {[
          { label: "BAC / ONT", sub: "Orçamento no Término", val: formatBRL(evm.bac) },
          { label: "PV / VP", sub: `Previsto (${formatNumber(evm.plannedProgressPct)}%)`, val: formatBRL(evm.pv) },
          { label: "EV / VA", sub: `Agregado (${formatNumber(evm.physicalProgressPct)}%)`, val: formatBRL(evm.ev) },
          { label: "AC / CR", sub: "Custo Real Acumulado", val: formatBRL(evm.ac) },
          {
            label: "CPI / IDC",
            sub: `CV = ${formatBRL(evm.cv)}`,
            val: evm.cpi ? formatNumber(evm.cpi, 2) : "—",
            accent: evm.costHealth,
          },
          {
            label: "SPI / IDP",
            sub: `SV = ${formatBRL(evm.sv)}`,
            val: evm.spi ? formatNumber(evm.spi, 2) : "—",
            accent: evm.scheduleHealth,
          },
          { label: "EAC / ENT", sub: "Estimativa no Término", val: formatBRL(evm.eacSelected) },
          { label: "ETC / EPT", sub: "Restante p/ Terminar", val: formatBRL(evm.etc) },
          {
            label: "VAC / VNT",
            sub: evm.vac.gte(0) ? "Economia Projetada" : "Estouro Projetado",
            val: formatBRL(evm.vac),
          },
          {
            label: "TCPI / IDPT",
            sub: "Eficiência p/ cumprir BAC",
            val: evm.tcpi ? formatNumber(evm.tcpi, 2) : "—",
          },
        ].map((k) => (
          <div
            key={k.label}
            className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm dark:border-slate-800 dark:bg-slate-900"
          >
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              {k.label}
            </p>
            <p
              className={`mt-1 font-mono text-base font-bold tabular-nums ${
                k.accent === "SAUDAVEL"
                  ? "text-emerald-600 dark:text-emerald-400"
                  : k.accent === "ATENCAO"
                  ? "text-amber-600 dark:text-amber-400"
                  : k.accent === "CRITICO"
                  ? "text-rose-600 dark:text-rose-400"
                  : "text-slate-900 dark:text-slate-100"
              }`}
            >
              {k.val}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">{k.sub}</p>
          </div>
        ))}
      </div>

      {/* S-Curve EVM Chart */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Activity className="h-4 w-4 text-brand-600 dark:text-brand-400" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Curva S — Valor Agregado (PV × EV × AC × Projeção EAC)
            </h2>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Linha tracejada = Projeção até o término (ENT)
          </span>
        </div>

        <div className="h-[310px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <LineChart data={chartData} margin={{ top: 8, right: 20, left: 10, bottom: 4 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.25} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#64748b" }} />
              <YAxis
                tick={{ fontSize: 11, fill: "#64748b" }}
                tickFormatter={(v) => `R$ ${(Number(v) / 1000).toFixed(0)}k`}
              />
              <Tooltip
                formatter={(val, name) => [formatBRL(Number(val)), String(name)]}
                contentStyle={{ borderRadius: 10, fontSize: 12 }}
              />
              <Legend wrapperStyle={{ fontSize: 12 }} />
              <Line type="monotone" dataKey="PV" name="PV / VP (Planejado)" stroke="#2563eb" strokeWidth={2.5} dot={{ r: 3 }} />
              <Line type="monotone" dataKey="EV" name="EV / VA (Agregado)" stroke="#10b981" strokeWidth={2.5} dot={{ r: 4 }} connectNulls={false} />
              <Line type="monotone" dataKey="AC" name="AC / CR (Custo Real)" stroke="#f97316" strokeWidth={2.5} dot={{ r: 4 }} connectNulls={false} />
              <Line
                type="monotone"
                dataKey="EAC"
                name="Projeção EAC (ENT)"
                stroke="#dc2626"
                strokeWidth={2}
                strokeDasharray="6 4"
                dot={{ r: 3 }}
                connectNulls
              />
            </LineChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Per-Stage EVM Table */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            Desempenho EVM por Etapa da EAP (Mês {evm.periodIndex})
          </h2>
          <span className="inline-flex items-center gap-1 text-xs text-slate-500 dark:text-slate-400">
            <Download className="h-3.5 w-3.5" />
            Semáforo: ≥ 0,98 Saudável • 0,90–0,97 Atenção • &lt; 0,90 Crítico
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[780px] border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-400">
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2">Etapa EAP</th>
                <th className="px-3 py-2 text-right">BAC</th>
                <th className="px-3 py-2 text-right">PV (VP)</th>
                <th className="px-3 py-2 text-right">EV (VA)</th>
                <th className="px-3 py-2 text-right">AC (CR)</th>
                <th className="px-3 py-2 text-right">CV (VC)</th>
                <th className="px-3 py-2 text-right">SV (VPR)</th>
                <th className="px-3 py-2 text-right">CPI</th>
                <th className="px-3 py-2 text-right">SPI</th>
                <th className="px-3 py-2 text-center">Saúde</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {evm.stageRows.map((r) => (
                <tr key={r.stageId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-3 py-2 font-mono text-slate-500 dark:text-slate-400">{r.stageCode}</td>
                  <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{r.stageName}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{formatBRL(r.bac)}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums">{formatBRL(r.pv)}</td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700 dark:text-emerald-400">
                    {formatBRL(r.ev)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono tabular-nums text-orange-700 dark:text-orange-400">
                    {formatBRL(r.ac)}
                  </td>
                  <td className={`px-3 py-2 text-right font-mono tabular-nums ${r.cv.lt(0) ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                    {formatBRL(r.cv)}
                  </td>
                  <td className={`px-3 py-2 text-right font-mono tabular-nums ${r.sv.lt(0) ? "text-rose-600 dark:text-rose-400" : "text-emerald-600 dark:text-emerald-400"}`}>
                    {formatBRL(r.sv)}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                    {r.cpi ? formatNumber(r.cpi, 2) : "—"}
                  </td>
                  <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">
                    {r.spi ? formatNumber(r.spi, 2) : "—"}
                  </td>
                  <td className="px-3 py-2 text-center">
                    <span className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${HEALTH_BADGE[r.health].cls}`}>
                      {r.health === "SAUDAVEL"
                        ? "Saudável"
                        : r.health === "ATENCAO"
                        ? "Atenção"
                        : r.health === "CRITICO"
                        ? "Crítico"
                        : "—"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
