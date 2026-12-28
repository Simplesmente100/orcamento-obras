import React from "react";
import { TrendingUp, Flame, CheckCircle2 } from "lucide-react";
import {
  Bar,
  CartesianGrid,
  ComposedChart,
  Legend,
  Line,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ComputedMsProjectSchedule } from "../../lib/msproject";
import { formatBRL, formatNumber } from "../../lib/decimal";

interface CurvaSFluxoTabProps {
  computed: ComputedMsProjectSchedule;
  hasBaseline: boolean;
}

export const CurvaSFluxoTab: React.FC<CurvaSFluxoTabProps> = ({ computed, hasBaseline }) => {
  const { months, kpis } = computed;

  const chartData = months.map((m) => ({
    label: `M${m.monthNumber} (${m.label})`,
    shortLabel: m.label,
    mensalPrevisto: m.plannedValue,
    mensalRealizado: m.actualValue,
    acumuladoPrevistoPct: m.cumulativePlannedPercent,
    acumuladoBaselinePct: hasBaseline ? m.cumulativeBaselinePercent : undefined,
    acumuladoRealizadoPct: m.cumulativeActualPercent,
    acumuladoPrevistoVal: m.cumulativePlannedValue,
    acumuladoRealizadoVal: m.cumulativeActualValue,
  }));

  return (
    <div className="space-y-5">
      {/* Highlights */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <Flame className="h-4 w-4 text-amber-500" />
            Mês de Pico Financeiro
          </div>
          <div className="mt-1.5 text-lg font-bold text-slate-900">
            {kpis.peakMonth ? `${kpis.peakMonth.label} — ${formatBRL(kpis.peakMonth.value)}` : "—"}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            {kpis.peakMonth && kpis.totalCost > 0
              ? `Representa ${formatNumber((kpis.peakMonth.value / kpis.totalCost) * 100, 1)}% do orçamento total`
              : "Sem desembolso previsto"}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <TrendingUp className="h-4 w-4 text-brand-600" />
            Média Mensal de Desembolso
          </div>
          <div className="mt-1.5 text-lg font-bold text-slate-900">
            {kpis.totalMonths > 0 ? formatBRL(kpis.totalCost / kpis.totalMonths) : "R$ 0,00"}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            Ao longo de {kpis.totalMonths} {kpis.totalMonths === 1 ? "mês" : "meses"} de execução
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4">
          <div className="flex items-center gap-2 text-xs font-semibold text-slate-500">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            Valor Agregado / Realizado
          </div>
          <div className="mt-1.5 text-lg font-bold text-emerald-700">
            {months.length > 0
              ? formatBRL(months[months.length - 1].cumulativeActualValue)
              : "R$ 0,00"}
          </div>
          <p className="mt-0.5 text-xs text-slate-500">
            {formatNumber(kpis.globalPercentComplete, 1)}% do físico-financeiro executado
          </p>
        </div>
      </div>

      {/* Combined Bar + S-Curve Chart */}
      <div className="rounded-xl border border-slate-200 bg-white p-5">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Curva S Acumulada (%) × Desembolso Mensal (R$)
            </h3>
            <p className="text-xs text-slate-500">
              Compare o desembolso mensal previsto com o avanço acumulado (Previsto, Linha de Base e Realizado).
            </p>
          </div>
        </div>

        <div className="h-[360px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 10, right: 20, left: 10, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="shortLabel" tick={{ fontSize: 11, fill: "#475569" }} />
              <YAxis
                yAxisId="left"
                tickFormatter={(v) =>
                  v >= 1_000_000
                    ? `R$ ${(v / 1_000_000).toFixed(1)}M`
                    : v >= 1_000
                      ? `R$ ${(v / 1_000).toFixed(0)}k`
                      : `R$ ${v}`
                }
                tick={{ fontSize: 11, fill: "#475569" }}
              />
              <YAxis
                yAxisId="right"
                orientation="right"
                domain={[0, 100]}
                tickFormatter={(v) => `${v}%`}
                tick={{ fontSize: 11, fill: "#475569" }}
              />
              <Tooltip
                contentStyle={{
                  borderRadius: "10px",
                  border: "1px solid #cbd5e1",
                  fontSize: "12px",
                  boxShadow: "0 10px 25px -5px rgba(15,23,42,0.15)",
                }}
                formatter={(value: unknown, name: string) => {
                  const num = Number(value) || 0;
                  if (name.includes("%")) return [`${formatNumber(num, 2)}%`, name];
                  return [formatBRL(num), name];
                }}
              />
              <Legend wrapperStyle={{ fontSize: "12px", paddingTop: "8px" }} />
              <Bar
                yAxisId="left"
                dataKey="mensalPrevisto"
                name="Desembolso Mensal Previsto (R$)"
                fill="#3b82f6"
                radius={[4, 4, 0, 0]}
                maxBarSize={44}
              />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="acumuladoPrevistoPct"
                name="Curva S Prevista (%)"
                stroke="#1d4ed8"
                strokeWidth={3}
                dot={{ r: 4 }}
              />
              {hasBaseline && (
                <Line
                  yAxisId="right"
                  type="monotone"
                  dataKey="acumuladoBaselinePct"
                  name="Linha de Base (%)"
                  stroke="#f59e0b"
                  strokeWidth={2}
                  strokeDasharray="6 4"
                  dot={{ r: 3 }}
                />
              )}
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="acumuladoRealizadoPct"
                name="Realizado Acumulado (%)"
                stroke="#10b981"
                strokeWidth={2.5}
                dot={{ r: 3.5 }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Monthly Cashflow Summary Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white">
        <div className="border-b border-slate-200 bg-slate-50 px-4 py-3">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600">
            Resumo Mensal de Fluxo de Caixa
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50/70 text-slate-600">
                <th className="px-4 py-2.5 text-left font-semibold">Mês</th>
                <th className="px-4 py-2.5 text-right font-semibold">Previsto Mensal</th>
                <th className="px-4 py-2.5 text-right font-semibold">% Mensal</th>
                <th className="px-4 py-2.5 text-right font-semibold">Acumulado Previsto</th>
                <th className="px-4 py-2.5 text-right font-semibold">Curva S (%)</th>
                {hasBaseline && (
                  <th className="px-4 py-2.5 text-right font-semibold">Linha de Base Acum.</th>
                )}
                <th className="px-4 py-2.5 text-right font-semibold">Realizado Acum.</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {months.map((m) => {
                const isPeak = kpis.peakMonth?.monthKey === m.monthKey;
                return (
                  <tr key={m.monthKey} className={isPeak ? "bg-amber-50/60" : "hover:bg-slate-50"}>
                    <td className="px-4 py-2 font-semibold text-slate-800">
                      Mês {m.monthNumber} ({m.label})
                      {isPeak && (
                        <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-bold text-amber-800">
                          PICO
                        </span>
                      )}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums font-medium text-slate-900">
                      {formatBRL(m.plannedValue)}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums text-slate-600">
                      {formatNumber(m.plannedPercent, 2)}%
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums font-semibold text-blue-800">
                      {formatBRL(m.cumulativePlannedValue)}
                    </td>
                    <td className="px-4 py-2 text-right tabular-nums font-bold text-blue-700">
                      {formatNumber(m.cumulativePlannedPercent, 2)}%
                    </td>
                    {hasBaseline && (
                      <td className="px-4 py-2 text-right tabular-nums text-amber-700">
                        {formatBRL(m.cumulativeBaselineValue)} ({formatNumber(m.cumulativeBaselinePercent, 1)}%)
                      </td>
                    )}
                    <td className="px-4 py-2 text-right tabular-nums font-medium text-emerald-700">
                      {formatBRL(m.cumulativeActualValue)} ({formatNumber(m.cumulativeActualPercent, 1)}%)
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
