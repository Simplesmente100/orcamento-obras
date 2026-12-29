import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import ExcelJS from "exceljs";
import type { Budget, CompanySettings, PriceBaseDataset } from "../types";
import {
  calculateBulletin,
  MEASUREMENT_ACTION_LABELS,
  MEASUREMENT_STATUS_META,
  type BulletinSummary,
} from "./measurements";
import { getBudgetRounding } from "./budgetCalc";
import { formatBRL, formatNumber } from "./decimal";
import { resolveExportHeaderMeta, validateLogoDataUrl } from "./exportCommon";

const BRAND_RGB: [number, number, number] = [15, 23, 42]; // slate-900
const ACCENT_RGB: [number, number, number] = [37, 99, 235]; // blue-600
const LIGHT_BG: [number, number, number] = [241, 245, 249]; // slate-100
const STAGE_BG: [number, number, number] = [219, 234, 254]; // blue-100

function drawBulletinHeader(
  doc: jsPDF,
  budget: Budget,
  company: CompanySettings,
  summary: BulletinSummary
): number {
  const pageW = doc.internal.pageSize.getWidth();
  const margin = 12;
  const meta = resolveExportHeaderMeta(budget, company);
  const statusMeta = MEASUREMENT_STATUS_META[summary.status];

  let textStartX = margin;
  const parsedLogo = validateLogoDataUrl(company.logoDataUrl);
  if (parsedLogo.valid && parsedLogo.jsPdfFormat && company.logoDataUrl) {
    try {
      doc.addImage(company.logoDataUrl, parsedLogo.jsPdfFormat, margin, 8, 18, 12);
      textStartX = margin + 21;
    } catch {
      // Ignore logo render errors safely
    }
  }

  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(...BRAND_RGB);
  doc.text(meta.empresaRazaoSocial, textStartX, 12);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.4);
  doc.setTextColor(71, 85, 105);
  doc.text(
    [
      meta.empresaCnpj ? `CNPJ: ${meta.empresaCnpj}` : "",
      `Obra: ${meta.obraNome}`,
      meta.obraLocal !== "—" ? `Local: ${meta.obraLocal}` : "",
    ]
      .filter(Boolean)
      .join("  •  "),
    textStartX,
    16.2
  );
  doc.text(
    [
      `Contratante: ${meta.contratante}`,
      meta.contratanteDoc ? `CNPJ/CPF: ${meta.contratanteDoc}` : "",
      meta.processoLicitacao ? `Processo/Edital: ${meta.processoLicitacao}` : "",
    ]
      .filter(Boolean)
      .join("  •  "),
    textStartX,
    20.2
  );
  doc.text(
    [
      `RT: ${meta.responsavelNome}`,
      meta.responsavelTitulo || "",
      meta.creaCau ? `CREA/CAU: ${meta.creaCau}` : "",
      meta.artRrt ? `ART/RRT: ${meta.artRrt}` : "",
    ]
      .filter(Boolean)
      .join("  •  "),
    textStartX,
    24.2
  );

  // Right title & status
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10.5);
  doc.setTextColor(...ACCENT_RGB);
  doc.text(
    `BOLETIM DE MEDIÇÃO Nº ${String(summary.bulletin.number).padStart(2, "0")}`,
    pageW - margin,
    12.5,
    { align: "right" }
  );

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8);
  const statusRgb: [number, number, number] =
    summary.status === "APPROVED"
      ? [5, 150, 105]
      : summary.status === "REJECTED"
        ? [225, 29, 72]
        : summary.status === "SUBMITTED"
          ? [217, 119, 6]
          : [100, 116, 139];
  doc.setTextColor(...statusRgb);
  doc.text(`STATUS: ${statusMeta.label.toUpperCase()}`, pageW - margin, 17.2, {
    align: "right",
  });

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.4);
  doc.setTextColor(71, 85, 105);
  doc.text(
    `Período: ${summary.bulletin.periodStart} a ${summary.bulletin.periodEnd}  •  Emissão: ${summary.bulletin.date}`,
    pageW - margin,
    21.4,
    { align: "right" }
  );

  doc.setDrawColor(203, 213, 225);
  doc.setLineWidth(0.35);
  doc.line(margin, 26.8, pageW - margin, 26.8);

  return 31;
}

