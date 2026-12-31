import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  FilePlus2,
  Plus,
  Scale,
  Trash2,
  TrendingUp,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import type {
  AdditiveItemChange,
  ContractAdditive,
  ContractWorkCategory,
  InccConfig,
} from "../types";
import {
  DEFAULT_INCC_INDICES,
  calculateInccAdjustment,
  evaluateContractAdditives,
} from "../lib/contractAdditives";
import { calculateBudget } from "../lib/budgetCalc";
import { calculateBulletin } from "../lib/measurements";
import { d, formatBRL, formatNumber } from "../lib/decimal";

export const ContractAdditivesPanel: React.FC<{ mode: "aditivos" | "incc" }> = ({ mode }) => {
  const { activeBudget, updateActiveBudget } = useApp();
  const [selectedTaId, setSelectedTaId] = useState<string | null>(
    () => activeBudget?.additives?.[0]?.id ?? null
  );
  const [calcBaseVal, setCalcBaseVal] = useState("100000");
  const [calcI0, setCalcI0] = useState(() => activeBudget?.inccConfig?.baseIndex ?? DEFAULT_INCC_INDICES[1].value);
  const [calcI1, setCalcI1] = useState(DEFAULT_INCC_INDICES[DEFAULT_INCC_INDICES.length - 1].value);
  const [newIdxMonth, setNewIdxMonth] = useState("2027-01");
  const [newIdxValue, setNewIdxValue] = useState("");

  const additives = activeBudget?.additives ?? [];
  const inccConfig: InccConfig = activeBudget?.inccConfig ?? {
    baseMonth: "2026-01",
    baseIndex: DEFAULT_INCC_INDICES[1].value,
    series: "INCC-DI",
    indices: DEFAULT_INCC_INDICES,
    appliedBulletins: {},
  };

  const budgetCalc = useMemo(
    () => (activeBudget ? calculateBudget(activeBudget) : null),
    [activeBudget]
  );

  const summary = useMemo(
    () => (activeBudget ? evaluateContractAdditives(activeBudget, additives) : null),
    [activeBudget, additives]
  );

  const quickIncc = useMemo(
    () => calculateInccAdjustment(calcBaseVal, calcI0, calcI1),
    [calcBaseVal, calcI0, calcI1]
  );

  if (!activeBudget || !budgetCalc || !summary) return null;

  const activeTa = additives.find((a) => a.id === selectedTaId) ?? additives[0] ?? null;

  // All budget items for dropdown
  const computedItemById = new Map(budgetCalc.flatItems.map((ci) => [ci.item.id, ci]));
  const allItems = activeBudget.stages.flatMap((st) =>
    st.items.map((it) => ({
      stageId: st.id,
      stageName: st.name,
      item: it,
      unitWithBdi: computedItemById.get(it.id)?.unitPriceWithBdi ?? d(it.baseUnitPrice),
    }))
  );

  const updateTa = (taId: string, updater: (t: ContractAdditive) => ContractAdditive) => {
    updateActiveBudget((b) => ({
      ...b,
      additives: (b.additives ?? []).map((t) => (t.id === taId ? updater(t) : t)),
    }));
  };

  const handleCreateTa = () => {
    const num = additives.reduce((m, a) => Math.max(m, a.number), 0) + 1;
    const newTa: ContractAdditive = {
      id: `ta-${Date.now()}`,
      number: num,
      title: `${num}º Termo Aditivo Contratual`,
      date: new Date().toISOString().slice(0, 10),
      status: "RASCUNHO",
      workCategory: summary.workCategory,
      extraDays: 0,
      justification: "",
      changes: [],
    };
    updateActiveBudget((b) => ({ ...b, additives: [...(b.additives ?? []), newTa] }));
    setSelectedTaId(newTa.id);
  };

  const handleAddChange = (kind: "ALTERACAO" | "ITEM_NOVO") => {
    if (!activeTa) return;
    const first = allItems[0];
    const ch: AdditiveItemChange =
      kind === "ALTERACAO" && first
        ? {
            id: `tac-${Date.now()}`,
            kind: "ALTERACAO",
            itemId: first.item.id,
            stageId: first.stageId,
            code: first.item.code,
            description: first.item.description,
            unit: first.item.unit,
            originalQuantity: first.item.quantity,
            deltaQuantity: "10.00",
            unitPriceWithBdi: first.unitWithBdi.toFixed(2),
            justification: "",
          }
        : {
            id: `tac-${Date.now()}`,
            kind: "ITEM_NOVO",
            itemId: null,
            stageId: activeBudget.stages[0]?.id ?? "st-1",
            code: "EXTRA-01",
            description: "Novo Serviço Extracontratual",
            unit: "M2",
            originalQuantity: "0",
            deltaQuantity: "25.00",
            unitPriceWithBdi: "120.00",
            justification: "",
          };
    updateTa(activeTa.id, (t) => ({ ...t, changes: [...t.changes, ch] }));
  };

  const updateIncc = (patch: Partial<InccConfig>) => {
    updateActiveBudget((b) => ({
      ...b,
      inccConfig: { ...inccConfig, ...patch },
    }));
  };

  if (mode === "aditivos") {
    return (
      <div className="space-y-4">
        {/* Legal Summary Cards */}
        <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
          <div className="bg-white rounded-xl border border-slate-200 p-3.5">
            <div className="text-[11px] text-slate-500">Contrato Original</div>
            <div className="text-sm font-bold text-slate-900 mt-1">{formatBRL(summary.originalContractTotal)}</div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-3.5">
            <div className="text-[11px] text-slate-500">Acréscimos (sem comp.)</div>
            <div className={`text-sm font-bold mt-1 ${summary.additionStatus === "EXCEDIDO" ? "text-red-600" : "text-emerald-700"}`}>
              +{formatBRL(summary.totalAdditions)}
            </div>
            <div className="text-[10px] text-slate-500">
              {formatNumber(summary.additionPercent)}% / Limite {summary.additionLegalLimitPercent.toFixed(0)}%
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-3.5">
            <div className="text-[11px] text-slate-500">Supressões (sem comp.)</div>
            <div className={`text-sm font-bold mt-1 ${summary.suppressionStatus === "EXCEDIDO" ? "text-red-600" : "text-amber-700"}`}>
              −{formatBRL(summary.totalSuppressions)}
            </div>
            <div className="text-[10px] text-slate-500">
              {formatNumber(summary.suppressionPercent)}% / Limite {summary.suppressionLegalLimitPercent.toFixed(0)}%
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-3.5">
            <div className="text-[11px] text-slate-500">Novo Valor Contratual</div>
            <div className="text-sm font-bold text-blue-700 mt-1">{formatBRL(summary.newContractTotal)}</div>
            <div className="text-[10px] text-slate-500">
              Saldo líq.: {summary.netDelta.gte(0) ? "+" : ""}{formatBRL(summary.netDelta)}
            </div>
          </div>
          <div className="bg-white rounded-xl border border-slate-200 p-3.5">
            <div className="text-[11px] text-slate-500">Aditivo de Prazo</div>
            <div className="text-sm font-bold text-slate-900 mt-1">+{summary.totalExtraDays} dias</div>
            <div className="text-[10px] text-slate-500">
              Regime: {summary.workCategory === "REFORMA" ? "Reforma (50%)" : "Obra Nova (25%)"}
            </div>
          </div>
        </div>

        {/* Lei 14.133 Alerts */}
        {summary.legalAlerts.length > 0 ? (
          <div className="bg-red-50 border border-red-200 text-red-800 rounded-xl p-3.5 space-y-1 text-xs">
            <div className="font-bold flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" />
              Alerta Legal — Lei 14.133/2021 (Art. 125) / Jurisprudência TCU
            </div>
            {summary.legalAlerts.map((msg, i) => (
              <div key={i}>• {msg}</div>
            ))}
          </div>
        ) : (
          <div className="bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-xl px-4 py-2.5 text-xs flex items-center gap-2">
            <Scale className="w-4 h-4 shrink-0" />
            <span>
              <strong>Conformidade Lei 14.133/2021 Art. 125:</strong> Acréscimos ({formatNumber(summary.additionPercent)}%) e Supressões ({formatNumber(summary.suppressionPercent)}%) calculados <strong>sem compensação</strong>, dentro dos limites legais.
            </span>
          </div>
        )}

        {/* TA Selector & Actions */}
        <div className="flex flex-wrap items-center justify-between gap-2 bg-white p-3.5 rounded-xl border border-slate-200">
          <div className="flex flex-wrap items-center gap-2">
            {additives.map((ta) => (
              <button
                key={ta.id}
                onClick={() => setSelectedTaId(ta.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                  activeTa?.id === ta.id
                    ? "bg-blue-600 text-white border-blue-600"
                    : "bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100"
                }`}
              >
                {ta.number}º TA ({ta.status})
              </button>
            ))}
          </div>
          <button
            onClick={handleCreateTa}
            className="px-3 py-1.5 text-xs font-semibold bg-slate-900 text-white rounded-lg hover:bg-slate-800 flex items-center gap-1.5"
          >
            <FilePlus2 className="w-3.5 h-3.5" />
            Novo Termo Aditivo
          </button>
        </div>

        {/* Active TA Editor */}
        {activeTa && (
          <div className="bg-white rounded-xl border border-slate-200 p-4 space-y-4">
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3 text-xs">
              <div className="md:col-span-5">
                <label className="text-[11px] text-slate-500 font-semibold">Título do Termo Aditivo</label>
                <input
                  value={activeTa.title}
                  onChange={(e) => updateTa(activeTa.id, (t) => ({ ...t, title: e.target.value }))}
                  className="mt-1 w-full border border-slate-200 rounded-lg px-2.5 py-1.5 font-medium"
                />
              </div>
              <div className="md:col-span-2">
                <label className="text-[11px] text-slate-500 font-semibold">Data</label>
                <input
                  type="date"
                  value={activeTa.date}
                  onChange={(e) => updateTa(activeTa.id, (t) => ({ ...t, date: e.target.value }))}
                  className="mt-1 w-full border border-slate-200 rounded-lg px-2 py-1.5"
                />
              </div>
              <div className="md:col-span-2">
                <label className="text-[11px] text-slate-500 font-semibold">Tipo (Limite Lei)</label>
                <select
                  value={activeTa.workCategory}
                  onChange={(e) =>
                    updateTa(activeTa.id, (t) => ({ ...t, workCategory: e.target.value as ContractWorkCategory }))
                  }
                  className="mt-1 w-full border border-slate-200 rounded-lg px-2 py-1.5 bg-white"
                >
                  <option value="OBRA_NOVA">Obra Nova (25%)</option>
                  <option value="REFORMA">Reforma (50%)</option>
                </select>
              </div>
              <div className="md:col-span-2">
                <label className="text-[11px] text-slate-500 font-semibold">Prazo Extra (dias)</label>
                <input
                  type="number"
                  min={0}
                  value={activeTa.extraDays}
                  onChange={(e) =>
                    updateTa(activeTa.id, (t) => ({ ...t, extraDays: Math.max(0, parseInt(e.target.value, 10) || 0) }))
                  }
                  className="mt-1 w-full border border-slate-200 rounded-lg px-2 py-1.5 font-mono"
                />
              </div>
              <div className="md:col-span-1 flex items-end justify-end">
                <button
                  onClick={() => {
                    const rem = additives.filter((a) => a.id !== activeTa.id);
                    updateActiveBudget((b) => ({ ...b, additives: rem }));
                    setSelectedTaId(rem[0]?.id ?? null);
                  }}
                  className="p-2 text-red-500 hover:bg-red-50 rounded-lg"
                  title="Excluir Termo Aditivo"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="text-xs font-bold text-slate-700">
                Itens do Termo Aditivo ({activeTa.changes.length}) — use delta positivo (+) para acréscimo e negativo (−) para supressão
              </div>
              <div className="flex gap-2">
                <button
                  onClick={() => handleAddChange("ALTERACAO")}
                  className="px-2.5 py-1 text-xs font-semibold bg-blue-50 text-blue-700 border border-blue-200 rounded-lg hover:bg-blue-100 flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Alterar Item da Planilha
                </button>
                <button
                  onClick={() => handleAddChange("ITEM_NOVO")}
                  className="px-2.5 py-1 text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 rounded-lg hover:bg-emerald-100 flex items-center gap-1"
                >
                  <Plus className="w-3.5 h-3.5" /> Incluir Serviço Novo
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-xs">
                <thead>
                  <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <th className="text-left py-2 px-2">Tipo</th>
                    <th className="text-left py-2 px-2">Serviço / Código</th>
                    <th className="text-center py-2 px-2">Und</th>
                    <th className="text-right py-2 px-2">Delta Qtd (+/-)</th>
                    <th className="text-right py-2 px-2">Unit. c/ BDI</th>
                    <th className="text-right py-2 px-2">Impacto (R$)</th>
                    <th className="py-2 px-2 w-8" />
                  </tr>
                </thead>
                <tbody>
                  {activeTa.changes.map((ch) => {
                    const impact = d(ch.deltaQuantity).times(d(ch.unitPriceWithBdi));
                    return (
                      <tr key={ch.id} className="border-b border-slate-100">
                        <td className="py-2 px-2">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                              ch.kind === "ITEM_NOVO"
                                ? "bg-purple-100 text-purple-700"
                                : impact.gte(0)
                                  ? "bg-emerald-100 text-emerald-700"
                                  : "bg-amber-100 text-amber-700"
                            }`}
                          >
                            {ch.kind === "ITEM_NOVO" ? "NOVO" : impact.gte(0) ? "ACRÉSC." : "SUPRES."}
                          </span>
                        </td>
                        <td className="py-2 px-2">
                          {ch.kind === "ALTERACAO" ? (
                            <select
                              value={ch.itemId ?? ""}
                              onChange={(e) => {
                                const found = allItems.find((x) => x.item.id === e.target.value);
                                if (!found) return;
                                updateTa(activeTa.id, (t) => ({
                                  ...t,
                                  changes: t.changes.map((x) =>
                                    x.id === ch.id
                                      ? {
                                          ...x,
                                          itemId: found.item.id,
                                          stageId: found.stageId,
                                          code: found.item.code,
                                          description: found.item.description,
                                          unit: found.item.unit,
                                          originalQuantity: found.item.quantity,
                                          unitPriceWithBdi: found.unitWithBdi.toFixed(2),
                                        }
                                      : x
                                  ),
                                }));
                              }}
                              className="w-full max-w-md border border-slate-200 rounded px-2 py-1 bg-white"
                            >
                              {allItems.map((x) => (
                                <option key={x.item.id} value={x.item.id}>
                                  [{x.item.code}] {x.item.description.slice(0, 65)}
                                </option>
                              ))}
                            </select>
                          ) : (
                            <input
                              value={ch.description}
                              onChange={(e) =>
                                updateTa(activeTa.id, (t) => ({
                                  ...t,
                                  changes: t.changes.map((x) => (x.id === ch.id ? { ...x, description: e.target.value } : x)),
                                }))
                              }
                              className="w-full border border-slate-200 rounded px-2 py-1"
                            />
                          )}
                        </td>
                        <td className="py-2 px-2 text-center font-mono">{ch.unit}</td>
                        <td className="py-2 px-2 text-right">
                          <input
                            value={ch.deltaQuantity}
                            onChange={(e) =>
                              updateTa(activeTa.id, (t) => ({
                                ...t,
                                changes: t.changes.map((x) => (x.id === ch.id ? { ...x, deltaQuantity: e.target.value } : x)),
                              }))
                            }
                            className="w-24 text-right font-mono border border-slate-200 rounded px-1.5 py-1"
                          />
                        </td>
                        <td className="py-2 px-2 text-right">
                          <input
                            value={ch.unitPriceWithBdi}
                            onChange={(e) =>
                              updateTa(activeTa.id, (t) => ({
                                ...t,
                                changes: t.changes.map((x) => (x.id === ch.id ? { ...x, unitPriceWithBdi: e.target.value } : x)),
                              }))
                            }
                            className="w-24 text-right font-mono border border-slate-200 rounded px-1.5 py-1"
                          />
                        </td>
                        <td className={`py-2 px-2 text-right font-mono font-semibold ${impact.gte(0) ? "text-emerald-700" : "text-amber-700"}`}>
                          {impact.gte(0) ? "+" : ""}{formatBRL(impact)}
                        </td>
                        <td className="py-2 px-2 text-center">
                          <button
                            onClick={() =>
                              updateTa(activeTa.id, (t) => ({
                                ...t,
                                changes: t.changes.filter((x) => x.id !== ch.id),
                              }))
                            }
                            className="text-slate-400 hover:text-red-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    );
  }

  // MODE === "incc"
  return (
    <div className="space-y-4">
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
        {/* Quick INCC Calculator */}
        <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200 p-4 space-y-3">
          <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
            <Calculator className="w-4 h-4 text-blue-600" />
            Calculadora de Reajustamento INCC-DI
          </h3>
          <p className="text-[11px] text-slate-500">
            Série padrão BCB 192, normalizada para dezembro de 2025 = 100. Use índices da mesma base.
          </p>
          <div className="text-[11px] text-slate-500 bg-slate-50 rounded-lg p-2.5 font-mono">
            R = V × ((I₁ − I₀) / I₀) — aritmética exata Decimal.js
          </div>
          <div className="space-y-2 text-xs">
            <div>
              <label className="text-[11px] text-slate-600 font-semibold">Valor Base da Medição (V — R$)</label>
              <input
                value={calcBaseVal}
                onChange={(e) => setCalcBaseVal(e.target.value)}
                className="mt-1 w-full font-mono border border-slate-200 rounded-lg px-2.5 py-1.5"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="text-[11px] text-slate-600 font-semibold">Índice Inicial (I₀)</label>
                <input
                  value={calcI0}
                  onChange={(e) => setCalcI0(e.target.value)}
                  className="mt-1 w-full font-mono border border-slate-200 rounded-lg px-2.5 py-1.5"
                />
              </div>
              <div>
                <label className="text-[11px] text-slate-600 font-semibold">Índice Reajuste (I₁)</label>
                <input
                  value={calcI1}
                  onChange={(e) => setCalcI1(e.target.value)}
                  className="mt-1 w-full font-mono border border-slate-200 rounded-lg px-2.5 py-1.5"
                />
              </div>
            </div>
          </div>
          <div className="bg-blue-50 border border-blue-200 rounded-xl p-3 space-y-1 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-600">Variação INCC (%):</span>
              <strong className="font-mono text-blue-700">+{formatNumber(quickIncc.percentChange, 4)}%</strong>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Valor do Reajuste (R):</span>
              <strong className="font-mono text-emerald-700">{formatBRL(quickIncc.adjustmentValue)}</strong>
            </div>
            <div className="flex justify-between pt-1 border-t border-blue-200">
              <span className="font-semibold text-slate-800">Total Reajustado (V + R):</span>
              <strong className="font-mono text-slate-900">{formatBRL(quickIncc.adjustedTotal)}</strong>
            </div>
          </div>
        </div>

        {/* Apply INCC to Bulletins */}
        <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-xs font-bold text-slate-800 uppercase tracking-wider flex items-center gap-1.5">
              <TrendingUp className="w-4 h-4 text-emerald-600" />
              Aplicação de Reajuste INCC nos Boletins de Medição
            </h3>
            <div className="flex items-center gap-2 text-xs">
              <span className="text-slate-500">Mês-Base (I₀):</span>
              <select
                value={inccConfig.baseMonth}
                onChange={(e) => {
                  const entry = inccConfig.indices.find((x) => x.month === e.target.value);
                  if (entry) {
                    updateIncc({ baseMonth: entry.month, baseIndex: entry.value });
                    setCalcI0(entry.value);
                  }
                }}
                className="border border-slate-200 rounded px-2 py-1 bg-white font-mono"
              >
                {inccConfig.indices.map((idx) => (
                  <option key={idx.month} value={idx.month}>
                    {idx.label} ({idx.value})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead>
                <tr className="bg-slate-50 border-b border-slate-200 text-slate-600">
                  <th className="text-left py-2 px-2">Boletim</th>
                  <th className="text-right py-2 px-2">Valor Medido (V)</th>
                  <th className="text-center py-2 px-2">Mês Reajuste (I₁)</th>
                  <th className="text-right py-2 px-2">Reajuste (R)</th>
                  <th className="text-right py-2 px-2">Total Reajustado</th>
                </tr>
              </thead>
              <tbody>
                {activeBudget.measurements.map((bm) => {
                  const bmCalc = calculateBulletin(activeBudget, bm.id);
                  const periodTotal = bmCalc ? bmCalc.totalCurrent : d(0);
                  const applied = inccConfig.appliedBulletins[bm.id];
                  const adj = applied
                    ? calculateInccAdjustment(periodTotal, inccConfig.baseIndex, applied.targetIndex)
                    : null;
                  return (
                    <tr key={bm.id} className="border-b border-slate-100">
                      <td className="py-2 px-2 font-medium text-slate-800">
                        BM #{bm.number} — {bm.title.slice(0, 28)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono">{formatBRL(periodTotal)}</td>
                      <td className="py-2 px-2 text-center">
                        <select
                          value={applied?.targetMonth ?? ""}
                          onChange={(e) => {
                            const val = e.target.value;
                            const nextMap = { ...inccConfig.appliedBulletins };
                            if (!val) {
                              delete nextMap[bm.id];
                            } else {
                              const found = inccConfig.indices.find((x) => x.month === val);
                              if (found) nextMap[bm.id] = { targetMonth: found.month, targetIndex: found.value };
                            }
                            updateIncc({ appliedBulletins: nextMap });
                          }}
                          className="border border-slate-200 rounded px-1.5 py-1 bg-white text-[11px]"
                        >
                          <option value="">Sem reajuste</option>
                          {inccConfig.indices.map((idx) => (
                            <option key={idx.month} value={idx.month}>
                              {idx.label} ({idx.value})
                            </option>
                          ))}
                        </select>
                      </td>
                      <td className="py-2 px-2 text-right font-mono text-emerald-700 font-semibold">
                        {adj ? `+${formatBRL(adj.adjustmentValue)}` : "—"}
                      </td>
                      <td className="py-2 px-2 text-right font-mono font-bold text-slate-900">
                        {adj ? formatBRL(adj.adjustedTotal) : formatBRL(periodTotal)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {/* Add new monthly INCC index */}
          <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
            <span className="text-slate-500 font-semibold">Adicionar índice INCC:</span>
            <input
              type="month"
              value={newIdxMonth}
              onChange={(e) => setNewIdxMonth(e.target.value)}
              className="border border-slate-200 rounded px-2 py-1"
            />
            <input
              value={newIdxValue}
              onChange={(e) => setNewIdxValue(e.target.value)}
              placeholder="Índice (ex: 1281.40)"
              className="w-32 font-mono border border-slate-200 rounded px-2 py-1"
            />
            <button
              onClick={() => {
                if (!newIdxMonth || !newIdxValue.trim()) return;
                const [y, m] = newIdxMonth.split("-");
                const months = ["Jan", "Fev", "Mar", "Abr", "Mai", "Jun", "Jul", "Ago", "Set", "Out", "Nov", "Dez"];
                const label = `${months[parseInt(m, 10) - 1] || m}/${y}`;
                const next = [
                  ...inccConfig.indices.filter((x) => x.month !== newIdxMonth),
                  { month: newIdxMonth, label, value: newIdxValue.replace(",", "."), series: inccConfig.series },
                ].sort((a, b) => a.month.localeCompare(b.month));
                updateIncc({ indices: next });
                setNewIdxValue("");
              }}
              className="px-2.5 py-1 bg-slate-900 text-white rounded font-semibold hover:bg-slate-800 flex items-center gap-1"
            >
              <CheckCircle2 className="w-3.5 h-3.5" /> Salvar Índice
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
