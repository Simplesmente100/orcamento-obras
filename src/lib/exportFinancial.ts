import * as XLSX from "xlsx";
import { jsPDF } from "jspdf";
import autoTable from "jspdf-autotable";
import type { Budget, CompanySettings } from "../types";
import { calculateFinancialControl } from "./financialControl";
import { d, formatBRL, formatNumber } from "./decimal";

export function exportFinancialToExcel(budget: Budget): void {
  const fin = calculateFinancialControl(budget);
  const wb = XLSX.utils.book_new();

  // Sheet 1: Orçado x Medido x Comprometido x Pago
  const stageData = [
    ["CONTROLE FINANCEIRO DA OBRA — ORÇADO × MEDIDO × COMPROMETIDO × PAGO"],
    [`Obra: ${budget.name}`, `Cliente: ${budget.client || "—"}`, `Emissão: ${new Date().toLocaleDateString("pt-BR")}`],
    [],
    ["Item", "Etapa EAP", "Orçado (R$)", "Medido (R$)", "Comprometido OCs (R$)", "Pago (R$)", "Previsto (R$)", "Saldo Orçado - Pago (R$)", "Desvio (%)"],
    ...fin.stageRows.map((r) => [
      r.stageCode,
      r.stageName,
      r.budgeted.toNumber(),
      r.measured.toNumber(),
      r.committed.toNumber(),
      r.paid.toNumber(),
      r.plannedExpense.toNumber(),
      r.varianceValue.toNumber(),
      r.variancePercent.toNumber(),
    ]),
    [
      "",
      "TOTAL GERAL",
      fin.totalBudgeted.toNumber(),
      fin.totalMeasured.toNumber(),
      fin.totalCommitted.toNumber(),
      fin.totalPaid.toNumber(),
      fin.totalPlannedExpense.toNumber(),
      fin.totalVarianceValue.toNumber(),
      fin.totalVariancePercent.toNumber(),
    ],
  ];
  const ws1 = XLSX.utils.aoa_to_sheet(stageData);
  ws1["!cols"] = [
    { wch: 8 },
    { wch: 36 },
    { wch: 16 },
    { wch: 16 },
    { wch: 20 },
    { wch: 16 },
    { wch: 16 },
    { wch: 22 },
    { wch: 12 },
  ];
  XLSX.utils.book_append_sheet(wb, ws1, "Orcado_x_Realizado");

  // Sheet 2: Fluxo de Caixa Mensal
  const cashData = [
    ["FLUXO DE CAIXA MENSAL DA OBRA"],
    [],
    ["Mês", "Desembolso Previsto (Cronograma)", "Receita Medida (R$)", "Comprometido / A Pagar (R$)", "Pago (R$)", "Saldo do Mês (R$)", "Saldo Acumulado (R$)"],
    ...fin.monthlyCashflow.map((m) => [
      m.label,
      m.plannedBudget.toNumber(),
      m.measuredInflow.toNumber(),
      m.committedOutflow.toNumber(),
      m.paidOutflow.toNumber(),
      m.netMonthly.toNumber(),
      m.cumulativeBalance.toNumber(),
    ]),
  ];
  const ws2 = XLSX.utils.aoa_to_sheet(cashData);
  ws2["!cols"] = [{ wch: 12 }, { wch: 24 }, { wch: 18 }, { wch: 22 }, { wch: 16 }, { wch: 18 }, { wch: 20 }];
  XLSX.utils.book_append_sheet(wb, ws2, "Fluxo_de_Caixa");

  // Sheet 3: Lançamentos de Despesas / NFs
  const stageMap = new Map(budget.stages.map((s) => [s.id, s.name]));
  const expData = [
    ["LANÇAMENTOS DE DESPESAS E NOTAS FISCAIS"],
    [],
    ["NF / Doc", "Descrição", "Etapa EAP", "Fornecedor", "Centro de Custo", "Vencimento", "Data Pgto", "Status", "Valor (R$)"],
    ...(budget.expenses ?? []).map((e) => [
      e.invoiceNumber,
      e.description,
      stageMap.get(e.stageId) ?? e.stageId,
      e.supplierName,
      e.costCenter,
      e.dueDate,
      e.paidDate || "—",
      e.status,
      d(e.amount).toNumber(),
    ]),
  ];
  const ws3 = XLSX.utils.aoa_to_sheet(expData);
  ws3["!cols"] = [{ wch: 14 }, { wch: 34 }, { wch: 26 }, { wch: 24 }, { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 12 }, { wch: 16 }];
  XLSX.utils.book_append_sheet(wb, ws3, "Despesas_NFs");

  const slug = (budget.name || "financeiro").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  XLSX.writeFile(wb, `financeiro-${slug}.xlsx`);
}

export function exportFinancialToPdf(budget: Budget, company: CompanySettings): void {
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
