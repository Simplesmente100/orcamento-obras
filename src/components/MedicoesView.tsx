import { ConfirmDialog, type ConfirmDialogState } from "./ConfirmDialog";
import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CalendarSync,
  CheckCircle2,
  ClipboardList,
  Clock,
  FileSpreadsheet,
  FileText,
  History,
  Lock,
  MessageSquare,
  Plus,
  RotateCcw,
  Scale,
  Send,
  Trash2,
  TrendingUp,
  XCircle,
} from "lucide-react";
import { ContractAdditivesPanel } from "./ContractAdditivesPanel";
import type { MeasurementBulletin } from "../types";
import { useApp } from "../context/AppContext";
import {
  approveMeasurementBulletin,
  calculateApprovedAccumulated,
  calculateBulletin,
  canApproveMeasurement,
  canEditMeasurement,
  createMeasurementBulletin,
  getMeasurementStatus,
  isMeasurementEditable,
  MEASUREMENT_ACTION_LABELS,
  MEASUREMENT_STATUS_META,
  normalizeMeasurementsList,
  rejectMeasurementBulletin,
  reopenMeasurementBulletin,
  submitMeasurementBulletin,
  syncMeasurementsToMsProjectSchedule,
  updateMeasurementEntry,
  updateMeasurementMeta,
} from "../lib/measurements";
import {
  exportMeasurementBulletinExcel,
  exportMeasurementBulletinPdf,
} from "../lib/exportMeasurement";
import { d, Decimal, formatBRL, formatNumber } from "../lib/decimal";

