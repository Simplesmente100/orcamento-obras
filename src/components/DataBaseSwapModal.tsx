import React, { useMemo, useState } from "react";
import {
  ArrowRightLeft,
  AlertTriangle,
  CheckCircle2,
  TrendingDown,
  TrendingUp,
  X,
  ShieldCheck,
} from "lucide-react";
import type { Budget, PriceBaseDataset, RegimeType } from "../types";
import { applyDatabaseSwap, previewDatabaseSwap } from "../lib/databaseSwap";
import { formatBRL, formatPercent } from "../lib/decimal";

interface DataBaseSwapModalProps {
  budget: Budget;
  bases: PriceBaseDataset[];
  onClose: () => void;
  onApply: (updatedBudget: Budget) => void;
}

export const DataBaseSwapModal: React.FC<DataBaseSwapModalProps> = ({
  budget,
  bases,
  onClose,
  onApply,
}) => {
  const [sourceKey, setSourceKey] = useState(budget.defaultSourceKey);
  const selectedBase = useMemo(
    () => bases.find((b) => b.source_key === sourceKey) ?? bases[0],
    [bases, sourceKey]
  );

  const [referenceKey, setReferenceKey] = useState(() => {
    const refs = selectedBase?.references ?? [];
    const alt = refs.find((r) => r.reference_key !== budget.defaultReferenceKey);
    return alt?.reference_key ?? refs[0]?.reference_key ?? budget.defaultReferenceKey;
  });
  const [region, setRegion] = useState(
    selectedBase?.regions.includes(budget.defaultRegion)
      ? budget.defaultRegion
      : selectedBase?.regions[0] ?? budget.defaultRegion
  );
  const [regime, setRegime] = useState<RegimeType>(budget.defaultRegime);
  const [keepManualPrices, setKeepManualPrices] = useState(true);
  const [onlyMatchingSource, setOnlyMatchingSource] = useState(false);
  const [createSafetyRevision, setCreateSafetyRevision] = useState(true);
  const [filterType, setFilterType] = useState<string>("ALL");

  const handleSourceChange = (newSourceKey: string) => {
    setSourceKey(newSourceKey);
    const b = bases.find((x) => x.source_key === newSourceKey);
    if (b) {
      setReferenceKey(b.references[0]?.reference_key ?? "");
      setRegion(b.regions[0] ?? "CE");
    }
  };

  const preview = useMemo(
    () =>
      previewDatabaseSwap(budget, bases, {
        sourceKey,
        referenceKey,
        region,
        regime,
        keepManualPrices,
        onlyMatchingSource,
      }),
    [budget, bases, sourceKey, referenceKey, region, regime, keepManualPrices, onlyMatchingSource]
  );

  const filteredItems = useMemo(() => {
    if (filterType === "ALL") return preview.items;
    if (filterType === "CHANGED") {
      return preview.items.filter(
        (i) => i.changeType === "INCREASE" || i.changeType === "DECREASE" || i.changeType === "NOW_AVAILABLE"
      );
    }
    if (filterType === "MISSING") {
      return preview.items.filter(
        (i) => i.changeType === "NOW_MISSING" || i.changeType === "PUBLISHED_ZERO"
      );
    }
    return preview.items.filter((i) => i.changeType === filterType);
  }, [preview.items, filterType]);

  const handleConfirm = () => {
    const updated = applyDatabaseSwap(
      budget,
      bases,
      {
        sourceKey,
        referenceKey,
        region,
        regime,
        keepManualPrices,
        onlyMatchingSource,
      },
      createSafetyRevision
    );
    onApply(updated);
    onClose();
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4 backdrop-blur-[1px]">
      <div className="flex max-h-[92vh] w-full max-w-6xl flex-col rounded-2xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-indigo-50 text-indigo-600">
              <ArrowRightLeft className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Atualização / Troca de Data-Base (Competência, UF e Regime)
              </h2>
              <p className="text-xs text-slate-500">
                Atual: <strong>{budget.defaultSourceKey.toUpperCase()}</strong> •{" "}
                {budget.defaultReferenceKey.split("|")[0]} • UF {budget.defaultRegion} •{" "}
                {budget.defaultRegime === "DESONERADA" ? "Desonerada" : "Não Desonerada"}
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

        {/* Target Selectors */}
        <div className="grid grid-cols-1 gap-3 border-b border-slate-200 bg-slate-50 px-6 py-4 md:grid-cols-4">
          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase text-slate-600">
              Base de Destino
            </label>
            <select
              value={sourceKey}
              onChange={(e) => handleSourceChange(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:border-blue-500 focus:outline-none"
            >
              {bases.map((b) => (
                <option key={b.source_key} value={b.source_key}>
                  {b.label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase text-slate-600">
              Competência / Referência
            </label>
            <select
              value={referenceKey}
              onChange={(e) => setReferenceKey(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:border-blue-500 focus:outline-none"
            >
              {(selectedBase?.references ?? []).map((r) => (
                <option key={r.reference_key} value={r.reference_key}>
                  {r.reference_code} ({r.reference_key})
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase text-slate-600">
              UF / Região
            </label>
            <select
              value={region}
              onChange={(e) => setRegion(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:border-blue-500 focus:outline-none"
            >
              {(selectedBase?.regions ?? ["CE"]).map((uf) => (
                <option key={uf} value={uf}>
                  {uf}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="mb-1 block text-[11px] font-semibold uppercase text-slate-600">
              Regime Tributário
            </label>
            <select
              value={regime}
              onChange={(e) => setRegime(e.target.value as RegimeType)}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-medium focus:border-blue-500 focus:outline-none"
            >
              <option value="SEM_DESONERACAO">Não Desonerada</option>
              <option value="DESONERADA">Desonerada (CPRB)</option>
            </select>
          </div>
        </div>

        {/* Impact KPI Cards */}
        <div className="grid grid-cols-2 gap-3 border-b border-slate-200 px-6 py-3.5 md:grid-cols-5">
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="text-[11px] font-medium text-slate-500">Total Anterior (c/ BDI)</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-slate-800">
              {formatBRL(preview.oldTotalWithBdi)}
            </div>
          </div>
          <div className="rounded-xl border border-blue-200 bg-blue-50/40 p-3">
            <div className="text-[11px] font-medium text-blue-700">Novo Total (c/ BDI)</div>
            <div className="mt-0.5 font-mono text-sm font-bold text-blue-900">
              {formatBRL(preview.newTotalWithBdi)}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="text-[11px] font-medium text-slate-500">Impacto Global</div>
            <div
              className={`mt-0.5 flex items-center gap-1 font-mono text-sm font-bold ${
                preview.deltaTotalWithBdi.gt(0)
                  ? "text-rose-700"
                  : preview.deltaTotalWithBdi.lt(0)
                  ? "text-emerald-700"
                  : "text-slate-700"
              }`}
            >
              {preview.deltaTotalWithBdi.gt(0) ? (
                <TrendingUp className="h-3.5 w-3.5" />
              ) : preview.deltaTotalWithBdi.lt(0) ? (
                <TrendingDown className="h-3.5 w-3.5" />
              ) : null}
              {preview.deltaTotalWithBdi.gt(0) ? "+" : ""}
              {formatBRL(preview.deltaTotalWithBdi)}
              {preview.deltaPercentWithBdi !== null && (
                <span className="text-xs font-semibold">
                  ({preview.deltaPercentWithBdi.gt(0) ? "+" : ""}
                  {formatPercent(preview.deltaPercentWithBdi)})
                </span>
              )}
            </div>
          </div>
          <div className="rounded-xl border border-slate-200 p-3">
            <div className="text-[11px] font-medium text-slate-500">Variação de Itens</div>
            <div className="mt-1 flex items-center gap-2 text-xs font-semibold">
              <span className="text-rose-600">▲ {preview.increasedCount}</span>
              <span className="text-emerald-600">▼ {preview.decreasedCount}</span>
              <span className="text-slate-500">= {preview.unchangedCount}</span>
            </div>
          </div>
          <div className="rounded-xl border border-amber-200 bg-amber-50/40 p-3">
            <div className="text-[11px] font-medium text-amber-800">Alertas de Preço</div>
            <div className="mt-1 flex items-center gap-2 text-xs font-semibold text-amber-900">
              <span>{preview.missingCount} sem preço</span>
              <span>•</span>
              <span>{preview.publishedZeroCount} zero pub.</span>
            </div>
          </div>
        </div>

        {/* Options & Filters */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 px-6 py-2.5 text-xs">
          <div className="flex flex-wrap items-center gap-4">
            <label className="flex items-center gap-1.5 text-slate-700">
              <input
                type="checkbox"
                checked={keepManualPrices}
                onChange={(e) => setKeepManualPrices(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              Manter preços manuais (override)
            </label>
            <label className="flex items-center gap-1.5 text-slate-700">
              <input
                type="checkbox"
                checked={onlyMatchingSource}
                onChange={(e) => setOnlyMatchingSource(e.target.checked)}
                className="rounded border-slate-300 text-blue-600"
              />
              Atualizar apenas itens da mesma fonte padrão
            </label>
          </div>
          <div className="flex items-center gap-1.5">
            {[
              { id: "ALL", label: `Todos (${preview.items.length})` },
              { id: "CHANGED", label: "Com variação" },
              { id: "MISSING", label: `Alertas (${preview.missingCount + preview.publishedZeroCount})` },
            ].map((f) => (
              <button
                key={f.id}
                onClick={() => setFilterType(f.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium ${
                  filterType === f.id
                    ? "bg-slate-900 text-white"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
        </div>

        {/* Diff Table */}
        <div className="flex-1 overflow-y-auto px-6 py-3">
          <table className="w-full text-left text-xs">
            <thead className="sticky top-0 bg-slate-100 text-[11px] font-semibold uppercase text-slate-600">
              <tr>
                <th className="px-2.5 py-2">Código</th>
                <th className="px-2.5 py-2">Descrição</th>
                <th className="px-2.5 py-2 text-right">Qtd</th>
                <th className="px-2.5 py-2 text-right">Preço Anterior</th>
                <th className="px-2.5 py-2 text-right">Preço Novo</th>
                <th className="px-2.5 py-2 text-right">Var. %</th>
                <th className="px-2.5 py-2 text-right">Impacto s/ BDI</th>
                <th className="px-2.5 py-2 text-center">Situação</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredItems.map((row) => (
                <tr key={row.itemId} className="hover:bg-slate-50">
                  <td className="px-2.5 py-2 font-mono font-semibold text-slate-700">
                    {row.code}
                  </td>
                  <td className="max-w-xs truncate px-2.5 py-2 text-slate-800" title={row.description}>
                    {row.description}
                    <div className="text-[10px] text-slate-400">{row.stageName}</div>
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                    {row.quantity.toFixed(2)} {row.unit}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono text-slate-600">
                    {row.oldUnitPrice !== null ? formatBRL(row.oldUnitPrice) : row.oldPriceStatus}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono font-semibold text-slate-900">
                    {row.newUnitPrice !== null ? (
                      formatBRL(row.newUnitPrice)
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded bg-rose-100 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                        <AlertTriangle className="h-3 w-3" />
                        {row.newPriceStatus}
                      </span>
                    )}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono">
                    {row.deltaPercent !== null ? (
                      <span
                        className={
                          row.deltaPercent.gt(0)
                            ? "font-semibold text-rose-600"
                            : row.deltaPercent.lt(0)
                            ? "font-semibold text-emerald-600"
                            : "text-slate-400"
                        }
                      >
                        {row.deltaPercent.gt(0) ? "+" : ""}
                        {formatPercent(row.deltaPercent)}
                      </span>
                    ) : (
                      <span className="text-slate-400">—</span>
                    )}
                  </td>
                  <td className="px-2.5 py-2 text-right font-mono">
                    <span
                      className={
                        row.deltaTotalWithoutBdi.gt(0)
                          ? "text-rose-700"
                          : row.deltaTotalWithoutBdi.lt(0)
                          ? "text-emerald-700"
                          : "text-slate-400"
                      }
                    >
                      {row.deltaTotalWithoutBdi.gt(0) ? "+" : ""}
                      {formatBRL(row.deltaTotalWithoutBdi)}
                    </span>
                  </td>
                  <td className="px-2.5 py-2 text-center">
                    <span
                      className={`inline-block rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                        row.changeType === "INCREASE"
                          ? "bg-rose-50 text-rose-700"
                          : row.changeType === "DECREASE"
                          ? "bg-emerald-50 text-emerald-700"
                          : row.changeType === "NOW_MISSING"
                          ? "bg-amber-100 text-amber-800"
                          : row.changeType === "PUBLISHED_ZERO"
                          ? "bg-sky-100 text-sky-800"
                          : row.changeType === "MANUAL_KEPT"
                          ? "bg-indigo-50 text-indigo-700"
                          : "bg-slate-100 text-slate-600"
                      }`}
                    >
                      {row.changeType === "INCREASE" && "Alta"}
                      {row.changeType === "DECREASE" && "Queda"}
                      {row.changeType === "UNCHANGED" && "Sem var."}
                      {row.changeType === "NOW_MISSING" && "Sem preço"}
                      {row.changeType === "NOW_AVAILABLE" && "Novo preço"}
                      {row.changeType === "PUBLISHED_ZERO" && "Zero pub."}
                      {row.changeType === "MANUAL_KEPT" && "Manual"}
                      {row.changeType === "SKIPPED" && "Mantido"}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>

        {/* Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-slate-50 px-6 py-4">
          <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
            <input
              type="checkbox"
              checked={createSafetyRevision}
              onChange={(e) => setCreateSafetyRevision(e.target.checked)}
              className="rounded border-slate-300 text-blue-600"
            />
            <ShieldCheck className="h-4 w-4 text-emerald-600" />
            Criar revisão de segurança automática (snapshot do estado atual) antes de aplicar
          </label>
          <div className="flex items-center gap-2">
            <button
              onClick={onClose}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              Cancelar
            </button>
            <button
              onClick={handleConfirm}
              className="flex items-center gap-1.5 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
            >
              <CheckCircle2 className="h-4 w-4" />
              Aplicar Nova Data-Base
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
