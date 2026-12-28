import React, { useMemo, useState } from "react";
import {
  FileSpreadsheet,
  FileText,
  Printer,
  Download,
  Award,
  CheckSquare,
  Square,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { evaluateBudgetEngine } from "../lib/budgetEngine";
import { exportBudgetToExcel } from "../lib/exportExcel";
import {
  ALL_PDF_SECTIONS,
  downloadBudgetPdf,
  type PdfSectionKey,
} from "../lib/exportPdf";
import { formatBRL, formatNumber } from "../lib/decimal";
import { getPriceStatusMeta } from "../lib/priceStatus";
import { EditalAuditPanel } from "./EditalAuditPanel";

export const RelatoriosView: React.FC = () => {
  const { activeBudget, bases, company } = useApp();

  const engine = useMemo(
    () =>
      evaluateBudgetEngine(activeBudget, bases, {
        includeAbc: false,
        includeIntegrity: true,
        includeCompositions: false,
      }),
    [activeBudget, bases]
  );
  const summary = engine.summary;
  const bdiStd = engine.bdi.standard;

  const [selectedPdfSections, setSelectedPdfSections] = useState<PdfSectionKey[]>([
    "capa",
    "sintetico",
    "analitico",
    "bdi",
    "encargos",
    "abc_insumos",
    "cronograma",
    "memoria",
  ]);
  const [pdfOrientation, setPdfOrientation] = useState<"landscape" | "portrait">("landscape");
  const [pdfTitle, setPdfTitle] = useState<string>("ORÇAMENTO DE OBRA — PADRÃO EDITAL");
  const [pdfGenerating, setPdfGenerating] = useState(false);

  const toggleSection = (key: PdfSectionKey) => {
    setSelectedPdfSections((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const handleGeneratePdf = () => {
    if (selectedPdfSections.length === 0) return;
    setPdfGenerating(true);
    try {
      downloadBudgetPdf(activeBudget, bases, company, {
        sections: selectedPdfSections,
        orientation: pdfOrientation,
        documentTitle: pdfTitle,
        showSignatureBlock: true,
      });
    } finally {
      setPdfGenerating(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Relatórios, Pacote Licitação (CAIXA / TCU) e PDF Vetorial
          </h1>
          <p className="text-sm text-slate-500">
            Valide conformidade de edital, exporte planilhas <code>.xlsx</code> com fórmulas nativas e gere cadernos PDF vetoriais com paginação e assinaturas.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() =>
              exportBudgetToExcel(activeBudget, bases, company, { mode: "LICITACAO_CAIXA" })
            }
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700"
          >
            <Award className="h-4 w-4" />
            Pacote Licitação CAIXA/TCU (.xlsx c/ Fórmulas)
          </button>
          <button
            onClick={() =>
              exportBudgetToExcel(activeBudget, bases, company, { mode: "STANDARD" })
            }
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Excel Padrão (.xlsx)
          </button>
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Printer className="h-4 w-4" />
            Imprimir Tela
          </button>
        </div>
      </div>

      <div className="no-print">
        <EditalAuditPanel />
      </div>

      <div className="no-print rounded-xl border border-slate-200 bg-white p-5 shadow-sm">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-4">
          <div className="flex items-center gap-3">
            <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-brand-600 text-white">
              <FileText className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Gerador de PDF Vetorial para Edital / Cliente
              </h2>
              <p className="text-xs text-slate-500">
                Gera arquivo <code>.pdf</code> vetorial com cabeçalho da empresa, logo, paginação <em>Página X de Y</em>, tabelas zebradas sem corte de linha e bloco de assinaturas.
              </p>
            </div>
          </div>

          <button
            onClick={handleGeneratePdf}
            disabled={selectedPdfSections.length === 0 || pdfGenerating}
            className="inline-flex items-center gap-2 rounded-lg bg-brand-600 px-4 py-2.5 text-xs font-bold text-white shadow-sm hover:bg-brand-700 disabled:opacity-50"
          >
            <Download className="h-4 w-4" />
            {pdfGenerating
              ? "Gerando PDF..."
              : `Baixar PDF Vetorial (${selectedPdfSections.length} cadernos)`}
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
          <label className="block text-xs md:col-span-2">
            <span className="mb-1 block font-semibold text-slate-700">Título no Cabeçalho do PDF</span>
            <input
              type="text"
              value={pdfTitle}
              onChange={(e) => setPdfTitle(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs text-slate-900"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-700">Orientação da Página (A4)</span>
            <select
              value={pdfOrientation}
              onChange={(e) => setPdfOrientation(e.target.value as "landscape" | "portrait")}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs text-slate-900"
            >
              <option value="landscape">Paisagem (recomendado p/ planilhas)</option>
              <option value="portrait">Retrato</option>
            </select>
          </label>
        </div>

        <div className="mt-4">
          <div className="mb-2 flex items-center justify-between">
            <span className="text-xs font-bold uppercase tracking-wider text-slate-600">
              Cadernos Incluídos no PDF
            </span>
            <div className="flex gap-2 text-xs">
              <button
                onClick={() => setSelectedPdfSections(ALL_PDF_SECTIONS.map((s) => s.key))}
                className="font-semibold text-brand-600 hover:underline"
              >
                Marcar todos
              </button>
              <span className="text-slate-300">|</span>
              <button
                onClick={() => setSelectedPdfSections(["capa", "sintetico", "bdi"])}
                className="font-semibold text-slate-600 hover:underline"
              >
                Apenas Essenciais
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {ALL_PDF_SECTIONS.map((sec) => {
              const checked = selectedPdfSections.includes(sec.key);
              return (
                <button
                  key={sec.key}
                  type="button"
                  onClick={() => toggleSection(sec.key)}
                  className={`flex items-start gap-2.5 rounded-lg border p-2.5 text-left transition-colors ${
                    checked
                      ? "border-brand-300 bg-brand-50/60 text-slate-900"
                      : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                  }`}
                >
                  {checked ? (
                    <CheckSquare className="mt-0.5 h-4 w-4 shrink-0 text-brand-600" />
                  ) : (
                    <Square className="mt-0.5 h-4 w-4 shrink-0 text-slate-400" />
                  )}
                  <div>
                    <div className="text-xs font-bold">{sec.label}</div>
                    <div className="text-[11px] text-slate-500">{sec.desc}</div>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 bg-white p-6 shadow-sm print:border-0 print:p-0 print:shadow-none">
        <div className="flex flex-wrap items-start justify-between gap-4 border-b-2 border-slate-900 pb-4">
          <div className="flex items-center gap-4">
            {company.logoDataUrl && (
              <img
                src={company.logoDataUrl}
                alt="Logo"
                className="h-14 w-auto max-w-[140px] object-contain"
              />
            )}
            <div>
              <h2 className="text-lg font-extrabold text-slate-900">{company.razaoSocial}</h2>
              <div className="text-xs text-slate-600">
                CNPJ: {company.cnpj} • {company.cidadeUf}
              </div>
              <div className="text-xs text-slate-600">
                {company.endereco} • {company.telefone} • {company.email}
              </div>
            </div>
          </div>
          <div className="text-right text-xs">
            <div className="text-sm font-extrabold uppercase text-brand-800">
              Planilha Orçamentária Sintética
            </div>
            <div className="font-semibold text-slate-900">{activeBudget.name}</div>
            <div className="text-slate-600">
              Cliente: {activeBudget.client} • {activeBudget.city}/{activeBudget.uf}
            </div>
            <div className="text-slate-600">
              Base: {activeBudget.defaultSourceKey.toUpperCase()} ({activeBudget.defaultReferenceKey}) •{" "}
              {activeBudget.defaultRegime}
            </div>
          </div>
        </div>

        <table className="mt-4 w-full border-collapse text-xs">
          <thead>
            <tr className="border-y border-slate-800 bg-slate-100 text-[11px] uppercase text-slate-700">
              <th className="px-2 py-2 text-left">Item</th>
              <th className="px-2 py-2 text-left">Fonte</th>
              <th className="px-2 py-2 text-left">Código</th>
              <th className="px-2 py-2 text-left">Descrição</th>
              <th className="px-2 py-2 text-center">Und</th>
              <th className="px-2 py-2 text-right">Qtd</th>
              <th className="px-2 py-2 text-right">Unit. s/ BDI</th>
              <th className="px-2 py-2 text-right">Total c/ BDI</th>
              <th className="px-2 py-2 text-right">Peso</th>
            </tr>
          </thead>
          <tbody>
            {summary.flatStages.map((st) => (
              <React.Fragment key={st.stage.id}>
                <tr className="border-b border-slate-300 bg-slate-50 font-bold text-slate-900">
                  <td className="px-2 py-1.5 font-mono">{st.codePath}</td>
                  <td colSpan={6} className="px-2 py-1.5 uppercase">
                    {st.stage.name}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {formatBRL(st.subtotalWithBdi)}
                  </td>
                  <td className="px-2 py-1.5 text-right tabular-nums">
                    {formatNumber(st.weightPercent, 1)}%
                  </td>
                </tr>
                {st.items.map((ci) => {
                  const meta = getPriceStatusMeta(
                    ci.effectivePriceStatus,
                    ci.effectiveUnitPrice?.toString() ?? null
                  );
                  return (
                    <tr key={ci.item.id} className="border-b border-slate-100">
                      <td className="px-2 py-1 font-mono text-slate-600">{ci.itemCodePath}</td>
                      <td className="px-2 py-1 text-[11px] uppercase text-slate-600">
                        {ci.item.source_key}
                      </td>
                      <td className="px-2 py-1 font-mono text-[11px]">{ci.item.code}</td>
                      <td className="px-2 py-1 text-slate-800">{ci.item.description}</td>
                      <td className="px-2 py-1 text-center">{ci.item.unit}</td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {formatNumber(ci.item.quantity, 2)}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums">
                        {ci.effectiveUnitPrice ? formatBRL(ci.effectiveUnitPrice) : meta.label}
                      </td>
                      <td className="px-2 py-1 text-right font-medium tabular-nums">
                        {formatBRL(ci.totalWithBdi)}
                      </td>
                      <td className="px-2 py-1 text-right tabular-nums text-slate-600">
                        {formatNumber(ci.weightPercent, 1)}%
                      </td>
                    </tr>
                  );
                })}
              </React.Fragment>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-800 bg-slate-50 font-bold">
              <td colSpan={7} className="px-2 py-2 text-right">
                Total Sem BDI:
              </td>
              <td className="px-2 py-2 text-right tabular-nums">
                {formatBRL(summary.totalWithoutBdi)}
              </td>
              <td />
            </tr>
            <tr className="bg-slate-50 font-bold">
              <td colSpan={7} className="px-2 py-1.5 text-right">
                Total BDI (TCU 2622/2013 — Padrão {activeBudget.bdiPadrao}% / Calculado{" "}
                {bdiStd.bdiPercent.toFixed(2)}%):
              </td>
              <td className="px-2 py-1.5 text-right tabular-nums">
                {formatBRL(summary.totalBdi)}
              </td>
              <td />
            </tr>
            <tr className="border-y-2 border-slate-900 bg-slate-100 text-sm font-extrabold">
              <td colSpan={7} className="px-2 py-2.5 text-right">
                VALOR GLOBAL DO ORÇAMENTO:
              </td>
              <td className="px-2 py-2.5 text-right tabular-nums text-brand-900">
                {formatBRL(summary.totalWithBdi)}
              </td>
              <td className="px-2 py-2.5 text-right">100%</td>
            </tr>
          </tfoot>
        </table>

        <div className="print-avoid-break grid grid-cols-1 gap-8 pt-10 sm:grid-cols-2">
          <div className="text-center">
            <div className="mx-auto w-64 border-t border-slate-800 pt-2 text-xs">
              <div className="font-bold text-slate-900">{activeBudget.responsavelTecnico}</div>
              <div className="text-slate-600">{activeBudget.creaCau} • Responsável Técnico</div>
            </div>
          </div>
          <div className="text-center">
            <div className="mx-auto w-64 border-t border-slate-800 pt-2 text-xs">
              <div className="font-bold text-slate-900">{activeBudget.client || "Contratante"}</div>
              <div className="text-slate-600">Aprovação / Contratante</div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
