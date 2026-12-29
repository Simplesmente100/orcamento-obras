import ExcelJS from "exceljs";
import jsPDF from "jspdf";
import autoTable from "jspdf-autotable";
import type { BaseComparisonReport, BaseComparisonRow } from "./baseComparator";

function populateRowSheet(wb: ExcelJS.Workbook, name: string, rows: BaseComparisonRow[], labelA: string, labelB: string): void {
  const ws = wb.addWorksheet(name);
  ws.columns = [
    { header: "Correspondência", key: "matchType", width: 16 },
    { header: "Similaridade", key: "similarity", width: 13 },
    { header: "Código A", key: "codeA", width: 14 },
    { header: "Código B", key: "codeB", width: 14 },
    { header: "Descrição A (" + labelA + ")", key: "descriptionA", width: 34 },
    { header: "Descrição B (" + labelB + ")", key: "descriptionB", width: 34 },
    { header: "Un.", key: "unit", width: 8 },
    { header: "Preço A (R$)", key: "priceA", width: 14 },
    { header: "Preço B (R$)", key: "priceB", width: 14 },
    { header: "Dif. (R$)", key: "diffBrl", width: 14 },
    { header: "Dif. (%)", key: "diffPercent", width: 12 },
  ];
  ws.getRow(1).font = { bold: true };
  for (const r of rows) {
    ws.addRow({
      matchType: r.matchType === "SUGERIDA" ? "Correspondência sugerida" : r.matchType,
      similarity: r.similarityScore > 0 ? Math.round(r.similarityScore * 100) + "%" : "-",
      codeA: r.codeA ?? "-",
      codeB: r.codeB ?? "-",
      descriptionA: r.descriptionA ?? "-",
      descriptionB: r.descriptionB ?? "-",
      unit: r.unitA ?? r.unitB ?? "-",
      priceA: r.priceA ? Number(r.priceA) : "",
      priceB: r.priceB ? Number(r.priceB) : "",
      diffBrl: r.diffBrl ? Number(r.diffBrl) : "",
      diffPercent: r.diffPercent ?? "",
    });
  }
}

export async function buildBaseComparisonWorkbook(report: BaseComparisonReport): Promise<ExcelJS.Workbook> {
  const wb = new ExcelJS.Workbook();
  wb.creator = "OrçaObras Pro";
  wb.created = new Date();

  const wsSum = wb.addWorksheet("Resumo");
  wsSum.addRow(["Comparador de Bases de Custos — OrçaObras Pro"]);
  wsSum.addRow(["Base A", report.baseALabel]);
  wsSum.addRow(["Base B", report.baseBLabel]);
  wsSum.addRow(["Correspondências exatas", report.stats.exactMatches]);
  wsSum.addRow(["Correspondências sugeridas", report.stats.suggestedMatches]);
  wsSum.addRow(["Somente em A", report.stats.onlyACount]);
  wsSum.addRow(["Somente em B", report.stats.onlyBCount]);
  wsSum.addRow(["Variação média (%)", report.stats.meanDiffPercent ?? "-"]);
  wsSum.addRow(["Variação mediana (%)", report.stats.medianDiffPercent ?? "-"]);
  wsSum.addRow(["Composições com dif. de coeficientes", report.stats.compositionsWithCoeffDiffs]);

  populateRowSheet(wb, "Composicoes", report.compositionRows, report.baseALabel, report.baseBLabel);
  populateRowSheet(wb, "Insumos", report.itemRows, report.baseALabel, report.baseBLabel);

  const wsCoef = wb.addWorksheet("Coeficientes_CPU");
  wsCoef.columns = [
    { header: "Status", key: "status", width: 16 },
    { header: "CPU A", key: "compositionCodeA", width: 14 },
    { header: "CPU B", key: "compositionCodeB", width: 14 },
    { header: "Insumo", key: "itemCode", width: 14 },
    { header: "Descrição Insumo", key: "itemDescription", width: 32 },
    { header: "Un.", key: "unit", width: 8 },
    { header: "Coef. A", key: "coeffA", width: 12 },
    { header: "Coef. B", key: "coeffB", width: 12 },
    { header: "Dif. (%)", key: "diffPercent", width: 12 },
  ];
  wsCoef.getRow(1).font = { bold: true };
  for (const c of report.coefficientDiffs) wsCoef.addRow(c);

  return wb;
}

export async function exportBaseComparisonToExcel(report: BaseComparisonReport): Promise<void> {
  const wb = await buildBaseComparisonWorkbook(report);
  const buf = await wb.xlsx.writeBuffer();
  const blob = new Blob([buf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = "Comparador_Bases_" + new Date().toISOString().slice(0, 10) + ".xlsx";
  a.click();
  URL.revokeObjectURL(url);
}

export function buildBaseComparisonPdf(report: BaseComparisonReport): jsPDF {
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  doc.setFontSize(14);
  doc.text("Comparativo de Bases de Custos", 14, 15);
  doc.setFontSize(9);
  doc.text("Base A: " + report.baseALabel + "  ×  Base B: " + report.baseBLabel, 14, 21);
  doc.text(
    "Exatas: " + report.stats.exactMatches +
      " | Sugeridas: " + report.stats.suggestedMatches +
      " | Só A: " + report.stats.onlyACount +
      " | Só B: " + report.stats.onlyBCount +
      " | Média: " + (report.stats.meanDiffPercent ?? "-") + "%" +
      " | Mediana: " + (report.stats.medianDiffPercent ?? "-") + "%",
    14, 26
  );

  const topRows = [...report.compositionRows, ...report.itemRows].slice(0, 200);
  autoTable(doc, {
    startY: 31,
    head: [["Tipo", "Match", "Cód A", "Cód B", "Descrição", "Un", "Preço A", "Preço B", "Dif. %"]],
    body: topRows.map((r) => [
      r.kind,
      r.matchType === "SUGERIDA" ? "Sugerida (" + Math.round(r.similarityScore * 100) + "%)" : r.matchType,
      r.codeA ?? "-",
      r.codeB ?? "-",
      (r.descriptionA || r.descriptionB || "").slice(0, 42),
      r.unitA ?? r.unitB ?? "-",
      r.priceA ?? "-",
      r.priceB ?? "-",
      r.diffPercent !== null ? r.diffPercent.toFixed(1) + "%" : "-",
    ]),
    styles: { fontSize: 7.5 },
    headStyles: { fillColor: [29, 78, 216] },
  });
  return doc;
}

export function exportBaseComparisonToPdf(report: BaseComparisonReport): void {
  const doc = buildBaseComparisonPdf(report);
  doc.save("Comparador_Bases_" + new Date().toISOString().slice(0, 10) + ".pdf");
}