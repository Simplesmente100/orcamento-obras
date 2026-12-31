import type { Budget, CompanySettings, ContractorBidProposal } from "../types";
import { calculateBudget } from "./budgetCalc";
import { d, Decimal, formatBRL, formatNumber } from "./decimal";

export interface BidStageBase {
  stageId: string;
  stageCode: string;
  stageName: string;
  baseTotal: Decimal;
}

export interface BidStageCell {
  stageId: string;
  value: Decimal;
  varianceValue: Decimal; // bid - base
  variancePercent: Decimal; // (bid - base) / base * 100
  isLowest: boolean;
  isJogoDePlanilha: boolean; // > +15% above base
}

export interface ComputedProposal {
  proposal: ContractorBidProposal;
  total: Decimal;
  varianceValue: Decimal; // total - baseTotal
  variancePercent: Decimal; // (total - baseTotal) / baseTotal * 100
  ratioToBasePercent: Decimal; // total / baseTotal * 100
  rank: number; // 1 = lowest total
  isWinner: boolean;
  /** Lei 14.133/2021, Art. 59, § 4º — proposta inferior a 75% do valor orçado pela Administração */
  isInexequivel: boolean;
  /** Proposta acima do orçamento base (> 100%) */
  isSobreprecoGlobal: boolean;
  jogoDePlanilhaStages: Array<{ stageId: string; stageName: string; variancePercent: Decimal }>;
  cells: Record<string, BidStageCell>;
}

export interface BidComparisonResult {
  stages: BidStageBase[];
  baseTotal: Decimal;
  proposals: ComputedProposal[];
  lowestFeasibleProposal: ComputedProposal | null;
  savingsVsBase: Decimal;
  alertCount: number;
}

const INEXEQUIBILIDADE_RATIO = new Decimal("75"); // < 75% of base
const JOGO_DE_PLANILHA_PCT = new Decimal("15"); // > +15% above base stage

export function getBidBaseStages(budget: Budget): BidStageBase[] {
  const calc = calculateBudget(budget);
  const parentIds = new Set(budget.stages.map((s) => s.parentId).filter(Boolean));
  const computedById = new Map(calc.flatStages.map((s) => [s.stage.id, s]));

  return budget.stages
    .filter((s) => !parentIds.has(s.id) || s.items.length > 0)
    .map((s) => {
      const comp = computedById.get(s.id);
      return {
        stageId: s.id,
        stageCode: comp?.codePath ?? "",
        stageName: s.name,
        // The stage subtotal includes descendants. Compare only its own items.
        baseTotal: comp ? comp.items.reduce((sum, item) => sum.plus(item.totalWithBdi), new Decimal(0)) : new Decimal(0),
      };
    });
}

