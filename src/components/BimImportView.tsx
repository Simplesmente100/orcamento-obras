import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  Boxes,
  CheckCircle2,
  Download,
  FileCode2,
  Layers,
  Link2,
  PlusCircle,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { canPerform } from "../lib/saasEngine";
import { calculateBudget } from "../lib/budgetCalc";
import { formatNumber } from "../lib/decimal";
import {
  applyBimAssignmentsToBudget,
  createMinimalIfcFixture,
  getGroupMetricQuantity,
  matchBimMappingRule,
  searchBaseCompositionsForMapping,
  type BimBudgetAssignment,
  type BimParseProgress,
  type WebIfcParseResult,
  type WebIfcQuantityGroup,
} from "../lib/webIfcEngine";
import { parseIfcFileAsync } from "../lib/bimWorkerRunner";
import { exportBimQtoToExcel } from "../lib/exportBimQto";
import type { BimMappingRule, BudgetLineItem } from "../types";
import { CadDxfPanel } from "./CadDxfPanel";

interface SelectedComp {
  sourceKey: string;
  code: string;
  description: string;
  unit: string;
  unitPrice: string | null;
  category?: string;
}

export const BimImportView: React.FC = () => {
  const { activeBudget, updateBudget, allBases, currentRole, setActiveTab } = useApp();
  const canEdit = canPerform(currentRole, "budget:write");

  const [subTab, setSubTab] = useState<"bim" | "cad">("bim");
  const [parsed, setParsed] = useState<WebIfcParseResult | null>(null);
  const [progress, setProgress] = useState<BimParseProgress | null>(null);
  const [isParsing, setIsParsing] = useState(false);
  const [storeyFilter, setStoreyFilter] = useState<string>("ALL");
  const [onlyMissingQty, setOnlyMissingQty] = useState<boolean>(false);
  const [selectedMetrics, setSelectedMetrics] = useState<Record<string, "area" | "volume" | "length" | "count">>({});
  const [targetItemIds, setTargetItemIds] = useState<Record<string, string>>({});
  const [selectedComps, setSelectedComps] = useState<Record<string, SelectedComp>>({});
  const [saveRuleFlags, setSaveRuleFlags] = useState<Record<string, boolean>>({});
  const [searchModalGroup, setSearchModalGroup] = useState<WebIfcQuantityGroup | null>(null);
  const [compQuery, setCompQuery] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const summary = useMemo(() => calculateBudget(activeBudget), [activeBudget]);
  const savedRules = activeBudget.bimMappingRules ?? [];

  const allBudgetItems = useMemo(() => {
    const list: Array<{ stageId: string; item: BudgetLineItem; label: string }> = [];
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        list.push({
          stageId: st.stage.id,
          item: ci.item,
          label: ci.itemCodePath + " — " + ci.item.description.slice(0, 48) + " (" + ci.item.unit + ")",
        });
      }
    }
    return list;
  }, [summary]);

  const searchResults = useMemo(
    () => (searchModalGroup ? searchBaseCompositionsForMapping(allBases, compQuery, 25) : []),
    [allBases, compQuery, searchModalGroup]
  );

  const filteredGroups = useMemo(() => {
    if (!parsed) return [];
    return parsed.groups.filter((g) => {
      if (storeyFilter !== "ALL" && g.storeyName !== storeyFilter) return false;
      if (onlyMissingQty && g.missingQuantityCount === 0) return false;
      return true;
    });
  }, [parsed, storeyFilter, onlyMissingQty]);

  const applyRulesToResult = (res: WebIfcParseResult) => {
    const nextComps: Record<string, SelectedComp> = {};
    const nextMetrics: Record<string, "area" | "volume" | "length" | "count"> = {};
    for (const g of res.groups) {
      const matched = matchBimMappingRule(g, savedRules);
      if (matched) {
        nextComps[g.groupKey] = {
          sourceKey: matched.sourceKey,
          code: matched.compositionCode,
          description: matched.description,
          unit: matched.unit,
          unitPrice: matched.unitPrice,
          category: matched.category,
        };
        nextMetrics[g.groupKey] = matched.metric;
      }
    }
    setSelectedComps(nextComps);
    setSelectedMetrics(nextMetrics);
  };

  const handleParseBuffer = async (data: Uint8Array, fileName: string) => {
    setError(null);
    setToast(null);
    setIsParsing(true);
    try {
      const res = await parseIfcFileAsync(data, fileName, {
        onProgress: (p) => setProgress(p),
      });
      setParsed(res);
      setStoreyFilter("ALL");
      setOnlyMissingQty(false);
      applyRulesToResult(res);
      setToast("IFC lido via web-ifc (WASM): " + res.totalElements + " elementos em " + res.groups.length + " grupos.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao processar arquivo IFC.");
    } finally {
      setIsParsing(false);
    }
  };

  const handleFileUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const buf = await file.arrayBuffer();
    await handleParseBuffer(new Uint8Array(buf), file.name);
    e.target.value = "";
  };

  const handleLoadDemo = async () => {
    const data = new TextEncoder().encode(createMinimalIfcFixture());
    await handleParseBuffer(data, "residencia_demo_ifc4.ifc");
  };

  const handleApplyGroup = (group: WebIfcQuantityGroup) => {
    if (!canEdit) return;
    const metric = selectedMetrics[group.groupKey] ?? group.suggestedMetric;
    const assignment: BimBudgetAssignment = {
      group,
      metric,
      targetItemId: targetItemIds[group.groupKey] || null,
      composition: selectedComps[group.groupKey],
      saveAsRule: Boolean(saveRuleFlags[group.groupKey] && selectedComps[group.groupKey]),
    };
    const res = applyBimAssignmentsToBudget(activeBudget, [assignment]);
    updateBudget(res.budget);
    setToast(
      "Quantitativo aplicado (" + group.guids.length + " GUIDs): " +
        res.createdCount + " criado(s), " + res.updatedCount + " atualizado(s)" +
        (res.savedRulesCount > 0 ? ", regra salva." : ".")
    );
  };

  const handleApplyAllMapped = () => {
    if (!canEdit || !parsed) return;
    const assignments: BimBudgetAssignment[] = filteredGroups
      .filter((g) => Boolean(selectedComps[g.groupKey] || targetItemIds[g.groupKey]))
      .map((g) => ({
        group: g,
        metric: selectedMetrics[g.groupKey] ?? g.suggestedMetric,
        targetItemId: targetItemIds[g.groupKey] || null,
        composition: selectedComps[g.groupKey],
        saveAsRule: Boolean(saveRuleFlags[g.groupKey] && selectedComps[g.groupKey]),
      }));
    if (assignments.length === 0) {
      setError("Associe pelo menos um grupo a uma composição da base ou a um item do orçamento.");
      return;
    }
    const res = applyBimAssignmentsToBudget(activeBudget, assignments);
    updateBudget(res.budget);
    setToast(
      "Lote BIM aplicado: " + res.createdCount + " criado(s), " + res.updatedCount + " atualizado(s), " + res.savedRulesCount + " regra(s) salva(s)."
    );
  };

  const handleDeleteRule = (ruleId: string) => {
    if (!canEdit) return;
    updateBudget({
      ...activeBudget,
      bimMappingRules: savedRules.filter((r: BimMappingRule) => r.id !== ruleId),
      updatedAt: new Date().toISOString(),
    });
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
            <Boxes className="h-6 w-6 text-blue-600" />
            Quantitativos BIM / CAD
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Leitura 100% no navegador com Web Worker, extração de IfcElementQuantity (Qto_*), rastreabilidade por GUID e regras reutilizáveis.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handleLoadDemo}
            disabled={isParsing}
            className="inline-flex items-center gap-2 rounded-lg border border-blue-200 bg-blue-50 px-3 py-2 text-sm font-medium text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
          >
            <Sparkles className="h-4 w-4" />
            Carregar IFC Demo
          </button>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-blue-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-blue-700">
            <Upload className="h-4 w-4" />
            Importar .IFC
            <input type="file" accept=".ifc" className="hidden" onChange={handleFileUpload} disabled={isParsing} />
          </label>
          {parsed && (
            <button
              type="button"
              onClick={() => exportBimQtoToExcel(parsed)}
              className="inline-flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              <Download className="h-4 w-4" />
              Exportar Excel (QTO)
            </button>
          )}
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setSubTab("bim")}
          className={"rounded-lg px-3.5 py-1.5 text-sm font-semibold " + (subTab === "bim" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300")}
        >
          BIM / IFC (web-ifc WASM)
        </button>
        <button
          type="button"
          onClick={() => setSubTab("cad")}
          className={"rounded-lg px-3.5 py-1.5 text-sm font-semibold " + (subTab === "cad" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300")}
        >
          CAD / DXF (Camadas & Blocos)
        </button>
      </div>
      {subTab === "cad" ? <CadDxfPanel /> : (<>
      {!canEdit && (
        <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
          Modo somente leitura: seu perfil pode inspecionar e exportar quantitativos, mas não alterar o orçamento.
        </div>
      )}

      {isParsing && progress && (
        <div className="rounded-xl border border-blue-200 bg-blue-50/70 p-4 dark:border-blue-800 dark:bg-blue-950/30">
          <div className="mb-1.5 flex items-center justify-between text-sm font-medium text-blue-800 dark:text-blue-200">
            <span>{progress.message}</span>
            <span>{progress.percent}%</span>
          </div>
          <div className="h-2 w-full overflow-hidden rounded-full bg-blue-200 dark:bg-blue-900">
            <div className="h-full bg-blue-600 transition-all" style={{ width: progress.percent + "%" }} />
          </div>
        </div>
      )}

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {toast && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          <div className="flex items-center gap-2">
            <CheckCircle2 className="h-4 w-4 shrink-0" />
            <span>{toast}</span>
          </div>
          <button type="button" onClick={() => setActiveTab("planilha")} className="text-xs font-semibold underline">
            Ver na Planilha
          </button>
        </div>
      )}

      {parsed && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Projeto / Schema</div>
              <div className="truncate text-sm font-bold text-slate-900 dark:text-white">{parsed.projectName}</div>
              <div className="text-xs text-slate-400">{parsed.schema} • {parsed.fileName}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Elementos / Grupos</div>
              <div className="text-xl font-bold text-slate-900 dark:text-white">{parsed.totalElements} <span className="text-sm font-normal text-slate-400">/ {parsed.groups.length}</span></div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Área Total (m²)</div>
              <div className="text-xl font-bold text-blue-600">{formatNumber(parsed.totalAreaM2, 2)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Volume Total (m³)</div>
              <div className="text-xl font-bold text-indigo-600">{formatNumber(parsed.totalVolumeM3, 2)}</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Sem Quantidade (Qto)</div>
              <div className={"text-xl font-bold " + (parsed.elementsWithoutQuantities > 0 ? "text-amber-600" : "text-emerald-600")}>
                {parsed.elementsWithoutQuantities}
              </div>
            </div>
          </div>

          {parsed.warnings.length > 0 && (
            <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-200">
              {parsed.warnings.map((w, i) => (
                <div key={i} className="flex items-center gap-1.5"><AlertTriangle className="h-3.5 w-3.5 shrink-0" />{w}</div>
              ))}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-wrap items-center gap-2">
              <Layers className="h-4 w-4 text-slate-400" />
              <select
                value={storeyFilter}
                onChange={(e) => setStoreyFilter(e.target.value)}
                className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-sm dark:border-slate-700 dark:bg-slate-800"
              >
                <option value="ALL">Todos os pavimentos ({parsed.storeys.length})</option>
                {parsed.storeys.map((s) => <option key={s} value={s}>{s}</option>)}
              </select>
              <label className="inline-flex items-center gap-1.5 text-xs text-slate-600 dark:text-slate-300">
                <input type="checkbox" checked={onlyMissingQty} onChange={(e) => setOnlyMissingQty(e.target.checked)} />
                Mostrar só grupos sem quantidade
              </label>
            </div>
            {canEdit && (
              <button
                type="button"
                onClick={handleApplyAllMapped}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700"
              >
                <PlusCircle className="h-4 w-4" />
                Gerar / Atualizar Todos Associados no Orçamento
              </button>
            )}
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/60">
                <tr>
                  <th className="px-3 py-2.5 text-left">Elemento / Pavimento</th>
                  <th className="px-3 py-2.5 text-left">Material / Tipo</th>
                  <th className="px-3 py-2.5 text-right">Qtd.</th>
                  <th className="px-3 py-2.5 text-left">Métrica</th>
                  <th className="px-3 py-2.5 text-left">Composição / Item do Orçamento</th>
                  <th className="px-3 py-2.5 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filteredGroups.map((g) => {
                  const metric = selectedMetrics[g.groupKey] ?? g.suggestedMetric;
                  const mq = getGroupMetricQuantity(g, metric);
                  const comp = selectedComps[g.groupKey];
                  return (
                    <tr key={g.groupKey} className="hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                      <td className="px-3 py-2.5">
                        <div className="font-semibold text-slate-900 dark:text-white">{g.categoryLabel} <span className="font-mono text-xs font-normal text-slate-400">({g.ifcClass})</span></div>
                        <div className="text-xs text-slate-500">{g.storeyName} • {g.elementCount} elem. • GUIDs: {g.guids.slice(0, 2).join(", ")}{g.guids.length > 2 ? "..." : ""}</div>
                        {g.missingQuantityCount > 0 && (
                          <span className="mt-1 inline-flex items-center gap-1 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-medium text-amber-800 dark:bg-amber-900/50 dark:text-amber-200">
                            <AlertTriangle className="h-3 w-3" /> {g.missingQuantityCount} sem quantidade (Qto)
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-xs">
                        <div className="font-medium text-slate-700 dark:text-slate-200">{g.objectType}</div>
                        <div className="text-slate-500">{g.material}</div>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono font-semibold">
                        {formatNumber(mq.value, 2)} <span className="text-xs font-normal text-slate-400">{mq.unit}</span>
                      </td>
                      <td className="px-3 py-2.5">
                        <select
                          value={metric}
                          onChange={(e) => setSelectedMetrics((prev) => ({ ...prev, [g.groupKey]: e.target.value as "area" | "volume" | "length" | "count" }))}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                        >
                          <option value="area">Área ({formatNumber(g.totalAreaM2, 2)} m²)</option>
                          <option value="volume">Volume ({formatNumber(g.totalVolumeM3, 2)} m³)</option>
                          <option value="length">Compr. ({formatNumber(g.totalLengthM, 2)} m)</option>
                          <option value="count">Unid. ({g.elementCount} un)</option>
                        </select>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="space-y-1.5">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              disabled={!canEdit}
                              onClick={() => { setSearchModalGroup(g); setCompQuery(g.objectType.split(" ")[0] || ""); }}
                              className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-xs font-medium text-blue-700 hover:bg-blue-100 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
                            >
                              <Search className="h-3 w-3" />
                              {comp ? comp.code + " (" + comp.unit + ")" : "Buscar na Base"}
                            </button>
                            {comp && (
                              <label className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                                <input
                                  type="checkbox"
                                  checked={Boolean(saveRuleFlags[g.groupKey])}
                                  onChange={(e) => setSaveRuleFlags((prev) => ({ ...prev, [g.groupKey]: e.target.checked }))}
                                />
                                Salvar regra
                              </label>
                            )}
                          </div>
                          {comp && <div className="max-w-xs truncate text-[11px] text-slate-500">{comp.description}</div>}
                          <select
                            disabled={!canEdit}
                            value={targetItemIds[g.groupKey] ?? ""}
                            onChange={(e) => setTargetItemIds((prev) => ({ ...prev, [g.groupKey]: e.target.value }))}
                            className="w-full max-w-xs rounded border border-slate-200 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                          >
                            <option value="">Criar novo item na etapa BIM...</option>
                            {allBudgetItems.map((bi) => (
                              <option key={bi.item.id} value={bi.item.id}>Atualizar: {bi.label}</option>
                            ))}
                          </select>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-right">
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() => handleApplyGroup(g)}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          <Link2 className="h-3.5 w-3.5" />
                          Aplicar
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {savedRules.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h2 className="mb-2 flex items-center gap-2 text-sm font-bold text-slate-800 dark:text-slate-100">
            <FileCode2 className="h-4 w-4 text-blue-600" />
            Regras de Mapeamento BIM Salvas ({savedRules.length})
          </h2>
          <div className="space-y-1.5 text-xs">
            {savedRules.map((r) => (
              <div key={r.id} className="flex items-center justify-between rounded-lg bg-slate-50 px-3 py-2 dark:bg-slate-800/60">
                <div>
                  <span className="font-mono font-semibold text-blue-600">{r.ifcClass}</span>
                  {r.materialPattern && <span className="ml-2 text-slate-500">Material: {r.materialPattern}</span>}
                  {r.objectTypePattern && <span className="ml-2 text-slate-500">Tipo: {r.objectTypePattern}</span>}
                  <span className="mx-2 text-slate-400">→</span>
                  <span className="font-semibold">{r.compositionCode}</span> — {r.description.slice(0, 60)} ({r.unit})
                </div>
                {canEdit && (
                  <button type="button" onClick={() => handleDeleteRule(r.id)} className="text-red-500 hover:text-red-700">
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {searchModalGroup && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white p-5 shadow-xl dark:bg-slate-900">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-bold">Associar Composição — {searchModalGroup.categoryLabel} ({searchModalGroup.objectType})</h3>
              <button type="button" onClick={() => setSearchModalGroup(null)} className="text-sm text-slate-500 hover:text-slate-800">Fechar</button>
            </div>
            <input
              type="text"
              value={compQuery}
              onChange={(e) => setCompQuery(e.target.value)}
              placeholder="Buscar por código ou descrição nas bases importadas..."
              className="mb-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
            />
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {searchResults.length === 0 ? (
                <div className="py-6 text-center text-sm text-slate-500">Nenhuma composição encontrada nas bases importadas.</div>
              ) : (
                searchResults.map((c) => (
                  <button
                    key={c.sourceKey + "-" + c.code}
                    type="button"
                    onClick={() => {
                      setSelectedComps((prev) => ({
                        ...prev,
                        [searchModalGroup.groupKey]: {
                          sourceKey: c.sourceKey,
                          code: c.code,
                          description: c.description,
                          unit: c.unit,
                          unitPrice: c.unitPrice,
                          category: c.category,
                        },
                      }));
                      setSearchModalGroup(null);
                    }}
                    className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:bg-blue-50 dark:border-slate-700 dark:hover:bg-slate-800"
                  >
                    <div className="min-w-0 pr-3">
                      <div className="font-semibold"><span className="font-mono text-blue-600">{c.code}</span> • {c.sourceLabel}</div>
                      <div className="truncate text-slate-600 dark:text-slate-300">{c.description}</div>
                    </div>
                    <div className="shrink-0 text-right font-mono">
                      <div>{c.unit}</div>
                      <div className="text-slate-500">{c.unitPrice ? "R$ " + formatNumber(c.unitPrice, 2) : "Sem preço"}</div>
                    </div>
                  </button>
                ))
              )}
            </div>
          </div>
        </div>
      )}
      </>)}
    </div>
  );
};