function drawWatermarkOnAllPages(doc: jsPDF, text: string): void {
  const totalPages = doc.getNumberOfPages();
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.saveGraphicsState();
    try {
      const gState = (doc as unknown as { GState?: new (opts: { opacity: number }) => unknown }).GState;
      if (gState) {
        (doc as unknown as { setGState: (s: unknown) => void }).setGState(
          new gState({ opacity: 0.14 })
        );
      }
    } catch {
      // Fallback light color if GState unavailable
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(46);
    doc.setTextColor(225, 29, 72);
    doc.text(text, pageW / 2, pageH / 2 + 12, {
      align: "center",
      angle: 32,
    });
    doc.restoreGraphicsState();
  }
}

function addBulletinFooters(doc: jsPDF, budget: Budget, summary: BulletinSummary): void {
  const totalPages = doc.getNumberOfPages();
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.setLineWidth(0.25);
    doc.line(12, pageH - 11, pageW - 12, pageH - 11);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.2);
    doc.setTextColor(100, 116, 139);
    doc.text(
      `OrçaObras Pro  •  ${budget.name}  •  Medição nº ${summary.bulletin.number} (${MEASUREMENT_STATUS_META[summary.status].label})`,
      12,
      pageH - 6.8
    );
    doc.text(`Página ${i} de ${totalPages}`, pageW - 12, pageH - 6.8, {
      align: "right",
    });
  }
}

/**
 * Gera o documento jsPDF de um Boletim de Medição individual (Seção 5.5).
 */
