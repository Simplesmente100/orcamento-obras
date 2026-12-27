import React, { useMemo, useState } from "react";
import { Calculator, FileText, Plus, Trash2, X, AlertCircle, CheckCircle2 } from "lucide-react";
import type { BudgetLineItem, MemoryLine } from "../types";
import {
  buildDimensionsFormula,
  calculateMemoryTotal,
} from "../lib/formulaEval";
import { formatNumber } from "../lib/decimal";

interface MemoriaCalculoDrawerProps {
  item: BudgetLineItem;
  itemCodePath: string;
  quantityDecimals?: number;
  onClose: () => void;
  onSave: (updated: {
    memoryLines: MemoryLine[];
    memorialDescritivo: string;
    quantity?: string;
  }) => void;
}

export const MemoriaCalculoDrawer: React.FC<MemoriaCalculoDrawerProps> = ({
  item,
  itemCodePath,
  quantityDecimals = 4,
  onClose,
  onSave,
}) => {
  const [tab, setTab] = useState<"memoria" | "memorial">("memoria");
  const [lines, setLines] = useState<MemoryLine[]>(() =>
    item.memoryLines ? structuredClone(item.memoryLines) : []
  );
  const [memorial, setMemorial] = useState<string>(item.memorialDescritivo ?? "");
  const [syncQty, setSyncQty] = useState<boolean>(true);

  // Quick C x L x H x Rep helper state
  const [quickLoc, setQuickLoc] = useState("");
  const [quickOp, setQuickOp] = useState<"+" | "-">("+");
  const [quickC, setQuickC] = useState("");
  const [quickL, setQuickL] = useState("");
  const [quickH, setQuickH] = useState("");
  const [quickRep, setQuickRep] = useState("");
  const [quickNotes, setQuickNotes] = useState("");

  const calc = useMemo(
    () => calculateMemoryTotal(lines, quantityDecimals),
    [lines, quantityDecimals]
  );

  const resultMap = useMemo(() => {
    const m = new Map<string, (typeof calc.lineResults)[number]>();
    for (const r of calc.lineResults) m.set(r.id, r);
    return m;
  }, [calc.lineResults]);

  const addBlankLine = (op: "+" | "-" = "+") => {
    setLines((prev) => [
      ...prev,
      {
        id: `mc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        location: "",
        operation: op,
        formula: "",
        notes: "",
      },
    ]);
  };

  const addQuickDimensionLine = () => {
    const formula = buildDimensionsFormula(quickC, quickL, quickH, quickRep);
    if (!formula) return;
    setLines((prev) => [
      ...prev,
      {
        id: `mc-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        location: quickLoc.trim() || "Ambiente / Trecho",
        operation: quickOp,
        formula,
        length: quickC,
        width: quickL,
        height: quickH,
        repetitions: quickRep,
        notes: quickNotes.trim(),
      },
    ]);
    setQuickLoc("");
    setQuickC("");
    setQuickL("");
    setQuickH("");
    setQuickRep("");
    setQuickNotes("");
  };

  const updateLine = (id: string, patch: Partial<MemoryLine>) => {
    setLines((prev) => prev.map((l) => (l.id === id ? { ...l, ...patch } : l)));
  };

  const removeLine = (id: string) => {
    setLines((prev) => prev.filter((l) => l.id !== id));
  };

  const handleSave = () => {
    const shouldSync = syncQty && lines.length > 0 && !calc.hasErrors;
    onSave({
      memoryLines: lines,
      memorialDescritivo: memorial,
      quantity: shouldSync ? calc.total.toFixed(Math.min(quantityDecimals, 4)) : undefined,
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex justify-end bg-slate-900/45 backdrop-blur-[1px]">
      <div className="flex h-full w-full max-w-3xl flex-col bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
          <div className="min-w-0 pr-4">
            <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-blue-700">
              <Calculator className="h-4 w-4" />
              <span>Item {itemCodePath}</span>
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-slate-700">
                {item.code}
              </span>
              <span className="rounded bg-blue-50 px-1.5 py-0.5 text-blue-700">
                {item.unit}
              </span>
            </div>
            <h2 className="mt-1 truncate text-base font-bold text-slate-900" title={item.description}>
              {item.description}
            </h2>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-500 hover:bg-slate-100 hover:text-slate-800"
            title="Fechar (Esc)"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-200 bg-slate-50 px-5">
          <button
            onClick={() => setTab("memoria")}
            className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition ${
              tab === "memoria"
                ? "border-blue-600 text-blue-700 bg-white"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            <Calculator className="h-4 w-4" />
            Memória de Cálculo ({lines.length})
          </button>
          <button
            onClick={() => setTab("memorial")}
            className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-sm font-medium transition ${
              tab === "memorial"
                ? "border-blue-600 text-blue-700 bg-white"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            <FileText className="h-4 w-4" />
            Memorial Descritivo
            {memorial.trim() && (
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
            )}
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {tab === "memoria" ? (
            <>
              {/* Quick C x L x H x Rep Builder */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
                <div className="mb-2 flex items-center justify-between">
                  <span className="text-xs font-semibold uppercase tracking-wide text-slate-700">
                    Lançamento Rápido (C × L × H × Repetições)
                  </span>
                  <span className="text-[11px] text-slate-500">
                    Ou digite fórmulas livres abaixo: +, -, *, /, parênteses, vírgula ou ponto
                  </span>
                </div>
                <div className="grid grid-cols-12 gap-2">
                  <input
                    type="text"
                    placeholder="Local / Ambiente"
                    value={quickLoc}
                    onChange={(e) => setQuickLoc(e.target.value)}
                    className="col-span-3 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs focus:border-blue-500 focus:outline-none"
                  />
                  <select
                    value={quickOp}
                    onChange={(e) => setQuickOp(e.target.value as "+" | "-")}
                    className="col-span-1 rounded-lg border border-slate-300 bg-white px-1.5 py-1.5 text-xs font-bold focus:border-blue-500 focus:outline-none"
                  >
                    <option value="+">+</option>
                    <option value="-">-</option>
                  </select>
                  <input
                    type="text"
                    placeholder="Comp."
                    value={quickC}
                    onChange={(e) => setQuickC(e.target.value)}
                    className="col-span-2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono focus:border-blue-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    placeholder="Larg."
                    value={quickL}
                    onChange={(e) => setQuickL(e.target.value)}
                    className="col-span-2 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono focus:border-blue-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    placeholder="Alt."
                    value={quickH}
                    onChange={(e) => setQuickH(e.target.value)}
                    className="col-span-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono focus:border-blue-500 focus:outline-none"
                  />
                  <input
                    type="text"
                    placeholder="Rep."
                    value={quickRep}
                    onChange={(e) => setQuickRep(e.target.value)}
                    className="col-span-1 rounded-lg border border-slate-300 bg-white px-2 py-1.5 text-xs font-mono focus:border-blue-500 focus:outline-none"
                  />
                  <button
                    type="button"
                    onClick={addQuickDimensionLine}
                    className="col-span-2 flex items-center justify-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Incluir
                  </button>
                </div>
              </div>

              {/* Lines Table */}
              <div className="overflow-x-auto rounded-xl border border-slate-200">
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-100 text-[11px] font-semibold uppercase text-slate-600">
                    <tr>
                      <th className="px-2.5 py-2 w-12">Sinal</th>
                      <th className="px-2.5 py-2 w-40">Ambiente / Local</th>
                      <th className="px-2.5 py-2">Fórmula / Expressão (Decimal)</th>
                      <th className="px-2.5 py-2 w-28 text-right">Parcial ({item.unit})</th>
                      <th className="px-2.5 py-2 w-32">Observação</th>
                      <th className="px-2 py-2 w-8"></th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {lines.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                          Nenhuma linha de levantamento lançada ainda. Use o lançamento rápido acima ou clique em "+ Linha de Soma / Desconto".
                        </td>
                      </tr>
                    ) : (
                      lines.map((line) => {
                        const ev = resultMap.get(line.id);
                        return (
                          <tr
                            key={line.id}
                            className={
                              line.operation === "-"
                                ? "bg-rose-50/40"
                                : "hover:bg-slate-50"
                            }
                          >
                            <td className="px-2 py-1.5">
                              <select
                                value={line.operation}
                                onChange={(e) =>
                                  updateLine(line.id, {
                                    operation: e.target.value as "+" | "-",
                                  })
                                }
                                className={`w-11 rounded border px-1 py-1 text-center font-mono text-xs font-bold ${
                                  line.operation === "-"
                                    ? "border-rose-300 bg-rose-100 text-rose-700"
                                    : "border-emerald-300 bg-emerald-50 text-emerald-700"
                                }`}
                              >
                                <option value="+">+</option>
                                <option value="-">-</option>
                              </select>
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={line.location}
                                onChange={(e) =>
                                  updateLine(line.id, { location: e.target.value })
                                }
                                placeholder="Ex: Fachada Sul"
                                className="w-full rounded border border-slate-200 px-2 py-1 text-xs focus:border-blue-500 focus:outline-none"
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={line.formula}
                                onChange={(e) =>
                                  updateLine(line.id, { formula: e.target.value })
                                }
                                placeholder="Ex: (12,5 + 8,4) * 2,80"
                                className={`w-full rounded border px-2 py-1 font-mono text-xs focus:outline-none ${
                                  ev && !ev.ok
                                    ? "border-rose-400 bg-rose-50 text-rose-800"
                                    : "border-slate-200 focus:border-blue-500"
                                }`}
                              />
                              {ev && !ev.ok && (
                                <div className="mt-0.5 flex items-center gap-1 text-[10px] text-rose-600">
                                  <AlertCircle className="h-3 w-3" />
                                  {ev.error}
                                </div>
                              )}
                            </td>
                            <td className="px-2.5 py-1.5 text-right font-mono font-semibold">
                              {ev && ev.ok ? (
                                <span
                                  className={
                                    ev.signedValue.lt(0)
                                      ? "text-rose-700"
                                      : "text-slate-800"
                                  }
                                >
                                  {formatNumber(ev.signedValue, Math.min(quantityDecimals, 4))}
                                </span>
                              ) : (
                                <span className="text-rose-500">Erro</span>
                              )}
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                type="text"
                                value={line.notes ?? ""}
                                onChange={(e) =>
                                  updateLine(line.id, { notes: e.target.value })
                                }
                                placeholder="Obs."
                                className="w-full rounded border border-slate-200 px-2 py-1 text-xs focus:border-blue-500 focus:outline-none"
                              />
                            </td>
                            <td className="px-1.5 py-1.5 text-center">
                              <button
                                type="button"
                                onClick={() => removeLine(line.id)}
                                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                                title="Remover linha"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex gap-2">
                  <button
                    type="button"
                    onClick={() => addBlankLine("+")}
                    className="flex items-center gap-1.5 rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Linha de Soma (+)
                  </button>
                  <button
                    type="button"
                    onClick={() => addBlankLine("-")}
                    className="flex items-center gap-1.5 rounded-lg border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-100"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    Linha de Desconto (-)
                  </button>
                </div>

                <div className="flex items-center gap-3 rounded-lg bg-slate-900 px-4 py-2 text-white">
                  <span className="text-xs text-slate-300">Total Levantado:</span>
                  <span className="font-mono text-base font-bold">
                    {formatNumber(calc.total, Math.min(quantityDecimals, 4))} {item.unit}
                  </span>
                </div>
              </div>
            </>
          ) : (
            <div className="space-y-3">
              <p className="text-xs text-slate-600">
                Descreva as especificações técnicas, normas ABNT aplicáveis, critérios de medição e materiais exigidos para este item. O memorial descritivo é exportado automaticamente na planilha Excel e nos relatórios de licitação.
              </p>
              <textarea
                rows={12}
                value={memorial}
                onChange={(e) => setMemorial(e.target.value)}
                placeholder="Ex: Execução conforme NBR 15270, com blocos cerâmicos de vedação..."
                className="w-full rounded-xl border border-slate-300 p-3 text-sm leading-relaxed text-slate-800 focus:border-blue-500 focus:outline-none"
              />
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <label className="flex items-center gap-2 text-xs text-slate-700">
            <input
              type="checkbox"
              checked={syncQty}
              onChange={(e) => setSyncQty(e.target.checked)}
              className="rounded border-slate-300 text-blue-600 focus:ring-blue-500"
            />
            <span>
              Sincronizar quantidade do item com o total da memória (
              <strong>{formatNumber(calc.total, Math.min(quantityDecimals, 4))} {item.unit}</strong>)
            </span>
          </label>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              type="button"
              disabled={calc.hasErrors && syncQty && lines.length > 0}
              onClick={handleSave}
              className="flex items-center gap-1.5 rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50"
            >
              <CheckCircle2 className="h-4 w-4" />
              Salvar Memória e Memorial
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
