import { ConfirmDialog, type ConfirmDialogState } from "./ConfirmDialog";
import React, { useMemo, useState } from "react";
import {
  GitCompare,
  History,
  Plus,
  RotateCcw,
  Trash2,
  X,
} from "lucide-react";
import type { Budget } from "../types";
import {
  compareRevisions,
  createBudgetRevision,
  restoreBudgetRevision,
} from "../lib/revisions";
import { formatBRL, formatPercent } from "../lib/decimal";

interface RevisionsModalProps {
  budget: Budget;
  onClose: () => void;
  onUpdateBudget: (updated: Budget) => void;
}

export const RevisionsModal: React.FC<RevisionsModalProps> = ({
  budget,
  onClose,
  onUpdateBudget,
}) => {
  const revisions = budget.revisions ?? [];
  const [tab, setTab] = useState<"list" | "compare">("list");
  const [label, setLabel] = useState("");
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const [notes, setNotes] = useState("");

  const [revAId, setRevAId] = useState<string>(revisions[0]?.id ?? "");
  const [revBId, setRevBId] = useState<string>("CURRENT");

  const handleCreate = () => {
    const rev = createBudgetRevision(budget, label || "Snapshot manual", notes);
    const next: Budget = {
      ...budget,
      revisions: [rev, ...revisions],
      updatedAt: new Date().toISOString(),
    };
    onUpdateBudget(next);
    setLabel("");
    setNotes("");
    if (!revAId) setRevAId(rev.id);
  };

  const handleRestore = (revId: string, code: string) => {
    setConfirmState({
      title: "Restaurar revisão",
      message: `Restaurar a revisão ${code}? O estado atual será salvo automaticamente como backup antes de restaurar.`,
      confirmLabel: "Restaurar revisão",
      tone: "primary",
      onConfirm: () => {
        const restored = restoreBudgetRevision(budget, revId, true);
        onUpdateBudget(restored);
      },
    });
  };

  const handleDelete = (revId: string) => {
    const next: Budget = {
      ...budget,
      revisions: revisions.filter((r) => r.id !== revId),
    };
    onUpdateBudget(next);
  };

  const diff = useMemo(() => {
    const revA = revisions.find((r) => r.id === revAId);
    if (!revA) return null;
    if (revBId === "CURRENT") {
      return compareRevisions(budget, revA, "CURRENT");
    }
    const revB = revisions.find((r) => r.id === revBId);
    if (!revB) return null;
    return compareRevisions(budget, revA, revB);
  }, [budget, revisions, revAId, revBId]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[90vh] w-full max-w-5xl flex-col rounded-2xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-blue-50 text-blue-600">
              <History className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Revisões e Versionamento do Orçamento
              </h2>
              <p className="text-xs text-slate-500">
                Salve snapshots nomeados (R00, R01...), restaure versões anteriores e compare alterações lado a lado.
              </p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Tabs */}
        <div className="flex border-b border-slate-200 bg-slate-50 px-6">
          <button
            onClick={() => setTab("list")}
            className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-semibold ${
              tab === "list"
                ? "border-blue-600 bg-white text-blue-700"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            <History className="h-4 w-4" />
            Revisões Salvas ({revisions.length})
          </button>
          <button
            onClick={() => setTab("compare")}
            className={`flex items-center gap-2 border-b-2 px-4 py-2.5 text-xs font-semibold ${
              tab === "compare"
                ? "border-blue-600 bg-white text-blue-700"
                : "border-transparent text-slate-600 hover:text-slate-900"
            }`}
          >
            <GitCompare className="h-4 w-4" />
            Comparar Revisões
          </button>
        </div>

        {/* Content */}
        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {tab === "list" ? (
            <>
              {/* Create Revision Form */}
              <div className="rounded-xl border border-slate-200 bg-slate-50 p-4">
                <div className="mb-2 text-xs font-semibold text-slate-700">
                  Criar Nova Revisão do Estado Atual
                </div>
                <div className="grid grid-cols-1 gap-2 md:grid-cols-12">
                  <input
                    type="text"
                    placeholder="Nome / Marco (ex: Proposta Licitação, Revisão Pós-Reunião)"
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none md:col-span-5"
                  />
                  <input
                    type="text"
                    placeholder="Observações / Justificativa (opcional)"
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs focus:border-blue-500 focus:outline-none md:col-span-5"
                  />
                  <button
                    onClick={handleCreate}
                    className="flex items-center justify-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700 md:col-span-2"
                  >
                    <Plus className="h-4 w-4" />
                    Salvar
                  </button>
                </div>
              </div>

              {/* Revision List */}
              {revisions.length === 0 ? (
                <div className="rounded-xl border border-dashed border-slate-300 py-10 text-center text-xs text-slate-500">
                  Nenhuma revisão salva ainda. Crie a primeira revisão acima para habilitar comparações.
                </div>
              ) : (
                <div className="space-y-2.5">
                  {revisions.map((rev) => (
                    <div
                      key={rev.id}
                      className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 hover:border-blue-200"
                    >
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="rounded bg-slate-900 px-2 py-0.5 font-mono text-xs font-bold text-white">
                            {rev.code}
                          </span>
                          <span className="text-sm font-bold text-slate-900">{rev.label}</span>
                          <span className="text-[11px] text-slate-400">
                            {new Date(rev.createdAt).toLocaleString("pt-BR")}
                          </span>
                        </div>
                        {rev.notes && (
                          <p className="mt-1 text-xs text-slate-600">{rev.notes}</p>
                        )}
                        <div className="mt-1.5 flex flex-wrap gap-3 text-[11px] text-slate-500">
                          <span>
                            Base: <strong>{rev.defaultSourceKey.toUpperCase()}</strong> ({rev.defaultReferenceKey.split("|")[0]} / {rev.defaultRegion})
                          </span>
                          <span>Itens: <strong>{rev.itemCount}</strong></span>
                          <span>
                            Total s/ BDI: <strong className="font-mono">{formatBRL(rev.totalWithoutBdi)}</strong>
                          </span>
                          <span>
                            Total c/ BDI: <strong className="font-mono text-slate-900">{formatBRL(rev.totalWithBdi)}</strong>
                          </span>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        <button
                          onClick={() => {
                            setRevAId(rev.id);
                            setRevBId("CURRENT");
                            setTab("compare");
                          }}
                          className="flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-100"
                        >
                          <GitCompare className="h-3.5 w-3.5" />
                          Comparar c/ Atual
                        </button>
                        <button
                          onClick={() => handleRestore(rev.id, rev.code)}
                          className="flex items-center gap-1 rounded-lg border border-blue-200 bg-blue-50 px-2.5 py-1.5 text-xs font-medium text-blue-700 hover:bg-blue-100"
                        >
                          <RotateCcw className="h-3.5 w-3.5" />
                          Restaurar
                        </button>
                        <button
                          onClick={() => handleDelete(rev.id)}
                          className="rounded-lg p-1.5 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
                          title="Excluir revisão"
                        >
                          <Trash2 className="h-4 w-4" />
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : (
            <>
              {/* Compare Selectors */}
              <div className="grid grid-cols-1 gap-3 rounded-xl border border-slate-200 bg-slate-50 p-4 md:grid-cols-2">
                <div>
                  <label className="mb-1 block text-[11px] font-semibold uppercase text-slate-600">
                    Revisão Base (A)
                  </label>
                  <select
                    value={revAId}
                    onChange={(e) => setRevAId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    {revisions.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.code} — {r.label} ({formatBRL(r.totalWithBdi)})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="mb-1 block text-[11px] font-semibold uppercase text-slate-600">
                    Revisão Comparada (B)
                  </label>
                  <select
                    value={revBId}
                    onChange={(e) => setRevBId(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs"
                  >
                    <option value="CURRENT">Versão Atual (Editável)</option>
                    {revisions.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.code} — {r.label} ({formatBRL(r.totalWithBdi)})
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {diff ? (
                <>
                  {/* Diff KPIs */}
                  <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                    <div className="rounded-xl border border-slate-200 p-3">
                      <div className="text-[11px] text-slate-500">Total A</div>
                      <div className="font-mono text-sm font-bold text-slate-800">
                        {formatBRL(diff.totalA)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 p-3">
                      <div className="text-[11px] text-slate-500">Total B</div>
                      <div className="font-mono text-sm font-bold text-blue-900">
                        {formatBRL(diff.totalB)}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 p-3">
                      <div className="text-[11px] text-slate-500">Diferença (B - A)</div>
                      <div
                        className={`font-mono text-sm font-bold ${
                          diff.deltaTotal.gt(0)
                            ? "text-rose-700"
                            : diff.deltaTotal.lt(0)
                            ? "text-emerald-700"
                            : "text-slate-700"
                        }`}
                      >
                        {diff.deltaTotal.gt(0) ? "+" : ""}
                        {formatBRL(diff.deltaTotal)}
                        {diff.deltaPercent !== null && (
                          <span className="ml-1 text-xs">
                            ({diff.deltaPercent.gt(0) ? "+" : ""}
                            {formatPercent(diff.deltaPercent)})
                          </span>
                        )}
                      </div>
                    </div>
                    <div className="rounded-xl border border-slate-200 p-3">
                      <div className="text-[11px] text-slate-500">Alterações</div>
                      <div className="mt-0.5 flex flex-wrap gap-2 text-xs font-semibold">
                        <span className="text-emerald-700">+{diff.added.length} add</span>
                        <span className="text-rose-700">-{diff.removed.length} rem</span>
                        <span className="text-amber-700">~{diff.modified.length} mod</span>
                      </div>
                    </div>
                  </div>

                  {/* Diff Table */}
                  {diff.added.length + diff.removed.length + diff.modified.length === 0 ? (
                    <div className="rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-center text-xs font-medium text-emerald-800">
                      Nenhuma diferença encontrada entre as duas versões ({diff.unchangedCount} itens idênticos).
                    </div>
                  ) : (
                    <div className="overflow-x-auto rounded-xl border border-slate-200">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-slate-100 text-[11px] font-semibold uppercase text-slate-600">
                          <tr>
                            <th className="px-2.5 py-2">Tipo</th>
                            <th className="px-2.5 py-2">Código</th>
                            <th className="px-2.5 py-2">Descrição</th>
                            <th className="px-2.5 py-2 text-right">Qtd (A → B)</th>
                            <th className="px-2.5 py-2 text-right">Preço (A → B)</th>
                            <th className="px-2.5 py-2 text-right">Delta Total c/ BDI</th>
                            <th className="px-2.5 py-2">Campos</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {[...diff.added, ...diff.modified, ...diff.removed].map((row) => (
                            <tr key={`${row.status}-${row.itemId}`} className="hover:bg-slate-50">
                              <td className="px-2.5 py-2">
                                <span
                                  className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                                    row.status === "ADDED"
                                      ? "bg-emerald-100 text-emerald-800"
                                      : row.status === "REMOVED"
                                      ? "bg-rose-100 text-rose-800"
                                      : "bg-amber-100 text-amber-800"
                                  }`}
                                >
                                  {row.status === "ADDED" && "Adicionado"}
                                  {row.status === "REMOVED" && "Removido"}
                                  {row.status === "MODIFIED" && "Alterado"}
                                </span>
                              </td>
                              <td className="px-2.5 py-2 font-mono font-semibold text-slate-700">
                                {row.code}
                              </td>
                              <td className="max-w-xs truncate px-2.5 py-2 text-slate-800" title={row.description}>
                                {row.description}
                              </td>
                              <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                                {row.oldQty ? row.oldQty.toFixed(2) : "—"} →{" "}
                                {row.newQty ? row.newQty.toFixed(2) : "—"}
                              </td>
                              <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                                {row.oldUnitPrice ? formatBRL(row.oldUnitPrice) : "—"} →{" "}
                                {row.newUnitPrice ? formatBRL(row.newUnitPrice) : "—"}
                              </td>
                              <td className="px-2.5 py-2 text-right font-mono font-semibold">
                                <span
                                  className={
                                    row.deltaTotalWithBdi.gt(0)
                                      ? "text-rose-700"
                                      : row.deltaTotalWithBdi.lt(0)
                                      ? "text-emerald-700"
                                      : "text-slate-600"
                                  }
                                >
                                  {row.deltaTotalWithBdi.gt(0) ? "+" : ""}
                                  {formatBRL(row.deltaTotalWithBdi)}
                                </span>
                              </td>
                              <td className="px-2.5 py-2 text-[11px] text-slate-500">
                                {row.changes.join(", ")}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </>
              ) : (
                <div className="py-8 text-center text-xs text-slate-500">
                  Salve ao menos uma revisão para comparar com a versão atual.
                </div>
              )}
            </>
          )}
        </div>
      </div>
      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </div>
  );
};