function formatDateTimeBr(iso?: string | null): string {
  if (!iso) return "—";
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  return dt.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export const MedicoesView: React.FC = () => {
  const {
    activeBudget,
    updateBudget,
    allBases,
    company,
    currentRole,
    currentUserEmail,
    saas,
    logAudit,
  } = useApp();

  const actorName = useMemo(() => {
    const cloudName = saas.cloudSession?.fullName?.trim();
    if (cloudName) return cloudName;
    const localName = saas.localUserName?.trim();
    if (localName) return localName;
    return currentUserEmail || activeBudget.responsavelTecnico || "Usuário";
  }, [saas.cloudSession, saas.localUserName, currentUserEmail, activeBudget.responsavelTecnico]);

  const ordered = useMemo(
    () =>
      normalizeMeasurementsList(activeBudget.measurements).sort(
        (a, b) => a.number - b.number || a.id.localeCompare(b.id)
      ),
    [activeBudget.measurements]
  );

  const [subTab, setSubTab] = useState<"boletins" | "aditivos" | "incc">("boletins");
  const [selectedId, setSelectedId] = useState<string>(ordered[ordered.length - 1]?.id ?? "");
  const [inputMode, setInputMode] = useState<"qty" | "pct">("qty");
  const [showItemNotes, setShowItemNotes] = useState<boolean>(false);
  const [rejectModalOpen, setRejectModalOpen] = useState<boolean>(false);
  const [rejectionReasonDraft, setRejectionReasonDraft] = useState<string>("");
  const [confirmState, setConfirmState] = useState<ConfirmDialogState | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "error" | "info"; text: string } | null>(
    null
  );
  const [exportingExcel, setExportingExcel] = useState<boolean>(false);

  const currentId = ordered.some((b) => b.id === selectedId)
    ? selectedId
    : ordered[ordered.length - 1]?.id ?? "";

  const bulletinCalc = useMemo(
    () => (currentId ? calculateBulletin(activeBudget, currentId, allBases) : null),
    [activeBudget, currentId, allBases]
  );

  const approvedGlobal = useMemo(
    () => calculateApprovedAccumulated(activeBudget, allBases),
    [activeBudget, allBases]
  );

  const historySummaries = useMemo(() => {
    return ordered.map((b) => ({
      bulletin: b,
      summary: calculateBulletin(activeBudget, b.id, allBases),
    }));
  }, [ordered, activeBudget, allBases]);

  const canEditRole = canEditMeasurement(currentRole);
  const canApproveRole = canApproveMeasurement(currentRole);
  const isEditable = Boolean(
    bulletinCalc && canEditRole && isMeasurementEditable(bulletinCalc.bulletin)
  );

  const replaceBulletin = (updated: MeasurementBulletin) => {
    const normalized = normalizeMeasurementsList(activeBudget.measurements);
    updateBudget({
      ...activeBudget,
      measurements: normalized.map((bm) => (bm.id === updated.id ? updated : bm)),
    });
  };

  const handleCreateBulletin = () => {
    if (!canEditRole) {
      setFeedback({ type: "error", text: "Seu perfil não tem permissão para criar medições." });
      return;
    }
    const nb = createMeasurementBulletin(activeBudget, {
      actor: actorName,
      responsible: activeBudget.responsavelTecnico || actorName,
    });
    updateBudget({
      ...activeBudget,
      measurements: [...normalizeMeasurementsList(activeBudget.measurements), nb],
    });
    setSelectedId(nb.id);
    logAudit("measurement.create", "measurement", `Medição nº ${nb.number} criada em rascunho`, nb.id);
    setFeedback({ type: "success", text: `Medição nº ${nb.number} criada em rascunho.` });
  };

  const handleDeleteBulletin = (id: string) => {
    const target = ordered.find((b) => b.id === id);
    if (!target) return;
    if (getMeasurementStatus(target) === "APPROVED") {
      setFeedback({
        type: "error",
        text: "Medição aprovada é imutável e não pode ser excluída.",
      });
      return;
    }
    setConfirmState({
      title: "Excluir boletim de medição",
      message: `Excluir a Medição nº ${target.number} (${target.title})?`,
      confirmLabel: "Excluir medição",
      tone: "danger",
      onConfirm: () => {
        updateBudget({
          ...activeBudget,
          measurements: normalizeMeasurementsList(activeBudget.measurements).filter((b) => b.id !== id),
        });
        logAudit("measurement.delete", "measurement", `Medição nº ${target.number} excluída`, id);
        setFeedback({ type: "info", text: `Medição nº ${target.number} excluída.` });
      },
    });
  };

  const handleEntryQtyChange = (itemId: string, qtyStr: string) => {
    if (!bulletinCalc || !isEditable) return;
    const res = updateMeasurementEntry(bulletinCalc.bulletin, itemId, qtyStr, actorName);
    if (!res.ok || !res.bulletin) {
      setFeedback({ type: "error", text: res.error || "Não foi possível alterar o item." });
      return;
    }
    replaceBulletin(res.bulletin);
  };

  const handleEntryPctChange = (itemId: string, contractedQty: Decimal, pctStr: string) => {
    if (!bulletinCalc || !isEditable) return;
    const cleaned = pctStr.replace(",", ".").trim();
    if (cleaned === "" || cleaned === "-") {
      handleEntryQtyChange(itemId, cleaned === "-" ? "-" : "0");
      return;
    }
    const pctDec = d(cleaned);
    const qtyDec = contractedQty
      .mul(pctDec)
      .div(100)
      .toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
    handleEntryQtyChange(itemId, qtyDec.toString());
  };

  const handleEntryNoteChange = (itemId: string, currentQtyStr: string, note: string) => {
    if (!bulletinCalc || !isEditable) return;
    const res = updateMeasurementEntry(bulletinCalc.bulletin, itemId, currentQtyStr, actorName, note);
    if (res.ok && res.bulletin) {
      replaceBulletin(res.bulletin);
    }
  };

  const handleMeasure100Item = (itemId: string, availableBalanceQty: Decimal) => {
    if (!bulletinCalc || !isEditable) return;
    const targetQty = availableBalanceQty.gt(0)
      ? availableBalanceQty.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toString()
      : "0";
    handleEntryQtyChange(itemId, targetQty);
  };

  const handleMeasure100Stage = (stageId: string) => {
    if (!bulletinCalc || !isEditable) return;
    const stageSummary = bulletinCalc.stageSummaries.find((s) => s.stageId === stageId);
    if (!stageSummary) return;
    let current = bulletinCalc.bulletin;
    for (const row of stageSummary.rows) {
      const targetQty = row.availableBalanceQty.gt(0)
        ? row.availableBalanceQty.toDecimalPlaces(4, Decimal.ROUND_HALF_UP).toString()
        : "0";
      const res = updateMeasurementEntry(current, row.computed.item.id, targetQty, actorName);
      if (res.ok && res.bulletin) {
        current = res.bulletin;
      }
    }
    replaceBulletin(current);
    setFeedback({
      type: "success",
      text: `100% do saldo aplicado na etapa ${stageSummary.stageCode} — ${stageSummary.stageName}.`,
    });
  };

  const handleMetaChange = (
    patch: Partial<
      Pick<
        MeasurementBulletin,
        "title" | "date" | "periodStart" | "periodEnd" | "responsible" | "notes"
      >
    >
  ) => {
    if (!bulletinCalc || !isEditable) return;
    const res = updateMeasurementMeta(bulletinCalc.bulletin, patch, actorName);
    if (res.ok && res.bulletin) {
      replaceBulletin(res.bulletin);
    }
  };

  const handleSubmit = () => {
    if (!bulletinCalc) return;
    const res = submitMeasurementBulletin(
      activeBudget,
      bulletinCalc.bulletin.id,
      actorName,
      currentRole,
      allBases
    );
    if (!res.ok || !res.bulletin) {
      setFeedback({ type: "error", text: res.error || "Não foi possível enviar." });
      return;
    }
    replaceBulletin(res.bulletin);
    logAudit(
      "measurement.submit",
      "measurement",
      `Medição nº ${res.bulletin.number} enviada para aprovação`,
      res.bulletin.id
    );
    setFeedback({
      type: "success",
      text: `Medição nº ${res.bulletin.number} enviada para aprovação.`,
    });
  };

  const handleApprove = () => {
    if (!bulletinCalc) return;
    const res = approveMeasurementBulletin(
      activeBudget,
      bulletinCalc.bulletin.id,
      actorName,
      currentRole,
      undefined,
      allBases
    );
    if (!res.ok || !res.bulletin) {
      setFeedback({ type: "error", text: res.error || "Não foi possível aprovar." });
      return;
    }
    replaceBulletin(res.bulletin);
    logAudit(
      "measurement.approve",
      "measurement",
      `Medição nº ${res.bulletin.number} aprovada por ${actorName}`,
      res.bulletin.id
    );
    setFeedback({
      type: "success",
      text: `Medição nº ${res.bulletin.number} aprovada! Ela agora compõe o acumulado oficial e está bloqueada para edição.`,
    });
  };

  const handleConfirmReject = () => {
    if (!bulletinCalc) return;
    const res = rejectMeasurementBulletin(
      bulletinCalc.bulletin,
      actorName,
      currentRole,
      rejectionReasonDraft
    );
    if (!res.ok || !res.bulletin) {
      setFeedback({ type: "error", text: res.error || "Informe o motivo da rejeição." });
      return;
    }
    replaceBulletin(res.bulletin);
    setRejectModalOpen(false);
    setRejectionReasonDraft("");
    logAudit(
      "measurement.reject",
      "measurement",
      `Medição nº ${res.bulletin.number} rejeitada: ${res.bulletin.rejectionReason}`,
      res.bulletin.id
    );
    setFeedback({
      type: "info",
      text: `Medição nº ${res.bulletin.number} rejeitada. Ela pode ser reaberta como rascunho para ajustes.`,
    });
  };

  const handleReopen = () => {
    if (!bulletinCalc) return;
    const res = reopenMeasurementBulletin(bulletinCalc.bulletin, actorName, currentRole);
    if (!res.ok || !res.bulletin) {
      setFeedback({ type: "error", text: res.error || "Não foi possível reabrir." });
      return;
    }
    replaceBulletin(res.bulletin);
    logAudit(
      "measurement.reopen",
      "measurement",
      `Medição nº ${res.bulletin.number} reaberta como rascunho`,
      res.bulletin.id
    );
    setFeedback({
      type: "info",
      text: `Medição nº ${res.bulletin.number} reaberta como rascunho para edição.`,
    });
  };

  const handleExportPdf = () => {
    if (!bulletinCalc) return;
    try {
      exportMeasurementBulletinPdf(activeBudget, bulletinCalc.bulletin.id, company, allBases);
      setFeedback({
        type: "success",
        text: `Boletim de Medição nº ${bulletinCalc.bulletin.number} exportado em PDF.`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text: `Falha ao gerar PDF: ${err instanceof Error ? err.message : String(err)}`,
      });
    }
  };

  const handleExportExcel = async () => {
    if (!bulletinCalc) return;
    setExportingExcel(true);
    try {
      await exportMeasurementBulletinExcel(activeBudget, bulletinCalc.bulletin.id, company, allBases);
      setFeedback({
        type: "success",
        text: `Boletim de Medição nº ${bulletinCalc.bulletin.number} exportado em Excel (.xlsx).`,
      });
    } catch (err) {
      setFeedback({
        type: "error",
        text: `Falha ao gerar Excel: ${err instanceof Error ? err.message : String(err)}`,
      });
    } finally {
      setExportingExcel(false);
    }
  };

  const handleSyncToSchedule = () => {
    if (!canEditRole) {
      setFeedback({ type: "error", text: "Seu perfil não tem permissão para atualizar o cronograma." });
      return;
    }
    const res = syncMeasurementsToMsProjectSchedule(activeBudget, allBases);
    if (!res.ok || !res.schedule) {
      setFeedback({ type: "error", text: res.error || "Não foi possível sincronizar." });
      return;
    }
    updateBudget({
      ...activeBudget,
      msProjectSchedule: res.schedule,
    });
    logAudit(
      "measurement.sync_schedule",
      "schedule",
      `Cronograma MS Project atualizado com acumulado aprovado (${res.updatedCount} tarefa(s) alterada(s) de ${res.itemsMatched} vinculada(s))`,
      activeBudget.id
    );
    setFeedback({
      type: "success",
      text:
        res.itemsMatched === 0
          ? "Nenhuma tarefa do cronograma está vinculada a itens do orçamento (budgetItemId)."
          : `Cronograma atualizado com medições aprovadas: ${res.updatedCount} de ${res.itemsMatched} tarefa(s) sincronizada(s). A Curva S "Realizado" já reflete o avanço.`,
    });
  };

  return (
    <div className="space-y-5">
      {/* Sub-tabs: Boletins | Aditivos Contratuais | Reajustamento INCC */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2.5">
        <div className="flex flex-wrap gap-1.5">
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
            Aditivos Contratuais ({(activeBudget.additives ?? []).length})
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
            Reajustamento INCC-DI
          </button>
        </div>

        {subTab === "boletins" && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={handleSyncToSchedule}
              disabled={!canEditRole}
              title="Atualiza o % concluído das tarefas do Cronograma MS Project vinculadas aos itens usando o acumulado aprovado"
              className="px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-50 disabled:opacity-50 flex items-center gap-1.5 transition-colors"
            >
              <CalendarSync className="w-3.5 h-3.5" />
              Sincronizar % com Cronograma
            </button>
            <button
              onClick={handleCreateBulletin}
              disabled={!canEditRole}
              className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 disabled:opacity-50 flex items-center gap-1.5 shadow-sm transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Nova Medição
            </button>
          </div>
        )}
      </div>

      {subTab === "aditivos" && <ContractAdditivesPanel mode="aditivos" />}
      {subTab === "incc" && <ContractAdditivesPanel mode="incc" />}

      {subTab === "boletins" && (
        <>
          {/* Feedback banner */}
          {feedback && (
            <div
              className={`rounded-lg border px-4 py-2.5 text-xs flex items-center justify-between gap-3 ${
                feedback.type === "success"
                  ? "bg-emerald-50 border-emerald-200 text-emerald-800"
                  : feedback.type === "error"
                    ? "bg-rose-50 border-rose-200 text-rose-800"
                    : "bg-blue-50 border-blue-200 text-blue-800"
              }`}
            >
              <span>{feedback.text}</span>
              <button
                onClick={() => setFeedback(null)}
                className="text-xs font-semibold opacity-70 hover:opacity-100"
              >
                Fechar
              </button>
            </div>
          )}

          {/* Resumo Global Aprovado */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
              <p className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                Contrato Total (c/ BDI)
              </p>
              <p className="text-lg font-bold text-slate-900 mt-1">
                {formatBRL(approvedGlobal.totalContracted)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {ordered.length} medição(ões) registrada(s) • {approvedGlobal.approvedBulletinCount} aprovada(s)
              </p>
            </div>

            <div className="bg-white rounded-xl border border-emerald-200 p-4 shadow-sm">
              <p className="text-[11px] font-medium text-emerald-700 uppercase tracking-wide">
                Acumulado Aprovado
              </p>
              <p className="text-lg font-bold text-emerald-700 mt-1">
                {formatBRL(approvedGlobal.totalApproved)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Somente boletins com status Aprovada
              </p>
            </div>

            <div className="bg-white rounded-xl border border-slate-200 p-4 shadow-sm">
              <p className="text-[11px] font-medium text-slate-500 uppercase tracking-wide">
                Saldo Contratual Aprovado
              </p>
              <p className="text-lg font-bold text-slate-900 mt-1">
                {formatBRL(approvedGlobal.totalBalance)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Disponível para novas medições
              </p>
            </div>

            <div className="bg-white rounded-xl border border-blue-200 p-4 shadow-sm">
              <div className="flex items-center justify-between">
                <p className="text-[11px] font-medium text-blue-700 uppercase tracking-wide">
                  % Executado Oficial
                </p>
                <span className="text-sm font-bold text-blue-700">
                  {formatNumber(approvedGlobal.executedPercent, 2)}%
                </span>
              </div>
              <div className="w-full h-2.5 bg-slate-100 rounded-full overflow-hidden mt-2.5">
                <div
                  className="h-full bg-blue-600 rounded-full transition-all"
                  style={{
                    width: `${Math.min(100, Math.max(0, approvedGlobal.executedPercent.toNumber()))}%`,
                  }}
                />
              </div>
              <p className="text-[11px] text-slate-500 mt-1.5">
                Base oficial para Curva S Realizado
              </p>
            </div>
          </div>

          {/* Lista / Histórico de Medições */}
          <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-bold text-slate-800 flex items-center gap-2">
                <History className="w-4 h-4 text-blue-600" />
                Histórico de Medições
              </h3>
              <span className="text-xs text-slate-500">
                Clique em uma medição para lançar, revisar ou exportar o boletim
              </span>
            </div>

            {historySummaries.length === 0 ? (
              <div className="p-8 text-center text-slate-500 text-sm">
                Nenhuma medição lançada ainda. Clique em <strong>Nova Medição</strong> para começar.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-semibold">Medição</th>
                      <th className="text-left px-3 py-2.5 font-semibold">Período</th>
                      <th className="text-left px-3 py-2.5 font-semibold">Responsável</th>
                      <th className="text-left px-3 py-2.5 font-semibold">Status</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Valor Período</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Acumulado</th>
                      <th className="text-right px-3 py-2.5 font-semibold">% Exec.</th>
                      <th className="text-right px-4 py-2.5 font-semibold">Ações</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {historySummaries.map(({ bulletin, summary }) => {
                      const status = getMeasurementStatus(bulletin);
                      const statusMeta = MEASUREMENT_STATUS_META[status];
                      const isSelected = bulletin.id === currentId;
                      return (
                        <tr
                          key={bulletin.id}
                          onClick={() => setSelectedId(bulletin.id)}
                          className={`cursor-pointer transition-colors ${
                            isSelected ? "bg-blue-50/70" : "hover:bg-slate-50"
                          }`}
                        >
                          <td className="px-4 py-2.5 font-semibold text-slate-900">
                            <span className="inline-block text-blue-700 mr-1.5">
                              #{String(bulletin.number).padStart(2, "0")}
                            </span>
                            {bulletin.title}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600 whitespace-nowrap">
                            {bulletin.periodStart} a {bulletin.periodEnd}
                          </td>
                          <td className="px-3 py-2.5 text-slate-600">
                            {bulletin.responsible || "—"}
                          </td>
                          <td className="px-3 py-2.5">
                            <span
                              className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold border ${statusMeta.badgeClass}`}
                            >
                              {status === "APPROVED" && <Lock className="w-3 h-3" />}
                              {statusMeta.label}
                            </span>
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold text-slate-900 whitespace-nowrap">
                            {summary ? formatBRL(summary.totalCurrent) : "—"}
                          </td>
                          <td className="px-3 py-2.5 text-right text-slate-700 whitespace-nowrap">
                            {summary ? formatBRL(summary.totalAccumulated) : "—"}
                          </td>
                          <td className="px-3 py-2.5 text-right font-semibold text-blue-700 whitespace-nowrap">
                            {summary ? `${formatNumber(summary.executedPercent, 2)}%` : "—"}
                          </td>
                          <td
                            className="px-4 py-2.5 text-right whitespace-nowrap"
                            onClick={(e) => e.stopPropagation()}
                          >
                            {canEditRole && status !== "APPROVED" && (
                              <button
                                onClick={() => handleDeleteBulletin(bulletin.id)}
                                title="Excluir medição"
                                className="p-1.5 rounded-md text-slate-400 hover:text-rose-600 hover:bg-rose-50 transition-colors"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          {/* Detalhe & Lançamento da Medição Selecionada */}
          {bulletinCalc && (
            <div className="bg-white rounded-xl border border-slate-200 shadow-sm overflow-hidden">
              {/* Barra superior de Status, Fluxo e Exportação */}
              <div className="px-5 py-4 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <span className="text-base font-bold text-slate-900">
                    Medição nº {bulletinCalc.bulletin.number}
                  </span>
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full text-xs font-semibold border ${
                      MEASUREMENT_STATUS_META[bulletinCalc.status].badgeClass
                    }`}
                  >
                    {bulletinCalc.status === "APPROVED" && <Lock className="w-3.5 h-3.5" />}
                    {bulletinCalc.status === "SUBMITTED" && <Clock className="w-3.5 h-3.5" />}
                    {bulletinCalc.status === "REJECTED" && <XCircle className="w-3.5 h-3.5" />}
                    {MEASUREMENT_STATUS_META[bulletinCalc.status].label}
                  </span>
                  {bulletinCalc.status === "APPROVED" && (
                    <span className="text-xs text-emerald-700 font-medium">
                      Somente leitura • Aprovada por {bulletinCalc.bulletin.approvedBy || "—"} em{" "}
                      {formatDateTimeBr(bulletinCalc.bulletin.approvedAt)}
                    </span>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  {/* Ações de Workflow */}
                  {bulletinCalc.status === "DRAFT" && canEditRole && (
                    <button
                      onClick={handleSubmit}
                      disabled={!bulletinCalc.canSubmit}
                      title={
                        bulletinCalc.hasValidationErrors
                          ? "Corrija os itens com quantidade negativa ou acima do saldo antes de enviar"
                          : "Enviar medição para aprovação"
                      }
                      className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50 disabled:cursor-not-allowed flex items-center gap-1.5 shadow-sm transition-colors"
                    >
                      <Send className="w-3.5 h-3.5" />
                      Enviar para Aprovação
                    </button>
                  )}

                  {bulletinCalc.status === "SUBMITTED" && (
                    <>
                      {canApproveRole ? (
                        <>
                          <button
                            onClick={handleApprove}
                            disabled={bulletinCalc.hasValidationErrors}
                            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 flex items-center gap-1.5 shadow-sm transition-colors"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" />
                            Aprovar Medição
                          </button>
                          <button
                            onClick={() => {
                              setRejectionReasonDraft("");
                              setRejectModalOpen(true);
                            }}
                            className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 flex items-center gap-1.5 shadow-sm transition-colors"
                          >
                            <XCircle className="w-3.5 h-3.5" />
                            Rejeitar
                          </button>
                        </>
                      ) : (
                        <span className="text-xs text-amber-700 bg-amber-50 border border-amber-200 px-2.5 py-1.5 rounded-lg">
                          Perfil ({currentRole}) sem permissão para aprovar/rejeitar
                        </span>
                      )}
                      {canEditRole && (
                        <button
                          onClick={handleReopen}
                          className="px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-300 text-slate-700 hover:bg-slate-100 flex items-center gap-1.5"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          Voltar p/ Rascunho
                        </button>
                      )}
                    </>
                  )}

                  {bulletinCalc.status === "REJECTED" && canEditRole && (
                    <button
                      onClick={handleReopen}
                      className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-blue-600 text-white hover:bg-blue-700 flex items-center gap-1.5 shadow-sm transition-colors"
                    >
                      <RotateCcw className="w-3.5 h-3.5" />
                      Reabrir como Rascunho
                    </button>
                  )}

                  {/* Exportações do Boletim */}
                  <button
                    onClick={handleExportPdf}
                    className="px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-100 flex items-center gap-1.5 transition-colors"
                  >
                    <FileText className="w-3.5 h-3.5 text-rose-600" />
                    Boletim PDF
                  </button>
                  <button
                    onClick={handleExportExcel}
                    disabled={exportingExcel}
                    className="px-3 py-2 rounded-lg text-xs font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-100 disabled:opacity-50 flex items-center gap-1.5 transition-colors"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-600" />
                    {exportingExcel ? "Gerando..." : "Boletim Excel"}
                  </button>
                </div>
              </div>

              {/* Alerta de Motivo de Rejeição */}
              {bulletinCalc.status === "REJECTED" && bulletinCalc.bulletin.rejectionReason && (
                <div className="mx-5 mt-4 rounded-lg bg-rose-50 border border-rose-200 p-3.5 text-xs text-rose-900">
                  <div className="font-bold flex items-center gap-1.5 text-rose-700">
                    <XCircle className="w-4 h-4" />
                    Medição Rejeitada por {bulletinCalc.bulletin.rejectedBy || "Aprovador"} em{" "}
                    {formatDateTimeBr(bulletinCalc.bulletin.rejectedAt)}
                  </div>
                  <p className="mt-1">
                    <strong>Motivo:</strong> {bulletinCalc.bulletin.rejectionReason}
                  </p>
                </div>
              )}

              {/* Alerta de Erros de Validação (Saldo / Negativo) */}
              {bulletinCalc.hasValidationErrors && (
                <div className="mx-5 mt-4 rounded-lg bg-rose-50 border border-rose-300 p-3.5 text-xs text-rose-900">
                  <div className="font-bold flex items-center gap-1.5 text-rose-700">
                    <AlertTriangle className="w-4 h-4" />
                    Envio bloqueado: {bulletinCalc.validationIssues.length} item(ns) com inconsistência
                  </div>
                  <ul className="mt-1.5 list-disc list-inside space-y-0.5">
                    {bulletinCalc.validationIssues.slice(0, 5).map((issue) => (
                      <li key={issue.itemId}>
                        <strong>{issue.itemCode}</strong> — {issue.message}
                      </li>
                    ))}
                    {bulletinCalc.validationIssues.length > 5 && (
                      <li>... e mais {bulletinCalc.validationIssues.length - 5} item(ns).</li>
                    )}
                  </ul>
                </div>
              )}

              {/* Formulário de Metadados */}
              <div className="p-5 grid grid-cols-1 md:grid-cols-6 gap-3 border-b border-slate-100">
                <div className="md:col-span-2">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Título da Medição
                  </label>
                  <input
                    type="text"
                    value={bulletinCalc.bulletin.title}
                    disabled={!isEditable}
                    onChange={(e) => handleMetaChange({ title: e.target.value })}
                    aria-label="Título do boletim de medição"
                      className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 disabled:bg-slate-50 disabled:text-slate-700"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Início do Período
                  </label>
                  <input
                    type="date"
                    value={bulletinCalc.bulletin.periodStart}
                    disabled={!isEditable}
                    onChange={(e) => handleMetaChange({ periodStart: e.target.value })}
                    aria-label="Data de início do período de medição"
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Fim do Período
                  </label>
                  <input
                    type="date"
                    value={bulletinCalc.bulletin.periodEnd}
                    disabled={!isEditable}
                    onChange={(e) => handleMetaChange({ periodEnd: e.target.value })}
                    aria-label="Data de fim do período de medição"
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Data de Emissão
                  </label>
                  <input
                    type="date"
                    value={bulletinCalc.bulletin.date}
                    disabled={!isEditable}
                    onChange={(e) => handleMetaChange({ date: e.target.value })}
                    aria-label="Data de emissão do boletim de medição"
                    className="w-full px-2.5 py-1.5 text-xs rounded-lg border border-slate-300 disabled:bg-slate-50"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Responsável pela Medição
                  </label>
                  <input
                    type="text"
                    value={bulletinCalc.bulletin.responsible ?? ""}
                    disabled={!isEditable}
                    placeholder="Nome do engenheiro/fiscal"
                    onChange={(e) => handleMetaChange({ responsible: e.target.value })}
                    aria-label="Responsável técnico da medição"
                    className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 disabled:bg-slate-50"
                  />
                </div>
                <div className="md:col-span-6">
                  <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                    Observações Gerais do Boletim
                  </label>
                  <input
                    type="text"
                    value={bulletinCalc.bulletin.notes}
                    disabled={!isEditable}
                    placeholder="Ex.: Serviços conferidos em campo conforme RDO e projeto executivo."
                    onChange={(e) => handleMetaChange({ notes: e.target.value })}
                    aria-label="Observações gerais do boletim de medição"
                    className="w-full px-3 py-1.5 text-xs rounded-lg border border-slate-300 disabled:bg-slate-50"
                  />
                </div>
              </div>

              {/* KPIs desta Medição */}
              <div className="px-5 py-3 bg-slate-50/70 border-b border-slate-200 grid grid-cols-2 sm:grid-cols-5 gap-3 text-xs">
                <div>
                  <span className="text-slate-500 block text-[11px]">Acum. Anterior (Aprov.)</span>
                  <strong className="text-slate-800 text-sm">
                    {formatBRL(bulletinCalc.totalPrevious)}
                  </strong>
                </div>
                <div>
                  <span className="text-blue-700 block text-[11px] font-semibold">
                    Medido no Período (c/ BDI)
                  </span>
                  <strong className="text-blue-700 text-sm">
                    {formatBRL(bulletinCalc.totalCurrent)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block text-[11px]">Acumulado Atual</span>
                  <strong className="text-slate-900 text-sm">
                    {formatBRL(bulletinCalc.totalAccumulated)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block text-[11px]">Saldo Contratual</span>
                  <strong className="text-slate-900 text-sm">
                    {formatBRL(bulletinCalc.totalBalance)}
                  </strong>
                </div>
                <div>
                  <span className="text-slate-500 block text-[11px]">% Executado (Período / Acum.)</span>
                  <strong className="text-slate-900 text-sm">
                    +{formatNumber(bulletinCalc.periodPercent, 2)}% /{" "}
                    {formatNumber(bulletinCalc.executedPercent, 2)}%
                  </strong>
                </div>
              </div>

              {/* Controles de Entrada da Tabela */}
              <div className="px-5 py-3 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span className="text-xs font-semibold text-slate-600">Lançar por:</span>
                  <div className="inline-flex rounded-lg border border-slate-200 overflow-hidden text-xs">
                    <button
                      onClick={() => setInputMode("qty")}
                      className={`px-3 py-1.5 font-semibold transition-colors ${
                        inputMode === "qty"
                          ? "bg-blue-600 text-white"
                          : "bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      Quantidade
                    </button>
                    <button
                      onClick={() => setInputMode("pct")}
                      className={`px-3 py-1.5 font-semibold transition-colors ${
                        inputMode === "pct"
                          ? "bg-blue-600 text-white"
                          : "bg-white text-slate-700 hover:bg-slate-50"
                      }`}
                    >
                      % do Item
                    </button>
                  </div>
                </div>

                <button
                  onClick={() => setShowItemNotes((v) => !v)}
                  className={`px-3 py-1.5 rounded-lg text-xs font-medium border flex items-center gap-1.5 transition-colors ${
                    showItemNotes
                      ? "bg-blue-50 border-blue-200 text-blue-700"
                      : "bg-white border-slate-200 text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  <MessageSquare className="w-3.5 h-3.5" />
                  {showItemNotes ? "Ocultar obs. por item" : "Observações por item"}
                </button>
              </div>

              {/* Planilha de Itens por Etapa */}
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-900 text-white">
                    <tr>
                      <th className="text-left px-3 py-2.5 font-semibold">Código</th>
                      <th className="text-left px-3 py-2.5 font-semibold min-w-[220px]">Serviço</th>
                      <th className="text-center px-2 py-2.5 font-semibold">Und</th>
                      <th className="text-right px-2.5 py-2.5 font-semibold">Qtd Contr.</th>
                      <th className="text-right px-2.5 py-2.5 font-semibold">Acum. Ant.</th>
                      <th className="text-right px-2.5 py-2.5 font-semibold min-w-[140px]">
                        {inputMode === "qty" ? "Medido Período (Qtd)" : "Medido Período (%)"}
                      </th>
                      <th className="text-right px-2.5 py-2.5 font-semibold">Acum. Atual</th>
                      <th className="text-right px-2.5 py-2.5 font-semibold">Saldo Qtd</th>
                      <th className="text-right px-2.5 py-2.5 font-semibold">% Exec.</th>
                      <th className="text-right px-2.5 py-2.5 font-semibold">P. Unit c/ BDI</th>
                      <th className="text-right px-3 py-2.5 font-semibold">Valor Período</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {bulletinCalc.stageSummaries.map((st) => (
                      <React.Fragment key={st.stageId}>
                        <tr className="bg-blue-50/90 font-semibold text-slate-900">
                          <td colSpan={8} className="px-3 py-2">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                              <span>
                                {st.stageCode} — {st.stageName}
                              </span>
                              {isEditable && (
                                <button
                                  onClick={() => handleMeasure100Stage(st.stageId)}
                                  className="text-[11px] px-2 py-0.5 rounded bg-white border border-blue-200 text-blue-700 hover:bg-blue-100 font-semibold"
                                >
                                  Medir 100% do saldo da etapa
                                </button>
                              )}
                            </div>
                          </td>
                          <td className="px-2.5 py-2 text-right text-blue-800">
                            {formatNumber(st.executedPercent, 1)}%
                          </td>
                          <td className="px-2.5 py-2 text-right text-slate-700 text-[11px]">
                            Subtotal:
                          </td>
                          <td className="px-3 py-2 text-right text-blue-800 whitespace-nowrap">
                            {formatBRL(st.totalCurrent)}
                          </td>
                        </tr>

                        {st.rows.map((row) => {
                          const itemId = row.computed.item.id;
                          const rawQty = bulletinCalc.bulletin.entries[itemId] ?? "";
                          const hasErr = Boolean(row.validationError);
                          return (
                            <tr
                              key={itemId}
                              className={hasErr ? "bg-rose-50/80" : "hover:bg-slate-50/70"}
                            >
                              <td className="px-3 py-2 font-mono text-[11px] text-slate-600 align-top">
                                {row.computed.item.code}
                              </td>
                              <td className="px-3 py-2 text-slate-800 align-top">
                                <div>{row.computed.item.description}</div>
                                {hasErr && (
                                  <div className="text-[11px] text-rose-700 font-semibold mt-0.5 flex items-center gap-1">
                                    <AlertTriangle className="w-3 h-3 shrink-0" />
                                    {row.validationError}
                                  </div>
                                )}
                                {(showItemNotes || row.itemNote) && (
                                  <input
                                    type="text"
                                    value={row.itemNote}
                                    disabled={!isEditable}
                                    placeholder="Observação do item (opcional)..."
                                    onChange={(e) =>
                                      handleEntryNoteChange(itemId, rawQty || "0", e.target.value)
                                    }
                                    className="mt-1 w-full px-2 py-1 text-[11px] rounded border border-slate-200 bg-white disabled:bg-slate-50 text-slate-700"
                                  />
                                )}
                              </td>
                              <td className="px-2 py-2 text-center text-slate-600 align-top">
                                {row.computed.item.unit}
                              </td>
                              <td className="px-2.5 py-2 text-right text-slate-700 align-top whitespace-nowrap">
                                {formatNumber(row.contractedQty, 2)}
                              </td>
                              <td className="px-2.5 py-2 text-right text-slate-600 align-top whitespace-nowrap">
                                {formatNumber(row.previousQty, 2)}
                              </td>
                              <td className="px-2.5 py-1.5 text-right align-top">
                                <div className="flex items-center justify-end gap-1">
                                  {inputMode === "qty" ? (
                                    <input
                                      type="number"
                                      step="any"
                                      disabled={!isEditable}
                                      value={rawQty}
                                      placeholder="0"
                                      onChange={(e) => handleEntryQtyChange(itemId, e.target.value)}
                                      className={`w-24 px-2 py-1 text-right text-xs rounded border font-semibold ${
                                        hasErr
                                          ? "border-rose-400 bg-rose-50 text-rose-800"
                                          : "border-slate-300 bg-white text-slate-900"
                                      } disabled:bg-slate-50 disabled:text-slate-600`}
                                    />
                                  ) : (
                                    <div className="flex items-center gap-0.5">
                                      <input
                                        type="number"
                                        step="any"
                                        disabled={!isEditable}
                                        value={
                                          row.currentQty.eq(0)
                                            ? ""
                                            : row.periodPercent.toString()
                                        }
                                        placeholder="0"
                                        onChange={(e) =>
                                          handleEntryPctChange(
                                            itemId,
                                            row.contractedQty,
                                            e.target.value
                                          )
                                        }
                                        className={`w-20 px-2 py-1 text-right text-xs rounded border font-semibold ${
                                          hasErr
                                            ? "border-rose-400 bg-rose-50 text-rose-800"
                                            : "border-slate-300 bg-white text-slate-900"
                                        } disabled:bg-slate-50 disabled:text-slate-600`}
                                      />
                                      <span className="text-[11px] text-slate-500">%</span>
                                    </div>
                                  )}
                                  {isEditable && row.availableBalanceQty.gt(0) && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleMeasure100Item(itemId, row.availableBalanceQty)
                                      }
                                      title={`Medir 100% do saldo (${formatNumber(row.availableBalanceQty, 2)} ${row.computed.item.unit})`}
                                      className="px-1.5 py-1 rounded text-[10px] font-bold bg-blue-50 text-blue-700 border border-blue-200 hover:bg-blue-100 whitespace-nowrap"
                                    >
                                      100%
                                    </button>
                                  )}
                                </div>
                                {inputMode === "pct" && !row.currentQty.eq(0) && (
                                  <div className="text-[10px] text-slate-500 mt-0.5">
                                    = {formatNumber(row.currentQty, 2)} {row.computed.item.unit}
                                  </div>
                                )}
                              </td>
                              <td className="px-2.5 py-2 text-right font-medium text-slate-800 align-top whitespace-nowrap">
                                {formatNumber(row.accumulatedQty, 2)}
                              </td>
                              <td
                                className={`px-2.5 py-2 text-right align-top whitespace-nowrap font-medium ${
                                  row.balanceQty.lt(0) ? "text-rose-700 font-bold" : "text-slate-700"
                                }`}
                              >
                                {formatNumber(row.balanceQty, 2)}
                              </td>
                              <td className="px-2.5 py-2 text-right font-semibold text-blue-700 align-top whitespace-nowrap">
                                {formatNumber(row.executedPercent, 1)}%
                              </td>
                              <td className="px-2.5 py-2 text-right text-slate-600 align-top whitespace-nowrap">
                                {formatBRL(row.unitPriceWithBdi)}
                              </td>
                              <td className="px-3 py-2 text-right font-bold text-slate-900 align-top whitespace-nowrap">
                                {formatBRL(row.currentValue)}
                              </td>
                            </tr>
                          );
                        })}
                      </React.Fragment>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="bg-slate-900 text-white font-bold">
                      <td colSpan={8} className="px-3 py-3 text-right">
                        TOTAL GERAL DA MEDIÇÃO Nº {bulletinCalc.bulletin.number} (COM BDI)
                      </td>
                      <td className="px-2.5 py-3 text-right">
                        {formatNumber(bulletinCalc.executedPercent, 2)}%
                      </td>
                      <td className="px-2.5 py-3 text-right whitespace-nowrap">
                        {formatBRL(bulletinCalc.totalAccumulated)}
                      </td>
                      <td className="px-3 py-3 text-right whitespace-nowrap text-blue-300">
                        {formatBRL(bulletinCalc.totalCurrent)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>

              {/* Trilha de Eventos da Medição */}
              <div className="p-5 bg-slate-50/60 border-t border-slate-200">
                <h4 className="text-xs font-bold text-slate-700 uppercase tracking-wide flex items-center gap-1.5 mb-3">
                  <History className="w-3.5 h-3.5 text-blue-600" />
                  Trilha de Eventos e Auditoria ({(bulletinCalc.bulletin.history ?? []).length})
                </h4>
                <div className="space-y-2">
                  {[...(bulletinCalc.bulletin.history ?? [])].reverse().map((ev) => (
                    <div
                      key={ev.id}
                      className="flex flex-wrap items-baseline justify-between gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2 text-xs"
                    >
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-semibold text-slate-900">
                          {MEASUREMENT_ACTION_LABELS[ev.action] ?? ev.action}
                        </span>
                        <span className="text-slate-500">por</span>
                        <span className="font-medium text-blue-700">{ev.actor}</span>
                        {ev.note && <span className="text-slate-600">— {ev.note}</span>}
                      </div>
                      <span className="text-[11px] text-slate-600 whitespace-nowrap">
                        {formatDateTimeBr(ev.timestamp)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            </div>
          )}

          {/* Modal de Motivo de Rejeição */}
          {rejectModalOpen && bulletinCalc && (
            <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
              <div className="bg-white rounded-xl border border-slate-200 shadow-xl max-w-md w-full p-5 space-y-4">
                <div className="flex items-center gap-2 text-rose-700 font-bold text-sm">
                  <XCircle className="w-5 h-5" />
                  Rejeitar Medição nº {bulletinCalc.bulletin.number}
                </div>
                <p className="text-xs text-slate-600">
                  Informe obrigatoriamente o motivo da rejeição. Ele ficará registrado na trilha de
                  auditoria e no boletim de medição.
                </p>
                <textarea
                  rows={3}
                  value={rejectionReasonDraft}
                  onChange={(e) => setRejectionReasonDraft(e.target.value)}
                  placeholder="Ex.: Quantidade do item 2.1 diverge do levantamento fotográfico do RDO."
                  className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-rose-500"
                />
                <div className="flex justify-end gap-2">
                  <button
                    onClick={() => setRejectModalOpen(false)}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold border border-slate-300 text-slate-700 hover:bg-slate-50"
                  >
                    Cancelar
                  </button>
                  <button
                    onClick={handleConfirmReject}
                    disabled={!rejectionReasonDraft.trim()}
                    className="px-3.5 py-2 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700 disabled:opacity-50"
                  >
                    Confirmar Rejeição
                  </button>
                </div>
              </div>
            </div>
          )}
        </>
      )}
      <ConfirmDialog state={confirmState} onClose={() => setConfirmState(null)} />
    </div>
  );
};
