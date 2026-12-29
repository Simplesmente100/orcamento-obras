import React, { useMemo, useRef, useState } from "react";
import {
  FileSpreadsheet,
  FileText,
  Printer,
  Download,
  Award,
  CheckSquare,
  Square,
  Lock,
  Layers,
  ImagePlus,
  Trash2,
  Building2,
  ListChecks,
} from "lucide-react";
import { useApp } from "../context/AppContext";
import { evaluateBudgetEngine } from "../lib/budgetEngine";
import {
  EXPORT_TEMPLATES,
  buildExportBudgetSlice,
  resolveExportHeaderMeta,
  validateLogoFile,
  type ExportTemplateKey,
} from "../lib/exportCommon";
import {
  exportBudgetToExcel,
  exportCpuReportToExcel,
} from "../lib/exportExcel";
import {
  ALL_PDF_SECTIONS,
  downloadBudgetPdf,
  downloadCpuReportPdf,
  type PdfSectionKey,
} from "../lib/exportPdf";
import { formatBRL, formatNumber } from "../lib/decimal";
import { getPriceStatusMeta } from "../lib/priceStatus";
import { EditalAuditPanel } from "./EditalAuditPanel";

const MAIN_TEMPLATES: ExportTemplateKey[] = [
  "LICITACAO_CAIXA",
  "LEI_14133",
  "PROPOSTA_COMERCIAL",
];

