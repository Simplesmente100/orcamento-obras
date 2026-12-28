import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { Budget, CompanySettings, PriceBaseDataset } from "../types";
import { evaluateBudgetEngine } from "./budgetEngine";
import { calculateEncargosTotals } from "./encargos";
import { calculateSchedule } from "./schedule";
import { calculateBulletin } from "./measurements";
import { resolveCompositionTree } from "./compositions";
import { evaluateMemoryLine } from "./formulaEval";
import { d, formatBRL, formatNumber } from "./decimal";
import { getPriceStatusMeta } from "./priceStatus";
import {
  EXPORT_TEMPLATES,
  buildExportBudgetSlice,
  getCompositionIntegrityLabel,
  resolveEncargosExportMeta,
  resolveExportHeaderMeta,
  validateLogoDataUrl,
  type ExportTemplateKey,
} from "./exportCommon";

export type PdfSectionKey =
  | "capa"
  | "sintetico"
  | "analitico"
  | "bdi"
  | "encargos"
  | "abc_insumos"
  | "abc_servicos"
  | "cronograma"
  | "memoria"
  | "memorial"
  | "medicoes"
  | "precos_manuais";

export interface PdfExportOptions {
  sections?: PdfSectionKey[];
  template?: ExportTemplateKey;
  selectedStageIds?: string[];
  orientation?: "portrait" | "landscape";
  documentTitle?: string;
  showSignatureBlock?: boolean;
}

export const ALL_PDF_SECTIONS: Array<{ key: PdfSectionKey; label: string; desc: string }> = [
  { key: "capa", label: "Capa & Resumo Executivo", desc: "Identificação da obra, contratante, RT/CREA/ART, totais e resumo por etapa" },
  { key: "sintetico", label: "Planilha Sintética (EAP)", desc: "Todos os serviços, fontes, BDI e subtotais" },
  { key: "analitico", label: "Planilha Analítica (CPU)", desc: "Composições unitárias com coeficientes, insumos e integridade" },
  { key: "bdi", label: "Composição do BDI (TCU 2622/2013)", desc: "Quadro oficial Padrão e Diferenciado com validação e faixas TCU" },
  { key: "encargos", label: "Encargos Sociais (Grupos A–D)", desc: "Quadro completo Horista/Mensalista com UF, vigência e fonte" },
  { key: "abc_insumos", label: "Curva ABC de Insumos", desc: "Explosão analítica classificada em A/B/C" },
  { key: "abc_servicos", label: "Curva ABC de Serviços", desc: "Serviços ordenados por representatividade" },
  { key: "cronograma", label: "Cronograma Físico-Financeiro", desc: "Desembolso mensal e Curva S acumulada" },
  { key: "memoria", label: "Memória de Cálculo", desc: "Levantamento de quantitativos, fórmulas e origem BIM" },
  { key: "memorial", label: "Memorial Descritivo", desc: "Especificações técnicas por item" },
  { key: "medicoes", label: "Boletins de Medição", desc: "Resumo previsto × realizado" },
  { key: "precos_manuais", label: "Preços Manuais / Cotações", desc: "Rastreabilidade de alterações manuais e justificativas" },
];

const BRAND_RGB: [number, number, number] = [15, 23, 42]; // slate-900
const ACCENT_RGB: [number, number, number] = [37, 99, 235]; // blue-600
const LIGHT_BG: [number, number, number] = [241, 245, 249]; // slate-100

function drawHeader(
  doc: jsPDF,
  budget: Budget,
  company: CompanySettings,
  title: string
): number {
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 12;

  const meta = resolveExportHeaderMeta(budget, company);
  let textStartX = margin;
  const parsedLogo = validateLogoDataUrl(company.logoDataUrl);
  if (parsedLogo.valid && parsedLogo.jsPdfFormat && company.logoDataUrl) {
    try {
      doc.addImage(company.logoDataUrl, parsedLogo.jsPdfFormat, margin, 8.5, 18, 12);
      textStartX = margin + 21;
    } catch {
      // Ignore invalid logo image safely
    }
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.8);
  doc.setTextColor(...BRAND_RGB);
  doc.text(meta.empresaRazaoSocial, textStartX, 12.5);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.3);
  doc.setTextColor(71, 85, 105);
  doc.text(
    [
      meta.empresaCnpj ? `CNPJ: ${meta.empresaCnpj}` : "",
      meta.creaCau ? `RT: ${meta.responsavelNome} (${meta.creaCau})` : `RT: ${meta.responsavelNome}`,
      meta.artRrt ? `ART/RRT: ${meta.artRrt}` : "",
    ]
      .filter(Boolean)
      .join("  •  "),
    textStartX,
    17
  );
  doc.text(
    [
      `Obra: ${meta.obraNome}`,
      meta.processoLicitacao ? `Processo/Edital: ${meta.processoLicitacao}` : "",
      `Base: ${meta.baseReferencia}`,
    ]
      .filter(Boolean)
      .join("  |  "),
    textStartX,
    21.2
  );

  // Right-aligned document title badge
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9.5);
  doc.setTextColor(...ACCENT_RGB);
  doc.text(title, pageW - margin, 14, { align: "right" });

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.35);
  doc.line(margin, 24.5, pageW - margin, 24.5);

  return 29;
}

