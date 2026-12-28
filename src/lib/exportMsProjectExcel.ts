import type { Budget, MsProjectSchedule } from "../types";
import {
  formatBrDate,
  formatPredecessors,
  type ComputedMsProjectSchedule,
} from "./msproject";

const FMT_BRL = '"R$" #,##0.00';
const FMT_PCT = "0.00%";

function colLetter(colIdx1Based: number): string {
  let n = colIdx1Based;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

export async function buildMsProjectExcelBuffer(
  budget: Budget,
  schedule: MsProjectSchedule,
  computed: ComputedMsProjectSchedule
): Promise<ArrayBuffer> {
  const mod = await import("exceljs");
  const ExcelJS = ((mod as unknown as { default?: typeof import("exceljs") }).default ??
    mod) as typeof import("exceljs");

  const wb = new ExcelJS.Workbook();
  wb.creator = "OrçaObras Pro";
  wb.created = new Date();

  const thinBorder = {
    top: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    left: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    bottom: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    right: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
  };

  // ==========================================================================
  // ABA 1: Cronograma_Gantt
  // ==========================================================================
  const ws1 = wb.addWorksheet("Cronograma_Gantt", {
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    views: [{ state: "frozen", ySplit: 4 }],
  });

  ws1.mergeCells("A1:M1");
  ws1.getCell("A1").value = `CRONOGRAMA DE OBRA (ESTILO MS PROJECT) — ${budget.name}`;
  ws1.getCell("A1").font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  ws1.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  ws1.getCell("A1").alignment = { vertical: "middle", horizontal: "left" };
  ws1.getRow(1).height = 28;

  ws1.mergeCells("A2:M2");
  ws1.getCell("A2").value =
    `Cliente: ${budget.client || "—"}  |  Início: ${formatBrDate(computed.kpis.projectStartDate)}  |  Término: ${formatBrDate(computed.kpis.projectFinishDate)}  |  Prazo: ${computed.kpis.totalWorkingDays} dias úteis  |  Jornada: ${schedule.workweek === "MON_SAT" ? "Seg–Sáb" : "Seg–Sex"}`;
  ws1.getCell("A2").font = { name: "Calibri", size: 10, color: { argb: "FF334155" } };
  ws1.getCell("A2").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
  ws1.getRow(2).height = 20;

  ws1.getRow(3).height = 8;

  const headers1 = [
    "#",
    "EAP",
    "Descrição da Tarefa / Etapa",
    "Tipo",
    "Duração (d)",
    "Início",
    "Término",
    "Predecessoras",
    "Folga Total (d)",
    "Crítico",
    "% Concluído",
    "Responsável",
    "Custo c/ BDI (R$)",
  ];
  const hRow1 = ws1.getRow(4);
  hRow1.values = headers1;
  hRow1.height = 24;
  hRow1.eachCell((cell) => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = thinBorder;
  });

  computed.tasks.forEach((ct) => {
    const indent = "  ".repeat(Math.max(0, ct.outlineLevel - 1));
    const predText = formatPredecessors(ct.task.predecessors, computed.rowIndexById, "pt");
    const tipo = ct.isSummary ? "Etapa" : ct.isMilestone ? "Marco" : "Tarefa";
    const row = ws1.addRow([
      ct.rowIndex,
      ct.wbs,
      `${indent}${ct.task.name}`,
      tipo,
      ct.durationDays,
      formatBrDate(ct.startDate),
      formatBrDate(ct.finishDate),
      predText || "—",
      ct.totalFloat,
      ct.isCritical ? "SIM" : "Não",
      ct.percentComplete / 100,
      ct.task.resource || "",
      ct.cost,
    ]);
    row.height = 20;
    row.eachCell((cell, colNumber) => {
      cell.border = thinBorder;
      cell.font = {
        name: "Calibri",
        size: 10,
        bold: ct.isSummary,
        color: { argb: ct.isCritical && !ct.isSummary ? "FFB91C1C" : "FF0F172A" },
      };
      if (ct.isSummary) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
      } else if (ct.isMilestone) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFFEF3C7" } };
      }
      if (colNumber === 1 || colNumber === 2 || colNumber === 4 || colNumber === 5 || colNumber === 6 || colNumber === 7 || colNumber === 9 || colNumber === 10) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      } else if (colNumber === 11) {
        cell.numFmt = FMT_PCT;
        cell.alignment = { vertical: "middle", horizontal: "right" };
      } else if (colNumber === 13) {
        cell.numFmt = FMT_BRL;
        cell.alignment = { vertical: "middle", horizontal: "right" };
      } else {
        cell.alignment = { vertical: "middle", horizontal: "left" };
      }
    });
  });

  ws1.columns = [
    { width: 6 },
    { width: 10 },
    { width: 42 },
    { width: 10 },
    { width: 12 },
    { width: 13 },
    { width: 13 },
    { width: 16 },
    { width: 14 },
    { width: 10 },
    { width: 13 },
    { width: 18 },
    { width: 18 },
  ];

  // ==========================================================================
  // ABA 2: Fisico_Financeiro (com fórmulas nativas SUM, % e Acumulado)
  // ==========================================================================
  const months = computed.months;
  const totalCols = 4 + months.length; // A=EAP, B=Descrição, C=Valor Total, D=Peso %, E..=Meses
  const lastCol = colLetter(Math.max(5, totalCols));

  const ws2 = wb.addWorksheet("Fisico_Financeiro", {
    pageSetup: { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 },
    views: [{ state: "frozen", xSplit: 4, ySplit: 4 }],
  });

  ws2.mergeCells(`A1:${lastCol}1`);
  ws2.getCell("A1").value = `CRONOGRAMA FÍSICO-FINANCEIRO — ${budget.name}`;
  ws2.getCell("A1").font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  ws2.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  ws2.getRow(1).height = 28;

  ws2.mergeCells(`A2:${lastCol}2`);
  ws2.getCell("A2").value = `Valores com BDI em Reais (R$)  |  Período: ${months.length} meses  |  Total Global: R$ ${computed.kpis.totalCost.toLocaleString("pt-BR", { minimumFractionDigits: 2 })}`;
  ws2.getCell("A2").font = { name: "Calibri", size: 10, color: { argb: "FF334155" } };
  ws2.getCell("A2").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF1F5F9" } };
  ws2.getRow(2).height = 20;

  ws2.getRow(3).height = 8;

  const headers2 = [
    "Item",
    "Etapa / Serviço",
    "Valor Total (R$)",
    "Peso (%)",
    ...months.map((m) => `Mês ${m.monthNumber} (${m.label})`),
  ];
  const hRow2 = ws2.getRow(4);
  hRow2.values = headers2;
  hRow2.height = 26;
  hRow2.eachCell((cell) => {
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E3A8A" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = thinBorder;
  });

  // Track excel row numbers for each task so summary rows and footer use native formulas
  const startDataRow = 5;
  const totalRowNum = startDataRow + computed.tasks.length;
  const taskExcelRow = new Map<string, number>();
  computed.tasks.forEach((ct, idx) => {
    taskExcelRow.set(ct.task.id, startDataRow + idx);
  });

  // Find direct children excel rows for each summary task
  const directChildRows = new Map<string, number[]>();
  computed.tasks.forEach((ct) => {
    const pid = ct.task.parentId;
    if (pid && taskExcelRow.has(pid)) {
      const arr = directChildRows.get(pid) ?? [];
      arr.push(taskExcelRow.get(ct.task.id)!);
      directChildRows.set(pid, arr);
    }
  });

  const topLevelRows: number[] = [];

  computed.tasks.forEach((ct) => {
    const rNum = taskExcelRow.get(ct.task.id)!;
    if (ct.outlineLevel === 1) topLevelRows.push(rNum);
    const indent = "  ".repeat(Math.max(0, ct.outlineLevel - 1));
    const row = ws2.getRow(rNum);
    row.height = 20;

    row.getCell(1).value = ct.wbs;
    row.getCell(2).value = `${indent}${ct.task.name}`;

    const kids = directChildRows.get(ct.task.id);
    if (ct.isSummary && kids && kids.length > 0) {
      const costFormula = kids.map((kr) => `C${kr}`).join("+");
      row.getCell(3).value = { formula: costFormula, result: ct.cost };
    } else {
      row.getCell(3).value = ct.cost;
    }

    row.getCell(4).value = {
      formula: `IF($C$${totalRowNum}=0,0,C${rNum}/$C$${totalRowNum})`,
      result: computed.kpis.totalCost > 0 ? ct.cost / computed.kpis.totalCost : 0,
    };

    months.forEach((m, mIdx) => {
      const cIdx = 5 + mIdx;
      const letter = colLetter(cIdx);
      const val = ct.monthlyCosts[m.monthKey] ?? 0;
      if (ct.isSummary && kids && kids.length > 0) {
        const mFormula = kids.map((kr) => `${letter}${kr}`).join("+");
        row.getCell(cIdx).value = { formula: mFormula, result: val };
      } else {
        row.getCell(cIdx).value = val;
      }
    });

    row.eachCell((cell, colNumber) => {
      cell.border = thinBorder;
      cell.font = { name: "Calibri", size: 10, bold: ct.isSummary, color: { argb: "FF0F172A" } };
      if (ct.isSummary) {
        cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
      }
      if (colNumber === 1) {
        cell.alignment = { vertical: "middle", horizontal: "center" };
      } else if (colNumber === 2) {
        cell.alignment = { vertical: "middle", horizontal: "left" };
      } else if (colNumber === 4) {
        cell.numFmt = FMT_PCT;
        cell.alignment = { vertical: "middle", horizontal: "right" };
      } else {
        cell.numFmt = FMT_BRL;
        cell.alignment = { vertical: "middle", horizontal: "right" };
      }
    });
  });

  // Footer rows: Total Mensal (R$), % Mensal, Acumulado (R$), % Acumulado
  const sumExpr = (letter: string) =>
    topLevelRows.length > 0
      ? `SUM(${topLevelRows.map((r) => `${letter}${r}`).join(",")})`
      : "0";

  // Row: Total Mensal (R$)
  const rTotal = ws2.getRow(totalRowNum);
  rTotal.height = 22;
  rTotal.getCell(1).value = "";
  rTotal.getCell(2).value = "TOTAL MENSAL PREVISTO (R$)";
  rTotal.getCell(3).value = { formula: sumExpr("C"), result: computed.kpis.totalCost };
  rTotal.getCell(4).value = { formula: `IF(C${totalRowNum}=0,0,1)`, result: computed.kpis.totalCost > 0 ? 1 : 0 };
  months.forEach((m, mIdx) => {
    const cIdx = 5 + mIdx;
    const letter = colLetter(cIdx);
    rTotal.getCell(cIdx).value = { formula: sumExpr(letter), result: m.plannedValue };
  });

  // Row: % Mensal
  const pctRowNum = totalRowNum + 1;
  const rPct = ws2.getRow(pctRowNum);
  rPct.height = 20;
  rPct.getCell(2).value = "PERCENTUAL MENSAL (%)";
  rPct.getCell(3).value = "";
  rPct.getCell(4).value = 1;
  months.forEach((m, mIdx) => {
    const cIdx = 5 + mIdx;
    const letter = colLetter(cIdx);
    rPct.getCell(cIdx).value = {
      formula: `IF($C$${totalRowNum}=0,0,${letter}${totalRowNum}/$C$${totalRowNum})`,
      result: m.plannedPercent / 100,
    };
  });

  // Row: Acumulado (R$)
  const accRowNum = totalRowNum + 2;
  const rAcc = ws2.getRow(accRowNum);
  rAcc.height = 22;
  rAcc.getCell(2).value = "ACUMULADO PREVISTO (R$)";
  rAcc.getCell(3).value = { formula: `C${totalRowNum}`, result: computed.kpis.totalCost };
  rAcc.getCell(4).value = "";
  months.forEach((m, mIdx) => {
    const cIdx = 5 + mIdx;
    const letter = colLetter(cIdx);
    const prevLetter = colLetter(cIdx - 1);
    const formula =
      mIdx === 0
        ? `${letter}${totalRowNum}`
        : `${prevLetter}${accRowNum}+${letter}${totalRowNum}`;
    rAcc.getCell(cIdx).value = { formula, result: m.cumulativePlannedValue };
  });

  // Row: % Acumulado
  const accPctRowNum = totalRowNum + 3;
  const rAccPct = ws2.getRow(accPctRowNum);
  rAccPct.height = 22;
  rAccPct.getCell(2).value = "PERCENTUAL ACUMULADO — CURVA S (%)";
  rAccPct.getCell(3).value = "";
  rAccPct.getCell(4).value = "";
  months.forEach((m, mIdx) => {
    const cIdx = 5 + mIdx;
    const letter = colLetter(cIdx);
    rAccPct.getCell(cIdx).value = {
      formula: `IF($C$${totalRowNum}=0,0,${letter}${accRowNum}/$C$${totalRowNum})`,
      result: m.cumulativePlannedPercent / 100,
    };
  });

  // Style footer rows
  [
    { row: rTotal, bg: "FF0F172A", fg: "FFFFFFFF", isPct: false },
    { row: rPct, bg: "FFF1F5F9", fg: "FF0F172A", isPct: true },
    { row: rAcc, bg: "FFDBEAFE", fg: "FF1E3A8A", isPct: false },
    { row: rAccPct, bg: "FFECFDF5", fg: "FF065F46", isPct: true },
  ].forEach(({ row, bg, fg, isPct }) => {
    for (let c = 1; c <= totalCols; c++) {
      const cell = row.getCell(c);
      cell.border = thinBorder;
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: bg } };
      cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: fg } };
      if (c === 2) {
        cell.alignment = { vertical: "middle", horizontal: "left" };
      } else if (c >= 3) {
        cell.alignment = { vertical: "middle", horizontal: "right" };
        if (c === 4 || (c >= 5 && isPct)) {
          cell.numFmt = FMT_PCT;
        } else if (c === 3 || c >= 5) {
          cell.numFmt = FMT_BRL;
        }
      }
    }
  });

  ws2.columns = [
    { width: 10 },
    { width: 38 },
    { width: 18 },
    { width: 11 },
    ...months.map(() => ({ width: 16 })),
  ];

  const buffer = await wb.xlsx.writeBuffer();
  return buffer as ArrayBuffer;
}

export async function exportMsProjectToExcel(
  budget: Budget,
  schedule: MsProjectSchedule,
  computed: ComputedMsProjectSchedule
): Promise<void> {
  const buffer = await buildMsProjectExcelBuffer(budget, schedule, computed);
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const safeName = (budget.name || "cronograma")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .slice(0, 48);
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `Cronograma_Fisico_Financeiro_${safeName}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
