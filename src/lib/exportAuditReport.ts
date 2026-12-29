import ExcelJS from "exceljs";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import type { AutoAuditReport, ProposalComparisonReport } from "./autoAudit";

export async function buildAutoAuditWorkbook(
  report: AutoAuditReport,
  comparison?: ProposalComparisonReport | null
): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "OrçaObras Pro";
  wb.created = new Date();

  const ws = wb.addWorksheet("Divergencias_Auditoria");
  ws.columns = [
    { header: "Severidade", key: "severity", width: 12 },
    { header: "Categoria", key: "category", width: 22 },
    { header: "Etapa", key: "stageName", width: 24 },
    { header: "Código", key: "code", width: 14 },
    { header: "Descrição", key: "description", width: 34 },
    { header: "Orçamento", key: "budgetValue", width: 14 },
    { header: "Referência", key: "referenceValue", width: 14 },
    { header: "Desvio (%)", key: "diffPercent", width: 12 },
    { header: "Impacto (R$)", key: "impactBrl", width: 14 },
    { header: "Detalhe", key: "message", width: 46 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const f of report.findings) {
    ws.addRow({
      severity: f.severity,
      category: f.category,
      stageName: f.stageName,
      code: f.code,
      description: f.description,
      budgetValue: f.budgetValue ?? "-",
      referenceValue: f.referenceValue ?? "-",
      diffPercent: f.diffPercent ?? "",
      impactBrl: f.impactBrl ? Number(f.impactBrl) : "",
      message: f.message,
    });
  }

  if (comparison) {
    const wsComp = wb.addWorksheet("Estimado_vs_Proposto");
    wsComp.columns = [
      { header: "Status", key: "status", width: 14 },
      { header: "Etapa", key: "stageName", width: 22 },
      { header: "Código", key: "code", width: 14 },
      { header: "Descrição", key: "description", width: 32 },
      { header: "Un", key: "unit", width: 8 },
      { header: "Qtd Est.", key: "estimatedQty", width: 12 },
      { header: "Qtd Prop.", key: "proposedQty", width: 12 },
      { header: "Total Est. (R$)", key: "estimatedTotal", width: 16 },
      { header: "Total Prop. (R$)", key: "proposedTotal", width: 16 },
      { header: "Desvio (R$)", key: "diffBrl", width: 14 },
      { header: "Desvio (%)", key: "diffPercent", width: 12 },
    ];
    wsComp.getRow(1).font = { bold: true };
    for (const r of comparison.rows) {
      wsComp.addRow({
        ...r,
        estimatedQty: Number(r.estimatedQty),
        proposedQty: Number(r.proposedQty),
        estimatedTotal: Number(r.estimatedTotal),
        proposedTotal: Number(r.proposedTotal),
        diffBrl: Number(r.diffBrl),
        diffPercent: r.diffPercent ?? "",
      });
    }
  }
  return wb;
}

export async function exportAutoAuditToExcel(
  report: AutoAuditReport,
  comparison?: ProposalComparisonReport | null
): Promise<void> {
  const wb = await buildAutoAuditWorkbook(report, comparison);
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "Auditoria_" + report.budgetName.replace(/[^a-zA-Z0-9_-]+/g, "_") + ".xlsx";
  a.click();
  URL.revokeObjectURL(url);
}

export function buildAutoAuditPdf(
  report: AutoAuditReport,
  comparison?: ProposalComparisonReport | null
): jsPDF {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  doc.setFontSize(14);
  doc.text("Relatório de Auditoria Automática — " + report.budgetName, 14, 15);
  doc.setFontSize(9);
  doc.text(
    "Itens verificados: " + report.totalItemsChecked +
      " | Críticos: " + report.criticalCount +
      " | Alertas: " + report.alertCount +
      " | Info: " + report.infoCount +
      " | Tolerância: ±" + report.thresholdPercent + "%",
    14, 21
  );

  autoTable(doc, {
    startY: 26,
    head: [["Sev.", "Categoria", "Código", "Descrição", "Orç.", "Ref.", "Desvio %", "Detalhe"]],
    body: report.findings.map((f) => [
      f.severity,
      f.category,
      f.code,
      f.description.slice(0, 38),
      f.budgetValue ?? "-",
      f.referenceValue ?? "-",
      f.diffPercent !== undefined ? f.diffPercent.toFixed(1) + "%" : "-",
      f.message.slice(0, 68),
    ]),
    styles: { fontSize: 7.5 },
    headStyles: { fillColor: [29, 78, 216] },
  });

  if (comparison) {
    doc.addPage();
    doc.setFontSize(13);
    doc.text("Comparativo Estimado × Proposto (" + comparison.sourceName + ")", 14, 15);
    doc.setFontSize(9);
    doc.text(
      "Estimado: R$ " + comparison.estimatedTotal +
        " | Proposto: R$ " + comparison.proposedTotal +
        " | Desvio: R$ " + comparison.diffBrl +
        (comparison.diffPercent !== null ? " (" + comparison.diffPercent + "%)" : "") +
        " | Faltantes: " + comparison.missingCount + " | Excedentes: " + comparison.extraCount,
      14, 21
    );
    autoTable(doc, {
      startY: 26,
      head: [["Status", "Código", "Descrição", "Qtd Est.", "Qtd Prop.", "Est. (R$)", "Prop. (R$)", "Desvio (R$)"]],
      body: comparison.rows.map((r) => [
        r.status, r.code, r.description.slice(0, 40), r.estimatedQty, r.proposedQty, r.estimatedTotal, r.proposedTotal, r.diffBrl,
      ]),
      styles: { fontSize: 7.5 },
      headStyles: { fillColor: [15, 118, 110] },
    });
  }
  return doc;
}

export function exportAutoAuditToPdf(
  report: AutoAuditReport,
  comparison?: ProposalComparisonReport | null
): void {
  const doc = buildAutoAuditPdf(report, comparison);
  doc.save("Auditoria_" + report.budgetName.replace(/[^a-zA-Z0-9_-]+/g, "_") + ".pdf");
}