export function calculateBidComparison(
  budget: Budget,
  proposals: ContractorBidProposal[],
  winningProposalId?: string | null
): BidComparisonResult {
  const stages = getBidBaseStages(budget);
  const baseTotal = stages.reduce((acc, s) => acc.plus(s.baseTotal), new Decimal(0));

  // Find lowest positive bid per stage
  const lowestByStage = new Map<string, Decimal>();
  for (const st of stages) {
    let minVal: Decimal | null = null;
    for (const p of proposals) {
      const val = d(p.stagePrices[st.stageId] ?? "0");
      if (val.gt(0) && (minVal === null || val.lt(minVal))) {
        minVal = val;
      }
    }
    if (minVal !== null) {
      lowestByStage.set(st.stageId, minVal);
    }
  }

  const rawComputed = proposals.map((proposal) => {
    let total = new Decimal(0);
    const cells: Record<string, BidStageCell> = {};
    const jogoDePlanilhaStages: Array<{ stageId: string; stageName: string; variancePercent: Decimal }> = [];

    for (const st of stages) {
      const val = Decimal.max(d(proposal.stagePrices[st.stageId] ?? "0"), new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      total = total.plus(val);
      const varVal = val.minus(st.baseTotal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const varPct = st.baseTotal.gt(0)
        ? varVal.div(st.baseTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : new Decimal(0);
      const lowest = lowestByStage.get(st.stageId);
      const isLowest = lowest !== undefined && val.gt(0) && val.eq(lowest);
      const isJogo = st.baseTotal.gt(0) && varPct.gt(JOGO_DE_PLANILHA_PCT);

      if (isJogo) {
        jogoDePlanilhaStages.push({
          stageId: st.stageId,
          stageName: st.stageName,
          variancePercent: varPct,
        });
      }

      cells[st.stageId] = {
        stageId: st.stageId,
        value: val,
        varianceValue: varVal,
        variancePercent: varPct,
        isLowest,
        isJogoDePlanilha: isJogo,
      };
    }

    const varianceValue = total.minus(baseTotal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const variancePercent = baseTotal.gt(0)
      ? varianceValue.div(baseTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    const ratioToBasePercent = baseTotal.gt(0)
      ? total.div(baseTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    const isInexequivel = baseTotal.gt(0) && total.gt(0) && ratioToBasePercent.lt(INEXEQUIBILIDADE_RATIO);
    const isSobreprecoGlobal = baseTotal.gt(0) && ratioToBasePercent.gt(new Decimal(100));

    return {
      proposal,
      total,
      varianceValue,
      variancePercent,
      ratioToBasePercent,
      rank: 0,
      isWinner: winningProposalId === proposal.id,
      isInexequivel,
      isSobreprecoGlobal,
      jogoDePlanilhaStages,
      cells,
    };
  });

  // Assign ranks sorted by total ascending (positive totals first)
  const sortedForRank = [...rawComputed].sort((a, b) => {
    if (a.total.eq(0) && b.total.gt(0)) return 1;
    if (b.total.eq(0) && a.total.gt(0)) return -1;
    return a.total.comparedTo(b.total);
  });
  sortedForRank.forEach((item, idx) => {
    item.rank = idx + 1;
  });

  const lowestFeasibleProposal =
    sortedForRank.find((p) => p.total.gt(0) && !p.isInexequivel) ?? null;

  const savingsVsBase = lowestFeasibleProposal
    ? baseTotal.minus(lowestFeasibleProposal.total).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  const alertCount = rawComputed.reduce(
    (acc, p) =>
      acc +
      (p.isInexequivel ? 1 : 0) +
      (p.isSobreprecoGlobal ? 1 : 0) +
      (p.jogoDePlanilhaStages.length > 0 ? 1 : 0),
    0
  );

  return {
    stages,
    baseTotal,
    proposals: rawComputed,
    lowestFeasibleProposal,
    savingsVsBase,
    alertCount,
  };
}

/**
 * Parses CSV or TSV pasted from Excel/Google Sheets.
 * Supports either:
 * - One value per line (matching stage order), OR
 * - Two columns (Stage Name/Code ; Value) separated by tab, semicolon, or comma.
 */
export function parseBidCsvPaste(
  rawText: string,
  stages: BidStageBase[]
): Record<string, string> {
  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const result: Record<string, string> = {};
  if (lines.length === 0) return result;

  let sequentialIdx = 0;
  for (const line of lines) {
    const parts = line.includes("\t")
      ? line.split("\t")
      : line.includes(";")
      ? line.split(";")
      : [line];

    if (parts.length >= 2) {
      const label = parts[0].trim().toLowerCase();
      const valueStr = parts[parts.length - 1].trim();
      const parsed = d(valueStr, "-1");
      if (parsed.lt(0)) continue;

      const matched = stages.find(
        (s) =>
          s.stageCode.toLowerCase() === label ||
          s.stageName.toLowerCase().includes(label) ||
          label.includes(s.stageName.toLowerCase())
      );
      if (matched) {
        result[matched.stageId] = parsed.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
      } else if (sequentialIdx < stages.length) {
        result[stages[sequentialIdx].stageId] = parsed.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
        sequentialIdx++;
      }
    } else {
      const parsed = d(parts[0], "-1");
      if (parsed.gte(0) && sequentialIdx < stages.length) {
        result[stages[sequentialIdx].stageId] = parsed.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2);
        sequentialIdx++;
      }
    }
  }

  return result;
}

const FMT_BRL = '"R$" #,##0.00';
const FMT_PCT = "0.00%";

export async function exportBidComparisonToExcel(
  budget: Budget,
  comparison: BidComparisonResult
): Promise<void> {
  const mod = await import("exceljs");
  const ExcelJSMod = ((mod as unknown as { default?: typeof import("exceljs") }).default ?? mod) as typeof import("exceljs");
  const wb = new ExcelJSMod.Workbook();
  wb.creator = "OrçaObras Pro";
  wb.created = new Date();

  const thinBorder = {
    top: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    left: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    bottom: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
    right: { style: "thin" as const, color: { argb: "FFCBD5E1" } },
  };

  const ws = wb.addWorksheet("Mapa_Comparativo");
  const totalCols = 3 + comparison.proposals.length * 2;
  ws.mergeCells(1, 1, 1, totalCols);
  ws.getCell(1, 1).value = `MAPA COMPARATIVO DE PROPOSTAS — ${budget.name}`;
  ws.getCell(1, 1).font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  ws.getCell(1, 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  ws.getRow(1).height = 26;

  ws.mergeCells(2, 1, 2, totalCols);
  ws.getCell(2, 1).value = `Cliente: ${budget.client || "—"}  |  Critério Legal: Lei 14.133/2021 Art. 59 § 4º (<75% inexequível; >+15%/etapa jogo de planilha)`;
  ws.getCell(2, 1).font = { name: "Calibri", size: 9.5, italic: true, color: { argb: "FFE2E8F0" } };
  ws.getCell(2, 1).fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
  ws.getRow(2).height = 19;

  const headers = ["Item", "Etapa EAP", "Orçamento Base (R$)"];
  for (const p of comparison.proposals) {
    headers.push(`${p.proposal.contractorName} (R$)`, `Var. vs Base (%)`);
  }
  ws.getRow(4).values = headers;
  ws.getRow(4).height = 26;
  for (let c = 1; c <= totalCols; c++) {
    const cell = ws.getRow(4).getCell(c);
    cell.font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = thinBorder;
  }

  comparison.stages.forEach((st, idx) => {
    const r = 5 + idx;
    const vals: Array<string | number> = [st.stageCode, st.stageName, st.baseTotal.toNumber()];
    for (const p of comparison.proposals) {
      const cell = p.cells[st.stageId];
      vals.push(cell.value.toNumber(), cell.variancePercent.div(100).toNumber());
    }
    ws.getRow(r).values = vals;
    for (let c = 1; c <= totalCols; c++) {
      const cell = ws.getRow(r).getCell(c);
      cell.border = thinBorder;
      if (idx % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
      if (c === 3 || (c > 3 && (c - 4) % 2 === 0)) cell.numFmt = FMT_BRL;
      if (c > 3 && (c - 4) % 2 === 1) cell.numFmt = FMT_PCT;
    }
  });

  const totRow = 5 + comparison.stages.length;
  const totVals: Array<string | number> = ["", "TOTAL GERAL", comparison.baseTotal.toNumber()];
  for (const p of comparison.proposals) {
    totVals.push(p.total.toNumber(), p.variancePercent.div(100).toNumber());
  }
  ws.getRow(totRow).values = totVals;
  for (let c = 1; c <= totalCols; c++) {
    const cell = ws.getRow(totRow).getCell(c);
    cell.border = thinBorder;
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF0F172A" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFE2E8F0" } };
    if (c === 3 || (c > 3 && (c - 4) % 2 === 0)) cell.numFmt = FMT_BRL;
    if (c > 3 && (c - 4) % 2 === 1) cell.numFmt = FMT_PCT;
  }

  const rankRow = totRow + 1;
  const rankVals: Array<string | number> = ["", "CLASSIFICAÇÃO / STATUS", "Referência (100%)"];
  for (const p of comparison.proposals) {
    const flags: string[] = [`${p.rank}º lugar`];
    if (p.isWinner) flags.push("VENCEDORA");
    if (p.isInexequivel) flags.push("INEXEQUÍVEL (<75%)");
    if (p.isSobreprecoGlobal) flags.push("SOBREPREÇO (>100%)");
    if (p.jogoDePlanilhaStages.length > 0) flags.push(`JOGO PLANILHA (${p.jogoDePlanilhaStages.length} et.)`);
    rankVals.push(flags.join(" • "), `${formatNumber(p.ratioToBasePercent, 1)}% da Base`);
  }
  ws.getRow(rankRow).values = rankVals;

  ws.columns = [
    { width: 9 },
    { width: 32 },
    { width: 18 },
    ...comparison.proposals.flatMap(() => [{ width: 20 }, { width: 14 }]),
  ];
  ws.views = [{ state: "frozen", ySplit: 4 }];
  ws.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const slug = (budget.name || "mapa-propostas").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  a.href = url;
  a.download = `mapa-propostas-${slug}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportBidComparisonToPdf(
  budget: Budget,
  comparison: BidComparisonResult,
  company: CompanySettings
): Promise<void> {
  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import("jspdf"),
    import("jspdf-autotable"),
  ]);
  const doc = new jsPDF({ orientation: "landscape", unit: "mm", format: "a4" });
  const margin = 12;
  const pageW = doc.internal.pageSize.getWidth();

  doc.setFont("helvetica", "bold");
  doc.setFontSize(12);
  doc.setTextColor(15, 23, 42);
  doc.text(`${company.razaoSocial || "OrçaObras Pro"} — Mapa Comparativo de Propostas`, margin, 14);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Obra: ${budget.name}  |  Base: ${formatBRL(comparison.baseTotal)}  |  Lei 14.133/2021 Art. 59 § 4º`, margin, 20);
  doc.text(`Emissão: ${new Date().toLocaleDateString("pt-BR")}`, pageW - margin, 14, { align: "right" });

  const head = ["Item", "Etapa EAP", "Orçamento Base", ...comparison.proposals.map((p) => `${p.rank}º ${p.proposal.contractorName}`)];
  const body = [
    ...comparison.stages.map((st) => [
      st.stageCode,
      st.stageName,
      formatBRL(st.baseTotal),
      ...comparison.proposals.map((p) => {
        const c = p.cells[st.stageId];
        return `${formatBRL(c.value)} (${c.variancePercent.gte(0) ? "+" : ""}${formatNumber(c.variancePercent, 1)}%)`;
      }),
    ]),
    [
      "",
      "TOTAL GERAL",
      formatBRL(comparison.baseTotal),
      ...comparison.proposals.map(
        (p) => `${formatBRL(p.total)} (${p.variancePercent.gte(0) ? "+" : ""}${formatNumber(p.variancePercent, 1)}%)`
      ),
    ],
    [
      "",
      "PARECER / AUDITORIA",
      "100,0% Base",
      ...comparison.proposals.map((p) => {
        const tags: string[] = [];
        if (p.isWinner) tags.push("VENCEDORA");
        if (p.isInexequivel) tags.push("Inexequível <75%");
        if (p.isSobreprecoGlobal) tags.push("Sobrepreço >100%");
        if (p.jogoDePlanilhaStages.length > 0) tags.push(`Jogo Planilha (${p.jogoDePlanilhaStages.length})`);
        return tags.length > 0 ? tags.join(" | ") : "Regular";
      }),
    ],
  ];

  autoTable(doc, {
    startY: 25,
    margin: { left: margin, right: margin },
    theme: "grid",
    headStyles: { fillColor: [15, 23, 42], fontSize: 7.8 },
    bodyStyles: { fontSize: 7.4 },
    head: [head],
    body,
  });

  const slug = (budget.name || "mapa-propostas").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  doc.save(`mapa-propostas-${slug}.pdf`);
}
