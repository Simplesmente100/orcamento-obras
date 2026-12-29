import React, { useMemo, useState } from "react";
import {
  AlertCircle,
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSearch,
  FileText,
  Info,
  Scale,
  Upload,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { formatBRL, formatNumber } from "../lib/decimal";
import {
  compareEstimatedVsProposed,
  parseProposedBudgetFromJson,
  parseProposedBudgetFromSpreadsheet,
  runAutoAudit,
  type AuditCategory,
  type AuditSeverity,
  type ProposalComparisonReport,
} from "../lib/autoAudit";
import { exportAutoAuditToExcel, exportAutoAuditToPdf } from "../lib/exportAuditReport";
import { useHydratedBases } from "../lib/cloudBaseHydrator";

const CATEGORY_LABELS: Record<AuditCategory, string> = {
  PRECO_ACIMA: "Preço Acima",
  PRECO_ABAIXO: "Preço Abaixo",
  PRECO_ZERADO: "Preço Zerado",
  COMPOSICAO_INCOMPLETA: "CPU Incompleta",
  UNIDADE_INCOMPATIVEL: "Unidade Incompatível",
  UNIDADE_NORMALIZACAO: "Grafia de Unidade",
  INTEGRIDADE: "Integridade",
};

export const AutoAuditView: React.FC = () => {
  const { activeBudget, allBases, apiConfig, saas } = useApp();
  const { hydratedBases, isHydrating, usingCloudOfficial } = useHydratedBases(
    activeBudget,
    allBases,
    apiConfig.baseUrl,
    saas.cloudSession?.accessToken
  );
  const [subTab, setSubTab] = useState<"divergencias" | "proposta">("divergencias");
  const [threshold, setThreshold] = useState<number>(10);
  const [sevFilter, setSevFilter] = useState<AuditSeverity | "ALL">("ALL");
  const [catFilter, setCatFilter] = useState<AuditCategory | "ALL">("ALL");
  const [search, setSearch] = useState("");
  const [comparison, setComparison] = useState<ProposalComparisonReport | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const report = useMemo(
    () => runAutoAudit(activeBudget, hydratedBases, { thresholdPercent: threshold }),
    [activeBudget, hydratedBases, threshold]
  );

  const filteredFindings = useMemo(() => {
    const q = search.trim().toLowerCase();
    return report.findings.filter((f) => {
      if (sevFilter !== "ALL" && f.severity !== sevFilter) return false;
      if (catFilter !== "ALL" && f.category !== catFilter) return false;
      if (q && !f.code.toLowerCase().includes(q) && !f.description.toLowerCase().includes(q) && !f.message.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [report.findings, sevFilter, catFilter, search]);

  const handleUploadProposed = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    setUploadError(null);
    try {
      const lower = file.name.toLowerCase();
      const items = lower.endsWith(".json")
        ? parseProposedBudgetFromJson(await file.text())
        : await parseProposedBudgetFromSpreadsheet(await file.arrayBuffer(), file.name);
      if (items.length === 0) {
        setUploadError("Nenhum item com código foi encontrado no arquivo importado. Use JSON do OrçaObras ou planilha com colunas Código, Qtd e Preço.");
      } else {
        setComparison(compareEstimatedVsProposed(activeBudget, items, file.name, threshold));
      }
    } catch (err) {
      setUploadError(err instanceof Error ? err.message : "Erro ao ler arquivo do orçamento proposto.");
    }
    e.target.value = "";
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="flex items-center gap-2 text-2xl font-bold text-slate-900 dark:text-white">
            <FileSearch className="h-6 w-6 text-blue-600" />
            Auditoria Automática de Orçamentos
          </h1>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Conferência de preços contra referências, composições incompletas, preços zerados, unidades e comparativo Estimado × Proposto.
          </p>
          <p className="mt-1 text-xs font-medium text-blue-700 dark:text-blue-300">
            {isHydrating
              ? "Consultando base SINAPI oficial na nuvem..."
              : usingCloudOfficial
                ? "Comparando contra a base SINAPI oficial da nuvem"
                : "Comparando contra o recorte local (entre na nuvem para validar contra a SINAPI completa)"}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <label className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-900">
            <span>Tolerância ±%</span>
            <input
              type="number"
              min={1}
              max={100}
              value={threshold}
              onChange={(e) => setThreshold(Math.max(1, Number(e.target.value) || 10))}
              className="w-14 rounded border border-slate-200 px-1.5 py-0.5 text-right font-mono dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <button
            type="button"
            onClick={() => exportAutoAuditToExcel(report, comparison)}
            className="inline-flex items-center gap-1.5 rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-2 text-xs font-semibold text-emerald-700 hover:bg-emerald-100 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300"
          >
            <Download className="h-3.5 w-3.5" /> Excel
          </button>
          <button
            type="button"
            onClick={() => exportAutoAuditToPdf(report, comparison)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700"
          >
            <FileText className="h-3.5 w-3.5" /> Relatório PDF
          </button>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <div className="rounded-xl border border-slate-200 bg-white p-3.5 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs text-slate-500">Itens Auditados</div>
          <div className="text-2xl font-bold">{report.totalItemsChecked}</div>
        </div>
        <div className="rounded-xl border border-red-200 bg-red-50/50 p-3.5 dark:border-red-900 dark:bg-red-950/20">
          <div className="text-xs text-red-600">Críticos</div>
          <div className="text-2xl font-bold text-red-600">{report.criticalCount}</div>
        </div>
        <div className="rounded-xl border border-amber-200 bg-amber-50/50 p-3.5 dark:border-amber-900 dark:bg-amber-950/20">
          <div className="text-xs text-amber-800 dark:text-amber-400">Alertas</div>
          <div className="text-2xl font-bold text-amber-800 dark:text-amber-400">{report.alertCount}</div>
        </div>
        <div className="rounded-xl border border-blue-200 bg-blue-50/50 p-3.5 dark:border-blue-900 dark:bg-blue-950/20">
          <div className="text-xs text-blue-600">Informativos</div>
          <div className="text-2xl font-bold text-blue-600">{report.infoCount}</div>
        </div>
      </div>

      <div className="flex items-center gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
        <button
          type="button"
          onClick={() => setSubTab("divergencias")}
          className={"rounded-lg px-3.5 py-1.5 text-sm font-semibold " + (subTab === "divergencias" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300")}
        >
          Divergências ({report.findings.length})
        </button>
        <button
          type="button"
          onClick={() => setSubTab("proposta")}
          className={"inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-sm font-semibold " + (subTab === "proposta" ? "bg-blue-600 text-white" : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300")}
        >
          <Scale className="h-4 w-4" /> Estimado × Proposto
        </button>
      </div>

      {subTab === "divergencias" ? (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center gap-2">
            <select aria-label="Filtrar achados por severidade" value={sevFilter} onChange={(e) => setSevFilter(e.target.value as AuditSeverity | "ALL")} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800">
              <option value="ALL">Todas severidades</option>
              <option value="CRITICO">Crítico</option>
              <option value="ALERTA">Alerta</option>
              <option value="INFO">Info</option>
            </select>
            <select aria-label="Filtrar achados por categoria" value={catFilter} onChange={(e) => setCatFilter(e.target.value as AuditCategory | "ALL")} className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800">
              <option value="ALL">Todas categorias</option>
              {Object.entries(CATEGORY_LABELS).map(([k, lbl]) => <option key={k} value={k}>{lbl}</option>)}
            </select>
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filtrar por código ou descrição..."
              className="flex-1 min-w-[200px] rounded-lg border border-slate-300 px-3 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-800"
            />
          </div>

          {filteredFindings.length === 0 ? (
            <div className="flex items-center gap-2 rounded-xl border border-emerald-200 bg-emerald-50 p-6 text-sm text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/30 dark:text-emerald-200">
              <CheckCircle2 className="h-5 w-5" /> Nenhuma divergência encontrada com os filtros atuais.
            </div>
          ) : (
            <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
              <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                <thead className="bg-slate-50 uppercase text-slate-500 dark:bg-slate-800/60">
                  <tr>
                    <th className="px-3 py-2 text-left">Sev.</th>
                    <th className="px-3 py-2 text-left">Categoria</th>
                    <th className="px-3 py-2 text-left">Item</th>
                    <th className="px-3 py-2 text-right">Orçamento</th>
                    <th className="px-3 py-2 text-right">Referência</th>
                    <th className="px-3 py-2 text-left">Detalhe</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {filteredFindings.map((f) => (
                    <tr key={f.id}>
                      <td className="px-3 py-2">
                        <span className={"inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold " + (f.severity === "CRITICO" ? "bg-red-100 text-red-700" : f.severity === "ALERTA" ? "bg-amber-100 text-amber-800" : "bg-blue-100 text-blue-700")}>
                          {f.severity === "CRITICO" ? <AlertCircle className="h-3 w-3" /> : f.severity === "ALERTA" ? <AlertTriangle className="h-3 w-3" /> : <Info className="h-3 w-3" />}
                          {f.severity}
                        </span>
                      </td>
                      <td className="px-3 py-2 font-medium">{CATEGORY_LABELS[f.category]}</td>
                      <td className="px-3 py-2">
                        <div className="font-mono font-semibold text-blue-600">{f.code}</div>
                        <div className="max-w-xs truncate text-slate-600 dark:text-slate-300">{f.description}</div>
                        <div className="text-[10px] text-slate-600 dark:text-slate-300">{f.stageName}</div>
                      </td>
                      <td className="px-3 py-2 text-right font-mono">{f.budgetValue ?? "-"}</td>
                      <td className="px-3 py-2 text-right font-mono">{f.referenceValue ?? "-"}</td>
                      <td className="px-3 py-2 text-slate-700 dark:text-slate-300">{f.message}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
            <div className="text-xs text-slate-600 dark:text-slate-300">
              Importe o orçamento proposto em <strong>JSON</strong> (exportado pelo OrçaObras) ou planilha <strong>Excel / CSV</strong> (colunas: Código, Descrição, Unidade, Quantidade, Preço Unitário).
            </div>
            <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-2 text-xs font-semibold text-white hover:bg-blue-700">
              <Upload className="h-3.5 w-3.5" /> Importar Proposto (JSON / XLSX / CSV)
              <input type="file" accept=".json,.xlsx,.xls,.csv" className="hidden" onChange={handleUploadProposed} />
            </label>
          </div>

          {uploadError && (
            <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{uploadError}</div>
          )}

          {comparison && (
            <>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-5">
                <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-xs text-slate-500">Estimado (s/ BDI)</div>
                  <div className="text-lg font-bold">{formatBRL(comparison.estimatedTotal)}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-xs text-slate-500">Proposto</div>
                  <div className="text-lg font-bold text-blue-600">{formatBRL(comparison.proposedTotal)}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-xs text-slate-500">Desvio Total</div>
                  <div className={"text-lg font-bold " + (Number(comparison.diffBrl) > 0 ? "text-red-600" : "text-emerald-600")}>
                    {formatBRL(comparison.diffBrl)} ({comparison.diffPercent !== null ? comparison.diffPercent.toFixed(1) + "%" : "-"})
                  </div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-xs text-slate-500">Itens Faltantes</div>
                  <div className="text-lg font-bold text-amber-800 dark:text-amber-400">{comparison.missingCount}</div>
                </div>
                <div className="rounded-xl border border-slate-200 bg-white p-3 dark:border-slate-800 dark:bg-slate-900">
                  <div className="text-xs text-slate-500">Itens Excedentes</div>
                  <div className="text-lg font-bold text-purple-600">{comparison.extraCount}</div>
                </div>
              </div>

              <div className="overflow-x-auto rounded-xl border border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
                <table className="min-w-full divide-y divide-slate-200 text-xs dark:divide-slate-800">
                  <thead className="bg-slate-50 uppercase text-slate-500 dark:bg-slate-800/60">
                    <tr>
                      <th className="px-3 py-2 text-left">Status</th>
                      <th className="px-3 py-2 text-left">Código / Descrição</th>
                      <th className="px-3 py-2 text-right">Qtd Est. / Prop.</th>
                      <th className="px-3 py-2 text-right">Total Est.</th>
                      <th className="px-3 py-2 text-right">Total Prop.</th>
                      <th className="px-3 py-2 text-right">Desvio</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {comparison.rows.map((r, i) => (
                      <tr key={r.code + "-" + i}>
                        <td className="px-3 py-2"><span className="rounded bg-slate-100 px-1.5 py-0.5 font-semibold dark:bg-slate-800">{r.status}</span></td>
                        <td className="px-3 py-2"><div className="font-mono font-semibold text-blue-600">{r.code}</div><div className="max-w-xs truncate">{r.description}</div></td>
                        <td className="px-3 py-2 text-right font-mono">{formatNumber(r.estimatedQty, 2)} / {formatNumber(r.proposedQty, 2)} {r.unit}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatBRL(r.estimatedTotal)}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatBRL(r.proposedTotal)}</td>
                        <td className="px-3 py-2 text-right font-mono">{formatBRL(r.diffBrl)} {r.diffPercent !== null ? "(" + r.diffPercent.toFixed(1) + "%)" : ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};