export function buildMeasurementBulletinPdf(
  budget: Budget,
  bulletinId: string,
  company: CompanySettings,
  bases: PriceBaseDataset[] = []
): jsPDF {
  const summary = calculateBulletin(budget, bulletinId, bases);
  if (!summary) {
    throw new Error(`Boletim de medição não encontrado: ${bulletinId}`);
  }

  const meta = resolveExportHeaderMeta(budget, company);
  const statusMeta = MEASUREMENT_STATUS_META[summary.status];
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();
  const margin = 12;

  let y = drawBulletinHeader(doc, budget, company, summary);

  // Bulletin title & responsible strip
  doc.setFillColor(...LIGHT_BG);
  doc.roundedRect(margin, y, pageW - margin * 2, 11.5, 1.5, 1.5, "F");
  doc.setFont("helvetica", "bold");
  doc.setFontSize(9);
  doc.setTextColor(...BRAND_RGB);
  doc.text(summary.bulletin.title || `Medição nº ${summary.bulletin.number}`, margin + 3, y + 4.8);

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.6);
  doc.setTextColor(71, 85, 105);
  const respLine = [
    summary.bulletin.responsible
      ? `Responsável pela Medição: ${summary.bulletin.responsible}`
      : `Responsável pela Medição: ${meta.responsavelNome}`,
    summary.bulletin.approvedBy ? `Aprovado por: ${summary.bulletin.approvedBy}` : "",
    summary.bulletin.rejectedBy ? `Rejeitado por: ${summary.bulletin.rejectedBy}` : "",
    `Base: ${meta.baseReferencia}`,
  ]
    .filter(Boolean)
    .join("   •   ");
  doc.text(respLine, margin + 3, y + 9.2);
  y += 14.5;

  // Rejection reason alert box if REJECTED
  if (summary.status === "REJECTED" && summary.bulletin.rejectionReason) {
    doc.setFillColor(255, 241, 242);
    doc.setDrawColor(244, 63, 94);
    doc.setLineWidth(0.35);
    doc.roundedRect(margin, y, pageW - margin * 2, 11, 1.5, 1.5, "FD");
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8);
    doc.setTextColor(190, 18, 60);
    doc.text("MOTIVO DA REJEIÇÃO:", margin + 3, y + 4.5);
    doc.setFont("helvetica", "normal");
    doc.setTextColor(136, 19, 55);
    doc.text(summary.bulletin.rejectionReason.slice(0, 180), margin + 3, y + 8.8);
    y += 14;
  }

  // Financial summary KPI boxes (6 cards)
  const kpis = [
    { label: "Valor do Contrato (c/ BDI)", value: formatBRL(summary.totalContracted) },
    { label: "Acumulado Anterior (Aprov.)", value: formatBRL(summary.totalPrevious) },
    { label: "Valor no Período (c/ BDI)", value: formatBRL(summary.totalCurrent) },
    { label: "Acumulado Atual", value: formatBRL(summary.totalAccumulated) },
    { label: "Saldo Contratual", value: formatBRL(summary.totalBalance) },
    { label: "% Global Executado", value: `${formatNumber(summary.executedPercent, 2)}%` },
  ];
  const gap = 2.5;
  const cardW = (pageW - margin * 2 - gap * (kpis.length - 1)) / kpis.length;
  kpis.forEach((k, idx) => {
    const cx = margin + idx * (cardW + gap);
    doc.setFillColor(idx === 2 ? 239 : 248, idx === 2 ? 246 : 250, idx === 2 ? 255 : 252);
    doc.setDrawColor(idx === 2 ? 147 : 226, idx === 2 ? 197 : 232, idx === 2 ? 253 : 240);
    doc.setLineWidth(0.25);
    doc.roundedRect(cx, y, cardW, 13.5, 1.5, 1.5, "FD");
    doc.setFont("helvetica", "normal");
    doc.setFontSize(6.6);
    doc.setTextColor(100, 116, 139);
    doc.text(k.label, cx + 2.2, y + 4.4);
    doc.setFont("helvetica", "bold");
    doc.setFontSize(8.8);
    doc.setTextColor(...(idx === 2 ? ACCENT_RGB : BRAND_RGB));
    doc.text(k.value, cx + 2.2, y + 10.6);
  });
  y += 17;

  // Table rows grouped by stage
  const tableBody: Array<Array<string | { content: string; colSpan?: number; styles?: Record<string, unknown> }>> = [];
  for (const st of summary.stageSummaries) {
    tableBody.push([
      {
        content: `${st.stageCode} — ${st.stageName}`,
        colSpan: 8,
        styles: { fillColor: STAGE_BG, fontStyle: "bold", textColor: BRAND_RGB },
      },
      {
        content: `${formatNumber(st.executedPercent, 1)}%`,
        styles: { fillColor: STAGE_BG, fontStyle: "bold", halign: "right", textColor: BRAND_RGB },
      },
      {
        content: "Subtotal Etapa:",
        styles: { fillColor: STAGE_BG, fontStyle: "bold", halign: "right", textColor: BRAND_RGB },
      },
      {
        content: formatBRL(st.totalCurrent),
        styles: { fillColor: STAGE_BG, fontStyle: "bold", halign: "right", textColor: ACCENT_RGB },
      },
    ]);

    for (const r of st.rows) {
      const descWithNote = r.itemNote
        ? `${r.computed.item.description}\nObs.: ${r.itemNote}`
        : r.computed.item.description;
      tableBody.push([
        r.computed.item.code,
        descWithNote,
        r.computed.item.unit,
        formatNumber(r.contractedQty, 2),
        formatNumber(r.previousQty, 2),
        formatNumber(r.currentQty, 2),
        formatNumber(r.accumulatedQty, 2),
        formatNumber(r.balanceQty, 2),
        `${formatNumber(r.executedPercent, 1)}%`,
        formatBRL(r.unitPriceWithBdi),
        formatBRL(r.currentValue),
      ]);
    }
  }

  // Grand total row
  tableBody.push([
    {
      content: "TOTAL GERAL DA MEDIÇÃO (COM BDI)",
      colSpan: 8,
      styles: { fillColor: BRAND_RGB, textColor: 255, fontStyle: "bold" },
    },
    {
      content: `${formatNumber(summary.executedPercent, 2)}%`,
      styles: { fillColor: BRAND_RGB, textColor: 255, fontStyle: "bold", halign: "right" },
    },
    {
      content: formatBRL(summary.totalAccumulated),
      styles: { fillColor: BRAND_RGB, textColor: 255, fontStyle: "bold", halign: "right" },
    },
    {
      content: formatBRL(summary.totalCurrent),
      styles: { fillColor: BRAND_RGB, textColor: 255, fontStyle: "bold", halign: "right" },
    },
  ]);

  autoTable(doc, {
    startY: y,
    margin: { left: margin, right: margin, top: 30, bottom: 16 },
    rowPageBreak: "avoid",
    styles: { fontSize: 6.9, cellPadding: 1.5, overflow: "linebreak" },
    headStyles: { fillColor: BRAND_RGB, textColor: 255, fontStyle: "bold", fontSize: 6.8 },
    tableWidth: pageW - margin * 2,
    columnStyles: {
      0: { cellWidth: 16 },
      1: { cellWidth: "auto" },
      2: { cellWidth: 9, halign: "center" },
      3: { cellWidth: 16, halign: "right" },
      4: { cellWidth: 16, halign: "right" },
      5: { cellWidth: 16, halign: "right", fontStyle: "bold" },
      6: { cellWidth: 16, halign: "right" },
      7: { cellWidth: 16, halign: "right" },
      8: { cellWidth: 13, halign: "right" },
      9: { cellWidth: 21, halign: "right" },
      10: { cellWidth: 23, halign: "right", fontStyle: "bold" },
    },
    head: [
      [
        "Código",
        "Descrição do Serviço",
        "Und",
        "Qtd Contr.",
        "Acum. Ant.",
        "Med. Período",
        "Acum. Atual",
        "Saldo Qtd",
        "% Exec.",
        "P. Unit c/ BDI",
        "Valor Período",
      ],
    ],
    body: tableBody,
    didDrawPage: (data) => {
      if (data.pageNumber > 1) {
        drawBulletinHeader(doc, budget, company, summary);
      }
    },
  });

  // Observations & Signature block
  let finalY =
    (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? 140;

  if (summary.bulletin.notes && summary.bulletin.notes.trim()) {
    if (finalY + 18 > pageH - 28) {
      doc.addPage();
      finalY = drawBulletinHeader(doc, budget, company, summary);
    } else {
      finalY += 5;
    }
    doc.setFont("helvetica", "bold");
    doc.setFontSize(7.8);
    doc.setTextColor(...BRAND_RGB);
    doc.text("Observações da Medição:", margin, finalY);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(71, 85, 105);
    const wrapped = doc.splitTextToSize(summary.bulletin.notes.trim(), pageW - margin * 2);
    doc.text(wrapped, margin, finalY + 4);
    finalY += 4 + wrapped.length * 3.6;
  }

  let sigY = finalY + 20;
  if (sigY > pageH - 22) {
    doc.addPage();
    drawBulletinHeader(doc, budget, company, summary);
    sigY = 58;
  }

  doc.setDrawColor(71, 85, 105);
  doc.setLineWidth(0.3);
  const leftX1 = 30;
  const leftX2 = pageW / 2 - 16;
  const rightX1 = pageW / 2 + 16;
  const rightX2 = pageW - 30;

  doc.line(leftX1, sigY, leftX2, sigY);
  doc.line(rightX1, sigY, rightX2, sigY);

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.4);
  doc.setTextColor(...BRAND_RGB);
  doc.text(meta.responsavelNome, (leftX1 + leftX2) / 2, sigY + 4.5, { align: "center" });
  doc.text(
    meta.contratante !== "—" ? meta.contratante : "Fiscalização / Contratante",
    (rightX1 + rightX2) / 2,
    sigY + 4.5,
    { align: "center" }
  );

  doc.setFont("helvetica", "normal");
  doc.setFontSize(7.3);
  doc.setTextColor(100, 116, 139);
  const rtLine = [
    meta.responsavelTitulo || "Responsável Técnico",
    meta.creaCau || "CREA/CAU",
    meta.artRrt ? `ART/RRT: ${meta.artRrt}` : "",
  ]
    .filter(Boolean)
    .join("  •  ");
  doc.text(rtLine, (leftX1 + leftX2) / 2, sigY + 8.5, { align: "center" });
  doc.text(
    meta.contratanteDoc
      ? `Fiscal / Contratante  •  ${meta.contratanteDoc}`
      : "Fiscal / Aprovação da Contratante",
    (rightX1 + rightX2) / 2,
    sigY + 8.5,
    { align: "center" }
  );

  if (statusMeta.watermark) {
    drawWatermarkOnAllPages(doc, statusMeta.watermark);
  }
  addBulletinFooters(doc, budget, summary);

  return doc;
}