function addPageFooters(doc: jsPDF, budget: Budget): void {
  const totalPages = doc.getNumberOfPages();
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const emitted = new Date().toLocaleDateString("pt-BR");

  for (let p = 1; p <= totalPages; p++) {
    doc.setPage(p);
    doc.setDrawColor(203, 213, 225);
    doc.setLineWidth(0.25);
    doc.line(12, pageH - 11, pageW - 12, pageH - 11);

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `OrçaObras Pro • ${budget.name} • Emitido em ${emitted}`,
      12,
      pageH - 6.5
    );
    doc.text(`Página ${p} de ${totalPages}`, pageW - 12, pageH - 6.5, {
      align: "right",
    });
  }
}

function addSectionTitle(doc: jsPDF, y: number, title: string, subtitle?: string): number {
  doc.setFont("helvetica", "bold");
  doc.setFontSize(11);
  doc.setTextColor(...BRAND_RGB);
  doc.text(title, 12, y);
  if (subtitle) {
    doc.setFont("helvetica", "normal");
    doc.setFontSize(8);
    doc.setTextColor(100, 116, 139);
    doc.text(subtitle, 12, y + 4.2);
    return y + 7.5;
  }
  return y + 4.5;
}

export function generateBudgetPdf(
  rawBudget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: PdfExportOptions = {}
): jsPDF {
  const templateKey: ExportTemplateKey = options.template ?? "LICITACAO_CAIXA";
  const templateSpec = EXPORT_TEMPLATES[templateKey];
  const orientation = options.orientation ?? "landscape";
  const doc = new jsPDF({ orientation, unit: "mm", format: "a4" });

  const isFilteredByStages =
    Array.isArray(options.selectedStageIds) && options.selectedStageIds.length > 0;
  const budget = buildExportBudgetSlice(rawBudget, options.selectedStageIds);
  const meta = resolveExportHeaderMeta(budget, company);
  const encMeta = resolveEncargosExportMeta(budget);

  const sections: PdfSectionKey[] =
    options.sections && options.sections.length > 0
      ? options.sections
      : (templateSpec.defaultPdfSections as PdfSectionKey[]);
  const docTitle = options.documentTitle || templateSpec.defaultDocumentTitle;

  const engine = evaluateBudgetEngine(budget, bases);
  const summary = engine.summary;
  const bdiStd = engine.bdi.standard;
  const bdiDiff = engine.bdi.differentiated;
  const encTotals = engine.encargos.totals ?? calculateEncargosTotals(budget.encargos);
  const abcInputs = engine.abcInputs;
  const abcServices = engine.abcServices;
  const schedule = calculateSchedule(budget);

  let isFirstSection = true;
  const startSection = (sectionTitle: string, subtitle?: string): number => {
    if (!isFirstSection) {
      doc.addPage();
    }
    isFirstSection = false;
    const y = drawHeader(doc, budget, company, docTitle);
    return addSectionTitle(doc, y, sectionTitle, subtitle);
  };

  // 1. CAPA & RESUMO
  if (sections.includes("capa")) {
    let y = startSection(
      templateKey === "PROPOSTA_COMERCIAL"
        ? "PROPOSTA COMERCIAL — RESUMO EXECUTIVO"
        : templateKey === "LEI_14133"
          ? "ORÇAMENTO ESTIMADO DE REFERÊNCIA (LEI Nº 14.133/2021)"
          : "RESUMO EXECUTIVO DO ORÇAMENTO",
      `Contratante: ${meta.contratante}${meta.contratanteDoc ? " (" + meta.contratanteDoc + ")" : ""} • Local: ${meta.obraLocal} • Área: ${formatNumber(budget.areaM2, 2)} m²${isFilteredByStages ? " • [ETAPAS SELECIONADAS]" : ""}`
    );

    const rtFormatted = [
      meta.responsavelNome,
      meta.responsavelTitulo,
      meta.creaCau,
      meta.artRrt ? `ART/RRT: ${meta.artRrt}` : "",
    ]
      .filter(Boolean)
      .join(" • ");

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12 },
      theme: "grid",
      styles: { fontSize: 8.2, cellPadding: 2.2 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      head: [["Indicador Financeiro", "Valor", "Identificação & Referência Técnica", "Informação"]],
      body: [
        ["Total Sem BDI", formatBRL(summary.totalWithoutBdi), "Obra / Local", `${meta.obraNome} — ${meta.obraLocal}`],
        ["Total de BDI", formatBRL(summary.totalBdi), "Contratante", meta.contratanteDoc ? `${meta.contratante} (${meta.contratanteDoc})` : meta.contratante],
        ["VALOR GLOBAL COM BDI", formatBRL(summary.totalWithBdi), "Edital / Processo", meta.processoLicitacao || "—"],
        ["Custo por m² (c/ BDI)", `${formatBRL(summary.costPerM2WithBdi)}/m²`, "Base / UF / Regime", meta.baseReferencia],
        ["BDI Padrão / Diferenciado", `${budget.bdiPadrao}% / ${budget.bdiDiferenciado}%`, "Responsável Técnico", rtFormatted],
      ],
    });

    y = ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 35) + 7;
    y = addSectionTitle(doc, y, "RESUMO POR ETAPA (EAP)");

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12 },
      theme: "striped",
      styles: { fontSize: 8.5, cellPadding: 2.2 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: {
        2: { halign: "right" },
        3: { halign: "right" },
        4: { halign: "right" },
        5: { halign: "right" },
      },
      head: [["Item", "Etapa", "Subtotal s/ BDI", "BDI (R$)", "Subtotal c/ BDI", "Peso (%)"]],
      body: [
        ...summary.stagesTree.map((st) => [
          st.codePath,
          st.stage.name,
          formatBRL(st.subtotalWithoutBdi),
          formatBRL(st.subtotalBdi),
          formatBRL(st.subtotalWithBdi),
          `${formatNumber(st.weightPercent, 2)}%`,
        ]),
        [
          "",
          "VALOR GLOBAL DO ORÇAMENTO",
          formatBRL(summary.totalWithoutBdi),
          formatBRL(summary.totalBdi),
          formatBRL(summary.totalWithBdi),
          "100,00%",
        ],
      ],
    });

    const afterStageY =
      ((doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 150) + 5;
    if (afterStageY < doc.internal.pageSize.getHeight() - 25) {
      doc.setFont("helvetica", "bold");
      doc.setFontSize(8);
      doc.setTextColor(...BRAND_RGB);
      doc.text(templateSpec.declarationTitle, 12, afterStageY);
      doc.setFont("helvetica", "normal");
      doc.setFontSize(7.5);
      doc.setTextColor(71, 85, 105);
      const wrapped = doc.splitTextToSize(
        templateSpec.declarationText,
        doc.internal.pageSize.getWidth() - 24
      );
      doc.text(wrapped, 12, afterStageY + 4);
    }
  }

  // 2. PLANILHA SINTÉTICA
  if (sections.includes("sintetico")) {
    const y = startSection(
      "PLANILHA ORÇAMENTÁRIA SINTÉTICA",
      `BDI Padrão: ${budget.bdiPadrao}% • BDI Diferenciado: ${budget.bdiDiferenciado}% • Moeda: BRL (R$)`
    );

    const body: Array<Array<string | { content: string; styles?: Record<string, unknown>; colSpan?: number }>> = [];
    for (const st of summary.flatStages) {
      body.push([
        { content: st.codePath, styles: { fontStyle: "bold", fillColor: LIGHT_BG } },
        { content: st.stage.name.toUpperCase(), colSpan: 7, styles: { fontStyle: "bold", fillColor: LIGHT_BG } },
        { content: formatBRL(st.subtotalWithBdi), styles: { fontStyle: "bold", halign: "right", fillColor: LIGHT_BG } },
        { content: `${formatNumber(st.weightPercent, 1)}%`, styles: { fontStyle: "bold", halign: "right", fillColor: LIGHT_BG } },
      ]);

      for (const ci of st.items) {
        const meta = getPriceStatusMeta(ci.effectivePriceStatus, ci.effectiveUnitPrice?.toString() ?? null);
        body.push([
          ci.itemCodePath,
          ci.item.source_key.toUpperCase(),
          String(ci.item.code),
          ci.item.description,
          ci.item.unit,
          formatNumber(ci.item.quantity, 2),
          ci.effectiveUnitPrice ? formatBRL(ci.effectiveUnitPrice) : meta.label,
          `${formatNumber(ci.bdiRatePercent, 2)}%`,
          formatBRL(ci.totalWithBdi),
          `${formatNumber(ci.weightPercent, 1)}%`,
        ]);
      }
    }

    body.push([
      { content: "TOTAL SEM BDI", colSpan: 8, styles: { fontStyle: "bold", halign: "right", fillColor: LIGHT_BG } },
      { content: formatBRL(summary.totalWithoutBdi), styles: { fontStyle: "bold", halign: "right", fillColor: LIGHT_BG } },
      { content: "", styles: { fillColor: LIGHT_BG } },
    ]);
    body.push([
      { content: "VALOR GLOBAL COM BDI", colSpan: 8, styles: { fontStyle: "bold", halign: "right", fillColor: BRAND_RGB, textColor: 255 } },
      { content: formatBRL(summary.totalWithBdi), styles: { fontStyle: "bold", halign: "right", fillColor: BRAND_RGB, textColor: 255 } },
      { content: "100%", styles: { fontStyle: "bold", halign: "right", fillColor: BRAND_RGB, textColor: 255 } },
    ]);

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.2, cellPadding: 1.6 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255, fontSize: 7.2 },
      columnStyles: {
        0: { cellWidth: 13 },
        1: { cellWidth: 16 },
        2: { cellWidth: 16 },
        4: { cellWidth: 11, halign: "center" },
        5: { cellWidth: 16, halign: "right" },
        6: { cellWidth: 22, halign: "right" },
        7: { cellWidth: 15, halign: "right" },
        8: { cellWidth: 24, halign: "right" },
        9: { cellWidth: 13, halign: "right" },
      },
      head: [["Item", "Fonte", "Código", "Descrição", "Und", "Qtd", "Unit. s/ BDI", "BDI", "Total c/ BDI", "Peso"]],
      body,
      didDrawPage: (data) => {
        if (data.pageNumber > 1) {
          drawHeader(doc, budget, company, docTitle);
        }
      },
    });
  }

  // 3. ANALÍTICO (CPU)
  if (sections.includes("analitico")) {
    const y = startSection(
      "PLANILHA ANALÍTICA — COMPOSIÇÕES DE CUSTOS UNITÁRIOS (CPU)",
      `Total de Composições: ${engine.compositionStats.total} • Completas: ${engine.compositionStats.complete} • Parciais: ${engine.compositionStats.partial} • Sem custo/analítico: ${engine.compositionStats.noCost + engine.compositionStats.noAnalytic}`
    );

    const WARN_FILL: [number, number, number] = [254, 243, 199];
    const WARN_TXT: [number, number, number] = [146, 64, 14];
    const anaBody: Array<Array<string | { content: string; styles?: Record<string, unknown>; colSpan?: number }>> = [];
    const seen = new Set<string>();
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        if (ci.item.kind !== "COMPOSICAO") continue;
        const k = `${ci.item.source_key}||${ci.item.reference_key}||${ci.item.code}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const base = bases.find((b) => b.source_key === ci.item.source_key);
        const tree =
          engine.compositions[ci.item.id] ??
          (base
            ? resolveCompositionTree(base, ci.item.code, ci.item.reference_key, ci.item.region, ci.item.regime)
            : null);
        const integrityLabel = tree
          ? getCompositionIntegrityLabel(tree.integrityStatus)
          : "SEM ANALÍTICO";
        anaBody.push([
          {
            content: `${ci.item.source_key.toUpperCase()} ${ci.item.code} — ${ci.item.description} (${ci.item.unit})`,
            colSpan: 5,
            styles: { fontStyle: "bold", fillColor: LIGHT_BG },
          },
          {
            content: integrityLabel,
            styles: {
              fontStyle: "bold",
              fillColor: tree?.integrityStatus === "COMPLETE" ? LIGHT_BG : WARN_FILL,
              textColor: tree?.integrityStatus === "COMPLETE" ? BRAND_RGB : WARN_TXT,
            },
          },
          {
            content: formatBRL(ci.effectiveUnitPrice ?? tree?.calculatedUnitCost ?? d(0)),
            styles: { fontStyle: "bold", halign: "right", fillColor: LIGHT_BG },
          },
        ]);
        if (tree) {
          for (const node of tree.nodes) {
            const missing = node.unitCost === null;
            const rowStyle = missing
              ? { fillColor: WARN_FILL, textColor: WARN_TXT, fontStyle: "bold" }
              : undefined;
            anaBody.push([
              { content: node.item.item_type === "COMPOSICAO" ? "CPU" : "INS", styles: rowStyle },
              { content: node.item.item_code, styles: rowStyle },
              { content: node.item.description, styles: rowStyle },
              { content: node.item.unit, styles: rowStyle },
              { content: formatNumber(node.item.coefficient, 4), styles: { ...rowStyle, halign: "right" } },
              { content: missing ? "SEM PREÇO" : formatBRL(node.unitCost!), styles: { ...rowStyle, halign: "right" } },
              { content: missing ? "R$ 0,00" : formatBRL(node.partialCost), styles: { ...rowStyle, halign: "right" } },
            ]);
          }
        }
      }
    }

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.1, cellPadding: 1.5 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: { 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" } },
      head: [["Tipo", "Código", "Descrição do Insumo / Subcomposição", "Und", "Coef.", "Preço Unit.", "Custo Total"]],
      body: anaBody.length > 0 ? anaBody : [["—", "—", "Nenhuma composição analítica encontrada.", "—", "—", "—", "—"]],
      didDrawPage: (data) => {
        if (data.pageNumber > 1) drawHeader(doc, budget, company, docTitle);
      },
    });
  }

  // 4. BDI (TCU 2622/2013)
  if (sections.includes("bdi")) {
    const y = startSection(
      "COMPOSIÇÃO DO BDI — ACÓRDÃO TCU Nº 2622/2013",
      "Fórmula: BDI = [((1 + AC + S + R + G) × (1 + DF) × (1 + L)) / (1 - I)] - 1"
    );

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12 },
      theme: "striped",
      styles: { fontSize: 8.5, cellPadding: 2.2 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: { 2: { halign: "right" }, 3: { halign: "right" } },
      head: [["Componente do BDI", "Sigla", "BDI Padrão (%)", "BDI Diferenciado (%)"]],
      body: [
        ["Administração Central", "AC", `${budget.bdiParams.ac}%`, `${budget.bdiDiffParams.ac}%`],
        ["Seguro e Garantia", "S+G", `${budget.bdiParams.sg}%`, `${budget.bdiDiffParams.sg}%`],
        ["Risco", "R", `${budget.bdiParams.r}%`, `${budget.bdiDiffParams.r}%`],
        ["Despesas Financeiras", "DF", `${budget.bdiParams.df}%`, `${budget.bdiDiffParams.df}%`],
        ["Lucro", "L", `${budget.bdiParams.l}%`, `${budget.bdiDiffParams.l}%`],
        ["PIS / COFINS / ISS / CPRB", "I", `${bdiStd.totalTributosPercent.toFixed(2)}%`, `${bdiDiff.totalTributosPercent.toFixed(2)}%`],
        ["BDI CALCULADO (FÓRMULA TCU)", "BDI", `${bdiStd.bdiPercent.toFixed(2)}%`, `${bdiDiff.bdiPercent.toFixed(2)}%`],
        ["BDI ADOTADO NA PLANILHA", "ADOTADO", `${budget.bdiPadrao}%`, `${budget.bdiDiferenciado}%`],
        [
          "STATUS DE VALIDAÇÃO MATEMÁTICA",
          engine.bdi.isValid ? "VÁLIDO" : "INVÁLIDO",
          bdiStd.valid ? "OK" : (bdiStd.errors[0]?.message ?? "Erro"),
          bdiDiff.valid ? "OK" : (bdiDiff.errors[0]?.message ?? "Erro"),
        ],
        [
          "FAIXA REFERENCIAL TCU (Q1 / MÉDIO / Q3)",
          "TCU",
          bdiStd.range ? `${bdiStd.range.q1}% / ${bdiStd.range.medio}% / ${bdiStd.range.q3}%` : "N/D",
          bdiDiff.range ? `${bdiDiff.range.q1}% / ${bdiDiff.range.medio}% / ${bdiDiff.range.q3}%` : "N/D",
        ],
      ],
    });
  }

  // 5. ENCARGOS SOCIAIS
  if (sections.includes("encargos")) {
    const y = startSection(
      `DEMONSTRATIVO DE ENCARGOS SOCIAIS — UF: ${encMeta.uf} • REGIME: ${encMeta.regime}`,
      `Ref.: ${encMeta.reference} • Vigência: ${encMeta.effectiveDate} • Fonte: ${encMeta.source} • Horista: ${encTotals.total.horista.toFixed(2)}% | Mensalista: ${encTotals.total.mensalista.toFixed(2)}%`
    );

    const encBody: string[][] = [];
    for (const grp of ["A", "B", "C", "D"] as const) {
      const grpItems = budget.encargos.items.filter((i) => i.group === grp);
      for (const it of grpItems) {
        encBody.push([it.group, it.code, it.description, `${it.horista}%`, `${it.mensalista}%`]);
      }
      const gTot =
        grp === "A"
          ? encTotals.groupA
          : grp === "B"
            ? encTotals.groupB
            : grp === "C"
              ? encTotals.groupC
              : encTotals.groupD;
      encBody.push([grp, `SUB-${grp}`, `Subtotal Grupo ${grp}`, `${gTot.horista.toFixed(2)}%`, `${gTot.mensalista.toFixed(2)}%`]);
    }
    encBody.push([
      "TOTAL",
      "GERAL",
      "TOTAL GERAL DOS ENCARGOS SOCIAIS",
      `${encTotals.total.horista.toFixed(2)}%`,
      `${encTotals.total.mensalista.toFixed(2)}%`,
    ]);

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.4, cellPadding: 1.6 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: { 3: { halign: "right" }, 4: { halign: "right" } },
      head: [["Grupo", "Código", "Descrição do Encargo", "Horista (%)", "Mensalista (%)"]],
      body: encBody,
      didDrawPage: (data) => {
        if (data.pageNumber > 1) drawHeader(doc, budget, company, docTitle);
      },
    });
  }

  // 6. CURVA ABC INSUMOS
  if (sections.includes("abc_insumos")) {
    const y = startSection("CURVA ABC DE INSUMOS", `Total analisado: ${formatBRL(abcInputs.totalCost)}`);
    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.3, cellPadding: 1.7 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: { 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "center" } },
      head: [["Fonte", "Código", "Descrição", "Und", "Qtd Total", "Custo Total", "% Ind.", "% Acum.", "Classe"]],
      body: abcInputs.rows.slice(0, 80).map((r) => [
        r.source_key.toUpperCase(),
        String(r.code),
        r.description,
        r.unit,
        formatNumber(r.quantity, 2),
        formatBRL(r.totalCost),
        `${formatNumber(r.percent, 2)}%`,
        `${formatNumber(r.cumulativePercent, 2)}%`,
        r.abcClass,
      ]),
    });
  }

  // 7. CURVA ABC SERVIÇOS
  if (sections.includes("abc_servicos")) {
    const y = startSection("CURVA ABC DE SERVIÇOS", `Total analisado: ${formatBRL(abcServices.totalCost)}`);
    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.3, cellPadding: 1.7 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: { 4: { halign: "right" }, 5: { halign: "right" }, 6: { halign: "right" }, 7: { halign: "right" }, 8: { halign: "center" } },
      head: [["Fonte", "Código", "Serviço", "Und", "Qtd", "Total c/ BDI", "% Ind.", "% Acum.", "Classe"]],
      body: abcServices.rows.map((r) => [
        r.source_key.toUpperCase(),
        String(r.code),
        r.description,
        r.unit,
        formatNumber(r.quantity, 2),
        formatBRL(r.totalCost),
        `${formatNumber(r.percent, 2)}%`,
        `${formatNumber(r.cumulativePercent, 2)}%`,
        r.abcClass,
      ]),
    });
  }

  // 8. CRONOGRAMA FÍSICO-FINANCEIRO
  if (sections.includes("cronograma")) {
    const y = startSection(
      "CRONOGRAMA FÍSICO-FINANCEIRO",
      `Prazo: ${schedule.months} meses • Total Global: ${formatBRL(schedule.totalBudget)}`
    );
    const months = Math.min(schedule.months, 12);
    const head = ["Item", "Etapa", "Total (R$)", ...Array.from({ length: months }, (_, i) => `M${i + 1}`)];
    const body = [
      ...schedule.stageRows.map((sr) => [
        sr.codePath,
        sr.name,
        formatBRL(sr.totalValue),
        ...sr.monthlyValues.slice(0, months).map((v, idx) => `${formatNumber(sr.monthlyPercents[idx], 0)}%\n${formatBRL(v)}`),
      ]),
      [
        "",
        "DESEMBOLSO SIMPLES",
        formatBRL(schedule.totalBudget),
        ...schedule.monthlyTotals.slice(0, months).map((mt) => `${formatNumber(mt.percent, 1)}%\n${formatBRL(mt.value)}`),
      ],
      [
        "",
        "ACUMULADO (CURVA S)",
        formatBRL(schedule.totalBudget),
        ...schedule.monthlyTotals.slice(0, months).map((mt) => `${formatNumber(mt.cumulativePercent, 1)}%\n${formatBRL(mt.cumulativeValue)}`),
      ],
    ];
    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 6.8, cellPadding: 1.4 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      head: [head],
      body,
    });
  }

  // 9. MEMÓRIA DE CÁLCULO
  if (sections.includes("memoria")) {
    const y = startSection("MEMÓRIA DE CÁLCULO DE QUANTITATIVOS");
    const memBody: string[][] = [];
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        if (!ci.item.memoryLines?.length) continue;
        for (const line of ci.item.memoryLines) {
          const ev = evaluateMemoryLine(line);
          memBody.push([
            ci.itemCodePath,
            ci.item.description,
            line.location,
            line.operation,
            line.formula || [line.length, line.width, line.height, line.repetitions].filter(Boolean).join(" × "),
            ev.value ? formatNumber(ev.value, 2) : "0,00",
            ci.item.unit,
          ]);
        }
      }
    }
    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.5, cellPadding: 1.8 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      head: [["Item", "Serviço", "Local / Origem", "Op.", "Fórmula", "Subtotal", "Und"]],
      body: memBody.length > 0 ? memBody : [["—", "Nenhuma memória de cálculo cadastrada.", "—", "—", "—", "—", "—"]],
    });
  }

  // 10. MEMORIAL DESCRITIVO
  if (sections.includes("memorial")) {
    const y = startSection("MEMORIAL DESCRITIVO E ESPECIFICAÇÕES TÉCNICAS");
    const mdBody: string[][] = [];
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        if (!ci.item.memorialDescritivo?.trim()) continue;
        mdBody.push([ci.itemCodePath, String(ci.item.code), ci.item.description, ci.item.memorialDescritivo]);
      }
    }
    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.8, cellPadding: 2 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      head: [["Item", "Código", "Serviço", "Especificação Técnica"]],
      body: mdBody.length > 0 ? mdBody : [["—", "—", "Nenhum memorial descritivo cadastrado.", "—"]],
    });
  }

  // 11. MEDIÇÕES
  if (sections.includes("medicoes")) {
    const y = startSection("BOLETINS DE MEDIÇÃO — PREVISTO × REALIZADO");
    const medBody: string[][] = [];
    for (const b of budget.measurements) {
      const calc = calculateBulletin(budget, b.id);
      if (!calc) continue;
      medBody.push([
        `#${b.number} — ${b.title}`,
        b.date,
        `${b.periodStart} a ${b.periodEnd}`,
        formatBRL(calc.totalCurrent),
        formatBRL(calc.totalAccumulated),
        `${formatNumber(calc.executedPercent, 2)}%`,
      ]);
    }
    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      styles: { fontSize: 8, cellPadding: 2 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      head: [["Boletim", "Data", "Período", "Valor no Período", "Acumulado", "% Físico"]],
      body: medBody.length > 0 ? medBody : [["Nenhum boletim de medição lançado.", "—", "—", "—", "—", "—"]],
    });
  }

  // 12. RASTREABILIDADE DE PREÇOS MANUAIS / COTAÇÕES
  if (sections.includes("precos_manuais")) {
    const y = startSection(
      "RASTREABILIDADE DE PREÇOS MANUAIS E COTAÇÕES",
      `Itens com preço manual ativo: ${engine.manualPrices.activeManualCount} • Total de registros auditados: ${engine.manualPrices.items.length}`
    );
    const mpBody: string[][] = [];
    for (const entry of engine.manualPrices.items) {
      const latest = entry.history[entry.history.length - 1];
      mpBody.push([
        entry.stageName,
        entry.item.code,
        entry.item.description,
        entry.officialPrice !== null ? formatBRL(entry.officialPrice) : "Sem preço",
        entry.currentManualPrice !== null ? formatBRL(entry.currentManualPrice) : "—",
        entry.deltaPercent !== null ? `${entry.deltaPercent.toFixed(2)}%` : "—",
        latest?.changedBy || meta.responsavelNome,
        latest?.justification || "Ajuste manual",
      ]);
    }
    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.2, cellPadding: 1.6 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: { 3: { halign: "right" }, 4: { halign: "right" }, 5: { halign: "right" } },
      head: [["Etapa", "Código", "Descrição", "Preço Oficial", "Preço Manual", "Var. (%)", "Responsável", "Justificativa"]],
      body:
        mpBody.length > 0
          ? mpBody
          : [["—", "—", "Nenhuma alteração manual de preço registrada — 100% aderente às bases oficiais.", "—", "—", "—", "—", "—"]],
      didDrawPage: (data) => {
        if (data.pageNumber > 1) drawHeader(doc, budget, company, docTitle);
      },
    });
  }

  // Signature block on final page
  if (options.showSignatureBlock !== false) {
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120;
    let sigY = lastY + 22;
    if (sigY > pageH - 28) {
      doc.addPage();
      drawHeader(doc, budget, company, docTitle);
      sigY = 55;
    }

    doc.setDrawColor(71, 85, 105);
    doc.setLineWidth(0.3);
    const leftX1 = 28;
    const leftX2 = pageW / 2 - 14;
    const rightX1 = pageW / 2 + 14;
    const rightX2 = pageW - 28;

    doc.line(leftX1, sigY, leftX2, sigY);
    doc.line(rightX1, sigY, rightX2, sigY);

    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.5);
    doc.setTextColor(...BRAND_RGB);
    doc.text(meta.responsavelNome, (leftX1 + leftX2) / 2, sigY + 4.5, { align: "center" });
    doc.text(meta.contratante !== "—" ? meta.contratante : "Contratante / Fiscalização", (rightX1 + rightX2) / 2, sigY + 4.5, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    const rtLine = [
      meta.responsavelTitulo || "Responsável Técnico",
      meta.creaCau || "CREA/CAU",
      meta.artRrt ? `ART/RRT: ${meta.artRrt}` : "",
    ]
      .filter(Boolean)
      .join(" • ");
    doc.text(rtLine, (leftX1 + leftX2) / 2, sigY + 8.5, { align: "center" });
    doc.text(
      meta.contratanteDoc ? `Contratante • ${meta.contratanteDoc}` : "Aprovação / Recebimento",
      (rightX1 + rightX2) / 2,
      sigY + 8.5,
      { align: "center" }
    );
  }

  addPageFooters(doc, budget);
  return doc;
}

export function downloadBudgetPdf(
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: PdfExportOptions = {}
): void {
  const doc = generateBudgetPdf(budget, bases, company, options);
  const safeName = budget.name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .slice(0, 40);
  const suffixMap: Record<ExportTemplateKey, string> = {
    LICITACAO_CAIXA: "_CAIXA_Edital",
    LEI_14133: "_Lei14133",
    PROPOSTA_COMERCIAL: "_Proposta_Comercial",
    COMPOSICOES_CPU: "_Composicoes_CPU",
  };
  const suffix = options.template ? suffixMap[options.template] : "_Edital";
  doc.save(`${safeName || "orcamento"}${suffix}.pdf`);
}

export function downloadCpuReportPdf(
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: Omit<PdfExportOptions, "template" | "sections"> = {}
): void {
  downloadBudgetPdf(budget, bases, company, {
    ...options,
    template: "COMPOSICOES_CPU",
    sections: ["analitico"],
    documentTitle:
      options.documentTitle || EXPORT_TEMPLATES.COMPOSICOES_CPU.defaultDocumentTitle,
  });
}
