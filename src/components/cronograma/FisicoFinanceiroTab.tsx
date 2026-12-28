import React, { useState } from "react";
import type { ComputedMsProjectSchedule } from "../../lib/msproject";
import { formatBRL, formatNumber } from "../../lib/decimal";

interface FisicoFinanceiroTabProps {
  computed: ComputedMsProjectSchedule;
}

type DisplayMode = "BRL" | "PCT" | "BOTH";

export const FisicoFinanceiroTab: React.FC<FisicoFinanceiroTabProps> = ({ computed }) => {
  const [mode, setMode] = useState<DisplayMode>("BOTH");
  const [onlySummaries, setOnlySummaries] = useState(false);

  const visibleTasks = onlySummaries
    ? computed.tasks.filter((t) => t.outlineLevel === 1)
    : computed.tasks;

  const { months, kpis } = computed;
  const totalCost = kpis.totalCost;

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-slate-600">Exibir valores em:</span>
          <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5 text-xs">
            {(
              [
                { id: "BRL", label: "R$" },
                { id: "PCT", label: "%" },
                { id: "BOTH", label: "R$ e %" },
              ] as const
            ).map((opt) => (
              <button
                key={opt.id}
                onClick={() => setMode(opt.id)}
                className={`rounded-md px-3 py-1 font-semibold transition-colors ${
                  mode === opt.id
                    ? "bg-brand-600 text-white shadow-xs"
                    : "text-slate-600 hover:text-slate-900"
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        <label className="inline-flex cursor-pointer items-center gap-2 text-xs font-medium text-slate-700">
          <input
            type="checkbox"
            checked={onlySummaries}
            onChange={(e) => setOnlySummaries(e.target.checked)}
            className="h-4 w-4 rounded border-slate-300 text-brand-600"
          />
          Mostrar somente Etapas Principais (visão executiva)
        </label>
      </div>

      {/* Matrix Table */}
      <div className="overflow-hidden rounded-xl border border-slate-200 bg-white shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-xs">
            <thead>
              <tr className="bg-slate-900 text-white">
                <th className="sticky left-0 z-20 min-w-[60px] border-r border-slate-700 bg-slate-900 px-3 py-3 text-center font-semibold">
                  Item
                </th>
                <th className="sticky left-[60px] z-20 min-w-[230px] border-r border-slate-700 bg-slate-900 px-3 py-3 text-left font-semibold">
                  Etapa / Serviço
                </th>
                <th className="min-w-[120px] border-r border-slate-700 px-3 py-3 text-right font-semibold">
                  Valor Total
                </th>
                <th className="min-w-[74px] border-r border-slate-700 px-3 py-3 text-right font-semibold">
                  Peso %
                </th>
                {months.map((m) => (
                  <th
                    key={m.monthKey}
                    className="min-w-[110px] border-r border-slate-700 px-3 py-2 text-right font-semibold"
                  >
                    <div>Mês {m.monthNumber}</div>
                    <div className="text-[10px] font-normal text-slate-300">{m.label}</div>
                  </th>
                ))}
              </tr>
            </thead>

            <tbody className="divide-y divide-slate-100">
              {visibleTasks.map((ct) => {
                const weightPct = totalCost > 0 ? (ct.cost / totalCost) * 100 : 0;
                return (
                  <tr
                    key={ct.task.id}
                    className={
                      ct.isSummary
                        ? "bg-slate-100/90 font-semibold text-slate-900"
                        : "hover:bg-slate-50/80 text-slate-700"
                    }
                  >
                    <td
                      className={`sticky left-0 z-10 border-r border-slate-200 px-3 py-2 text-center font-mono text-[11px] ${
                        ct.isSummary ? "bg-slate-100" : "bg-white"
                      }`}
                    >
                      {ct.wbs}
                    </td>
                    <td
                      className={`sticky left-[60px] z-10 max-w-[260px] truncate border-r border-slate-200 px-3 py-2 ${
                        ct.isSummary ? "bg-slate-100" : "bg-white"
                      }`}
                      style={{ paddingLeft: `${12 + (ct.outlineLevel - 1) * 16}px` }}
                      title={ct.task.name}
                    >
                      {ct.isMilestone ? "◆ " : ""}
                      {ct.task.name}
                    </td>
                    <td className="border-r border-slate-100 px-3 py-2 text-right tabular-nums font-medium">
                      {formatBRL(ct.cost)}
                    </td>
                    <td className="border-r border-slate-100 px-3 py-2 text-right tabular-nums text-slate-600">
                      {formatNumber(weightPct, 2)}%
                    </td>
                    {months.map((m) => {
                      const val = ct.monthlyCosts[m.monthKey] ?? 0;
                      const pctOfTask = ct.cost > 0 ? (val / ct.cost) * 100 : 0;
                      return (
                        <td
                          key={m.monthKey}
                          className="border-r border-slate-100 px-3 py-2 text-right tabular-nums"
                        >
                          {val > 0 ? (
                            <div>
                              {(mode === "BRL" || mode === "BOTH") && (
                                <div className={ct.isSummary ? "font-bold text-slate-900" : "text-slate-800"}>
                                  {formatBRL(val)}
                                </div>
                              )}
                              {(mode === "PCT" || mode === "BOTH") && (
                                <div className="text-[10px] text-brand-700 font-medium">
                                  {formatNumber(pctOfTask, 1)}%
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className="text-slate-300">—</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>

            {/* Sticky-style Summary Footer */}
            <tfoot className="border-t-2 border-slate-300 text-xs font-bold">
              <tr className="bg-slate-900 text-white">
                <td className="sticky left-0 z-10 bg-slate-900 px-3 py-2.5" />
                <td className="sticky left-[60px] z-10 bg-slate-900 px-3 py-2.5 text-left">
                  TOTAL MENSAL PREVISTO (R$)
                </td>
                <td className="px-3 py-2.5 text-right tabular-nums">{formatBRL(totalCost)}</td>
                <td className="px-3 py-2.5 text-right tabular-nums">100,00%</td>
                {months.map((m) => (
                  <td key={m.monthKey} className="px-3 py-2.5 text-right tabular-nums">
                    {formatBRL(m.plannedValue)}
                  </td>
                ))}
              </tr>

              <tr className="bg-slate-100 text-slate-800">
                <td className="sticky left-0 z-10 bg-slate-100 px-3 py-2" />
                <td className="sticky left-[60px] z-10 bg-slate-100 px-3 py-2 text-left">
                  PERCENTUAL MENSAL (%)
                </td>
                <td className="px-3 py-2 text-right">—</td>
                <td className="px-3 py-2 text-right">100,00%</td>
                {months.map((m) => (
                  <td key={m.monthKey} className="px-3 py-2 text-right tabular-nums">
                    {formatNumber(m.plannedPercent, 2)}%
                  </td>
                ))}
              </tr>

              <tr className="bg-blue-50 text-blue-900">
                <td className="sticky left-0 z-10 bg-blue-50 px-3 py-2" />
                <td className="sticky left-[60px] z-10 bg-blue-50 px-3 py-2 text-left">
                  ACUMULADO PREVISTO (R$)
                </td>
                <td className="px-3 py-2 text-right tabular-nums">{formatBRL(totalCost)}</td>
                <td className="px-3 py-2 text-right">—</td>
                {months.map((m) => (
                  <td key={m.monthKey} className="px-3 py-2 text-right tabular-nums">
                    {formatBRL(m.cumulativePlannedValue)}
                  </td>
                ))}
              </tr>

              <tr className="bg-emerald-50 text-emerald-900">
                <td className="sticky left-0 z-10 bg-emerald-50 px-3 py-2.5" />
                <td className="sticky left-[60px] z-10 bg-emerald-50 px-3 py-2.5 text-left">
                  % ACUMULADO (CURVA S)
                </td>
                <td className="px-3 py-2.5 text-right">—</td>
                <td className="px-3 py-2.5 text-right">—</td>
                {months.map((m) => (
                  <td key={m.monthKey} className="px-3 py-2.5 text-right tabular-nums">
                    {formatNumber(m.cumulativePlannedPercent, 2)}%
                  </td>
                ))}
              </tr>
            </tfoot>
          </table>
        </div>
      </div>
    </div>
  );
};
