import type { Budget, CompanySettings } from "../types";
import { calculateFinancialControl } from "./financialControl";
import { d, formatBRL, formatNumber } from "./decimal";

const FMT_BRL = '"R$" #,##0.00';
const FMT_PCT = "0.00%";

export async function exportFinancialToExcel(budget: Budget): Promise<void> {
  const mod = await import("exceljs");
  const ExcelJSMod = ((mod as unknown as { default?: typeof import("exceljs") }).default ?? mod) as typeof import("exceljs");
  const fin = calculateFinancialControl(budget);
  const wb = new ExcelJSMod.Workbook();
  wb.creator = "OrçaObras Pro";
  wb.created = new Date();

  const thinBorder = {
    top: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    left: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    bottom: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    right: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
  };

  // Sheet 1: Orçado x Realizado por Etapa
  const ws1 = wb.addWorksheet("Orcado_x_Realizado");
  ws1.mergeCells("A1:I1");
  ws1.getCell("A1").value = `CONTROLE FINANCEIRO DA OBRA — ${budget.name}`;
  ws1.getCell("A1").font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  ws1.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  ws1.getRow(1).height = 26;

  ws1.mergeCells("A2:I2");
  ws1.getCell("A2").value = `Cliente: ${budget.client || "—"}  |  Emissão: ${new Date().toLocaleDateString("pt-BR")}`;
  ws1.getCell("A2").font = { name: "Calibri", size: 9.5, italic: true, color: { argb: "FFE2E8F0" } };
  ws1.getCell("A2").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
  ws1.getRow(2).height = 19;

  ws1.getRow(4).values = [
    "Item",
    "Etapa EAP",
    "Orçado (R$)",
    "Medido (R$)",
    "Comprometido OCs (R$)",
    "Pago (R$)",
    "Previsto (R$)",
    "Saldo (Orç - Pago) (R$)",
    "Saldo (%)",
  ];
  ws1.getRow(4).height = 24;
  for (let c = 1; c <= 9; c++) {
    const cell = ws1.getRow(4).getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = thinBorder;
  }

  const startRow = 5;
  fin.stageRows.forEach((r, idx) => {
    const rowIdx = startRow + idx;
    ws1.getRow(rowIdx).values = [
      r.stageCode,
      r.stageName,
      r.budgeted.toNumber(),
      r.measured.toNumber(),
      r.committed.toNumber(),
      r.paid.toNumber(),
      r.plannedExpense.toNumber(),
      r.varianceValue.toNumber(),
      r.variancePercent.div(100).toNumber(),
    ];
    for (let c = 1; c <= 9; c++) {
      const cell = ws1.getRow(rowIdx).getCell(c);
      cell.border = thinBorder;
      cell.font = { name: "Calibri", size: 9.5, color: { argb: "FF0F172A" } };
      if (idx % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
      if (c >= 3 && c <= 8) cell.numFmt = FMT_BRL;
      if (c === 9) cell.numFmt = FMT_PCT;
    }
    ws1.getCell(`H${rowIdx}`).value = { formula: `C${rowIdx}-F${rowIdx}`, result: r.varianceValue.toNumber() };
    ws1.getCell(`I${rowIdx}`).value = { formula: `IF(C${rowIdx}=0,0,H${rowIdx}/C${rowIdx})`, result: r.variancePercent.div(100).toNumber() };
  });

  const endRow = startRow + fin.stageRows.length - 1;
  const totRow = endRow + 1;
  ws1.getRow(totRow).values = [
    "",
    "TOTAL GERAL",
    fin.totalBudgeted.toNumber(),
    fin.totalMeasured.toNumber(),
    fin.totalCommitted.toNumber(),
    fin.totalPaid.toNumber(),
    fin.totalPlannedExpense.toNumber(),
    fin.totalVarianceValue.toNumber(),
    fin.totalVariancePercent.div(100).toNumber(),
  ];
  for (let c = 1; c <= 9; c++) {
    const cell = ws1.getRow(totRow).getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF0F172A" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFDBEAFE" } };
    cell.border = thinBorder;
    if (c >= 3 && c <= 8) cell.numFmt = FMT_BRL;
    if (c === 9) cell.numFmt = FMT_PCT;
  }
  if (endRow >= startRow) {
    ["C", "D", "E", "F", "G", "H"].forEach((col, i) => {
      const vals = [
        fin.totalBudgeted.toNumber(),
        fin.totalMeasured.toNumber(),
        fin.totalCommitted.toNumber(),
        fin.totalPaid.toNumber(),
        fin.totalPlannedExpense.toNumber(),
        fin.totalVarianceValue.toNumber(),
      ];
      ws1.getCell(`${col}${totRow}`).value = { formula: `SUM(${col}${startRow}:${col}${endRow})`, result: vals[i] };
    });
    ws1.getCell(`I${totRow}`).value = {
      formula: `IF(C${totRow}=0,0,H${totRow}/C${totRow})`,
      result: fin.totalVariancePercent.div(100).toNumber(),
    };
  }
  ws1.columns = [{ width: 8 }, { width: 36 }, { width: 16 }, { width: 16 }, { width: 20 }, { width: 16 }, { width: 16 }, { width: 22 }, { width: 12 }];
  ws1.views = [{ state: "frozen", ySplit: 4 }];
  ws1.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  // Sheet 2: Fluxo de Caixa Mensal
  const ws2 = wb.addWorksheet("Fluxo_de_Caixa");
  ws2.mergeCells("A1:G1");
  ws2.getCell("A1").value = "FLUXO DE CAIXA MENSAL DA OBRA";
  ws2.getCell("A1").font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  ws2.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  ws2.getRow(1).height = 26;

  ws2.getRow(3).values = [
    "Mês",
    "Desembolso Previsto (Cronograma)",
    "Receita Medida (R$)",
    "Comprometido / A Pagar (R$)",
    "Pago (R$)",
    "Saldo do Mês (R$)",
    "Saldo Acumulado (R$)",
  ];
  ws2.getRow(3).height = 24;
  for (let c = 1; c <= 7; c++) {
    const cell = ws2.getRow(3).getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = thinBorder;
  }
  fin.monthlyCashflow.forEach((m, idx) => {
    const r = 4 + idx;
    ws2.getRow(r).values = [
      m.label,
      m.plannedBudget.toNumber(),
      m.measuredInflow.toNumber(),
      m.committedOutflow.toNumber(),
      m.paidOutflow.toNumber(),
      m.netMonthly.toNumber(),
      m.cumulativeBalance.toNumber(),
    ];
    for (let c = 1; c <= 7; c++) {
      const cell = ws2.getRow(r).getCell(c);
      cell.border = thinBorder;
      if (idx % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
      if (c >= 2) cell.numFmt = FMT_BRL;
    }
  });
  ws2.columns = [{ width: 12 }, { width: 24 }, { width: 18 }, { width: 22 }, { width: 16 }, { width: 18 }, { width: 20 }];
  ws2.views = [{ state: "frozen", ySplit: 3 }];
  ws2.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  // Sheet 3: Despesas / NFs
  const stageMap = new Map(budget.stages.map((s) => [s.id, s.name]));
  const ws3 = wb.addWorksheet("Despesas_NFs");
  ws3.mergeCells("A1:I1");
  ws3.getCell("A1").value = "LANÇAMENTOS DE DESPESAS E NOTAS FISCAIS";
  ws3.getCell("A1").font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  ws3.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  ws3.getRow(1).height = 26;

  ws3.getRow(3).values = ["NF / Doc", "Descrição", "Etapa EAP", "Fornecedor", "Centro de Custo", "Vencimento", "Data Pgto", "Status", "Valor (R$)"];
  ws3.getRow(3).height = 24;
  for (let c = 1; c <= 9; c++) {
    const cell = ws3.getRow(3).getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = thinBorder;
  }
  (budget.expenses ?? []).forEach((e, idx) => {
    const r = 4 + idx;
    ws3.getRow(r).values = [
      e.invoiceNumber,
      e.description,
      stageMap.get(e.stageId) ?? e.stageId,
      e.supplierName,
      e.costCenter,
      e.dueDate,
      e.paidDate || "—",
      e.status,
      d(e.amount).toNumber(),
    ];
    for (let c = 1; c <= 9; c++) {
      const cell = ws3.getRow(r).getCell(c);
      cell.border = thinBorder;
      if (idx % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
      if (c === 9) cell.numFmt = FMT_BRL;
    }
  });
  ws3.columns = [{ width: 14 }, { width: 34 }, { width: 26 }, { width: 24 }, { width: 18 }, { width: 12 }, { width: 12 }, { width: 12 }, { width: 16 }];
  ws3.views = [{ state: "frozen", ySplit: 3 }];
  ws3.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const slug = (budget.name || "financeiro").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  a.href = url;
  a.download = `financeiro-${slug}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportFinancialToPdf(budget: Budget, company: CompanySettings): Promise<void> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const fin = calculateFinancialControl(budget);
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const margin = 12;
  const pageW = doc.internal.pageSize.getWidth();
  const pageH = doc.internal.pageSize.getHeight();

  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(company.razaoSocial || "OrçaObras Pro Engenharia", margin, 14);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Controle Financeiro da Obra: ${budget.name}  |  Cliente: ${budget.client || "—"}`, margin, 20);
  doc.text(`Emissão: ${new Date().toLocaleDateString("pt-BR")}`, pageW - margin, 14, { align: "right" });

  autoTable(doc, {
    startY: 25,
    margin: { left: margin, right: margin },
    theme: "grid",
    headStyles: { fillColor: [15, 23, 42], fontSize: 8 },
    bodyStyles: { fontSize: 7.8 },
    head: [["Item", "Etapa EAP", "Orçado", "Medido", "Comprometido (OC)", "Pago", "Previsto", "Saldo (Orç-Pago)", "Saldo %"]],
    body: [
      ...fin.stageRows.map((r) => [
        r.stageCode,
        r.stageName,
        formatBRL(r.budgeted),
        formatBRL(r.measured),
        formatBRL(r.committed),
        formatBRL(r.paid),
        formatBRL(r.plannedExpense),
        formatBRL(r.varianceValue),
        `${formatNumber(r.variancePercent)}%`,
      ]),
      [
        "",
        "TOTAL GERAL",
        formatBRL(fin.totalBudgeted),
        formatBRL(fin.totalMeasured),
        formatBRL(fin.totalCommitted),
        formatBRL(fin.totalPaid),
        formatBRL(fin.totalPlannedExpense),
        formatBRL(fin.totalVarianceValue),
        `${formatNumber(fin.totalVariancePercent)}%`,
      ],
    ],
  });

  const y2 = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 8;
  doc.setFont("helvetica", "bold");
  doc.setFontSize(10);
  doc.setTextColor(15, 23, 42);
  doc.text("Fluxo de Caixa Mensal", margin, y2);

  autoTable(doc, {
    startY: y2 + 3,
    margin: { left: margin, right: margin },
    theme: "striped",
    headStyles: { fillColor: [37, 99, 235], fontSize: 8 },
    bodyStyles: { fontSize: 7.8 },
    head: [["Mês", "Previsto (Cronograma)", "Medido (Receita)", "Comprometido/Previsto", "Pago (Saída)", "Saldo Mensal", "Saldo Acumulado"]],
    body: fin.monthlyCashflow.map((m) => [
      m.label,
      formatBRL(m.plannedBudget),
      formatBRL(m.measuredInflow),
      formatBRL(m.committedOutflow),
      formatBRL(m.paidOutflow),
      formatBRL(m.netMonthly),
      formatBRL(m.cumulativeBalance),
    ]),
  });

  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont("helvetica", "normal");
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(`Página ${i} de ${totalPages}`, pageW - margin, pageH - 7, { align: "right" });
    doc.text("OrçaObras Pro — Controle Financeiro", margin, pageH - 7);
  }

  const slug = (budget.name || "financeiro").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  doc.save(`financeiro-${slug}.pdf`);
}
