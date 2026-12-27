import React, { useMemo, useState } from "react";
import {
  Boxes,
  Upload,
  Sparkles,
  Link2,
  PlusCircle,
  CheckCircle2,
  AlertTriangle,
  Layers,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import {
  buildMemoryLinesFromBimGroup,
  getDemoIfcContent,
  parseIfcContent,
  parseQtoSpreadsheet,
  type BimQuantityGroup,
  type IfcParseResult,
} from "../lib/ifcParser";
import { calculateBudget } from "../lib/budgetCalc";
import { d, formatNumber } from "../lib/decimal";
import { Ifc3dPreview } from "./Ifc3dPreview";
import type { BudgetLineItem, BudgetStage } from "../types";

export const BimImportView: React.FC = () => {
  const { activeBudget, updateBudget, setActiveTab } = useApp();
  const [parsed, setParsed] = useState<IfcParseResult | null>(null);
  const [storeyFilter, setStoreyFilter] = useState<string>("ALL");
  const [selectedGroupKey, setSelectedGroupKey] = useState<string | null>(null);
  const [show3d, setShow3d] = useState<boolean>(true);
  const [selectedMetrics, setSelectedMetrics] = useState<
    Record<string, "area" | "volume" | "length" | "count">
  >({});
  const [targetItemIds, setTargetItemIds] = useState<Record<string, string>>({});
  const [linkedKeys, setLinkedKeys] = useState<Record<string, string>>({});
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const summary = useMemo(() => calculateBudget(activeBudget), [activeBudget]);

  const allBudgetItems = useMemo(() => {
    const list: Array<{ stageId: string; item: BudgetLineItem; label: string }> = [];
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        list.push({
          stageId: st.stage.id,
          item: ci.item,
          label: `${ci.itemCodePath} — ${ci.item.description.slice(0, 52)} (${ci.item.unit})`,
        });
      }
    }
    return list;
  }, [summary]);

  const filteredGroups = useMemo(() => {
    if (!parsed) return [];
    if (storeyFilter === "ALL") return parsed.groups;
    return parsed.groups.filter((g) => g.storeyName === storeyFilter);
  }, [parsed, storeyFilter]);

  const defaultMetricFor = (g: BimQuantityGroup): "area" | "volume" | "length" | "count" => {
    if (selectedMetrics[g.groupKey]) return selectedMetrics[g.groupKey];
    if (g.suggestedUnit === "m²") return "area";
    if (g.suggestedUnit === "m³") return "volume";
    if (g.suggestedUnit === "m") return "length";
    return "count";
  };

  const metricValue = (g: BimQuantityGroup, m: "area" | "volume" | "length" | "count") => {
    if (m === "area") return { val: g.totalAreaM2, unit: "m²" };
    if (m === "volume") return { val: g.totalVolumeM3, unit: "m³" };
    if (m === "length") return { val: g.totalLengthM, unit: "m" };
    return { val: String(g.elementCount), unit: "un" };
  };

  const handleLoadDemo = () => {
    setError(null);
    const res = parseIfcContent(getDemoIfcContent(), "residencia_demo_bim.ifc");
    setParsed(res);
    setStoreyFilter("ALL");
    setLinkedKeys({});
    setToast(`Modelo IFC de demonstração carregado: ${res.totalElements} elementos em ${res.groups.length} grupos.`);
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setToast(null);
    try {
      if (file.name.toLowerCase().endsWith(".ifc")) {
        const text = await file.text();
        const res = parseIfcContent(text, file.name);
        setParsed(res);
        setStoreyFilter("ALL");
        setLinkedKeys({});
      } else {
        const buf = await file.arrayBuffer();
        const res = await parseQtoSpreadsheet(buf, file.name);
        setParsed(res);
        setStoreyFilter("ALL");
        setLinkedKeys({});
      }
    } catch (err) {
      setError(`Falha ao processar arquivo BIM: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleLinkToExistingItem = (group: BimQuantityGroup) => {
    const itemId = targetItemIds[group.groupKey];
    if (!itemId) return;
    const metric = defaultMetricFor(group);
    const memLines = buildMemoryLinesFromBimGroup(group, metric);
    const { val } = metricValue(group, metric);

    const updatedStages = activeBudget.stages.map((st) => ({
      ...st,
      items: st.items.map((it) => {
        if (it.id !== itemId) return it;
        const mergedMemory = [...(it.memoryLines ?? []), ...memLines];
        // Recalculate quantity as sum of previous + new BIM value (or replace if no prior memory)
        const newQty =
          it.memoryLines && it.memoryLines.length > 0
            ? d(it.quantity).plus(d(val)).toFixed(2)
            : val;
        return {
          ...it,
          quantity: newQty,
          memoryLines: mergedMemory,
        };
      }),
    }));

    updateBudget({ ...activeBudget, stages: updatedStages });
    setLinkedKeys((prev) => ({ ...prev, [group.groupKey]: "Vinculado à MC" }));
    setToast(`Quantitativo BIM "${group.typeName}" vinculado à Memória de Cálculo do item!`);
  };

  const handleCreateNewItemFromGroup = (group: BimQuantityGroup) => {
    const metric = defaultMetricFor(group);
    const { val, unit } = metricValue(group, metric);
    const memLines = buildMemoryLinesFromBimGroup(group, metric);

    const bimStageName = "QUANTITATIVOS BIM (IFC)";
    let bimStage = activeBudget.stages.find((s) => s.name === bimStageName);
    const newItem: BudgetLineItem = {
      id: `it-bim-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      kind: "COMPOSICAO",
      source_key: activeBudget.defaultSourceKey,
      reference_key: activeBudget.defaultReferenceKey,
      region: activeBudget.defaultRegion,
      regime: activeBudget.defaultRegime,
      code: `BIM-${group.ifcClass.replace("IFC", "").slice(0, 6)}`,
      description: `${group.classLabel} — ${group.typeName} (${group.storeyName})`,
      unit,
      quantity: val,
      baseUnitPrice: null,
      priceStatus: "MISSING",
      manualUnitPrice: null,
      useDifferentiatedBdi: false,
      memoryLines: memLines,
    };

    let nextStages: BudgetStage[];
    if (bimStage) {
      nextStages = activeBudget.stages.map((s) =>
        s.id === bimStage!.id ? { ...s, items: [...s.items, newItem] } : s
      );
    } else {
      bimStage = {
        id: `st-bim-${Date.now()}`,
        parentId: null,
        name: bimStageName,
        order: activeBudget.stages.length + 1,
        items: [newItem],
      };
      nextStages = [...activeBudget.stages, bimStage];
    }

    updateBudget({ ...activeBudget, stages: nextStages });
    setLinkedKeys((prev) => ({ ...prev, [group.groupKey]: "Criado na Planilha" }));
    setToast(`Novo item criado na etapa "${bimStageName}" com Memória de Cálculo BIM preenchida!`);
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="text-xl font-bold text-slate-900">Importação de Quantitativos BIM (.IFC e QTO)</h1>
          <p className="text-sm text-slate-500">
            Extraia paredes, lajes, pilares, vigas e esquadrias de modelos IFC2x3/IFC4 ou tabelas Revit/Navisworks e vincule direto à Memória de Cálculo.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={handleLoadDemo}
            className="inline-flex items-center gap-1.5 rounded-lg border border-brand-200 bg-brand-50 px-3.5 py-2 text-xs font-semibold text-brand-700 hover:bg-brand-100"
          >
            <Sparkles className="h-4 w-4" />
            Carregar modelo IFC de demonstração
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800">
            <Upload className="h-4 w-4" />
            Importar .IFC / QTO (.xlsx, .csv)
            <input
              type="file"
              accept=".ifc,.xlsx,.xls,.csv"
              onChange={handleFileUpload}
              className="hidden"
            />
          </label>
        </div>
      </div>

      {toast && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-xs text-emerald-900">
          <div className="flex items-center gap-2 font-medium">
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
            <span>{toast}</span>
          </div>
          <button
            onClick={() => setActiveTab("planilha")}
            className="font-semibold text-emerald-700 underline hover:text-emerald-900"
          >
            Ver na Planilha
          </button>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-xs text-red-800">
          <AlertTriangle className="h-4 w-4" />
          <span>{error}</span>
        </div>
      )}

      {!parsed ? (
        <div className="rounded-xl border border-slate-200 bg-white p-10 text-center shadow-sm">
          <div className="mx-auto mb-3 flex h-12 w-12 items-center justify-center rounded-xl bg-brand-50 text-brand-600">
            <Boxes className="h-6 w-6" />
          </div>
          <h2 className="text-base font-bold text-slate-900">Nenhum modelo BIM carregado</h2>
          <p className="mx-auto mt-1 max-w-lg text-xs text-slate-500">
            Envie um arquivo <code>.ifc</code> (STEP IFC2x3 / IFC4 exportado do Revit, Archicad, TQS ou Eberick) ou uma planilha de quantitativos QTO (<code>.xlsx</code> / <code>.csv</code>). Todo o processamento ocorre localmente no navegador.
          </p>
          <div className="mt-5 flex flex-wrap justify-center gap-3">
            <button
              onClick={handleLoadDemo}
              className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-xs font-semibold text-white hover:bg-brand-700"
            >
              <Sparkles className="h-4 w-4" />
              Testar com Residência IFC4 de Demonstração
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Model metadata cards */}
          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
              <div className="text-[11px] font-medium uppercase text-slate-500">Projeto / Arquivo</div>
              <div className="mt-1 truncate text-sm font-bold text-slate-900">{parsed.projectName}</div>
              <div className="text-[11px] text-slate-500">{parsed.schema}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
              <div className="text-[11px] font-medium uppercase text-slate-500">Elementos Construtivos</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">{parsed.totalElements}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
              <div className="text-[11px] font-medium uppercase text-slate-500">Grupos Extraídos</div>
              <div className="mt-1 text-2xl font-bold text-brand-700">{parsed.groups.length}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 shadow-sm">
              <div className="text-[11px] font-medium uppercase text-slate-500">Pavimentos</div>
              <div className="mt-1 text-2xl font-bold text-slate-900">{parsed.storeys.length}</div>
            </div>
          </div>

          {/* Interactive 3D BIM Preview */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold text-slate-600 dark:text-slate-300">
                Visualização Espacial 3D
              </span>
              <button
                onClick={() => setShow3d((v) => !v)}
                className="text-xs font-semibold text-brand-600 dark:text-brand-400 hover:underline"
              >
                {show3d ? "Ocultar 3D" : "Mostrar Visualizador 3D"}
              </button>
            </div>
            {show3d && (
              <Ifc3dPreview
                parsed={parsed}
                storeyFilter={storeyFilter}
                onChangeStoreyFilter={setStoreyFilter}
                linkedKeys={linkedKeys}
                selectedGroupKey={selectedGroupKey}
                onSelectGroupKey={setSelectedGroupKey}
              />
            )}
          </div>

          {/* Storey filter */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600">
              <Layers className="h-3.5 w-3.5" />
              Pavimento:
            </span>
            <button
              onClick={() => setStoreyFilter("ALL")}
              className={`rounded-full px-3 py-1 text-xs font-semibold ${
                storeyFilter === "ALL"
                  ? "bg-slate-900 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              Todos ({parsed.groups.length})
            </button>
            {parsed.storeys.map((st) => (
              <button
                key={st}
                onClick={() => setStoreyFilter(st)}
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  storeyFilter === st
                    ? "bg-brand-600 text-white"
                    : "bg-slate-100 text-slate-700 hover:bg-slate-200"
                }`}
              >
                {st}
              </button>
            ))}
          </div>

          {/* Groups table */}
          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white shadow-sm">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-200 bg-slate-50 text-[11px] uppercase text-slate-600">
                <tr>
                  <th className="px-3 py-2.5">Pavimento / Classe</th>
                  <th className="px-3 py-2.5">Tipo / Família BIM</th>
                  <th className="px-3 py-2.5 text-right">Elem.</th>
                  <th className="px-3 py-2.5 text-right">Área (m²)</th>
                  <th className="px-3 py-2.5 text-right">Vol. (m³)</th>
                  <th className="px-3 py-2.5">Métrica</th>
                  <th className="px-3 py-2.5">Vincular à Planilha / Memória de Cálculo</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredGroups.map((g) => {
                  const metric = defaultMetricFor(g);
                  const { val, unit } = metricValue(g, metric);
                  return (
                    <tr
                      key={g.groupKey}
                      onClick={() => setSelectedGroupKey(g.groupKey)}
                      className={`cursor-pointer transition-colors ${
                        selectedGroupKey === g.groupKey
                          ? "bg-amber-50/80 dark:bg-amber-950/30 ring-1 ring-inset ring-amber-400"
                          : "hover:bg-slate-50/70 dark:hover:bg-slate-800/60"
                      }`}
                    >
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-800">{g.storeyName}</div>
                        <div className="text-[11px] text-slate-500">
                          {g.classLabel} <span className="font-mono text-[10px]">({g.ifcClass})</span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-medium text-slate-900">{g.typeName}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">{g.elementCount}</td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {d(g.totalAreaM2).gt(0) ? formatNumber(g.totalAreaM2, 2) : "—"}
                      </td>
                      <td className="px-3 py-2.5 text-right tabular-nums">
                        {d(g.totalVolumeM3).gt(0) ? formatNumber(g.totalVolumeM3, 3) : "—"}
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          value={metric}
                          onChange={(e) =>
                            setSelectedMetrics((prev) => ({
                              ...prev,
                              [g.groupKey]: e.target.value as "area" | "volume" | "length" | "count",
                            }))
                          }
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                        >
                          <option value="area">Área ({g.totalAreaM2} m²)</option>
                          <option value="volume">Volume ({g.totalVolumeM3} m³)</option>
                          <option value="length">Compr. ({g.totalLengthM} m)</option>
                          <option value="count">Contagem ({g.elementCount} un)</option>
                        </select>
                        <div className="mt-0.5 text-[10px] font-semibold text-brand-700">
                          Enviar: {val} {unit}
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <select
                            value={targetItemIds[g.groupKey] ?? ""}
                            onChange={(e) =>
                              setTargetItemIds((prev) => ({ ...prev, [g.groupKey]: e.target.value }))
                            }
                            className="max-w-[210px] rounded border border-slate-300 bg-white px-2 py-1 text-[11px]"
                          >
                            <option value="">Selecionar item existente...</option>
                            {allBudgetItems.map((bi) => (
                              <option key={bi.item.id} value={bi.item.id}>
                                {bi.label}
                              </option>
                            ))}
                          </select>
                          <button
                            onClick={() => handleLinkToExistingItem(g)}
                            disabled={!targetItemIds[g.groupKey]}
                            title="Vincular quantidade à Memória de Cálculo do item selecionado"
                            className="inline-flex items-center gap-1 rounded bg-brand-600 px-2 py-1 text-[11px] font-semibold text-white hover:bg-brand-700 disabled:opacity-40"
                          >
                            <Link2 className="h-3 w-3" />
                            Vincular
                          </button>
                          <button
                            onClick={() => handleCreateNewItemFromGroup(g)}
                            title="Criar novo item na planilha com Memória de Cálculo BIM"
                            className="inline-flex items-center gap-1 rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-700 hover:bg-slate-100"
                          >
                            <PlusCircle className="h-3 w-3" />
                            Novo item
                          </button>
                          {linkedKeys[g.groupKey] && (
                            <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-semibold text-emerald-800">
                              ✓ {linkedKeys[g.groupKey]}
                            </span>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  );
};
