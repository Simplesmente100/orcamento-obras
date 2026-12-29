import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Info,
  Link2,
  Ruler,
  Search,
  Sparkles,
  Trash2,
  Upload,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { canPerform } from "../lib/saasEngine";
import { formatNumber } from "../lib/decimal";
import { searchBaseCompositionsForMapping } from "../lib/webIfcEngine";
import {
  applyCadAssignmentsToBudget,
  createDemoDxfFixture,
  matchCadMappingRule,
  parseDxfContent,
  recomputeDxfWithScale,
  validateCadFileName,
  type CadBudgetAssignment,
  type DxfParseResult,
} from "../lib/dxfEngine";
import { exportDxfQtoToExcel } from "../lib/exportDxfQto";
import type { CadMappingRule } from "../types";

interface SelectedComp {
  sourceKey: string;
  code: string;
  description: string;
  unit: string;
  unitPrice: string | null;
  category?: string;
}

export const CadDxfPanel: React.FC = () => {
  const { activeBudget, updateBudget, allBases, currentRole, setActiveTab } = useApp();
  const canEdit = canPerform(currentRole, "budget:write");
  const savedRules = activeBudget.cadMappingRules ?? [];

  const [parsed, setParsed] = useState<DxfParseResult | null>(null);
  const [scaleInput, setScaleInput] = useState("1");
  const [layerMetrics, setLayerMetrics] = useState<Record<string, "length" | "area">>({});
  const [selectedComps, setSelectedComps] = useState<Record<string, SelectedComp>>({});
  const [saveRuleFlags, setSaveRuleFlags] = useState<Record<string, boolean>>({});
  const [searchKey, setSearchKey] = useState<{ key: string; label: string } | null>(null);
  const [compQuery, setCompQuery] = useState("");
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const searchResults = useMemo(
    () => (searchKey ? searchBaseCompositionsForMapping(allBases, compQuery, 25) : []),
    [allBases, compQuery, searchKey]
  );

  const applyRules = (res: DxfParseResult) => {
    const comps: Record<string, SelectedComp> = {};
    const metrics: Record<string, "length" | "area"> = {};
    for (const l of res.layers) {
      const m = matchCadMappingRule("LAYER", l.layer, savedRules);
      if (m) {
        comps["LAYER:" + l.layer] = {
          sourceKey: m.sourceKey,
          code: m.compositionCode,
          description: m.description,
          unit: m.unit,
          unitPrice: m.unitPrice,
          category: m.category,
        };
        if (m.metric === "area" || m.metric === "length") metrics[l.layer] = m.metric;
      }
    }
    for (const b of res.blocks) {
      const m = matchCadMappingRule("BLOCK", b.blockName, savedRules);
      if (m) {
        comps["BLOCK:" + b.key] = {
          sourceKey: m.sourceKey,
          code: m.compositionCode,
          description: m.description,
          unit: m.unit,
          unitPrice: m.unitPrice,
          category: m.category,
        };
      }
    }
    setSelectedComps(comps);
    setLayerMetrics(metrics);
  };

  const handleParseText = (text: string, fileName: string) => {
    setError(null);
    setToast(null);
    try {
      const sf = Number(scaleInput) > 0 ? Number(scaleInput) : 1;
      const res = parseDxfContent(text, fileName, sf);
      setParsed(res);
      applyRules(res);
      setToast("DXF processado: " + res.totalEntities + " entidades em " + res.layers.length + " camadas e " + res.totalBlocks + " blocos.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erro ao processar arquivo DXF.");
    }
  };

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const check = validateCadFileName(file.name);
    if (!check.ok) {
      setError(check.error || "Arquivo inválido.");
      e.target.value = "";
      return;
    }
    const text = await file.text();
    handleParseText(text, file.name);
    e.target.value = "";
  };

  const handleScaleChange = (val: string) => {
    setScaleInput(val);
    const n = Number(val);
    if (parsed && Number.isFinite(n) && n > 0) {
      setParsed(recomputeDxfWithScale(parsed, n));
    }
  };

  const handleApplyLayer = (layerName: string, lengthM: string, areaM2: string) => {
    if (!canEdit) return;
    const metric = layerMetrics[layerName] ?? (Number(areaM2) > 0 ? "area" : "length");
    const key = "LAYER:" + layerName;
    const assignment: CadBudgetAssignment = {
      kind: "LAYER",
      name: layerName,
      layer: layerName,
      metric,
      quantity: metric === "area" ? areaM2 : lengthM,
      unit: metric === "area" ? "m²" : "m",
      composition: selectedComps[key],
      saveAsRule: Boolean(saveRuleFlags[key] && selectedComps[key]),
    };
    const res = applyCadAssignmentsToBudget(activeBudget, [assignment]);
    updateBudget(res.budget);
    setToast("Camada " + layerName + " aplicada ao orçamento (" + res.createdCount + " criado, " + res.updatedCount + " atualizado).");
  };

  const handleApplyBlock = (blockKey: string, blockName: string, layer: string, count: number) => {
    if (!canEdit) return;
    const key = "BLOCK:" + blockKey;
    const assignment: CadBudgetAssignment = {
      kind: "BLOCK",
      name: blockName,
      layer,
      metric: "count",
      quantity: String(count),
      unit: "un",
      composition: selectedComps[key],
      saveAsRule: Boolean(saveRuleFlags[key] && selectedComps[key]),
    };
    const res = applyCadAssignmentsToBudget(activeBudget, [assignment]);
    updateBudget(res.budget);
    setToast("Bloco " + blockName + " (" + count + " un) aplicado ao orçamento.");
  };

  const handleDeleteRule = (id: string) => {
    if (!canEdit) return;
    updateBudget({
      ...activeBudget,
      cadMappingRules: savedRules.filter((r: CadMappingRule) => r.id !== id),
      updatedAt: new Date().toISOString(),
    });
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-blue-200 bg-blue-50/60 p-3.5 text-xs text-blue-900 dark:border-blue-800 dark:bg-blue-950/30 dark:text-blue-200">
        <div className="flex items-start gap-2">
          <Info className="mt-0.5 h-4 w-4 shrink-0 text-blue-600" />
          <div>
            <strong>Importação CAD (.DXF):</strong> lê camadas, linhas, polilinhas (com arcos/bulges), áreas fechadas (Shoelace), arcos, círculos e blocos (INSERT).{' '}
            <span className="font-semibold text-amber-700 dark:text-amber-300">Arquivos .DWG não são suportados</span> (formato proprietário — salve como .DXF no AutoCAD, LibreCAD ou ODA File Converter).
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleParseText(createDemoDxfFixture(), "planta_demo_cad.dxf")}
            className="inline-flex items-center gap-1.5 rounded-lg border border-blue-300 bg-white px-3 py-1.5 text-xs font-semibold text-blue-700 hover:bg-blue-50 dark:border-blue-700 dark:bg-slate-900 dark:text-blue-300"
          >
            <Sparkles className="h-3.5 w-3.5" />
            Carregar DXF Demo
          </button>
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700">
            <Upload className="h-3.5 w-3.5" />
            Importar .DXF
            <input type="file" accept=".dxf,.dwg" className="hidden" onChange={handleFileChange} />
          </label>
          {parsed && (
            <button
              type="button"
              onClick={() => exportDxfQtoToExcel(parsed)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
            >
              <Download className="h-3.5 w-3.5" />
              Exportar Excel
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {toast && (
        <div className="flex items-center justify-between rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200">
          <div className="flex items-center gap-2"><CheckCircle2 className="h-4 w-4" />{toast}</div>
          <button type="button" onClick={() => setActiveTab("planilha")} className="text-xs font-semibold underline">Ver na Planilha</button>
        </div>
      )}

      {parsed && (
        <>
          <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Unidade ($INSUNITS)</div>
              <div className="text-sm font-bold text-slate-900 dark:text-white">{parsed.insUnitsLabel}</div>
              <div className="text-[11px] text-slate-400">Fator base: {parsed.unitToMeters} m</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Fator de Escala Extra</div>
              <input
                type="number"
                step="0.01"
                min="0.0001"
                value={scaleInput}
                onChange={(e) => handleScaleChange(e.target.value)}
                className="mt-1 w-full rounded border border-slate-300 px-2 py-1 text-sm font-mono dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Comprimento Total</div>
              <div className="text-lg font-bold text-blue-600">{formatNumber(parsed.totalLengthM, 2)} m</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Área Total Fechada</div>
              <div className="text-lg font-bold text-indigo-600">{formatNumber(parsed.totalAreaM2, 2)} m²</div>
            </div>
            <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
              <div className="text-xs text-slate-500">Blocos (INSERT)</div>
              <div className="text-lg font-bold text-emerald-600">{parsed.totalBlocks} un</div>
            </div>
          </div>

          <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-200 px-4 py-2.5 text-sm font-bold dark:border-slate-800">
              <Ruler className="mr-1.5 inline h-4 w-4 text-blue-600" />
              Quantitativos por Camada ({parsed.layers.length})
            </div>
            <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
              <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/60">
                <tr>
                  <th className="px-3 py-2 text-left">Camada</th>
                  <th className="px-3 py-2 text-right">Comprimento (m)</th>
                  <th className="px-3 py-2 text-right">Área (m²)</th>
                  <th className="px-3 py-2 text-left">Métrica</th>
                  <th className="px-3 py-2 text-left">Composição</th>
                  <th className="px-3 py-2 text-right">Ação</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {parsed.layers.map((l) => {
                  const key = "LAYER:" + l.layer;
                  const metric = layerMetrics[l.layer] ?? (Number(l.totalAreaM2) > 0 ? "area" : "length");
                  const comp = selectedComps[key];
                  return (
                    <tr key={l.layer}>
                      <td className="px-3 py-2">
                        <div className="font-semibold">{l.layer}</div>
                        <div className="text-[11px] text-slate-500">{l.entityCount} ent. (L:{l.lineCount} PL:{l.polylineCount} A:{l.arcCount} C:{l.circleCount} B:{l.insertCount})</div>
                      </td>
                      <td className="px-3 py-2 text-right font-mono">{formatNumber(l.totalLengthM, 2)}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatNumber(l.totalAreaM2, 2)}</td>
                      <td className="px-3 py-2">
                        <select
                          value={metric}
                          onChange={(e) => setLayerMetrics((prev) => ({ ...prev, [l.layer]: e.target.value as "length" | "area" }))}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs dark:border-slate-700 dark:bg-slate-800"
                        >
                          <option value="length">Comprimento (m)</option>
                          <option value="area">Área (m²)</option>
                        </select>
                      </td>
                      <td className="px-3 py-2">
                        <div className="flex items-center gap-1.5">
                          <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() => { setSearchKey({ key, label: "Camada " + l.layer }); setCompQuery(l.layer); }}
                            className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-xs text-blue-700 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
                          >
                            <Search className="h-3 w-3" />
                            {comp ? comp.code : "Buscar Base"}
                          </button>
                          {comp && (
                            <label className="inline-flex items-center gap-1 text-[11px] text-slate-500">
                              <input type="checkbox" checked={Boolean(saveRuleFlags[key])} onChange={(e) => setSaveRuleFlags((p) => ({ ...p, [key]: e.target.checked }))} />
                              Regra
                            </label>
                          )}
                        </div>
                      </td>
                      <td className="px-3 py-2 text-right">
                        <button
                          type="button"
                          disabled={!canEdit}
                          onClick={() => handleApplyLayer(l.layer, l.totalLengthM, l.totalAreaM2)}
                          className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                        >
                          <Link2 className="h-3 w-3" /> Aplicar
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>

          {parsed.blocks.length > 0 && (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <div className="border-b border-slate-200 px-4 py-2.5 text-sm font-bold dark:border-slate-800">
                Contagem de Blocos (INSERT) ({parsed.blocks.length})
              </div>
              <table className="min-w-full divide-y divide-slate-200 text-sm dark:divide-slate-800">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500 dark:bg-slate-800/60">
                  <tr>
                    <th className="px-3 py-2 text-left">Bloco</th>
                    <th className="px-3 py-2 text-left">Camada</th>
                    <th className="px-3 py-2 text-right">Qtd. (un)</th>
                    <th className="px-3 py-2 text-left">Composição</th>
                    <th className="px-3 py-2 text-right">Ação</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {parsed.blocks.map((b) => {
                    const key = "BLOCK:" + b.key;
                    const comp = selectedComps[key];
                    return (
                      <tr key={b.key}>
                        <td className="px-3 py-2 font-mono font-semibold">{b.blockName}</td>
                        <td className="px-3 py-2 text-xs text-slate-500">{b.layer}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold">{b.count}</td>
                        <td className="px-3 py-2">
                          <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() => { setSearchKey({ key, label: "Bloco " + b.blockName }); setCompQuery(b.blockName.replace(/_/g, " ")); }}
                            className="inline-flex items-center gap-1 rounded border border-blue-200 bg-blue-50 px-2 py-1 text-xs text-blue-700 disabled:opacity-50 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
                          >
                            <Search className="h-3 w-3" /> {comp ? comp.code : "Buscar Base"}
                          </button>
                        </td>
                        <td className="px-3 py-2 text-right">
                          <button
                            type="button"
                            disabled={!canEdit}
                            onClick={() => handleApplyBlock(b.key, b.blockName, b.layer, b.count)}
                            className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                          >
                            <Link2 className="h-3 w-3" /> Aplicar
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {savedRules.length > 0 && (
        <div className="rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <h3 className="mb-2 text-sm font-bold">Regras CAD Salvas ({savedRules.length})</h3>
          <div className="space-y-1 text-xs">
            {savedRules.map((r) => (
              <div key={r.id} className="flex items-center justify-between rounded bg-slate-50 px-3 py-1.5 dark:bg-slate-800/60">
                <span>[{r.matchKind}] <strong>{r.pattern}</strong> → {r.compositionCode} ({r.unit})</span>
                {canEdit && <button type="button" onClick={() => handleDeleteRule(r.id)} className="text-red-500"><Trash2 className="h-3.5 w-3.5" /></button>}
              </div>
            ))}
          </div>
        </div>
      )}

      {searchKey && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <div className="w-full max-w-2xl rounded-2xl bg-white p-5 shadow-xl dark:bg-slate-900">
            <div className="mb-3 flex items-center justify-between">
              <h3 className="text-base font-bold">Associar Composição — {searchKey.label}</h3>
              <button type="button" onClick={() => setSearchKey(null)} className="text-sm text-slate-500">Fechar</button>
            </div>
            <input
              type="text"
              value={compQuery}
              onChange={(e) => setCompQuery(e.target.value)}
              placeholder="Buscar por código ou descrição nas bases importadas..."
              className="mb-3 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-800"
            />
            <div className="max-h-72 space-y-1 overflow-y-auto">
              {searchResults.map((c) => (
                <button
                  key={c.sourceKey + "-" + c.code}
                  type="button"
                  onClick={() => {
                    setSelectedComps((prev) => ({
                      ...prev,
                      [searchKey.key]: { sourceKey: c.sourceKey, code: c.code, description: c.description, unit: c.unit, unitPrice: c.unitPrice, category: c.category },
                    }));
                    setSearchKey(null);
                  }}
                  className="flex w-full items-center justify-between rounded-lg border border-slate-200 px-3 py-2 text-left text-xs hover:bg-blue-50 dark:border-slate-700 dark:hover:bg-slate-800"
                >
                  <div className="min-w-0 pr-3">
                    <div className="font-semibold"><span className="font-mono text-blue-600">{c.code}</span> • {c.sourceLabel}</div>
                    <div className="truncate text-slate-600 dark:text-slate-300">{c.description}</div>
                  </div>
                  <div className="shrink-0 text-right font-mono">{c.unit} • {c.unitPrice ? "R$ " + formatNumber(c.unitPrice, 2) : "Sem preço"}</div>
                </button>
              ))}
            </div>
          </div>
        </div>
      )}
    </div>
  );
};