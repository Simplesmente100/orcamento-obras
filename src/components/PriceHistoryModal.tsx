import React, { useEffect, useState } from "react";
import {
  AlertTriangle,
  ArrowRight,
  Clock,
  FileText,
  History,
  RotateCcw,
  Save,
  Tag,
  User,
  X,
} from "lucide-react";
import type { BudgetLineItem } from "../types";
import { formatBRL, tryDecimal } from "../lib/decimal";
import {
  buildDefaultReferenceSource,
  normalizePriceHistory,
} from "../lib/priceHistory";

interface PriceHistoryModalProps {
  open: boolean;
  stageName: string;
  item: BudgetLineItem | null;
  currentUserLabel: string;
  onClose: () => void;
  onApplyManualPrice: (params: {
    newPrice: string;
    justification: string;
    referenceSource: string;
  }) => void;
  onRestoreOfficialPrice: (params: {
    justification: string;
    referenceSource: string;
  }) => void;
}

const REFERENCE_PRESETS = [
  "Cotação fornecedor local",
  "Pesquisa de mercado (3 cotações)",
  "Nota fiscal recente da obra",
  "Acordo comercial / contrato",
];

function formatDateTimePtBr(iso: string): string {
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

export const PriceHistoryModal: React.FC<PriceHistoryModalProps> = ({
  open,
  stageName,
  item,
  currentUserLabel,
  onClose,
  onApplyManualPrice,
  onRestoreOfficialPrice,
}) => {
  const [priceInput, setPriceInput] = useState("");
  const [justification, setJustification] = useState("");
  const [referenceSource, setReferenceSource] = useState("");
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !item) return;
    setPriceInput(item.manualUnitPrice ?? item.baseUnitPrice ?? "");
    const history = normalizePriceHistory(item.priceHistory);
    const last = history.length > 0 ? history[history.length - 1] : null;
    setJustification(last?.action === "MANUAL_OVERRIDE" ? last.justification : "");
    setReferenceSource(
      last?.action === "MANUAL_OVERRIDE" && last.referenceSource
        ? last.referenceSource
        : "Cotação fornecedor local"
    );
    setErrorMsg(null);
  }, [open, item]);

  if (!open || !item) return null;

  const history = normalizePriceHistory(item.priceHistory).slice().reverse();
  const baseDec = tryDecimal(item.baseUnitPrice);
  const manualDec = tryDecimal(item.manualUnitPrice);
  const isManual = manualDec !== null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    const parsed = tryDecimal(priceInput.trim());
    if (parsed === null || !parsed.isFinite() || parsed.lt(0)) {
      setErrorMsg("Informe um preço unitário numérico maior ou igual a zero.");
      return;
    }
    if (!justification.trim()) {
      setErrorMsg("Informe a justificativa técnica para a alteração do preço manual.");
      return;
    }
    setErrorMsg(null);
    onApplyManualPrice({
      newPrice: parsed.toFixed(2),
      justification: justification.trim(),
      referenceSource: referenceSource.trim() || "Cotação / ajuste manual",
    });
    onClose();
  };

  const handleRestore = () => {
    onRestoreOfficialPrice({
      justification: "Restaurado para o preço oficial da base via histórico de preços",
      referenceSource: buildDefaultReferenceSource(item),
    });
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-xs">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 border-b border-slate-200 bg-slate-50 px-5 py-4">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1 rounded-md bg-indigo-100 px-2 py-0.5 text-xs font-bold text-indigo-800">
                <History className="h-3.5 w-3.5" />
                Controle de Preço Manual
              </span>
              <span className="rounded bg-slate-200 px-2 py-0.5 font-mono text-xs font-semibold text-slate-700">
                {item.source_key.toUpperCase()} {item.code}
              </span>
              {isManual ? (
                <span className="rounded bg-amber-100 px-2 py-0.5 text-xs font-bold text-amber-800">
                  Preço Manual Ativo
                </span>
              ) : (
                <span className="rounded bg-emerald-100 px-2 py-0.5 text-xs font-bold text-emerald-800">
                  Preço Oficial da Base
                </span>
              )}
            </div>
            <h3 className="mt-1.5 truncate text-sm font-bold text-slate-900" title={item.description}>
              {item.description}
            </h3>
            <p className="text-xs text-slate-500">
              Etapa: <span className="font-medium text-slate-700">{stageName}</span> • Unid.:{" "}
              <span className="font-medium text-slate-700">{item.unit}</span> • Ref.:{" "}
              <span className="font-medium text-slate-700">
                {item.reference_key} ({item.region})
              </span>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-200/70 hover:text-slate-700"
            aria-label="Fechar"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-5">
          {/* Price comparison cards */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <div className="rounded-xl border border-slate-200 bg-slate-50 p-3.5">
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-500">
                Preço Oficial da Base
              </div>
              <div className="mt-1 font-mono text-lg font-bold text-slate-900">
                {baseDec !== null ? formatBRL(baseDec) : "Sem preço publicado"}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-500">
                {buildDefaultReferenceSource(item)}
              </div>
            </div>

            <div
              className={`rounded-xl border p-3.5 ${
                isManual
                  ? "border-indigo-200 bg-indigo-50/70"
                  : "border-emerald-200 bg-emerald-50/60"
              }`}
            >
              <div className="text-[11px] font-semibold uppercase tracking-wide text-slate-600">
                Preço Efetivo no Orçamento
              </div>
              <div className="mt-1 flex items-center justify-between gap-2">
                <span className="font-mono text-lg font-bold text-slate-900">
                  {manualDec !== null
                    ? formatBRL(manualDec)
                    : baseDec !== null
                      ? formatBRL(baseDec)
                      : "Sem preço"}
                </span>
                {isManual && (
                  <button
                    type="button"
                    onClick={handleRestore}
                    className="inline-flex items-center gap-1 rounded-lg border border-indigo-300 bg-white px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
                    title="Limpar preço manual e voltar ao preço oficial da base"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Restaurar Oficial
                  </button>
                )}
              </div>
              <div className="mt-0.5 text-[11px] text-slate-600">
                {isManual
                  ? "Substituindo o valor oficial da base"
                  : "Utilizando o valor oficial sem alteração manual"}
              </div>
            </div>
          </div>

          {/* Form to record manual override */}
          <form onSubmit={handleSubmit} className="rounded-xl border border-slate-200 p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Registrar Alteração de Preço Manual
              </h4>
              <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                <User className="h-3 w-3" />
                Responsável: <strong className="text-slate-700">{currentUserLabel}</strong>
              </span>
            </div>

            {errorMsg && (
              <div className="flex items-center gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2 text-xs text-rose-700">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <span>{errorMsg}</span>
              </div>
            )}

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Novo Preço Unitário (R$)
                </label>
                <input
                  type="text"
                  value={priceInput}
                  onChange={(e) => setPriceInput(e.target.value)}
                  placeholder="Ex.: 48.50"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm focus:border-indigo-500 focus:outline-none"
                />
              </div>

              <div>
                <label className="mb-1 block text-xs font-semibold text-slate-700">
                  Fonte de Referência
                </label>
                <input
                  type="text"
                  value={referenceSource}
                  onChange={(e) => setReferenceSource(e.target.value)}
                  placeholder="Ex.: Cotação fornecedor / SINAPI 2026-11 CE"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
                />
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {REFERENCE_PRESETS.map((preset) => (
                <button
                  key={preset}
                  type="button"
                  onClick={() => setReferenceSource(preset)}
                  className="rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 text-[11px] font-medium text-slate-600 hover:border-indigo-300 hover:bg-indigo-50 hover:text-indigo-700"
                >
                  {preset}
                </button>
              ))}
            </div>

            <div>
              <label className="mb-1 block text-xs font-semibold text-slate-700">
                Justificativa Técnica (obrigatória para auditoria)
              </label>
              <textarea
                rows={2}
                value={justification}
                onChange={(e) => setJustification(e.target.value)}
                placeholder="Ex.: Preço ajustado conforme cotação nº 2026-084 com entrega na obra em Fortaleza/CE."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs focus:border-indigo-500 focus:outline-none"
              />
            </div>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={onClose}
                className="rounded-lg border border-slate-200 px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
              >
                <Save className="h-3.5 w-3.5" />
                Salvar Preço Manual
              </button>
            </div>
          </form>

          {/* Chronological history */}
          <div>
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-xs font-bold uppercase tracking-wider text-slate-700">
                Histórico Cronológico de Alterações ({history.length})
              </h4>
            </div>

            {history.length === 0 ? (
              <div className="rounded-xl border border-dashed border-slate-200 bg-slate-50 p-5 text-center text-xs text-slate-500">
                Nenhuma alteração de preço registrada para este item até o momento.
              </div>
            ) : (
              <div className="space-y-2.5">
                {history.map((rec) => {
                  const origDec = tryDecimal(rec.originalPrice);
                  const newDec = tryDecimal(rec.newPrice);
                  const isRestore = rec.action === "RESTORE_OFFICIAL";
                  return (
                    <div
                      key={rec.id}
                      className="rounded-xl border border-slate-200 bg-white p-3 text-xs shadow-2xs"
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase ${
                              isRestore
                                ? "bg-emerald-100 text-emerald-800"
                                : "bg-indigo-100 text-indigo-800"
                            }`}
                          >
                            {isRestore ? "Restaurado p/ Oficial" : "Preço Manual"}
                          </span>
                          <span className="inline-flex items-center gap-1.5 font-mono font-semibold text-slate-800">
                            <span>{origDec !== null ? formatBRL(origDec) : "Sem preço"}</span>
                            <ArrowRight className="h-3 w-3 text-slate-400" />
                            <span className={isRestore ? "text-emerald-700" : "text-indigo-700"}>
                              {isRestore
                                ? baseDec !== null
                                  ? formatBRL(baseDec) + " (Oficial)"
                                  : "Preço Oficial"
                                : newDec !== null
                                  ? formatBRL(newDec)
                                  : "—"}
                            </span>
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                          <Clock className="h-3 w-3" />
                          {formatDateTimePtBr(rec.changedAt)}
                        </span>
                      </div>

                      <div className="mt-2 grid grid-cols-1 gap-1.5 text-[11px] text-slate-600 sm:grid-cols-2">
                        <div className="inline-flex items-center gap-1.5">
                          <User className="h-3 w-3 text-slate-400" />
                          <span>
                            Responsável: <strong className="text-slate-800">{rec.changedBy}</strong>
                          </span>
                        </div>
                        <div className="inline-flex items-center gap-1.5">
                          <Tag className="h-3 w-3 text-slate-400" />
                          <span>
                            Fonte: <strong className="text-slate-800">{rec.referenceSource || "—"}</strong>
                          </span>
                        </div>
                      </div>

                      {rec.justification && (
                        <div className="mt-1.5 flex items-start gap-1.5 rounded-lg bg-slate-50 px-2.5 py-1.5 text-[11px] text-slate-700">
                          <FileText className="mt-0.5 h-3 w-3 shrink-0 text-slate-400" />
                          <span>{rec.justification}</span>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
