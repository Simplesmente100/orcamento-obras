import React, { useMemo, useState } from "react";
import {
  AlertOctagon,
  AlertTriangle,
  Award,
  ClipboardPaste,
  FileSpreadsheet,
  FileText,
  Plus,
  Scale,
  Trash2,
  X,
} from "lucide-react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import type { ContractorBidProposal } from "../types";
import { useApp } from "../context/AppContext";
import {
  calculateBidComparison,
  exportBidComparisonToExcel,
  exportBidComparisonToPdf,
  parseBidCsvPaste,
} from "../lib/bidComparison";
import { formatBRL, formatNumber } from "../lib/decimal";

export const BidComparisonView: React.FC = () => {
  const { activeBudget, updateActiveBudget, company, logAudit } = useApp();

  const proposals = activeBudget.bidProposals ?? [];
  const winningProposalId = activeBudget.winningProposalId ?? null;

  const comparison = useMemo(
    () => calculateBidComparison(activeBudget, proposals, winningProposalId),
    [activeBudget, proposals, winningProposalId]
  );

  const [showAddForm, setShowAddForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newCnpj, setNewCnpj] = useState("");
  const [newDays, setNewDays] = useState("180");
  const [newNotes, setNewNotes] = useState("");
  const [pasteTargetId, setPasteTargetId] = useState<string | null>(null);
  const [pasteRaw, setPasteRaw] = useState("");
  const [exporting, setExporting] = useState<"excel" | "pdf" | null>(null);

  const handleAddProposal = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) return;
    const stagePrices: Record<string, string> = {};
    for (const st of comparison.stages) {
      stagePrices[st.stageId] = st.baseTotal.toFixed(2);
    }
    const created: ContractorBidProposal = {
      id: `bid-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      contractorName: newName.trim(),
      cnpj: newCnpj.trim(),
      deliveryDays: Math.max(1, parseInt(newDays, 10) || 180),
      notes: newNotes.trim(),
      stagePrices,
      createdAt: new Date().toISOString(),
    };
    updateActiveBudget((b) => ({
      ...b,
      bidProposals: [...(b.bidProposals ?? []), created],
    }));
    logAudit("BID_PROPOSAL_ADD", "budget", `Proposta adicionada: ${created.contractorName}`, activeBudget.id);
    setNewName("");
    setNewCnpj("");
    setNewDays("180");
    setNewNotes("");
    setShowAddForm(false);
  };

  const handleRemoveProposal = (id: string) => {
    updateActiveBudget((b) => ({
      ...b,
      bidProposals: (b.bidProposals ?? []).filter((p) => p.id !== id),
      winningProposalId: b.winningProposalId === id ? null : b.winningProposalId,
    }));
  };

  const handleToggleWinner = (id: string) => {
    updateActiveBudget((b) => ({
      ...b,
      winningProposalId: b.winningProposalId === id ? null : id,
    }));
  };

  const handleCellChange = (proposalId: string, stageId: string, value: string) => {
    updateActiveBudget((b) => ({
      ...b,
      bidProposals: (b.bidProposals ?? []).map((p) =>
        p.id === proposalId
          ? { ...p, stagePrices: { ...p.stagePrices, [stageId]: value } }
          : p
      ),
    }));
  };

  const handleApplyPaste = () => {
    if (!pasteTargetId || !pasteRaw.trim()) return;
    const parsed = parseBidCsvPaste(pasteRaw, comparison.stages);
    if (Object.keys(parsed).length > 0) {
      updateActiveBudget((b) => ({
        ...b,
        bidProposals: (b.bidProposals ?? []).map((p) =>
          p.id === pasteTargetId
            ? { ...p, stagePrices: { ...p.stagePrices, ...parsed } }
            : p
        ),
      }));
    }
    setPasteTargetId(null);
    setPasteRaw("");
  };

  const chartData = useMemo(() => {
    const baseItem = {
      name: "Orçamento Base",
      valor: comparison.baseTotal.toNumber(),
      color: "#334155",
    };
    const propItems = comparison.proposals.map((p) => ({
      name: p.proposal.contractorName.length > 20
        ? p.proposal.contractorName.slice(0, 19) + "…"
        : p.proposal.contractorName,
      valor: p.total.toNumber(),
      color: p.isInexequivel
        ? "#e11d48"
        : p.isSobreprecoGlobal
        ? "#f59e0b"
        : p.isWinner
        ? "#059669"
        : "#2563eb",
    }));
    return [baseItem, ...propItems];
  }, [comparison]);

  const handleExportExcel = async () => {
    setExporting("excel");
    try {
      await exportBidComparisonToExcel(activeBudget, comparison);
    } finally {
      setExporting(null);
    }
  };

  const handleExportPdf = async () => {
    setExporting("pdf");
    try {
      await exportBidComparisonToPdf(activeBudget, comparison, company);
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
              Mapa Comparativo de Propostas (Concorrência)
            </h1>
            <span className="rounded-full bg-indigo-100 px-2.5 py-0.5 text-[11px] font-semibold text-indigo-800 dark:bg-indigo-900/40 dark:text-indigo-300">
              Lei 14.133/2021
            </span>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Compare o Orçamento Base (SINAPI/OrçaObras) lado a lado com propostas de empreiteiras, com detecção automática de inexequibilidade (&lt;75%) e jogo de planilha (&gt;+15% por etapa).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => setShowAddForm((v) => !v)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-2 text-xs font-semibold text-white hover:bg-brand-700"
          >
            <Plus className="h-4 w-4" />
            Nova Proposta
          </button>
          <button
            onClick={handleExportExcel}
            disabled={exporting !== null || comparison.proposals.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <FileSpreadsheet className="h-4 w-4 text-emerald-600" />
            Excel
          </button>
          <button
            onClick={handleExportPdf}
            disabled={exporting !== null || comparison.proposals.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200 dark:hover:bg-slate-700"
          >
            <FileText className="h-4 w-4 text-rose-600" />
            PDF
          </button>
        </div>
      </div>

      {/* Add Proposal Form */}
      {showAddForm && (
        <form
          onSubmit={handleAddProposal}
          className="rounded-xl border border-brand-200 bg-brand-50/40 p-4 dark:border-brand-800/60 dark:bg-brand-950/20"
        >
          <div className="mb-3 flex items-center justify-between">
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Cadastrar Proposta de Empreiteira
            </h2>
            <button type="button" onClick={() => setShowAddForm(false)} className="text-slate-400 hover:text-slate-600">
              <X className="h-4 w-4" />
            </button>
          </div>
          <div className="grid gap-3 sm:grid-cols-4">
            <div className="sm:col-span-2">
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Razão Social / Empreiteira *
              </label>
              <input
                type="text"
                required
                placeholder="Ex.: Construtora Horizonte Ltda"
                value={newName}
                onChange={(e) => setNewName(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">CNPJ</label>
              <input
                type="text"
                placeholder="00.000.000/0001-00"
                value={newCnpj}
                onChange={(e) => setNewCnpj(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Prazo (dias)
              </label>
              <input
                type="number"
                min="1"
                value={newDays}
                onChange={(e) => setNewDays(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="sm:col-span-3">
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Observações / Condições Comerciais
              </label>
              <input
                type="text"
                placeholder="Garantia, faturamento direto, prazo de validade..."
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
              />
            </div>
            <div className="flex items-end">
              <button
                type="submit"
                className="w-full rounded-lg bg-brand-600 px-4 py-2 text-sm font-semibold text-white hover:bg-brand-700"
              >
                Adicionar à Tabela
              </button>
            </div>
          </div>
        </form>
      )}

      {/* CSV/TSV Paste Modal */}
      {pasteTargetId && (
        <div className="rounded-xl border border-indigo-200 bg-indigo-50/70 p-4 dark:border-indigo-800 dark:bg-indigo-950/30">
          <div className="mb-2 flex items-center justify-between">
            <h3 className="text-xs font-bold uppercase tracking-wider text-indigo-900 dark:text-indigo-200">
              Colar Valores via CSV / Excel (1 valor por linha ou Etapa;Valor)
            </h3>
            <button onClick={() => setPasteTargetId(null)} className="text-slate-500 hover:text-slate-700">
              <X className="h-4 w-4" />
            </button>
          </div>
          <textarea
            rows={5}
            value={pasteRaw}
            onChange={(e) => setPasteRaw(e.target.value)}
            placeholder={"6250,00\n24800,00\n45900,00\n..."}
            className="w-full rounded-lg border border-indigo-300 bg-white p-2.5 font-mono text-xs dark:border-indigo-700 dark:bg-slate-900 dark:text-slate-100"
          />
          <div className="mt-2 flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setPasteTargetId(null)}
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-700 dark:text-slate-300"
            >
              Cancelar
            </button>
            <button
              type="button"
              onClick={handleApplyPaste}
              className="rounded-lg bg-indigo-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              Importar Valores
            </button>
          </div>
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Orçamento Base (100%)
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-slate-900 dark:text-slate-100">
            {formatBRL(comparison.baseTotal)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {comparison.stages.length} etapas na EAP
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Menor Proposta Exequível
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-emerald-700 dark:text-emerald-400">
            {comparison.lowestFeasibleProposal
              ? formatBRL(comparison.lowestFeasibleProposal.total)
              : "—"}
          </p>
          <p className="mt-0.5 truncate text-[11px] text-slate-500 dark:text-slate-400">
            {comparison.lowestFeasibleProposal?.proposal.contractorName ?? "Nenhuma proposta exequível"}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Economia vs Base
          </p>
          <p className="mt-1 font-mono text-lg font-bold tabular-nums text-brand-700 dark:text-brand-400">
            {formatBRL(comparison.savingsVsBase)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            {comparison.lowestFeasibleProposal
              ? `${formatNumber(comparison.lowestFeasibleProposal.variancePercent, 2)}% sobre a base`
              : "—"}
          </p>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500 dark:text-slate-400">
            Alertas de Auditoria
          </p>
          <p
            className={`mt-1 font-mono text-lg font-bold tabular-nums ${
              comparison.alertCount > 0
                ? "text-rose-600 dark:text-rose-400"
                : "text-emerald-600 dark:text-emerald-400"
            }`}
          >
            {comparison.alertCount} alerta(s)
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
            Art. 59 § 4º (&lt;75%) e Jogo Planilha (&gt;+15%)
          </p>
        </div>
      </div>

      {/* Proposal Cards with Legal Flags & Actions */}
      {comparison.proposals.length > 0 && (
        <div className="grid gap-3 md:grid-cols-3">
          {comparison.proposals.map((p) => (
            <div
              key={p.proposal.id}
              className={`rounded-xl border p-4 shadow-sm transition ${
                p.isWinner
                  ? "border-emerald-400 bg-emerald-50/40 dark:border-emerald-700 dark:bg-emerald-950/20"
                  : "border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900"
              }`}
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <span className="rounded bg-slate-900 px-1.5 py-0.5 font-mono text-[10px] font-bold text-white dark:bg-slate-700">
                      {p.rank}º
                    </span>
                    <h3 className="truncate text-sm font-bold text-slate-900 dark:text-slate-100">
                      {p.proposal.contractorName}
                    </h3>
                  </div>
                  <p className="mt-0.5 text-[11px] text-slate-500 dark:text-slate-400">
                    {p.proposal.cnpj || "CNPJ não informado"} • Prazo: {p.proposal.deliveryDays} dias
                  </p>
                </div>
                <div className="flex items-center gap-1">
                  <button
                    type="button"
                    title="Colar valores CSV/Excel"
                    onClick={() => setPasteTargetId(p.proposal.id)}
                    className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-indigo-600 dark:hover:bg-slate-800"
                  >
                    <ClipboardPaste className="h-3.5 w-3.5" />
                  </button>
                  <button
                    type="button"
                    title="Remover proposta"
                    onClick={() => handleRemoveProposal(p.proposal.id)}
                    className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                </div>
              </div>

              <div className="mt-3 flex items-baseline justify-between">
                <span className="font-mono text-base font-bold tabular-nums text-slate-900 dark:text-slate-100">
                  {formatBRL(p.total)}
                </span>
                <span
                  className={`font-mono text-xs font-semibold tabular-nums ${
                    p.variancePercent.gt(0)
                      ? "text-rose-600 dark:text-rose-400"
                      : "text-emerald-600 dark:text-emerald-400"
                  }`}
                >
                  {p.variancePercent.gte(0) ? "+" : ""}
                  {formatNumber(p.variancePercent, 2)}% ({formatNumber(p.ratioToBasePercent, 1)}% Base)
                </span>
              </div>

              {/* Legal / Audit Flags */}
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {p.isInexequivel && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-rose-100 px-2 py-0.5 text-[10px] font-semibold text-rose-800 dark:bg-rose-900/40 dark:text-rose-300">
                    <AlertOctagon className="h-3 w-3" />
                    Inexequível (&lt;75% • Art. 59 § 4º)
                  </span>
                )}
                {p.isSobreprecoGlobal && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-semibold text-amber-800 dark:bg-amber-900/40 dark:text-amber-300">
                    <AlertTriangle className="h-3 w-3" />
                    Sobrepreço (&gt;100% Base)
                  </span>
                )}
                {p.jogoDePlanilhaStages.length > 0 && (
                  <span className="inline-flex items-center gap-1 rounded-full bg-orange-100 px-2 py-0.5 text-[10px] font-semibold text-orange-800 dark:bg-orange-900/40 dark:text-orange-300">
                    <AlertTriangle className="h-3 w-3" />
                    Jogo de Planilha ({p.jogoDePlanilhaStages.length} et. &gt;+15%)
                  </span>
                )}
              </div>

              {p.proposal.notes && (
                <p className="mt-2 text-[11px] text-slate-500 dark:text-slate-400">{p.proposal.notes}</p>
              )}

              <button
                type="button"
                onClick={() => handleToggleWinner(p.proposal.id)}
                className={`mt-3 inline-flex w-full items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  p.isWinner
                    ? "bg-emerald-600 text-white hover:bg-emerald-700"
                    : "border border-slate-300 text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                }`}
              >
                <Award className="h-3.5 w-3.5" />
                {p.isWinner ? "Proposta Vencedora" : "Marcar como Vencedora"}
              </button>
            </div>
          ))}
        </div>
      )}

      {/* Comparative Matrix Table */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="mb-3 flex items-center justify-between">
          <div className="flex items-center gap-2">
            <Scale className="h-4 w-4 text-brand-600 dark:text-brand-400" />
            <h2 className="text-sm font-bold text-slate-900 dark:text-slate-100">
              Matriz Comparativa por Etapa (Edição Inline)
            </h2>
          </div>
          <span className="text-xs text-slate-500 dark:text-slate-400">
            Verde = menor preço na etapa • Laranja = desvio &gt; +15% vs Base
          </span>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full min-w-[720px] border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50 text-left text-[11px] font-semibold uppercase text-slate-500 dark:border-slate-800 dark:bg-slate-800/70 dark:text-slate-400">
                <th className="px-3 py-2">Item</th>
                <th className="px-3 py-2">Etapa EAP</th>
                <th className="px-3 py-2 text-right">Orçamento Base</th>
                {comparison.proposals.map((p) => (
                  <th key={p.proposal.id} className="px-3 py-2 text-right">
                    {p.rank}º {p.proposal.contractorName}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {comparison.stages.map((st) => (
                <tr key={st.stageId} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                  <td className="px-3 py-2 font-mono text-slate-500 dark:text-slate-400">{st.stageCode}</td>
                  <td className="px-3 py-2 font-medium text-slate-900 dark:text-slate-100">{st.stageName}</td>
                  <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-700 dark:text-slate-300">
                    {formatBRL(st.baseTotal)}
                  </td>
                  {comparison.proposals.map((p) => {
                    const cell = p.cells[st.stageId];
                    return (
                      <td
                        key={p.proposal.id}
                        className={`px-2 py-1.5 text-right ${
                          cell.isJogoDePlanilha
                            ? "bg-orange-50/70 dark:bg-orange-950/30"
                            : cell.isLowest
                            ? "bg-emerald-50/70 dark:bg-emerald-950/25"
                            : ""
                        }`}
                      >
                        <input
                          type="number"
                          step="10"
                          min="0"
                          value={p.proposal.stagePrices[st.stageId] ?? "0"}
                          onChange={(e) => handleCellChange(p.proposal.id, st.stageId, e.target.value)}
                          className="w-28 rounded border border-slate-300 bg-white px-2 py-1 text-right font-mono text-xs tabular-nums text-slate-900 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
                        />
                        <div
                          className={`mt-0.5 font-mono text-[10px] tabular-nums ${
                            cell.isJogoDePlanilha
                              ? "font-bold text-orange-700 dark:text-orange-400"
                              : cell.isLowest
                              ? "font-semibold text-emerald-700 dark:text-emerald-400"
                              : "text-slate-500 dark:text-slate-400"
                          }`}
                        >
                          {cell.variancePercent.gte(0) ? "+" : ""}
                          {formatNumber(cell.variancePercent, 1)}%
                        </div>
                      </td>
                    );
                  })}
                </tr>
              ))}
              <tr className="border-t-2 border-slate-300 bg-slate-100/80 font-bold dark:border-slate-700 dark:bg-slate-800/80">
                <td className="px-3 py-2.5" colSpan={2}>
                  TOTAL GERAL
                </td>
                <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                  {formatBRL(comparison.baseTotal)}
                </td>
                {comparison.proposals.map((p) => (
                  <td key={p.proposal.id} className="px-3 py-2.5 text-right font-mono tabular-nums">
                    <div>{formatBRL(p.total)}</div>
                    <div className="text-[10px] font-semibold">
                      {p.variancePercent.gte(0) ? "+" : ""}
                      {formatNumber(p.variancePercent, 2)}%
                    </div>
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Bar Chart Comparison */}
      <div className="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-3 text-sm font-bold text-slate-900 dark:text-slate-100">
          Comparativo Global — Orçamento Base × Propostas (Linha 75% Inexequibilidade)
        </h2>
        <div className="h-[260px] w-full">
          <ResponsiveContainer width="100%" height="100%">
            <BarChart data={chartData} margin={{ top: 10, right: 20, left: 10, bottom: 5 }}>
              <CartesianGrid strokeDasharray="3 3" stroke="#94a3b8" opacity={0.25} />
              <XAxis dataKey="name" tick={{ fontSize: 11, fill: "#64748b" }} />
              <YAxis
                tick={{ fontSize: 11, fill: "#64748b" }}
                tickFormatter={(v) => `R$ ${(Number(v) / 1000).toFixed(0)}k`}
              />
              <Tooltip formatter={(val) => [formatBRL(Number(val)), "Valor Total"]} />
              <ReferenceLine
                y={comparison.baseTotal.times("0.75").toNumber()}
                stroke="#e11d48"
                strokeDasharray="5 5"
                label={{ value: "Limite 75% (Art. 59 § 4º)", position: "insideTopRight", fill: "#e11d48", fontSize: 11 }}
              />
              <Bar dataKey="valor" radius={[6, 6, 0, 0]}>
                {chartData.map((entry, idx) => (
                  <Cell key={idx} fill={entry.color} />
                ))}
              </Bar>
            </BarChart>
          </ResponsiveContainer>
        </div>
      </div>
    </div>
  );
};
