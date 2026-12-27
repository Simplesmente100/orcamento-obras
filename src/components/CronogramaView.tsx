import React, { useMemo } from "react";
import { AlertTriangle, CheckCircle2, Sparkles } from "lucide-react";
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
import { calculateSchedule, generateAutoSchedule } from "../lib/schedule";
import { formatBRL, formatNumber } from "../lib/decimal";

export const CronogramaView: React.FC = () => {
  const { activeBudget, updateBudget } = useApp();
  const sched = useMemo(() => calculateSchedule(activeBudget), [activeBudget]);

  const handleMonthsChange = (months: number) => {
    const safe = Math.max(1, Math.min(36, months));
    const stageIds = sched.stageRows.map((r) => r.stageId);
    updateBudget({
      ...activeBudget,
      scheduleMonths: safe,
      schedule: generateAutoSchedule(stageIds, safe, "CURVA_S"),
    });
  };

  const handleAutoFill = (mode: "LINEAR" | "CURVA_S") => {
    const stageIds = sched.stageRows.map((r) => r.stageId);
    updateBudget({
      ...activeBudget,
      schedule: generateAutoSchedule(stageIds, sched.months, mode),
    });
  };

  const handleCellChange = (stageId: string, monthIdx: number, val: string) => {
    const currentArr = [...(activeBudget.schedule[stageId] ?? Array(sched.months).fill("0"))];
    while (currentArr.length < sched.months) currentArr.push("0");
    currentArr[monthIdx] = val;
    updateBudget({
      ...activeBudget,
      schedule: {
        ...activeBudget.schedule,
        [stageId]: currentArr,
      },
    });
  };

  const chartData = sched.monthlyTotals.map((m) => ({
    label: m.label,
    mensal: m.value.toNumber(),
    acumuladoPct: m.cumulativePercent.toNumber(),
  }));

  const invalidCount = sched.stageRows.filter((r) => !r.isValid100).length;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Cronograma Físico-Financeiro & Curva S
          </h1>
          <p className="text-sm text-slate-500">
            Distribua o avanço físico mensal por etapa (validação de 100%) e acompanhe o desembolso acumulado.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs">
            <span className="font-semibold text-slate-600">Prazo (meses):</span>
            <input
              type="number"
              min={1}
              max={36}
              value={sched.months}
              onChange={(e) => handleMonthsChange(Number(e.target.value) || 6)}
              className="w-14 rounded border border-slate-200 px-1.5 py-0.5 text-center font-bold"
            />
          </div>
          <button
            onClick={() => handleAutoFill("LINEAR")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Preencher Linear
          </button>
          <button
            onClick={() => handleAutoFill("CURVA_S")}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white hover:bg-brand-700"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Preencher Curva S
          </button>
        </div>
      </div>

      {invalidCount > 0 ? (
        <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-xs text-amber-900">
          <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0" />
          <span>
            <strong>{invalidCount}</strong> etapa(s) não somam exatamente 100,00%. Ajuste os percentuais na grade abaixo.
          </span>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-800">
          <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
          <span>Todas as etapas somam 100,00% no cronograma físico-financeiro.</span>
        </div>
      )}

      {/* Curva S Chart */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <h2 className="text-sm font-bold text-slate-800 mb-4">
          Desembolso Mensal (R$) × Curva S Acumulada (%)
        </h2>
        <div className="h-72 w-full">
          <ResponsiveContainer width="100%" height="100%">
            <ComposedChart data={chartData} margin={{ top: 10, right: 20, bottom: 10, left: 10 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
              <XAxis dataKey="label" tick={{ fontSize: 11 }} />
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
                  name === "acumuladoPct"
                    ? [`${value.toFixed(2)}%`, "Acumulado Curva S"]
                    : [formatBRL(value), "Desembolso Mensal"]
                }
              />
              <Bar yAxisId="left" dataKey="mensal" fill="#3b82f6" radius={[4, 4, 0, 0]} />
              <Line
                yAxisId="right"
                type="monotone"
                dataKey="acumuladoPct"
                stroke="#10b981"
                strokeWidth={3}
                dot={{ r: 4 }}
              />
            </ComposedChart>
          </ResponsiveContainer>
        </div>
      </div>

      {/* Interactive Grid */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full text-left text-xs">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 uppercase text-slate-600">
              <th className="px-3 py-3 min-w-[200px]">Etapa</th>
              <th className="px-3 py-3 text-right min-w-[110px]">Total (R$)</th>
              {sched.monthlyTotals.map((m) => (
                <th key={m.month} className="px-2 py-3 text-center min-w-[84px]">
                  {m.label} (%)
                </th>
              ))}
              <th className="px-3 py-3 text-right min-w-[84px]">Soma %</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {sched.stageRows.map((row) => (
              <tr key={row.stageId} className="hover:bg-slate-50">
                <td className="px-3 py-2 font-medium text-slate-800">
                  <span className="mr-1.5 font-mono text-slate-400">{row.codePath}</span>
                  {row.name}
                </td>
                <td className="px-3 py-2 text-right font-semibold tabular-nums">
                  {formatBRL(row.totalValue)}
                </td>
                {row.monthlyPercents.map((pct, mIdx) => (
                  <td key={mIdx} className="px-1.5 py-2 text-center">
                    <input
                      value={activeBudget.schedule[row.stageId]?.[mIdx] ?? pct.toFixed(2)}
                      onChange={(e) => handleCellChange(row.stageId, mIdx, e.target.value)}
                      className="w-16 rounded border border-slate-300 px-1 py-1 text-right text-xs tabular-nums focus:border-brand-500 focus:outline-none"
                    />
                    <div className="mt-0.5 text-[10px] text-slate-400 tabular-nums">
                      {formatBRL(row.monthlyValues[mIdx])}
                    </div>
                  </td>
                ))}
                <td
                  className={`px-3 py-2 text-right font-bold tabular-nums ${
                    row.isValid100 ? "text-emerald-700" : "text-rose-600"
                  }`}
                >
                  {formatNumber(row.sumPercent, 2)}%
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot className="bg-slate-50 font-bold border-t-2 border-slate-200">
            <tr>
              <td className="px-3 py-2.5">Total Mensal (R$ / %)</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatBRL(sched.totalBudget)}</td>
              {sched.monthlyTotals.map((m) => (
                <td key={m.month} className="px-1.5 py-2.5 text-center tabular-nums">
                  <div className="text-slate-900">{formatBRL(m.value)}</div>
                  <div className="text-[10px] text-brand-700">{formatNumber(m.percent, 1)}%</div>
                </td>
              ))}
              <td className="px-3 py-2.5 text-right text-emerald-700">100%</td>
            </tr>
            <tr className="bg-slate-100">
              <td className="px-3 py-2.5">Acumulado (R$ / %)</td>
              <td className="px-3 py-2.5 text-right tabular-nums">{formatBRL(sched.totalBudget)}</td>
              {sched.monthlyTotals.map((m) => (
                <td key={m.month} className="px-1.5 py-2.5 text-center tabular-nums">
                  <div className="text-slate-900">{formatBRL(m.cumulativeValue)}</div>
                  <div className="text-[10px] text-emerald-700">{formatNumber(m.cumulativePercent, 1)}%</div>
                </td>
              ))}
              <td className="px-3 py-2.5 text-right text-emerald-700">100%</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
};