export function exportMeasurementBulletinPdf(
  budget: Budget,
  bulletinId: string,
  company: CompanySettings,
  bases: PriceBaseDataset[] = []
): void {
  const summary = calculateBulletin(budget, bulletinId, bases);
  if (!summary) return;
  const doc = buildMeasurementBulletinPdf(budget, bulletinId, company, bases);
  const safeName = budget.name.replace(/m²/gi, "m2").replace(/m³/gi, "m3").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "Orcamento";
  doc.save(
    `Boletim_Medicao_${String(summary.bulletin.number).padStart(2, "0")}_${safeName}.pdf`
  );
}

/**
 * Gera o Workbook Excel (.xlsx) do Boletim de Medição com fórmulas nativas (Seção 5.5).
 */
export async function buildMeasurementBulletinExcelWorkbook(
  budget: Budget,
  bulletinId: string,
  company: CompanySettings,
  bases: PriceBaseDataset[] = []
): Promise<ExcelJS.Workbook> {
  const summary = calculateBulletin(budget, bulletinId, bases);
  if (!summary) {
    throw new Error(`Boletim de medição não encontrado: ${bulletinId}`);
  }

  const meta = resolveExportHeaderMeta(budget, company);
  const mRounding = getBudgetRounding(budget);
  const mRoundFn = mRounding.mode === "DOWN" ? "ROUNDDOWN" : mRounding.mode === "UP" ? "ROUNDUP" : "ROUND";
  const mTotDec = mRounding.totalDecimals;
  const unlockedCells: string[] = [];
  const allowEditMeasured = summary.status !== "APPROVED";
  const statusMeta = MEASUREMENT_STATUS_META[summary.status];
  const wb = new ExcelJS.Workbook();
  wb.creator = "OrçaObras Pro";
  wb.created = new Date();

  const sheetName = `Boletim_Medicao_${summary.bulletin.number}`.slice(0, 31);
  const ws = wb.addWorksheet(sheetName, {
    views: [{ state: "frozen", ySplit: 9 }],
    pageSetup: { orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
  });

  ws.columns = [
    { width: 14 }, // A Código
    { width: 42 }, // B Descrição
    { width: 8 },  // C Und
    { width: 14 }, // D Qtd Contratada
    { width: 14 }, // E Acum. Anterior
    { width: 15 }, // F Medido Período
    { width: 14 }, // G Acum. Atual
    { width: 14 }, // H Saldo Qtd
    { width: 12 }, // I % Exec.
    { width: 16 }, // J P. Unit c/ BDI
    { width: 17 }, // K Valor Período
    { width: 17 }, // L Valor Acumulado
  ];

  // Optional logo
  const parsedLogo = validateLogoDataUrl(company.logoDataUrl);
  if (parsedLogo.valid && parsedLogo.base64 && parsedLogo.extension) {
    try {
      const imgId = wb.addImage({
        base64: parsedLogo.base64,
        extension: parsedLogo.extension,
      });
      ws.addImage(imgId, {
        tl: { col: 0, row: 0 },
        ext: { width: 96, height: 52 },
      });
    } catch {
      // Ignore logo errors safely
    }
  }

  const FMT_BRL = 'R$ #,##0.00;-"R$ "#,##0.00;"R$ "0.00';
  const FMT_NUM = "#,##0.00";
  const FMT_PCT = "0.00%";

  ws.mergeCells("B1:L1");
  ws.getCell("B1").value = `BOLETIM DE MEDIÇÃO Nº ${String(summary.bulletin.number).padStart(2, "0")} — ${summary.bulletin.title}`;
  ws.getCell("B1").font = { name: "Calibri", size: 14, bold: true, color: { argb: "FF0F172A" } };

  ws.mergeCells("B2:L2");
  ws.getCell("B2").value = `Obra: ${meta.obraNome}  |  Local: ${meta.obraLocal}  |  Status: ${statusMeta.label.toUpperCase()}`;
  ws.getCell("B2").font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF1D4ED8" } };

  ws.mergeCells("B3:L3");
  ws.getCell("B3").value = [
    `Contratante: ${meta.contratante}`,
    meta.contratanteDoc ? `CNPJ/CPF: ${meta.contratanteDoc}` : "",
    meta.processoLicitacao ? `Processo/Edital: ${meta.processoLicitacao}` : "",
  ]
    .filter(Boolean)
    .join("  |  ");
  ws.getCell("B3").font = { name: "Calibri", size: 9.5, color: { argb: "FF334155" } };

  ws.mergeCells("B4:L4");
  ws.getCell("B4").value = [
    `RT: ${meta.responsavelNome}`,
    meta.creaCau ? `CREA/CAU: ${meta.creaCau}` : "",
    meta.artRrt ? `ART/RRT: ${meta.artRrt}` : "",
    `Período: ${summary.bulletin.periodStart} a ${summary.bulletin.periodEnd}`,
    `Emissão: ${summary.bulletin.date}`,
  ]
    .filter(Boolean)
    .join("  |  ");
  ws.getCell("B4").font = { name: "Calibri", size: 9.5, color: { argb: "FF334155" } };

  if (summary.status === "REJECTED" && summary.bulletin.rejectionReason) {
    ws.mergeCells("A6:L6");
    ws.getCell("A6").value = `MOTIVO DA REJEIÇÃO: ${summary.bulletin.rejectionReason}`;
    ws.getCell("A6").font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFBE123C" } };
    ws.getCell("A6").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFFF1F2" } };
  }

  // Table header row 9
  const headerRow = ws.getRow(9);
  headerRow.values = [
    "Código",
    "Descrição do Serviço",
    "Und",
    "Qtd Contratada",
    "Acum. Anterior",
    "Medido Período",
    "Acum. Atual",
    "Saldo Qtd",
    "% Exec.",
    "P. Unit c/ BDI",
    "Valor Período",
    "Valor Acumulado",
  ];
  headerRow.height = 24;
  for (let c = 1; c <= 12; c++) {
    const cell = headerRow.getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
    cell.alignment = { vertical: "middle", horizontal: c >= 4 ? "right" : "left", wrapText: true };
  }

  let curRow = 10;
  const stageSubtotalRows: number[] = [];

  for (const st of summary.stageSummaries) {
    const stageHeaderRow = curRow++;
    ws.mergeCells(`A${stageHeaderRow}:L${stageHeaderRow}`);
    ws.getCell(`A${stageHeaderRow}`).value = `${st.stageCode} — ${st.stageName}`;
    ws.getCell(`A${stageHeaderRow}`).font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF1E3A8A" } };
    ws.getCell(`A${stageHeaderRow}`).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEAFE" } };

    const firstItemRow = curRow;
    for (const r of st.rows) {
      const rowIdx = curRow++;
      const row = ws.getRow(rowIdx);
      row.values = [
        r.computed.item.code,
        r.itemNote ? `${r.computed.item.description} [Obs.: ${r.itemNote}]` : r.computed.item.description,
        r.computed.item.unit,
        r.contractedQty.toNumber(),
        r.previousQty.toNumber(),
        r.currentQty.toNumber(),
        { formula: `E${rowIdx}+F${rowIdx}`, result: r.accumulatedQty.toNumber() },
        { formula: `D${rowIdx}-G${rowIdx}`, result: r.balanceQty.toNumber() },
        {
          formula: `IF(D${rowIdx}>0,G${rowIdx}/D${rowIdx},0)`,
          result: r.executedPercent.div(100).toNumber(),
        },
        r.unitPriceWithBdi.toNumber(),
        { formula: `${mRoundFn}(F${rowIdx}*J${rowIdx},${mTotDec})`, result: r.currentValue.toNumber() },
        { formula: `${mRoundFn}(G${rowIdx}*J${rowIdx},${mTotDec})`, result: r.accumulatedValue.toNumber() },
      ];
      ws.getCell(`D${rowIdx}`).numFmt = FMT_NUM;
      ws.getCell(`E${rowIdx}`).numFmt = FMT_NUM;
      ws.getCell(`F${rowIdx}`).numFmt = FMT_NUM;
      ws.getCell(`G${rowIdx}`).numFmt = FMT_NUM;
      ws.getCell(`H${rowIdx}`).numFmt = FMT_NUM;
      ws.getCell(`I${rowIdx}`).numFmt = FMT_PCT;
      ws.getCell(`J${rowIdx}`).numFmt = FMT_BRL;
      ws.getCell(`K${rowIdx}`).numFmt = FMT_BRL;
      ws.getCell(`L${rowIdx}`).numFmt = FMT_BRL;
    }
    const lastItemRow = curRow - 1;

    const subRow = curRow++;
    stageSubtotalRows.push(subRow);
    ws.mergeCells(`A${subRow}:J${subRow}`);
    ws.getCell(`A${subRow}`).value = `Subtotal ${st.stageCode} — ${st.stageName}`;
    ws.getCell(`A${subRow}`).font = { name: "Calibri", size: 9.5, bold: true };
    ws.getCell(`A${subRow}`).alignment = { horizontal: "right" };
    ws.getCell(`K${subRow}`).value = {
      formula: `SUM(K${firstItemRow}:K${lastItemRow})`,
      result: st.totalCurrent.toNumber(),
    };
    ws.getCell(`L${subRow}`).value = {
      formula: `SUM(L${firstItemRow}:L${lastItemRow})`,
      result: st.totalAccumulated.toNumber(),
    };
    ws.getCell(`K${subRow}`).numFmt = FMT_BRL;
    ws.getCell(`L${subRow}`).numFmt = FMT_BRL;
    ws.getCell(`K${subRow}`).font = { name: "Calibri", size: 9.5, bold: true };
    ws.getCell(`L${subRow}`).font = { name: "Calibri", size: 9.5, bold: true };
    for (let c = 1; c <= 12; c++) {
      ws.getRow(subRow).getCell(c).fill = {
        type: "pattern",
        pattern: "solid",
        fgColor: { argb: "FFF1F5F9" },
      };
    }
  }

  // Grand total row
  const totalRow = curRow++;
  ws.mergeCells(`A${totalRow}:J${totalRow}`);
  ws.getCell(`A${totalRow}`).value = "TOTAL GERAL DA MEDIÇÃO (COM BDI)";
  const kSumFormula =
    stageSubtotalRows.length > 0
      ? stageSubtotalRows.map((r) => `K${r}`).join("+")
      : "0";
  const lSumFormula =
    stageSubtotalRows.length > 0
      ? stageSubtotalRows.map((r) => `L${r}`).join("+")
      : "0";
  ws.getCell(`K${totalRow}`).value = {
    formula: kSumFormula,
    result: summary.totalCurrent.toNumber(),
  };
  ws.getCell(`L${totalRow}`).value = {
    formula: lSumFormula,
    result: summary.totalAccumulated.toNumber(),
  };
  ws.getCell(`K${totalRow}`).numFmt = FMT_BRL;
  ws.getCell(`L${totalRow}`).numFmt = FMT_BRL;
  for (let c = 1; c <= 12; c++) {
    const cell = ws.getRow(totalRow).getCell(c);
    cell.font = { name: "Calibri", size: 10.5, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  }

  // Financial Summary Block
  const sumStart = totalRow + 2;
  ws.getCell(`A${sumStart}`).value = "RESUMO FINANCEIRO DO CONTRATO";
  ws.getCell(`A${sumStart}`).font = { name: "Calibri", size: 10.5, bold: true, color: { argb: "FF0F172A" } };

  const contractRow = sumStart + 1;
  const periodRow = sumStart + 2;
  const accumRow = sumStart + 3;
  const balanceRow = sumStart + 4;
  const pctRow = sumStart + 5;

  ws.getCell(`A${contractRow}`).value = "Valor do Contrato (c/ BDI)";
  ws.getCell(`C${contractRow}`).value = summary.totalContracted.toNumber();
  ws.getCell(`C${contractRow}`).numFmt = FMT_BRL;

  ws.getCell(`A${periodRow}`).value = "Valor Medido no Período (c/ BDI)";
  ws.getCell(`C${periodRow}`).value = { formula: `K${totalRow}`, result: summary.totalCurrent.toNumber() };
  ws.getCell(`C${periodRow}`).numFmt = FMT_BRL;

  ws.getCell(`A${accumRow}`).value = "Valor Acumulado Atual (c/ BDI)";
  ws.getCell(`C${accumRow}`).value = { formula: `L${totalRow}`, result: summary.totalAccumulated.toNumber() };
  ws.getCell(`C${accumRow}`).numFmt = FMT_BRL;

  ws.getCell(`A${balanceRow}`).value = "Saldo Contratual";
  ws.getCell(`C${balanceRow}`).value = {
    formula: `C${contractRow}-C${accumRow}`,
    result: summary.totalBalance.toNumber(),
  };
  ws.getCell(`C${balanceRow}`).numFmt = FMT_BRL;

  ws.getCell(`A${pctRow}`).value = "% Global Executado";
  ws.getCell(`C${pctRow}`).value = {
    formula: `IF(C${contractRow}>0,C${accumRow}/C${contractRow},0)`,
    result: summary.executedPercent.div(100).toNumber(),
  };
  ws.getCell(`C${pctRow}`).numFmt = FMT_PCT;

  // Second sheet: Trilha de Auditoria
  const wsHist = wb.addWorksheet("Historico_Trilha");
  wsHist.columns = [
    { width: 24 },
    { width: 26 },
    { width: 26 },
    { width: 52 },
  ];
  wsHist.getRow(1).values = ["Data/Hora", "Evento", "Usuário", "Observação / Motivo"];
  for (let c = 1; c <= 4; c++) {
    const cell = wsHist.getRow(1).getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  }
  const hist = summary.bulletin.history ?? [];
  hist.forEach((ev, idx) => {
    wsHist.getRow(idx + 2).values = [
      ev.timestamp,
      MEASUREMENT_ACTION_LABELS[ev.action] ?? ev.action,
      ev.actor,
      ev.note ?? "",
    ];
  });

  // Proteção de fórmulas (A-CALC-006): bloqueia fórmulas/totais e libera apenas coluna F (Medido Período) se não aprovada
  const unlockedSet = new Set(unlockedCells);
  ws.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (cell) => {
      cell.protection = { locked: !unlockedSet.has(cell.address) };
    });
  });
  for (const addr of unlockedSet) {
    ws.getCell(addr).protection = { locked: false };
  }
  await ws.protect("", {
    selectLockedCells: true,
    selectUnlockedCells: true,
    formatColumns: true,
    formatRows: true,
  });
  wsHist.eachRow({ includeEmpty: false }, (row) => {
    row.eachCell({ includeEmpty: false }, (cell) => {
      cell.protection = { locked: true };
    });
  });
  await wsHist.protect("", {
    selectLockedCells: true,
    selectUnlockedCells: true,
  });

  return wb;
}

export async function exportMeasurementBulletinExcel(
  budget: Budget,
  bulletinId: string,
  company: CompanySettings,
  bases: PriceBaseDataset[] = []
): Promise<void> {
  const summary = calculateBulletin(budget, bulletinId, bases);
  if (!summary) return;
  const wb = await buildMeasurementBulletinExcelWorkbook(budget, bulletinId, company, bases);
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const safeName = budget.name.replace(/m²/gi, "m2").replace(/m³/gi, "m3").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 40) || "Orcamento";
  a.href = url;
  a.download = `Boletim_Medicao_${String(summary.bulletin.number).padStart(2, "0")}_${safeName}.xlsx`;
  a.click();
  URL.revokeObjectURL(url);
}
