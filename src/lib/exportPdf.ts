import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { Budget, CompanySettings, PriceBaseDataset } from "../types";
import { calculateBudget } from "./budgetCalc";
import { calculateTcuBdi } from "./bdi";
import { calculateEncargosTotals } from "./encargos";
import { calculateAbcInputs, calculateAbcServices } from "./curvaAbc";
import { calculateSchedule } from "./schedule";
import { calculateBulletin } from "./measurements";
import { resolveCompositionTree } from "./compositions";
import { evaluateMemoryLine } from "./formulaEval";
import { d, formatBRL, formatNumber } from "./decimal";
import { getPriceStatusMeta } from "./priceStatus";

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
  | "medicoes";

export interface PdfExportOptions {
  sections: PdfSectionKey[];
  orientation?: "portrait" | "landscape";
  documentTitle?: string;
  showSignatureBlock?: boolean;
}

export const ALL_PDF_SECTIONS: Array<{ key: PdfSectionKey; label: string; desc: string }> = [
  { key: "capa", label: "Capa & Resumo Executivo", desc: "Identificação da obra, totais e resumo por etapa" },
  { key: "sintetico", label: "Planilha Sintética (EAP)", desc: "Todos os serviços, fontes, BDI e subtotais" },
  { key: "analitico", label: "Planilha Analítica (CPU)", desc: "Composições unitárias com coeficientes e insumos" },
  { key: "bdi", label: "Composição do BDI (TCU 2622/2013)", desc: "Quadro oficial Padrão e Diferenciado com faixas TCU" },
  { key: "encargos", label: "Encargos Sociais (Grupos A–D)", desc: "Quadro completo Horista e Mensalista" },
  { key: "abc_insumos", label: "Curva ABC de Insumos", desc: "Explosão analítica classificada em A/B/C" },
  { key: "abc_servicos", label: "Curva ABC de Serviços", desc: "Serviços ordenados por representatividade" },
  { key: "cronograma", label: "Cronograma Físico-Financeiro", desc: "Desembolso mensal e Curva S acumulada" },
  { key: "memoria", label: "Memória de Cálculo", desc: "Levantamento de quantitativos e origem BIM" },
  { key: "memorial", label: "Memorial Descritivo", desc: "Especificações técnicas por item" },
  { key: "medicoes", label: "Boletins de Medição", desc: "Resumo previsto × realizado" },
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

  // Logo if valid data URL
  let textStartX = margin;
  if (company.logoDataUrl && company.logoDataUrl.startsWith("data:image/")) {
    try {
      const imgType = company.logoDataUrl.includes("image/png") ? "PNG" : "JPEG";
      doc.addImage(company.logoDataUrl, imgType, margin, 9, 18, 12);
      textStartX = margin + 21;
    } catch {
      // Ignore invalid logo image safely
    }
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...BRAND_RGB);
  doc.text(company.razaoSocial || "OrçaObras Pro Engenharia", textStartX, 13);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.5);
  doc.setTextColor(71, 85, 105);
  doc.text(
    [
      company.cnpj ? `CNPJ: ${company.cnpj}` : "",
      company.creaCau ? `Registro: ${company.creaCau}` : "",
      company.cidadeUf || "",
    ]
      .filter(Boolean)
      .join("  •  "),
    textStartX,
    17.5
  );
  doc.text(
    `Obra: ${budget.name}  |  Base: ${budget.defaultSourceKey.toUpperCase()} (${budget.defaultReferenceKey}) • ${budget.defaultRegion} • ${budget.defaultRegime}`,
    textStartX,
    21.5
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
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: PdfExportOptions
): jsPDF {
  const orientation = options.orientation ?? "landscape";
  const doc = new jsPDF({ orientation, unit: "mm", format: "a4" });
  const sections = options.sections.length > 0 ? options.sections : (["capa", "sintetico"] as PdfSectionKey[]);
  const docTitle = options.documentTitle || "ORÇAMENTO DE OBRA — PADRÃO EDITAL";

  const summary = calculateBudget(budget);
  const bdiStd = calculateTcuBdi(budget.bdiParams);
  const bdiDiff = calculateTcuBdi(budget.bdiDiffParams);
  const encTotals = calculateEncargosTotals(budget.encargos);
  const abcInputs = calculateAbcInputs(budget, bases);
  const abcServices = calculateAbcServices(budget);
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
      "RESUMO EXECUTIVO DO ORÇAMENTO",
      `Cliente: ${budget.client || "Não informado"} • Local: ${budget.city}/${budget.uf} • Área: ${formatNumber(budget.areaM2, 2)} m²`
    );

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12 },
      theme: "grid",
      styles: { fontSize: 8.5, cellPadding: 2.5 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      head: [["Indicador Financeiro", "Valor", "Referência Técnica", "Valor"]],
      body: [
        ["Total Sem BDI", formatBRL(summary.totalWithoutBdi), "Base Oficial Padrão", `${budget.defaultSourceKey.toUpperCase()} (${budget.defaultReferenceKey})`],
        ["Total de BDI", formatBRL(summary.totalBdi), "UF / Regime Tributário", `${budget.defaultRegion} • ${budget.defaultRegime}`],
        ["VALOR GLOBAL COM BDI", formatBRL(summary.totalWithBdi), "BDI Padrão / Diferenciado", `${budget.bdiPadrao}% / ${budget.bdiDiferenciado}%`],
        ["Custo por m² (c/ BDI)", `${formatBRL(summary.costPerM2WithBdi)}/m²`, "Responsável Técnico", `${budget.responsavelTecnico} (${budget.creaCau})`],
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
      "PLANILHA ANALÍTICA — COMPOSIÇÕES DE PREÇO UNITÁRIO (CPU)",
      "Detalhamento de coeficientes e insumos das composições utilizadas no orçamento"
    );

    const anaBody: Array<Array<string | { content: string; styles?: Record<string, unknown>; colSpan?: number }>> = [];
    const seen = new Set<string>();
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        if (ci.item.kind !== "COMPOSICAO") continue;
        const k = `${ci.item.source_key}||${ci.item.reference_key}||${ci.item.code}`;
        if (seen.has(k)) continue;
        seen.add(k);
        const base = bases.find((b) => b.source_key === ci.item.source_key);
        if (!base) continue;
        const tree = resolveCompositionTree(base, ci.item.code, ci.item.reference_key, ci.item.region, ci.item.regime);
        anaBody.push([
          { content: `${ci.item.source_key.toUpperCase()} ${ci.item.code} — ${ci.item.description} (${ci.item.unit})`, colSpan: 5, styles: { fontStyle: "bold", fillColor: LIGHT_BG } },
          { content: formatBRL(ci.effectiveUnitPrice ?? tree.calculatedUnitCost), styles: { fontStyle: "bold", halign: "right", fillColor: LIGHT_BG } },
        ]);
        for (const node of tree.nodes) {
          anaBody.push([
            node.item.item_type === "COMPOSICAO" ? "CPU" : "INS",
            node.item.item_code,
            node.item.description,
            node.item.unit,
            formatNumber(node.item.coefficient, 4),
            node.unitCost !== null ? formatBRL(node.partialCost) : "Sem custo",
          ]);
        }
      }
    }

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.2, cellPadding: 1.6 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: { 4: { halign: "right" }, 5: { halign: "right" } },
      head: [["Tipo", "Código", "Descrição do Insumo / Composição Auxiliar", "Und", "Coeficiente", "Custo (R$)"]],
      body: anaBody.length > 0 ? anaBody : [["—", "—", "Nenhuma composição analítica encontrada.", "—", "—", "—"]],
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
      ],
    });
  }

  // 5. ENCARGOS SOCIAIS
  if (sections.includes("encargos")) {
    const y = startSection(
      `QUADRO DE ENCARGOS SOCIAIS — ${budget.encargos.regime}`,
      `Total Horista: ${encTotals.total.horista.toFixed(2)}% • Total Mensalista: ${encTotals.total.mensalista.toFixed(2)}%`
    );

    autoTable(doc, {
      startY: y,
      margin: { left: 12, right: 12, top: 28, bottom: 15 },
      rowPageBreak: "avoid",
      styles: { fontSize: 7.5, cellPadding: 1.7 },
      headStyles: { fillColor: BRAND_RGB, textColor: 255 },
      columnStyles: { 3: { halign: "right" }, 4: { halign: "right" } },
      head: [["Grupo", "Código", "Descrição do Encargo", "Horista (%)", "Mensalista (%)"]],
      body: [
        ...budget.encargos.items.map((it) => [it.group, it.code, it.description, `${it.horista}%`, `${it.mensalista}%`]),
        ["TOTAL", "GERAL", "TOTAL DOS ENCARGOS SOCIAIS", `${encTotals.total.horista.toFixed(2)}%`, `${encTotals.total.mensalista.toFixed(2)}%`],
      ],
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

  // Signature block on final page
  if (options.showSignatureBlock !== false) {
    const pageW = doc.internal.pageSize.getWidth();
    const pageH = doc.internal.pageSize.getHeight();
    const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 120;
    let sigY = lastY + 22;
    if (sigY > pageH - 25) {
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
    doc.text(budget.responsavelTecnico || "Responsável Técnico", (leftX1 + leftX2) / 2, sigY + 4.5, { align: "center" });
    doc.text(budget.client || "Contratante / Fiscalização", (rightX1 + rightX2) / 2, sigY + 4.5, { align: "center" });

    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`${budget.creaCau || "CREA/CAU"} • Orçamentista / RT`, (leftX1 + leftX2) / 2, sigY + 8.5, { align: "center" });
    doc.text("Aprovação / Recebimento", (rightX1 + rightX2) / 2, sigY + 8.5, { align: "center" });
  }

  addPageFooters(doc, budget);
  return doc;
}

export function downloadBudgetPdf(
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: PdfExportOptions
): void {
  const doc = generateBudgetPdf(budget, bases, company, options);
  const safeName = budget.name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .slice(0, 40);
  doc.save(`${safeName || "orcamento"}_Edital.pdf`);
}