export const RelatoriosView: React.FC = () => {
  const { activeBudget, updateActiveBudget, bases, company, updateCompany, setActiveTab } = useApp();
  const isCompanyIncomplete = !company.razaoSocial.trim() || !company.cnpj.trim();
  const logoInputRef = useRef<HTMLInputElement>(null);

  const [activeTemplate, setActiveTemplate] = useState<ExportTemplateKey>("LICITACAO_CAIXA");
  const [protectFormulas, setProtectFormulas] = useState<boolean>(true);
  const [selectedStageIds, setSelectedStageIds] = useState<string[]>([]);
  const [selectedPdfSections, setSelectedPdfSections] = useState<PdfSectionKey[]>(
    EXPORT_TEMPLATES.LICITACAO_CAIXA.defaultPdfSections as PdfSectionKey[]
  );
  const [pdfOrientation, setPdfOrientation] = useState<"landscape" | "portrait">("landscape");
  const [pdfTitle, setPdfTitle] = useState<string>(
    EXPORT_TEMPLATES.LICITACAO_CAIXA.defaultDocumentTitle
  );
  const [pdfGenerating, setPdfGenerating] = useState(false);
  const [excelGenerating, setExcelGenerating] = useState(false);
  const [logoError, setLogoError] = useState<string | null>(null);

  const fullEngine = useMemo(
    () =>
      evaluateBudgetEngine(activeBudget, bases, {
        includeAbc: false,
        includeIntegrity: false,
        includeCompositions: false,
      }),
    [activeBudget, bases]
  );

  const effectiveSelectedStageIds = useMemo(() => {
    const validIds = new Set(activeBudget.stages.map((s) => s.id));
    return selectedStageIds.filter((id) => validIds.has(id));
  }, [activeBudget.stages, selectedStageIds]);

  const slicedBudget = useMemo(
    () => buildExportBudgetSlice(activeBudget, effectiveSelectedStageIds),
    [activeBudget, effectiveSelectedStageIds]
  );

  const engine = useMemo(
    () =>
      evaluateBudgetEngine(slicedBudget, bases, {
        includeAbc: false,
        includeIntegrity: true,
        includeCompositions: false,
      }),
    [slicedBudget, bases]
  );
  const summary = engine.summary;
  const bdiStd = engine.bdi.standard;
  const headerMeta = useMemo(
    () => resolveExportHeaderMeta(activeBudget, company),
    [activeBudget, company]
  );

  const isFiltered = effectiveSelectedStageIds.length > 0;

  const handleSelectTemplate = (tpl: ExportTemplateKey) => {
    setActiveTemplate(tpl);
    const spec = EXPORT_TEMPLATES[tpl];
    setProtectFormulas(spec.defaultProtectFormulas);
    setSelectedPdfSections(spec.defaultPdfSections as PdfSectionKey[]);
    setPdfTitle(spec.defaultDocumentTitle);
  };

  const toggleSection = (key: PdfSectionKey) => {
    setSelectedPdfSections((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  const toggleStage = (stageId: string) => {
    setSelectedStageIds((prev) =>
      prev.includes(stageId) ? prev.filter((id) => id !== stageId) : [...prev, stageId]
    );
  };

  const handleLogoUpload = (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    const check = validateLogoFile(file);
    if (!check.valid) {
      setLogoError(check.error ?? "Arquivo de logotipo inválido.");
      return;
    }
    setLogoError(null);
    const reader = new FileReader();
    reader.onload = () => {
      updateCompany({ ...company, logoDataUrl: String(reader.result) });
    };
    reader.readAsDataURL(file);
  };

  const handleExportExcel = async () => {
    setExcelGenerating(true);
    try {
      await exportBudgetToExcel(activeBudget, bases, company, {
        mode: activeTemplate,
        selectedStageIds: effectiveSelectedStageIds,
        protectFormulas,
      });
    } finally {
      setExcelGenerating(false);
    }
  };

  const handleExportCpuExcel = async () => {
    setExcelGenerating(true);
    try {
      await exportCpuReportToExcel(activeBudget, bases, company, {
        selectedStageIds: effectiveSelectedStageIds,
        protectFormulas,
      });
    } finally {
      setExcelGenerating(false);
    }
  };

  const handleGeneratePdf = () => {
    if (selectedPdfSections.length === 0) return;
    setPdfGenerating(true);
    try {
      downloadBudgetPdf(activeBudget, bases, company, {
        template: activeTemplate,
        sections: selectedPdfSections,
        selectedStageIds: effectiveSelectedStageIds,
        orientation: pdfOrientation,
        documentTitle: pdfTitle,
        showSignatureBlock: true,
      });
    } finally {
      setPdfGenerating(false);
    }
  };

  const handleGenerateCpuPdf = () => {
    setPdfGenerating(true);
    try {
      downloadCpuReportPdf(activeBudget, bases, company, {
        selectedStageIds: effectiveSelectedStageIds,
        orientation: pdfOrientation,
        showSignatureBlock: true,
      });
    } finally {
      setPdfGenerating(false);
    }
  };

  return (
    <div className="space-y-6 max-w-full overflow-x-hidden">
      <div className="no-print flex flex-wrap items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900">
            Relatórios, Modelos de Licitação (CAIXA / Lei 14.133) e Exportação
          </h1>
          <p className="text-sm text-slate-500">
            Exporte planilhas <code>.xlsx</code> com fórmulas auditáveis protegidas e cadernos PDF vetoriais com paridade exata pelo motor único.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={handleExportExcel}
            disabled={excelGenerating}
            className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-semibold text-white shadow-sm hover:bg-emerald-700 disabled:opacity-50"
          >
            <Award className="h-4 w-4" />
            {excelGenerating
              ? "Gerando Excel..."
              : `Exportar Excel — ${EXPORT_TEMPLATES[activeTemplate].shortLabel}`}
          </button>
          <button
            onClick={handleExportCpuExcel}
            disabled={excelGenerating}
            className="inline-flex items-center gap-2 rounded-lg border border-emerald-300 bg-emerald-50 px-3.5 py-2 text-xs font-semibold text-emerald-800 hover:bg-emerald-100 disabled:opacity-50"
          >
            <FileSpreadsheet className="h-4 w-4" />
            Composições (CPU) .xlsx
          </button>
          <button
            onClick={handleGenerateCpuPdf}
            disabled={pdfGenerating}
            className="inline-flex items-center gap-2 rounded-lg border border-brand-300 bg-brand-50 px-3.5 py-2 text-xs font-semibold text-brand-800 hover:bg-brand-100 disabled:opacity-50"
          >
            <ListChecks className="h-4 w-4" />
            Composições (CPU) .pdf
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

      {isCompanyIncomplete && (
        <div
          role="alert"
          className="no-print flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900"
        >
          <div>
            <strong className="font-semibold">Dados da empresa incompletos para exportação:</strong>{" "}
            preencha Razão Social e CNPJ antes de emitir relatórios PDF ou Excel oficiais.
          </div>
          <button
            type="button"
            onClick={() => setActiveTab("empresa")}
            className="rounded-lg bg-amber-700 px-3 py-1.5 font-semibold text-white hover:bg-amber-800"
          >
            Preencher em Configurações
          </button>
        </div>
      )}

      <div className="no-print">
        <EditalAuditPanel />
      </div>

      {/* 1. IDENTIFICAÇÃO DA OBRA, CONTRATANTE, RESPONSÁVEL TÉCNICO (CREA/ART) E LOGOTIPO */}
      <div className="no-print rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3">
          <div className="flex items-center gap-2.5">
            <div className="flex h-9 w-9 items-center justify-center rounded-lg bg-slate-900 text-white">
              <Building2 className="h-4 w-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Identificação da Obra, Contratante, RT (CREA/ART) e Logotipo
              </h2>
              <p className="text-xs text-slate-500">
                Salvo automaticamente no orçamento e aplicado no cabeçalho e bloco de assinaturas do Excel e do PDF.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <div className="flex h-12 w-24 items-center justify-center overflow-hidden rounded-lg border border-dashed border-slate-300 bg-slate-50">
              {company.logoDataUrl ? (
                <img
                  src={company.logoDataUrl}
                  alt="Logotipo"
                  className="h-full w-full object-contain p-1"
                />
              ) : (
                <span className="text-[10px] text-slate-400">Sem logo</span>
              )}
            </div>
            <input
              ref={logoInputRef}
              type="file"
              accept="image/png,image/jpeg"
              onChange={handleLogoUpload}
              className="hidden"
            />
            <div className="flex flex-col gap-1">
              <div className="flex gap-1.5">
                <button
                  type="button"
                  onClick={() => logoInputRef.current?.click()}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <ImagePlus className="h-3.5 w-3.5" />
                  Logo (PNG/JPG)
                </button>
                {company.logoDataUrl && (
                  <button
                    type="button"
                    onClick={() => updateCompany({ ...company, logoDataUrl: null })}
                    className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                  >
                    <Trash2 className="h-3.5 w-3.5" />
                  </button>
                )}
              </div>
              {logoError && (
                <span className="text-[11px] font-medium text-rose-600">{logoError}</span>
              )}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-700">Nome da Obra</span>
            <input
              type="text"
              value={activeBudget.name}
              onChange={(e) =>
                updateActiveBudget((b) => ({ ...b, name: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-700">Local / Endereço da Obra</span>
            <input
              type="text"
              placeholder="Rua, nº, bairro"
              value={activeBudget.obraEndereco ?? ""}
              onChange={(e) =>
                updateActiveBudget((b) => ({ ...b, obraEndereco: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-700">Contratante / Órgão</span>
            <input
              type="text"
              value={activeBudget.client}
              onChange={(e) =>
                updateActiveBudget((b) => ({ ...b, client: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-700">CNPJ / CPF do Contratante</span>
            <input
              type="text"
              placeholder="00.000.000/0001-00"
              value={activeBudget.clientDocument ?? ""}
              onChange={(e) =>
                updateActiveBudget((b) => ({ ...b, clientDocument: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-700">Edital / Processo / Licitação</span>
            <input
              type="text"
              placeholder="Ex.: Concorrência nº 012/2026"
              value={activeBudget.processoLicitacao ?? ""}
              onChange={(e) =>
                updateActiveBudget((b) => ({ ...b, processoLicitacao: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-700">Responsável Técnico</span>
            <input
              type="text"
              value={activeBudget.responsavelTecnico}
              onChange={(e) =>
                updateActiveBudget((b) => ({ ...b, responsavelTecnico: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
          <label className="block text-xs">
            <span className="mb-1 block font-semibold text-slate-700">Título Profissional</span>
            <input
              type="text"
              placeholder="Ex.: Engenheiro Civil"
              value={activeBudget.responsavelTitulo ?? ""}
              onChange={(e) =>
                updateActiveBudget((b) => ({ ...b, responsavelTitulo: e.target.value }))
              }
              className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
            />
          </label>
          <div className="grid grid-cols-2 gap-2">
            <label className="block text-xs">
              <span className="mb-1 block font-semibold text-slate-700">CREA / CAU</span>
              <input
                type="text"
                value={activeBudget.creaCau}
                onChange={(e) =>
                  updateActiveBudget((b) => ({ ...b, creaCau: e.target.value }))
                }
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
              />
            </label>
            <label className="block text-xs">
              <span className="mb-1 block font-semibold text-slate-700">ART / RRT</span>
              <input
                type="text"
                placeholder="Nº ART"
                value={activeBudget.artRrt ?? ""}
                onChange={(e) =>
                  updateActiveBudget((b) => ({ ...b, artRrt: e.target.value }))
                }
                className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs text-slate-900"
              />
            </label>
          </div>
        </div>
      </div>

      {/* 2. MODELOS DE LICITAÇÃO & PROTEÇÃO DE FÓRMULAS */}
      <div className="no-print rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900">
              Modelo de Exportação (Excel e PDF)
            </h2>
            <p className="text-xs text-slate-500">
              Escolha o padrão do documento para ajustar automaticamente abas, declarações técnicas e cadernos.
            </p>
          </div>
          <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs font-semibold text-amber-900">
            <input
              type="checkbox"
              checked={protectFormulas}
              onChange={(e) => setProtectFormulas(e.target.checked)}
              className="h-4 w-4 rounded border-amber-400 text-amber-600"
            />
            <Lock className="h-3.5 w-3.5 text-amber-700" />
            Proteger fórmulas no Excel (liberar apenas Qtd, Preço Unit. e parâmetros BDI/Encargos)
          </label>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
          {MAIN_TEMPLATES.map((key) => {
            const spec = EXPORT_TEMPLATES[key];
            const active = activeTemplate === key;
            return (
              <button
                key={key}
                type="button"
                onClick={() => handleSelectTemplate(key)}
                className={`rounded-xl border p-3.5 text-left transition-all ${
                  active
                    ? "border-brand-500 bg-brand-50/70 ring-1 ring-brand-500"
                    : "border-slate-200 bg-white hover:bg-slate-50"
                }`}
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-slate-900">{spec.label}</span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                      active
                        ? "bg-brand-600 text-white"
                        : "bg-slate-100 text-slate-600"
                    }`}
                  >
                    {spec.badge}
                  </span>
                </div>
                <p className="mt-1.5 text-[11px] leading-relaxed text-slate-600">
                  {spec.description}
                </p>
              </button>
            );
          })}
        </div>
      </div>

      {/* 3. SELETOR DE ETAPAS (EXPORTAÇÃO POR ETAPAS SELECIONADAS) */}
      <div className="no-print rounded-xl border border-slate-200 bg-white p-5 shadow-sm space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Layers className="h-4 w-4 text-brand-600" />
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Filtro por Etapas (Excel e PDF)
              </h2>
              <p className="text-xs text-slate-500">
                Recalcula subtotais, BDI, Curva ABC e total geral exatamente sobre as etapas marcadas.
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3 text-xs">
            <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-semibold text-slate-700">
              {isFiltered
                ? `${effectiveSelectedStageIds.length} etapa(s) • Total: ${formatBRL(summary.totalWithBdi)}`
                : `Todas as etapas (${fullEngine.summary.flatStages.length}) • Total: ${formatBRL(fullEngine.summary.totalWithBdi)}`}
            </span>
            {isFiltered && (
              <button
                type="button"
                onClick={() => setSelectedStageIds([])}
                className="font-semibold text-brand-600 hover:underline"
              >
                Exportar todas
              </button>
            )}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {fullEngine.summary.flatStages.map((st) => {
            const checked = effectiveSelectedStageIds.includes(st.stage.id);
            return (
              <button
                key={st.stage.id}
                type="button"
                onClick={() => toggleStage(st.stage.id)}
                className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-2 text-left text-xs transition-colors ${
                  checked
                    ? "border-brand-400 bg-brand-50 text-slate-900"
                    : "border-slate-200 bg-white text-slate-600 hover:bg-slate-50"
                }`}
              >
                <div className="flex items-center gap-2 min-w-0">
                  {checked ? (
                    <CheckSquare className="h-4 w-4 shrink-0 text-brand-600" />
                  ) : (
                    <Square className="h-4 w-4 shrink-0 text-slate-400" />
                  )}
                  <span className="truncate font-semibold">
                    {st.codePath} {st.stage.name}
                  </span>
                </div>
                <span className="shrink-0 font-mono text-[11px] text-slate-500">
                  {formatBRL(st.subtotalWithBdi)}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {/* 4. GERADOR DE PDF VETORIAL */}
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
                Gera arquivo <code>.pdf</code> vetorial com logotipo, identificação completa, paginação <em>Página X de Y</em> e bloco formal de assinaturas.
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

      {/* 5. PRÉVIA IMPRIMÍVEL (ESPELHA O SLICE DE ETAPAS SELECIONADAS) */}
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
              <h2 className="text-lg font-extrabold text-slate-900">{headerMeta.empresaRazaoSocial}</h2>
              <div className="text-xs text-slate-600">
                CNPJ: {headerMeta.empresaCnpj} • {headerMeta.empresaCidadeUf}
              </div>
              <div className="text-xs text-slate-600">
                {headerMeta.empresaEndereco} • {headerMeta.empresaContato}
              </div>
            </div>
          </div>
          <div className="text-right text-xs">
            <div className="text-sm font-extrabold uppercase text-brand-800">
              {EXPORT_TEMPLATES[activeTemplate].label}
            </div>
            <div className="font-semibold text-slate-900">{headerMeta.obraNome}</div>
            <div className="text-slate-600">
              Contratante: {headerMeta.contratante}
              {headerMeta.contratanteDoc ? ` (${headerMeta.contratanteDoc})` : ""} • {headerMeta.obraLocal}
            </div>
            {headerMeta.processoLicitacao && (
              <div className="text-slate-600">Edital / Processo: {headerMeta.processoLicitacao}</div>
            )}
            <div className="text-slate-600">Base: {headerMeta.baseReferencia}</div>
          </div>
        </div>

        <div className="mt-4 w-full overflow-x-auto">
        <table className="w-full min-w-[640px] border-collapse text-xs">
          <thead>
            <tr className="border-y border-slate-800 bg-slate-100 text-[11px] uppercase text-slate-700">
              <th className="px-2 py-2 text-left">Item</th>
              <th className="px-2 py-2 text-left">Fonte</th>
              <th className="px-2 py-2 text-left">Código</th>
              <th className="px-2 py-2 text-left">Descrição</th>
              <th className="px-2 py-2 text-center">Und</th>
              <th className="px-2 py-2 text-right">Qtd</th>
              <th className="px-2 py-2 text-right">Unit. s/ BDI</th>
              <th className="px-2 py-2 text-right">Unit. c/ BDI</th>
              <th className="px-2 py-2 text-right">Total c/ BDI</th>
              <th className="px-2 py-2 text-right">Peso</th>
            </tr>
          </thead>
          <tbody>
            {summary.flatStages.map((st) => (
              <React.Fragment key={st.stage.id}>
                <tr className="border-b border-slate-300 bg-slate-100 font-bold text-slate-900">
                  <td className="px-2 py-1.5 font-mono">{st.codePath}</td>
                  <td colSpan={7} className="px-2 py-1.5 uppercase">
                    {st.stage.name}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono">
                    {formatBRL(st.subtotalWithBdi)}
                  </td>
                  <td className="px-2 py-1.5 text-right font-mono">
                    {formatNumber(st.weightPercent, 2)}%
                  </td>
                </tr>
                {st.items.map((ci) => {
                  const meta = getPriceStatusMeta(ci.item.priceStatus, ci.item.manualUnitPrice ?? ci.item.baseUnitPrice);
                  return (
                    <tr key={ci.item.id} className="border-b border-slate-100">
                      <td className="px-2 py-1 font-mono text-slate-500">{ci.itemCodePath}</td>
                      <td className="px-2 py-1 uppercase text-slate-500">{ci.item.source_key}</td>
                      <td className="px-2 py-1 font-mono">{ci.item.code}</td>
                      <td className="px-2 py-1 text-slate-800">{ci.item.description}</td>
                      <td className="px-2 py-1 text-center">{ci.item.unit}</td>
                      <td className="px-2 py-1 text-right font-mono">
                        {formatNumber(ci.item.quantity, 2)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono">
                        {ci.effectiveUnitPrice ? formatBRL(ci.effectiveUnitPrice) : meta.shortLabel}
                      </td>
                      <td className="px-2 py-1 text-right font-mono">
                        {ci.unitPriceWithBdi ? formatBRL(ci.unitPriceWithBdi) : meta.shortLabel}
                      </td>
                      <td className="px-2 py-1 text-right font-mono font-semibold">
                        {formatBRL(ci.totalWithBdi)}
                      </td>
                      <td className="px-2 py-1 text-right font-mono text-slate-500">
                        {formatNumber(ci.weightPercent, 2)}%
                      </td>
                    </tr>
                  );
                })}
              </React.Fragment>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t-2 border-slate-900 bg-slate-50 font-bold text-slate-900">
              <td colSpan={8} className="px-2 py-2 text-right">
                TOTAL SEM BDI:
              </td>
              <td className="px-2 py-2 text-right font-mono">{formatBRL(summary.totalWithoutBdi)}</td>
              <td />
            </tr>
            <tr className="bg-slate-50 font-bold text-slate-700">
              <td colSpan={8} className="px-2 py-1.5 text-right">
                BDI (Padrão {activeBudget.bdiPadrao}% • Diferenciado {activeBudget.bdiDiferenciado}% • TCU {bdiStd.bdiPercent.toFixed(2)}%):
              </td>
              <td className="px-2 py-1.5 text-right font-mono">{formatBRL(summary.totalBdi)}</td>
              <td />
            </tr>
            <tr className="border-t border-slate-900 bg-brand-50 text-sm font-extrabold text-brand-900">
              <td colSpan={8} className="px-2 py-2.5 text-right">
                VALOR GLOBAL {isFiltered ? "(ETAPAS SELECIONADAS)" : ""} COM BDI:
              </td>
              <td className="px-2 py-2.5 text-right font-mono">{formatBRL(summary.totalWithBdi)}</td>
              <td className="px-2 py-2.5 text-right font-mono">100,00%</td>
            </tr>
          </tfoot>
        </table>
        </div>

        <div className="mt-8 grid grid-cols-1 gap-6 border-t border-slate-200 pt-6 text-center text-xs sm:grid-cols-2">
          <div>
            <div className="mx-auto w-56 border-b border-slate-500 pt-6" />
            <div className="mt-1.5 font-bold text-slate-900">{headerMeta.responsavelNome}</div>
            <div className="text-slate-500">
              {[headerMeta.responsavelTitulo, headerMeta.creaCau, headerMeta.artRrt ? `ART/RRT: ${headerMeta.artRrt}` : ""]
                .filter(Boolean)
                .join(" • ") || "Responsável Técnico"}
            </div>
          </div>
          <div>
            <div className="mx-auto w-56 border-b border-slate-500 pt-6" />
            <div className="mt-1.5 font-bold text-slate-900">{headerMeta.contratante}</div>
            <div className="text-slate-500">
              {headerMeta.contratanteDoc
                ? `Contratante • ${headerMeta.contratanteDoc}`
                : "Contratante / Aprovação"}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
};
