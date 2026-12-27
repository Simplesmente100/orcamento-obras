import React, { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  FolderPlus,
  Plus,
  Search,
  Trash2,
  X,
  Download,
} from "lucide-react";
import type { BudgetLineItem, BudgetStage, ItemKind, RegimeType } from "../types";
import { useApp } from "../context/AppContext";
import { calculateBudget, type ComputedStage } from "../lib/budgetCalc";
import { formatBRL, formatNumber, normSearch } from "../lib/decimal";
import { normalizePriceStatus } from "../lib/priceStatus";
import { exportBudgetToExcel } from "../lib/exportExcel";
import { PriceDisplay } from "./PriceDisplay";

export const PlanilhaView: React.FC = () => {
  const { activeBudget, updateBudget, bases, company } = useApp();
  const summary = useMemo(() => calculateBudget(activeBudget), [activeBudget]);

  // Add Stage state
  const [newStageName, setNewStageName] = useState("");
  const [newStageParentId, setNewStageParentId] = useState<string>("");

  // Search & Insert Modal state
  const [pickerStageId, setPickerStageId] = useState<string | null>(null);
  const [pickerKind, setPickerKind] = useState<ItemKind>("COMPOSICAO");
  const [pickerSourceKey, setPickerSourceKey] = useState<string>(activeBudget.defaultSourceKey);
  const [pickerRefKey, setPickerRefKey] = useState<string>(activeBudget.defaultReferenceKey);
  const [pickerRegion, setPickerRegion] = useState<string>(activeBudget.defaultRegion);
  const [pickerRegime, setPickerRegime] = useState<RegimeType>(activeBudget.defaultRegime);
  const [pickerQuery, setPickerQuery] = useState("");

  const selectedBase = useMemo(
    () => bases.find((b) => b.source_key === pickerSourceKey) ?? bases[0],
    [bases, pickerSourceKey]
  );

  const openPicker = (stageId: string) => {
    const defBase = bases.find((b) => b.source_key === activeBudget.defaultSourceKey) ?? bases[0];
    setPickerStageId(stageId);
    setPickerSourceKey(defBase?.source_key ?? "sinapi");
    setPickerRefKey(defBase?.references[0]?.reference_key ?? "");
    setPickerRegion(
      defBase?.regions.includes(activeBudget.defaultRegion)
        ? activeBudget.defaultRegion
        : defBase?.regions[0] ?? "CE"
    );
    setPickerRegime(activeBudget.defaultRegime);
    setPickerQuery("");
  };

  const searchResults = useMemo(() => {
    if (!selectedBase) return [];
    const q = normSearch(pickerQuery);
    if (pickerKind === "COMPOSICAO") {
      return selectedBase.compositions
        .filter((c) => !pickerRefKey || c.reference_key === pickerRefKey)
        .filter(
          (c) =>
            !q ||
            c.code.toUpperCase().includes(q) ||
            c.description_norm.includes(q)
        )
        .slice(0, 60)
        .map((c) => {
          const priceRow = selectedBase.composition_prices.find(
            (p) =>
              p.code === c.code &&
              p.reference_key === c.reference_key &&
              p.region === pickerRegion &&
              p.regime === pickerRegime
          );
          return {
            kind: "COMPOSICAO" as const,
            code: c.code,
            description: c.description,
            unit: c.unit,
            category: c.category ?? "SERVICO",
            reference_key: c.reference_key,
            unit_price: priceRow?.base_unit_cost ?? null,
            price_status: normalizePriceStatus(
              priceRow?.price_status ?? "MISSING",
              priceRow?.base_unit_cost ?? null
            ),
          };
        });
    } else {
      return selectedBase.items
        .filter((it) => !pickerRefKey || it.reference_key === pickerRefKey)
        .filter(
          (it) =>
            !q ||
            it.code.toUpperCase().includes(q) ||
            it.description_norm.includes(q)
        )
        .slice(0, 60)
        .map((it) => {
          const priceRow = selectedBase.item_prices.find(
            (p) =>
              p.code === it.code &&
              p.reference_key === it.reference_key &&
              p.region === pickerRegion &&
              p.regime === pickerRegime
          );
          return {
            kind: "INSUMO" as const,
            code: it.code,
            description: it.description,
            unit: it.unit,
            category: it.category ?? "MATERIAL",
            reference_key: it.reference_key,
            unit_price: priceRow?.unit_price ?? null,
            price_status: normalizePriceStatus(
              priceRow?.price_status ?? "MISSING",
              priceRow?.unit_price ?? null
            ),
          };
        });
    }
  }, [selectedBase, pickerKind, pickerRefKey, pickerRegion, pickerRegime, pickerQuery]);

  const handleAddStage = (e: React.FormEvent) => {
    e.preventDefault();
    if (!newStageName.trim()) return;
    const parentId = newStageParentId || null;
    const siblings = activeBudget.stages.filter((s) => (s.parentId ?? null) === parentId);
    const nextOrder = siblings.length > 0 ? Math.max(...siblings.map((s) => s.order)) + 1 : 1;
    const newStage: BudgetStage = {
      id: `st-${Date.now()}`,
      parentId,
      name: newStageName.trim(),
      order: nextOrder,
      items: [],
    };
    updateBudget({
      ...activeBudget,
      stages: [...activeBudget.stages, newStage],
    });
    setNewStageName("");
  };

  const handleInsertItem = (row: (typeof searchResults)[number]) => {
    if (!pickerStageId || !selectedBase) return;
    const newItem: BudgetLineItem = {
      id: `it-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
      kind: row.kind,
      source_key: selectedBase.source_key,
      reference_key: row.reference_key,
      region: pickerRegion,
      regime: pickerRegime,
      code: String(row.code),
      description: row.description,
      unit: row.unit,
      quantity: "1.00",
      baseUnitPrice: row.unit_price,
      priceStatus: row.price_status,
      manualUnitPrice: null,
      useDifferentiatedBdi: false,
      category: row.category,
    };
    updateBudget({
      ...activeBudget,
      stages: activeBudget.stages.map((st) =>
        st.id === pickerStageId ? { ...st, items: [...st.items, newItem] } : st
      ),
    });
  };

  const updateItemField = (
    stageId: string,
    itemId: string,
    patch: Partial<BudgetLineItem>
  ) => {
    updateBudget({
      ...activeBudget,
      stages: activeBudget.stages.map((st) =>
        st.id === stageId
          ? {
              ...st,
              items: st.items.map((it) => (it.id === itemId ? { ...it, ...patch } : it)),
            }
          : st
      ),
    });
  };

  const moveItem = (stageId: string, itemId: string, dir: -1 | 1) => {
    updateBudget({
      ...activeBudget,
      stages: activeBudget.stages.map((st) => {
        if (st.id !== stageId) return st;
        const idx = st.items.findIndex((it) => it.id === itemId);
        const target = idx + dir;
        if (idx < 0 || target < 0 || target >= st.items.length) return st;
        const copy = [...st.items];
        [copy[idx], copy[target]] = [copy[target], copy[idx]];
        return { ...st, items: copy };
      }),
    });
  };

  const removeItem = (stageId: string, itemId: string) => {
    updateBudget({
      ...activeBudget,
      stages: activeBudget.stages.map((st) =>
        st.id === stageId
          ? { ...st, items: st.items.filter((it) => it.id !== itemId) }
          : st
      ),
    });
  };

  const moveStage = (stageId: string, dir: -1 | 1) => {
    const targetStage = activeBudget.stages.find((s) => s.id === stageId);
    if (!targetStage) return;
    const siblings = activeBudget.stages
      .filter((s) => (s.parentId ?? null) === (targetStage.parentId ?? null))
      .sort((a, b) => a.order - b.order);
    const idx = siblings.findIndex((s) => s.id === stageId);
    const swapIdx = idx + dir;
    if (idx < 0 || swapIdx < 0 || swapIdx >= siblings.length) return;
    const a = siblings[idx];
    const b = siblings[swapIdx];
    updateBudget({
      ...activeBudget,
      stages: activeBudget.stages.map((s) => {
        if (s.id === a.id) return { ...s, order: b.order };
        if (s.id === b.id) return { ...s, order: a.order };
        return s;
      }),
    });
  };

  const removeStage = (stageId: string) => {
    if (!confirm("Remover esta etapa e todos os seus itens e subetapas?")) return;
    const toRemove = new Set<string>([stageId]);
    let added = true;
    while (added) {
      added = false;
      for (const s of activeBudget.stages) {
        if (s.parentId && toRemove.has(s.parentId) && !toRemove.has(s.id)) {
          toRemove.add(s.id);
          added = true;
        }
      }
    }
    updateBudget({
      ...activeBudget,
      stages: activeBudget.stages.filter((s) => !toRemove.has(s.id)),
    });
  };

  const renderStageRows = (node: ComputedStage): React.ReactNode => (
    <React.Fragment key={node.stage.id}>
      <tr className={node.depth === 0 ? "bg-slate-800 text-white" : "bg-slate-100 text-slate-900"}>
        <td className="px-3 py-2 font-mono text-xs font-bold">{node.codePath}</td>
        <td colSpan={3} className="px-3 py-2 font-bold text-sm">
          <div style={{ paddingLeft: `${node.depth * 14}px` }}>{node.stage.name}</div>
        </td>
        <td colSpan={3} className="px-3 py-2 text-right">
          <div className="inline-flex items-center gap-1">
            <button
              onClick={() => openPicker(node.stage.id)}
              className={`inline-flex items-center gap-1 rounded px-2 py-1 text-xs font-semibold ${
                node.depth === 0
                  ? "bg-brand-500 text-white hover:bg-brand-400"
                  : "bg-brand-600 text-white hover:bg-brand-700"
              }`}
            >
              <Plus className="h-3.5 w-3.5" />
              Inserir Item
            </button>
            <button
              onClick={() => moveStage(node.stage.id, -1)}
              title="Mover etapa para cima"
              className="rounded p-1 opacity-75 hover:opacity-100"
            >
              <ArrowUp className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => moveStage(node.stage.id, 1)}
              title="Mover etapa para baixo"
              className="rounded p-1 opacity-75 hover:opacity-100"
            >
              <ArrowDown className="h-3.5 w-3.5" />
            </button>
            <button
              onClick={() => removeStage(node.stage.id)}
              title="Remover etapa"
              className="rounded p-1 text-rose-400 hover:text-rose-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </button>
          </div>
        </td>
        <td className="px-3 py-2 text-right font-bold tabular-nums text-xs">
          {formatBRL(node.subtotalWithoutBdi)}
        </td>
        <td className="px-3 py-2 text-right font-bold tabular-nums text-xs">
          {formatBRL(node.subtotalWithBdi)}
        </td>
        <td className="px-3 py-2 text-right font-semibold tabular-nums text-xs">
          {formatNumber(node.weightPercent, 2)}%
        </td>
        <td />
      </tr>

      {node.items.map((ci) => (
        <tr key={ci.item.id} className="border-b border-slate-100 hover:bg-slate-50/80">
          <td className="px-3 py-2 font-mono text-xs text-slate-500">{ci.itemCodePath}</td>
          <td className="px-3 py-2 text-xs">
            <div className="font-mono font-semibold text-slate-800">{ci.item.code}</div>
            <div className="text-[10px] text-slate-500">
              {ci.item.source_key.toUpperCase()} • {ci.item.region} •{" "}
              {ci.item.regime === "DESONERADA" ? "Deson." : "S/ Des."}
            </div>
          </td>
          <td className="px-3 py-2 text-xs text-slate-800 max-w-md">
            <div className="line-clamp-2 font-medium">{ci.item.description}</div>
          </td>
          <td className="px-2 py-2 text-center text-xs font-medium text-slate-600">
            {ci.item.unit}
          </td>
          <td className="px-2 py-2 text-right">
            <input
              type="text"
              value={ci.item.quantity}
              onChange={(e) =>
                updateItemField(node.stage.id, ci.item.id, { quantity: e.target.value })
              }
              className="w-20 rounded border border-slate-300 px-1.5 py-1 text-right text-xs tabular-nums focus:border-brand-500 focus:outline-none"
            />
          </td>
          <td className="px-2 py-2 text-right">
            <div className="flex flex-col items-end gap-1">
              <PriceDisplay
                price={ci.effectiveUnitPrice?.toFixed(2) ?? null}
                priceStatus={ci.effectivePriceStatus}
                isManual={ci.isManualPrice}
                compact
              />
              <input
                type="text"
                placeholder="Manual R$"
                value={ci.item.manualUnitPrice ?? ""}
                onChange={(e) =>
                  updateItemField(node.stage.id, ci.item.id, {
                    manualUnitPrice: e.target.value.trim() === "" ? null : e.target.value,
                  })
                }
                className="w-24 rounded border border-slate-200 bg-slate-50 px-1.5 py-0.5 text-right text-[11px] tabular-nums focus:border-brand-500 focus:bg-white focus:outline-none"
              />
            </div>
          </td>
          <td className="px-2 py-2 text-center">
            <button
              onClick={() =>
                updateItemField(node.stage.id, ci.item.id, {
                  useDifferentiatedBdi: !ci.item.useDifferentiatedBdi,
                })
              }
              title="Alternar entre BDI Padrão e BDI Diferenciado"
              className={`rounded-full px-2 py-0.5 text-[11px] font-semibold ${
                ci.item.useDifferentiatedBdi
                  ? "bg-purple-100 text-purple-800 border border-purple-200"
                  : "bg-slate-100 text-slate-700 border border-slate-200"
              }`}
            >
              {ci.item.useDifferentiatedBdi ? `Dif. ${activeBudget.bdiDiferenciado}%` : `Pad. ${activeBudget.bdiPadrao}%`}
            </button>
          </td>
          <td className="px-3 py-2 text-right text-xs tabular-nums text-slate-700">
            {formatBRL(ci.totalWithoutBdi)}
          </td>
          <td className="px-3 py-2 text-right text-xs font-semibold tabular-nums text-slate-900">
            {formatBRL(ci.totalWithBdi)}
          </td>
          <td className="px-3 py-2 text-right text-xs tabular-nums text-slate-500">
            {formatNumber(ci.weightPercent, 2)}%
          </td>
          <td className="px-2 py-2 text-right">
            <div className="inline-flex items-center gap-0.5">
              <button
                onClick={() => moveItem(node.stage.id, ci.item.id, -1)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <ArrowUp className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => moveItem(node.stage.id, ci.item.id, 1)}
                className="rounded p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <ArrowDown className="h-3.5 w-3.5" />
              </button>
              <button
                onClick={() => removeItem(node.stage.id, ci.item.id)}
                className="rounded p-1 text-slate-400 hover:bg-rose-50 hover:text-rose-600"
              >
                <Trash2 className="h-3.5 w-3.5" />
              </button>
            </div>
          </td>
        </tr>
      ))}

      {node.children.map((child) => renderStageRows(child))}
    </React.Fragment>
  );

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Planilha Orçamentária (EAP / WBS)
          </h1>
          <p className="text-sm text-slate-500">
            {activeBudget.name} • {summary.itemCount} itens • Cálculos exatos com Decimal.js
          </p>
        </div>
        <button
          onClick={() => exportBudgetToExcel(activeBudget, bases, company)}
          className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"
        >
          <Download className="h-4 w-4" />
          Exportar Excel (.xlsx)
        </button>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-5">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Total sem BDI</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-slate-900">
            {formatBRL(summary.totalWithoutBdi)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Total BDI</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-brand-700">
            {formatBRL(summary.totalBdi)}
          </div>
        </div>
        <div className="rounded-xl border border-brand-200 bg-brand-50 p-3.5">
          <div className="text-[11px] font-semibold text-brand-800">Total com BDI</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-brand-900">
            {formatBRL(summary.totalWithBdi)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Custo / m² (c/ BDI)</div>
          <div className="mt-1 text-lg font-bold tabular-nums text-emerald-700">
            {formatBRL(summary.costPerM2WithBdi)}
          </div>
        </div>
        <div className="rounded-xl border border-slate-200 bg-white p-3.5">
          <div className="text-[11px] font-medium text-slate-500">Itens s/ preço na base</div>
          <div
            className={`mt-1 text-lg font-bold tabular-nums ${
              summary.missingPriceCount > 0 ? "text-rose-600" : "text-slate-800"
            }`}
          >
            {summary.missingPriceCount}
          </div>
        </div>
      </div>

      {/* Add Stage / Substage Bar */}
      <form
        onSubmit={handleAddStage}
        className="flex flex-wrap items-end gap-3 rounded-xl border border-slate-200 bg-white p-4 shadow-sm"
      >
        <div className="flex-1 min-w-[200px]">
          <label className="block text-xs font-semibold text-slate-700">Nova Etapa ou Subetapa</label>
          <input
            value={newStageName}
            onChange={(e) => setNewStageName(e.target.value)}
            placeholder="Ex: Esquadrias e Vidros"
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          />
        </div>
        <div className="w-64">
          <label className="block text-xs font-semibold text-slate-700">Etapa Pai (opcional)</label>
          <select
            value={newStageParentId}
            onChange={(e) => setNewStageParentId(e.target.value)}
            className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
          >
            <option value="">Etapa Principal (Raiz)</option>
            {summary.flatStages.map((st) => (
              <option key={st.stage.id} value={st.stage.id}>
                {st.codePath} — {st.stage.name}
              </option>
            ))}
          </select>
        </div>
        <button
          type="submit"
          className="inline-flex items-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-sm font-semibold text-white hover:bg-slate-800"
        >
          <FolderPlus className="h-4 w-4" />
          Adicionar Etapa
        </button>
      </form>

      {/* Main EAP Table */}
      <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="border-b border-slate-200 bg-slate-50 text-[11px] font-semibold uppercase tracking-wider text-slate-600">
              <th className="px-3 py-3 w-16">Item</th>
              <th className="px-3 py-3 w-36">Código / Base</th>
              <th className="px-3 py-3">Descrição</th>
              <th className="px-2 py-3 text-center w-14">Und</th>
              <th className="px-2 py-3 text-right w-24">Qtd</th>
              <th className="px-2 py-3 text-right w-32">Unit. s/ BDI</th>
              <th className="px-2 py-3 text-center w-24">BDI</th>
              <th className="px-3 py-3 text-right w-28">Total s/ BDI</th>
              <th className="px-3 py-3 text-right w-28">Total c/ BDI</th>
              <th className="px-3 py-3 text-right w-16">Peso</th>
              <th className="px-2 py-3 w-20" />
            </tr>
          </thead>
          <tbody>{summary.stagesTree.map((node) => renderStageRows(node))}</tbody>
        </table>
      </div>

      {/* Picker Modal */}
      {pickerStageId && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4">
          <div className="flex max-h-[90vh] w-full max-w-4xl flex-col rounded-2xl bg-white shadow-xl">
            <div className="flex items-center justify-between border-b border-slate-200 px-6 py-4">
              <div>
                <h2 className="text-lg font-bold text-slate-900">
                  Inserir Composição ou Insumo na Etapa
                </h2>
                <p className="text-xs text-slate-500">
                  Cada fonte é consultada isoladamente preservando source_key, reference_key, UF e regime.
                </p>
              </div>
              <button
                onClick={() => setPickerStageId(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="grid grid-cols-1 gap-3 border-b border-slate-100 bg-slate-50 px-6 py-3 sm:grid-cols-2 lg:grid-cols-5">
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">Tipo</label>
                <select
                  value={pickerKind}
                  onChange={(e) => setPickerKind(e.target.value as ItemKind)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="COMPOSICAO">Composições (CPU)</option>
                  <option value="INSUMO">Insumos</option>
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">Fonte (source_key)</label>
                <select
                  value={pickerSourceKey}
                  onChange={(e) => {
                    const b = bases.find((x) => x.source_key === e.target.value);
                    setPickerSourceKey(e.target.value);
                    setPickerRefKey(b?.references[0]?.reference_key ?? "");
                    setPickerRegion(b?.regions[0] ?? "CE");
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  {bases.map((b) => (
                    <option key={b.source_key} value={b.source_key}>{b.label}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">Referência</label>
                <select
                  value={pickerRefKey}
                  onChange={(e) => setPickerRefKey(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  {(selectedBase?.references ?? []).map((r) => (
                    <option key={r.reference_key} value={r.reference_key}>
                      {r.reference_code}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">UF</label>
                <select
                  value={pickerRegion}
                  onChange={(e) => setPickerRegion(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  {(selectedBase?.regions ?? ["CE"]).map((uf) => (
                    <option key={uf} value={uf}>{uf}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-[11px] font-semibold text-slate-600">Regime</label>
                <select
                  value={pickerRegime}
                  onChange={(e) => setPickerRegime(e.target.value as RegimeType)}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                >
                  <option value="SEM_DESONERACAO">Sem Desoneração</option>
                  <option value="DESONERADA">Desonerada</option>
                </select>
              </div>
            </div>

            <div className="px-6 py-3">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-2.5 h-4 w-4 text-slate-400" />
                <input
                  value={pickerQuery}
                  onChange={(e) => setPickerQuery(e.target.value)}
                  placeholder="Digite código ou descrição (ex: alvenaria, concreto, 103324, cimento)..."
                  className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm"
                  autoFocus
                />
              </div>
            </div>

            <div className="flex-1 overflow-y-auto px-6 pb-6">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-white border-b border-slate-200 text-slate-500">
                  <tr>
                    <th className="py-2 pr-2">Código</th>
                    <th className="py-2 pr-2">Descrição</th>
                    <th className="py-2 px-2 text-center">Und</th>
                    <th className="py-2 px-2 text-right">Preço Unit.</th>
                    <th className="py-2 pl-2 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {searchResults.map((row) => (
                    <tr key={`${row.reference_key}-${row.code}`} className="hover:bg-slate-50">
                      <td className="py-2 pr-2 font-mono font-semibold text-slate-800">{row.code}</td>
                      <td className="py-2 pr-2 text-slate-700">{row.description}</td>
                      <td className="py-2 px-2 text-center text-slate-600">{row.unit}</td>
                      <td className="py-2 px-2 text-right">
                        <PriceDisplay price={row.unit_price} priceStatus={row.price_status} />
                      </td>
                      <td className="py-2 pl-2 text-right">
                        <button
                          onClick={() => handleInsertItem(row)}
                          className="inline-flex items-center gap-1 rounded-md bg-brand-600 px-2.5 py-1 font-semibold text-white hover:bg-brand-700"
                        >
                          <Plus className="h-3.5 w-3.5" />
                          Inserir
                        </button>
                      </td>
                    </tr>
                  ))}
                  {searchResults.length === 0 && (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-slate-500">
                        Nenhum item encontrado para os filtros informados.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
