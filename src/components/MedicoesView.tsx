import React, { useMemo, useState } from "react";
import { ClipboardList, Plus, Scale, Trash2, TrendingUp } from "lucide-react";
import { ContractAdditivesPanel } from "./ContractAdditivesPanel";
import type { MeasurementBulletin } from "../types";
import { useApp } from "../context/AppContext";
import { calculateBulletin } from "../lib/measurements";
import { calculateSchedule } from "../lib/schedule";
import { formatBRL, formatNumber } from "../lib/decimal";

export const MedicoesView: React.FC = () => {
  const { activeBudget, updateBudget } = useApp();
  const ordered = useMemo(
    () => [...activeBudget.measurements].sort((a, b) => a.number - b.number),
    [activeBudget.measurements]
  );

  const [subTab, setSubTab] = useState<"boletins" | "aditivos" | "incc">("boletins");
  const [selectedId, setSelectedId] = useState<string>(ordered[ordered.length - 1]?.id ?? "");

  const currentId = ordered.some((b) => b.id === selectedId)
    ? selectedId
    : ordered[ordered.length - 1]?.id ?? "";

  const bulletinCalc = useMemo(
    () => (currentId ? calculateBulletin(activeBudget, currentId) : null),
    [activeBudget, currentId]
  );

  const schedule = useMemo(() => calculateSchedule(activeBudget), [activeBudget]);
  const plannedMonthIndex = Math.min(
    Math.max(0, (bulletinCalc?.bulletin.number ?? 1) - 1),
    Math.max(0, schedule.monthlyTotals.length - 1)
  );
  const plannedCumValue = schedule.monthlyTotals[plannedMonthIndex]?.cumulativeValue;
  const plannedCumPct = schedule.monthlyTotals[plannedMonthIndex]?.cumulativePercent;

  const handleCreateBulletin = () => {
    const nextNum = ordered.length > 0 ? Math.max(...ordered.map((b) => b.number)) + 1 : 1;
    const today = new Date().toISOString().slice(0, 10);
    const nb: MeasurementBulletin = {
      id: `bm-${Date.now()}`,
      number: nextNum,
      title: `Boletim de Medição ${String(nextNum).padStart(2, "0")}`,
      date: today,
      periodStart: today,
      periodEnd: today,
      notes: "",
      entries: {},
    };
    updateBudget({
      ...activeBudget,
      measurements: [...activeBudget.measurements, nb],
    });
    setSelectedId(nb.id);
  };

  const handleDeleteBulletin = (id: string) => {
    if (!confirm("Excluir este boletim de medição?")) return;
    updateBudget({
      ...activeBudget,
      measurements: activeBudget.measurements.filter((b) => b.id !== id),
    });
  };

  const handleEntryChange = (itemId: string, qty: string) => {
    if (!currentId) return;
    updateBudget({
      ...activeBudget,
      measurements: activeBudget.measurements.map((bm) =>
        bm.id === currentId
          ? { ...bm, entries: { ...bm.entries, [itemId]: qty } }
          : bm
      ),
    });
  };

  const handleMetaChange = (patch: Partial<MeasurementBulletin>) => {
    if (!currentId) return;
    updateBudget({
      ...activeBudget,
      measurements: activeBudget.measurements.map((bm) =>
        bm.id === currentId ? { ...bm, ...patch } : bm
      ),
    });
  };

  return (
    <div className="space-y-6">
      {/* Fase 3 Sub-tabs: Boletins | Aditivos Contratuais | Reajustamento INCC */}
      <div className="flex flex-wrap gap-1.5 border-b border-slate-200 pb-2.5">
        <button
          onClick={() => setSubTab("boletins")}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors ${
            subTab === "boletins"
              ? "bg-blue-600 text-white shadow-sm"
              : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          }`}
        >
          <ClipboardList className="w-3.5 h-3.5" />
          Boletins de Medição ({ordered.length})
        </button>
        <button
          onClick={() => setSubTab("aditivos")}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors ${
            subTab === "aditivos"
              ? "bg-blue-600 text-white shadow-sm"
              : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          }`}
        >
          <Scale className="w-3.5 h-3.5" />
          Aditivos Contratuais — Lei 14.133 ({(activeBudget.additives ?? []).length})
        </button>
        <button
          onClick={() => setSubTab("incc")}
          className={`px-3.5 py-2 rounded-lg text-xs font-semibold flex items-center gap-2 transition-colors ${
            subTab === "incc"
              ? "bg-blue-600 text-white shadow-sm"
              : "bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          }`}
        >
          <TrendingUp className="w-3.5 h-3.5" />
          Reajustamento INCC (FGV)
        </button>
      </div>

      {subTab === "aditivos" && <ContractAdditivesPanel mode="aditivos" />}
      {subTab === "incc" && <ContractAdditivesPanel mode="incc" />}
      {subTab === "boletins" && (<div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Medições de Obra (Boletim de Medição)
          </h1>
          <p className="text-sm text-slate-500">
            Lançamento sequencial de medições por item, saldo a medir e comparativo Previsto × Realizado.
          </p>
        </div>
        <button
          onClick={handleCreateBulletin}
          className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-brand-700"
        >
          <Plus className="h-4 w-4" />
          Novo Boletim de Medição
        </button>
      </div>

      {/* Bulletin Selector */}
      <div className="flex flex-wrap items-center gap-2">
        {ordered.map((bm) => (
          <button
            key={bm.id}
            onClick={() => setSelectedId(bm.id)}
            className={`rounded-lg border px-3.5 py-2 text-xs font-semibold transition-colors ${
              bm.id === currentId
                ? "border-brand-600 bg-brand-600 text-white"
                : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"
            }`}
          >
            BM-{String(bm.number).padStart(2, "0")} • {bm.date}
          </button>
        ))}
        {ordered.length === 0 && (
          <div className="w-full rounded-xl border border-dashed border-slate-300 bg-white p-10 text-center text-slate-500">
            <ClipboardList className="mx-auto mb-2 h-8 w-8 text-slate-400" />
            <p className="text-sm">Nenhuma medição cadastrada ainda. Clique em "Novo Boletim de Medição".</p>
          </div>
        )}
      </div>

      {bulletinCalc && (
        <>
          {/* Bulletin Metadata */}
          <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-white p-4 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600">Título do Boletim</label>
              <input
                value={bulletinCalc.bulletin.title}
                onChange={(e) => handleMetaChange({ title: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600">Data da Medição</label>
              <input
                type="date"
                value={bulletinCalc.bulletin.date}
                onChange={(e) => handleMetaChange({ date: e.target.value })}
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-1.5 text-sm"
              />
            </div>
            <div className="flex items-end justify-end">
              <button
                onClick={() => handleDeleteBulletin(bulletinCalc.bulletin.id)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Excluir BM
              </button>
            </div>
          </div>

          {/* KPI Strip + Previsto x Realizado */}
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Valor Contratado</div>
              <div className="mt-1 text-base font-bold tabular-nums text-slate-900">
                {formatBRL(bulletinCalc.totalContracted)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="text-[11px] font-medium text-slate-500">Acumulado Anterior</div>
              <div className="mt-1 text-base font-bold tabular-nums text-slate-700">
                {formatBRL(bulletinCalc.totalPrevious)}
              </div>
            </div>
            <div className="rounded-xl border border-brand-200 bg-brand-50 p-3.5">
              <div className="text-[11px] font-semibold text-brand-800">Medido no Período</div>
              <div className="mt-1 text-base font-bold tabular-nums text-brand-900">
                {formatBRL(bulletinCalc.totalCurrent)}
              </div>
            </div>
            <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-3.5">
              <div className="text-[11px] font-semibold text-emerald-800">
                Realizado Acum. ({formatNumber(bulletinCalc.executedPercent, 1)}%)
              </div>
              <div className="mt-1 text-base font-bold tabular-nums text-emerald-900">
                {formatBRL(bulletinCalc.totalAccumulated)}
              </div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5">
              <div className="text-[11px] font-medium text-slate-500">
                Previsto Mês {plannedMonthIndex + 1} ({plannedCumPct ? formatNumber(plannedCumPct, 1) : "0"}%)
              </div>
              <div className="mt-1 text-base font-bold tabular-nums text-indigo-700">
                {plannedCumValue ? formatBRL(plannedCumValue) : "R$ 0,00"}
              </div>
            </div>
          </div>

          {/* Items Table */}
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50 uppercase text-slate-600">
                  <th className="px-3 py-3 w-14">Item</th>
                  <th className="px-3 py-3">Descrição</th>
                  <th className="px-2 py-3 text-center">Und</th>
                  <th className="px-2 py-3 text-right">Qtd Contr.</th>
                  <th className="px-2 py-3 text-right">Acum. Ant.</th>
                  <th className="px-2 py-3 text-right w-28">Medido Período</th>
                  <th className="px-2 py-3 text-right">Acum. Total</th>
                  <th className="px-2 py-3 text-right">Saldo</th>
                  <th className="px-2 py-3 text-right">% Exec.</th>
                  <th className="px-3 py-3 text-right">Valor Período</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {bulletinCalc.rows.map((r) => (
                  <tr key={r.computed.item.id} className="hover:bg-slate-50">
                    <td className="px-3 py-2 font-mono text-slate-500">{r.computed.itemCodePath}</td>
                    <td className="px-3 py-2 text-slate-800 max-w-sm">
                      <div className="line-clamp-2 font-medium">{r.computed.item.description}</div>
                    </td>
                    <td className="px-2 py-2 text-center text-slate-600">{r.computed.item.unit}</td>
                    <td className="px-2 py-2 text-right tabular-nums">
                      {formatNumber(r.contractedQty, 2)}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums text-slate-500">
                      {formatNumber(r.previousQty, 2)}
                    </td>
                    <td className="px-2 py-2 text-right">
                      <input
                        value={bulletinCalc.bulletin.entries[r.computed.item.id] ?? ""}
                        onChange={(e) => handleEntryChange(r.computed.item.id, e.target.value)}
                        placeholder="0.00"
                        className="w-24 rounded border border-slate-300 px-2 py-1 text-right text-xs tabular-nums focus:border-brand-500 focus:outline-none"
                      />
                    </td>
                    <td className="px-2 py-2 text-right font-semibold tabular-nums">
                      {formatNumber(r.accumulatedQty, 2)}
                    </td>
                    <td
                      className={`px-2 py-2 text-right tabular-nums ${
                        r.balanceQty.lt(0) ? "font-bold text-rose-600" : "text-slate-600"
                      }`}
                    >
                      {formatNumber(r.balanceQty, 2)}
                    </td>
                    <td className="px-2 py-2 text-right tabular-nums font-medium">
                      {formatNumber(r.executedPercent, 1)}%
                    </td>
                    <td className="px-3 py-2 text-right font-semibold tabular-nums text-brand-700">
                      {formatBRL(r.currentValue)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>)}
    </div>
  );
};
