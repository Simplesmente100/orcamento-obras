import React, { useMemo, useState } from "react";
import {
  AlertTriangle,
  CheckCircle2,
  FileSpreadsheet,
  Upload,
  X,
  ArrowRight,
  Layers,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import {
  buildStagesFromImport,
  detectHeaderAndColumns,
  importCompositionsToCustomBase,
  parseSpreadsheetBuffer,
  previewBudgetImport,
  type ColumnMapping,
  type ParsedWorkbookData,
} from "../lib/excelImporter";
import { formatBRL, formatNumber } from "../lib/decimal";
import type { Budget } from "../types";

interface ImportPlanilhaModalProps {
  open: boolean;
  onClose: () => void;
  initialMode?: "BUDGET" | "CUSTOM_COMPOSITIONS";
}

export const ImportPlanilhaModal: React.FC<ImportPlanilhaModalProps> = ({
  open,
  onClose,
  initialMode = "BUDGET",
}) => {
  const {
    activeBudget,
    updateBudget,
    createBudget,
    bases,
    customBase,
    updateCustomBase,
    setActiveTab,
  } = useApp();

  const [importMode, setImportMode] = useState<"BUDGET" | "CUSTOM_COMPOSITIONS">(initialMode);
  const [workbook, setWorkbook] = useState<ParsedWorkbookData | null>(null);
  const [selectedSheet, setSelectedSheet] = useState<string>("");
  const [mapping, setMapping] = useState<ColumnMapping>({
    headerRowIndex: 0,
    itemPathCol: null,
    sourceCol: null,
    codeCol: null,
    descriptionCol: null,
    unitCol: null,
    quantityCol: null,
    unitPriceCol: null,
    bdiCol: null,
    kindCol: null,
  });
  const [priceStrategy, setPriceStrategy] = useState<"KEEP_SHEET" | "ADOPT_BASE">("KEEP_SHEET");
  const [targetBudgetMode, setTargetBudgetMode] = useState<"APPEND_ACTIVE" | "NEW_BUDGET">("APPEND_ACTIVE");
  const [newBudgetName, setNewBudgetName] = useState<string>("");
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  const currentRows = useMemo(() => {
    if (!workbook || !selectedSheet) return [];
    return workbook.sheets[selectedSheet] ?? [];
  }, [workbook, selectedSheet]);

  const headerOptions = useMemo(() => {
    const hdr = currentRows[mapping.headerRowIndex] ?? [];
    return hdr.map((cell, idx) => ({
      idx,
      label: `Col ${idx + 1}: ${String(cell ?? "(vazio)").slice(0, 32)}`,
    }));
  }, [currentRows, mapping.headerRowIndex]);

  const preview = useMemo(() => {
    if (!workbook || currentRows.length === 0 || importMode !== "BUDGET") return null;
    return previewBudgetImport(currentRows, mapping, {
      defaultSourceKey: activeBudget.defaultSourceKey,
      defaultReferenceKey: activeBudget.defaultReferenceKey,
      defaultRegion: activeBudget.defaultRegion,
      defaultRegime: activeBudget.defaultRegime,
      priceStrategy,
      bases,
    });
  }, [workbook, currentRows, mapping, activeBudget, priceStrategy, bases, importMode]);

  if (!open) return null;

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setError(null);
    setSuccessMsg(null);
    try {
      const buf = await file.arrayBuffer();
      const parsed = await parseSpreadsheetBuffer(buf, file.name);
      if (parsed.sheetNames.length === 0) {
        setError("O arquivo não contém abas legíveis.");
        return;
      }
      const bestSheet =
        parsed.sheetNames.find((n) => /sint|or[cç]am|planil/i.test(n)) ??
        parsed.sheetNames[0];
      setWorkbook(parsed);
      setSelectedSheet(bestSheet);
      setMapping(detectHeaderAndColumns(parsed.sheets[bestSheet] ?? []));
      setNewBudgetName(file.name.replace(/\.[^.]+$/, ""));
    } catch (err) {
      setError(`Erro ao ler planilha: ${err instanceof Error ? err.message : String(err)}`);
    }
  };

  const handleSheetSelect = (sheetName: string) => {
    setSelectedSheet(sheetName);
    if (workbook) {
      setMapping(detectHeaderAndColumns(workbook.sheets[sheetName] ?? []));
    }
  };

  const handleConfirmImport = () => {
    if (!workbook || currentRows.length === 0) return;

    if (importMode === "CUSTOM_COMPOSITIONS") {
      const { updatedBase, importedCount } = importCompositionsToCustomBase(
        currentRows,
        mapping,
        customBase
      );
      if (importedCount === 0) {
        setError("Nenhuma nova composição foi importada. Verifique o mapeamento das colunas.");
        return;
      }
      updateCustomBase(updatedBase);
      setSuccessMsg(`${importedCount} composição(ões) importada(s) para a Base Própria!`);
      setTimeout(() => {
        onClose();
        setActiveTab("composicoes");
      }, 900);
      return;
    }

    if (!preview || preview.itemsCount === 0) {
      setError("Nenhum item válido para importar.");
      return;
    }

    const stages = buildStagesFromImport(preview, {
      defaultSourceKey: activeBudget.defaultSourceKey,
      defaultReferenceKey: activeBudget.defaultReferenceKey,
      defaultRegion: activeBudget.defaultRegion,
      defaultRegime: activeBudget.defaultRegime,
      priceStrategy,
      bases,
    });

    if (targetBudgetMode === "APPEND_ACTIVE") {
      updateBudget({
        ...activeBudget,
        stages: [...activeBudget.stages, ...stages],
      });
    } else {
      const now = new Date().toISOString();
      const created: Budget = {
        ...activeBudget,
        id: `bud-imp-${Date.now()}`,
        name: newBudgetName.trim() || `Importado — ${workbook.fileName}`,
        stages,
        schedule: {},
        measurements: [],
        revisions: [],
        createdAt: now,
        updatedAt: now,
      };
      createBudget(created);
    }

    setSuccessMsg(
      `Importação concluída: ${stages.length} etapa(s) e ${preview.itemsCount} item(ns) adicionados!`
    );
    setTimeout(() => {
      onClose();
      setActiveTab("planilha");
    }, 900);
  };

  const renderColSelect = (
    label: string,
    field: keyof Omit<ColumnMapping, "headerRowIndex">
  ) => (
    <label className="block text-xs">
      <span className="mb-1 block font-medium text-slate-700">{label}</span>
      <select
        value={mapping[field] === null ? "" : String(mapping[field])}
        onChange={(e) =>
          setMapping((prev) => ({
            ...prev,
            [field]: e.target.value === "" ? null : Number(e.target.value),
          }))
        }
        className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs text-slate-900"
      >
        <option value="">— Não mapear —</option>
        {headerOptions.map((opt) => (
          <option key={opt.idx} value={opt.idx}>
            {opt.label}
          </option>
        ))}
      </select>
    </label>
  );

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-900/60 p-4 backdrop-blur-sm">
      <div className="flex max-h-[92vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-200 px-5 py-4">
          <div className="flex items-center gap-3">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-emerald-100 text-emerald-700">
              <FileSpreadsheet className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Importar Planilha Orçamentária (Excel / CSV / Padrão CAIXA & SINAPI)
              </h2>
              <p className="text-xs text-slate-500">
                Detecta etapas EAP, reconcilia códigos com as bases carregadas e preserva rastreabilidade.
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

        {/* Body */}
        <div className="flex-1 space-y-4 overflow-y-auto p-5">
          {/* Mode selector */}
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => setImportMode("BUDGET")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                importMode === "BUDGET"
                  ? "bg-brand-600 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              Planilha de Orçamento Sintético (EAP + Itens)
            </button>
            <button
              onClick={() => setImportMode("CUSTOM_COMPOSITIONS")}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                importMode === "CUSTOM_COMPOSITIONS"
                  ? "bg-brand-600 text-white"
                  : "bg-slate-100 text-slate-700 hover:bg-slate-200"
              }`}
            >
              Composições para Base Própria (CPU)
            </button>
          </div>

          {/* File upload */}
          <div className="rounded-lg border-2 border-dashed border-slate-300 bg-slate-50 p-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-3">
                <Upload className="h-5 w-5 text-slate-500" />
                <div>
                  <div className="text-sm font-semibold text-slate-800">
                    {workbook ? workbook.fileName : "Selecione um arquivo .xlsx, .xls ou .csv"}
                  </div>
                  <div className="text-xs text-slate-500">
                    Compatível com planilhas padrão CAIXA, SINAPI, SEINFRA, ORSE e exportações do OrçaObras Pro.
                  </div>
                </div>
              </div>
              <label className="cursor-pointer rounded-lg bg-slate-900 px-3.5 py-2 text-xs font-semibold text-white hover:bg-slate-800">
                Escolher arquivo
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={handleFileChange}
                  className="hidden"
                />
              </label>
            </div>
          </div>

          {error && (
            <div className="flex items-center gap-2 rounded-lg border border-red-200 bg-red-50 px-3.5 py-2.5 text-xs text-red-800">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {successMsg && (
            <div className="flex items-center gap-2 rounded-lg border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs font-semibold text-emerald-800">
              <CheckCircle2 className="h-4 w-4 shrink-0" />
              <span>{successMsg}</span>
            </div>
          )}

          {workbook && (
            <>
              {/* Sheet + Header row + Strategy */}
              <div className="grid grid-cols-1 gap-3 rounded-lg border border-slate-200 bg-slate-50/70 p-3.5 md:grid-cols-4">
                <label className="block text-xs">
                  <span className="mb-1 block font-medium text-slate-700">Aba da planilha</span>
                  <select
                    value={selectedSheet}
                    onChange={(e) => handleSheetSelect(e.target.value)}
                    className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                  >
                    {workbook.sheetNames.map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs">
                  <span className="mb-1 block font-medium text-slate-700">Linha do cabeçalho</span>
                  <input
                    type="number"
                    min={1}
                    max={Math.max(1, currentRows.length)}
                    value={mapping.headerRowIndex + 1}
                    onChange={(e) =>
                      setMapping((prev) => ({
                        ...prev,
                        headerRowIndex: Math.max(0, Number(e.target.value) - 1),
                      }))
                    }
                    className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                  />
                </label>

                {importMode === "BUDGET" && (
                  <>
                    <label className="block text-xs">
                      <span className="mb-1 block font-medium text-slate-700">Política de preços</span>
                      <select
                        value={priceStrategy}
                        onChange={(e) =>
                          setPriceStrategy(e.target.value as "KEEP_SHEET" | "ADOPT_BASE")
                        }
                        className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      >
                        <option value="KEEP_SHEET">Manter preço da planilha (quando informado)</option>
                        <option value="ADOPT_BASE">Adotar preço oficial da base carregada</option>
                      </select>
                    </label>

                    <label className="block text-xs">
                      <span className="mb-1 block font-medium text-slate-700">Destino</span>
                      <select
                        value={targetBudgetMode}
                        onChange={(e) =>
                          setTargetBudgetMode(e.target.value as "APPEND_ACTIVE" | "NEW_BUDGET")
                        }
                        className="w-full rounded-md border border-slate-300 bg-white px-2 py-1.5 text-xs"
                      >
                        <option value="APPEND_ACTIVE">Adicionar ao orçamento ativo</option>
                        <option value="NEW_BUDGET">Criar novo orçamento</option>
                      </select>
                    </label>
                  </>
                )}
              </div>

              {importMode === "BUDGET" && targetBudgetMode === "NEW_BUDGET" && (
                <label className="block text-xs">
                  <span className="mb-1 block font-medium text-slate-700">Nome do novo orçamento</span>
                  <input
                    type="text"
                    value={newBudgetName}
                    onChange={(e) => setNewBudgetName(e.target.value)}
                    className="w-full rounded-md border border-slate-300 px-3 py-1.5 text-sm"
                  />
                </label>
              )}

              {/* Column mapping grid */}
              <div className="rounded-lg border border-slate-200 p-3.5">
                <div className="mb-2.5 flex items-center gap-2 text-xs font-bold uppercase tracking-wider text-slate-600">
                  <Layers className="h-3.5 w-3.5" />
                  Mapeamento de Colunas
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                  {importMode === "BUDGET" && renderColSelect("Item / EAP", "itemPathCol")}
                  {importMode === "BUDGET" && renderColSelect("Fonte / Banco", "sourceCol")}
                  {renderColSelect("Código", "codeCol")}
                  {renderColSelect("Descrição *", "descriptionCol")}
                  {renderColSelect("Unidade", "unitCol")}
                  {importMode === "BUDGET" && renderColSelect("Quantidade", "quantityCol")}
                  {renderColSelect("Preço Unit. s/ BDI", "unitPriceCol")}
                  {importMode === "BUDGET" && renderColSelect("BDI (%)", "bdiCol")}
                </div>
              </div>

              {/* Preview summary & table */}
              {importMode === "BUDGET" && preview && (
                <div className="space-y-3">
                  <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-center">
                      <div className="text-[11px] text-slate-500">Etapas EAP</div>
                      <div className="text-lg font-bold text-slate-900">{preview.stagesCount}</div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-center">
                      <div className="text-[11px] text-slate-500">Itens</div>
                      <div className="text-lg font-bold text-slate-900">{preview.itemsCount}</div>
                    </div>
                    <div className="rounded-lg border border-emerald-200 bg-emerald-50 p-2.5 text-center">
                      <div className="text-[11px] text-emerald-700">Reconciliados</div>
                      <div className="text-lg font-bold text-emerald-800">{preview.matchedCount}</div>
                    </div>
                    <div className="rounded-lg border border-amber-200 bg-amber-50 p-2.5 text-center">
                      <div className="text-[11px] text-amber-700">Diverg. Preço</div>
                      <div className="text-lg font-bold text-amber-800">{preview.priceDiffCount}</div>
                    </div>
                    <div className="rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-center">
                      <div className="text-[11px] text-slate-500">Fora da Base</div>
                      <div className="text-lg font-bold text-slate-700">{preview.notFoundCount}</div>
                    </div>
                  </div>

                  {preview.warnings.length > 0 && (
                    <div className="space-y-1 rounded-lg border border-amber-200 bg-amber-50 p-3 text-xs text-amber-900">
                      {preview.warnings.map((w, idx) => (
                        <div key={idx} className="flex items-start gap-1.5">
                          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-600" />
                          <span>{w}</span>
                        </div>
                      ))}
                    </div>
                  )}

                  <div className="max-h-60 overflow-auto rounded-lg border border-slate-200">
                    <table className="w-full text-left text-xs">
                      <thead className="sticky top-0 bg-slate-100 text-[11px] uppercase text-slate-600">
                        <tr>
                          <th className="px-2.5 py-2">EAP</th>
                          <th className="px-2.5 py-2">Fonte / Cód.</th>
                          <th className="px-2.5 py-2">Descrição</th>
                          <th className="px-2.5 py-2">Und</th>
                          <th className="px-2.5 py-2 text-right">Qtd</th>
                          <th className="px-2.5 py-2 text-right">Planilha</th>
                          <th className="px-2.5 py-2 text-right">Base Oficial</th>
                          <th className="px-2.5 py-2">Status</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {preview.rows.slice(0, 60).map((row) => (
                          <tr
                            key={row.rowIndex}
                            className={row.rowType === "STAGE" ? "bg-slate-50 font-bold" : ""}
                          >
                            <td className="px-2.5 py-1.5 font-mono">{row.itemPath}</td>
                            <td className="px-2.5 py-1.5 font-mono text-[11px]">
                              {row.rowType === "ITEM"
                                ? `${row.sourceKey.toUpperCase()} ${row.code}`
                                : "ETAPA"}
                            </td>
                            <td className="max-w-xs truncate px-2.5 py-1.5">{row.description}</td>
                            <td className="px-2.5 py-1.5">{row.unit}</td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums">
                              {row.rowType === "ITEM" ? formatNumber(row.quantity, 2) : ""}
                            </td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums">
                              {row.sheetUnitPrice ? formatBRL(row.sheetUnitPrice) : "—"}
                            </td>
                            <td className="px-2.5 py-1.5 text-right tabular-nums">
                              {row.baseUnitPrice ? formatBRL(row.baseUnitPrice) : "—"}
                            </td>
                            <td className="px-2.5 py-1.5">
                              {row.rowType === "STAGE" ? (
                                <span className="rounded bg-slate-200 px-1.5 py-0.5 text-[10px]">Etapa</span>
                              ) : row.reconciliation === "MATCHED_EXACT" ? (
                                <span className="rounded bg-emerald-100 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-800">
                                  OK Base
                                </span>
                              ) : row.reconciliation === "MATCHED_PRICE_DIFF" ? (
                                <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-semibold text-amber-800">
                                  Dif. {row.priceDiffPercent}%
                                </span>
                              ) : (
                                <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] text-slate-600">
                                  Fora da base
                                </span>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-between border-t border-slate-200 bg-slate-50 px-5 py-3.5">
          <button
            onClick={onClose}
            className="rounded-lg border border-slate-300 bg-white px-4 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-100"
          >
            Cancelar
          </button>
          <button
            onClick={handleConfirmImport}
            disabled={!workbook || (importMode === "BUDGET" && (!preview || preview.itemsCount === 0))}
            className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-4 py-2 text-xs font-semibold text-white hover:bg-brand-700 disabled:cursor-not-allowed disabled:opacity-50"
          >
            Confirmar Importação
            <ArrowRight className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
