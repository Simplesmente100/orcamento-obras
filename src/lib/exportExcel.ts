import * as XLSX from "xlsx";
import type { Budget, CompanySettings, PriceBaseDataset } from "../types";
import { calculateBudget, getBudgetRounding } from "./budgetCalc";
import { calculateTcuBdi } from "./bdi";
import { calculateEncargosTotals } from "./encargos";
import { calculateAbcInputs, calculateAbcServices } from "./curvaAbc";
import { calculateSchedule } from "./schedule";
import { calculateBulletin } from "./measurements";
import { d } from "./decimal";
import { getPriceStatusMeta } from "./priceStatus";
import { evaluateMemoryLine } from "./formulaEval";
import { resolveCompositionTree } from "./compositions";

export type ExcelExportMode = "STANDARD" | "LICITACAO_CAIXA";

export interface ExcelExportOptions {
  mode?: ExcelExportMode;
}

const FMT_BRL = '"R$ "#,##0.00';
const FMT_PCT = "0.00%";
const FMT_NUM = "#,##0.00";
const FMT_COEF = "#,##0.0000";

function colLetter(colIdx0: number): string {
  let n = colIdx0 + 1;
  let s = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    s = String.fromCharCode(65 + rem) + s;
    n = Math.floor((n - 1) / 26);
  }
  return s;
}

function setFormula(
  ws: XLSX.WorkSheet,
  addr: string,
  formula: string,
  cachedValue: number | string,
  numFmt?: string
): void {
  const isStr = typeof cachedValue === "string";
  const cell: XLSX.CellObject = isStr
    ? { t: "s", f: formula, v: cachedValue }
    : { t: "n", f: formula, v: cachedValue };
  if (numFmt && !isStr) cell.z = numFmt;
  ws[addr] = cell;
}

function setNumberFmt(ws: XLSX.WorkSheet, addr: string, numFmt: string): void {
  const cell = ws[addr];
  if (cell && cell.t === "n") {
    cell.z = numFmt;
  }
}

export function buildBudgetWorkbook(
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: ExcelExportOptions = {}
): XLSX.WorkBook {
  const mode: ExcelExportMode = options.mode ?? "LICITACAO_CAIXA";
  const wb = XLSX.utils.book_new();
  const summary = calculateBudget(budget);
  const rounding = getBudgetRounding(budget);
  const abcInputs = calculateAbcInputs(budget, bases);
  const abcServices = calculateAbcServices(budget);
  const schedule = calculateSchedule(budget);
  const bdiStdCalc = calculateTcuBdi(budget.bdiParams);
  const bdiDiffCalc = calculateTcuBdi(budget.bdiDiffParams);
  const encTotals = calculateEncargosTotals(budget.encargos);

  // =========================================================================
  // 1. SINTÉTICO (build first so we know exact totalRow for cross-sheet links)
  // =========================================================================
  const sintHeader = [
    "Item",         // A
    "Fonte",        // B
    "Referência",   // C
    "UF",           // D
    "Regime",       // E
    "Código",       // F
    "Descrição",    // G
    "Und",          // H
    "Qtd",          // I
    "Status Preço", // J
    "Preço Unit. s/ BDI", // K
    "BDI (%)",      // L
    "Preço Unit. c/ BDI", // M (formula)
    "Total s/ BDI", // N (formula)
    "Total c/ BDI", // O (formula)
    "Peso (%)",     // P (formula)
  ];

  const sintRows: unknown[][] = [
    [
      mode === "LICITACAO_CAIXA"
        ? "PLANILHA ORÇAMENTÁRIA SINTÉTICA — PADRÃO LICITAÇÃO (CAIXA / TCU)"
        : "PLANILHA ORÇAMENTÁRIA SINTÉTICA",
    ],
    [
      `Obra: ${budget.name}`,
      "",
      "",
      `Cliente: ${budget.client}`,
      "",
      "",
      `Base: ${budget.defaultSourceKey.toUpperCase()} (${budget.defaultReferenceKey}) • ${budget.defaultRegion} • ${budget.defaultRegime}`,
    ],
    [],
    sintHeader,
  ];

  // Track 1-based Excel row numbers for stages and items
  const stageExcelRow = new Map<string, number>();
  const stageChildItemRows = new Map<string, number[]>();
  const stageDirectSubstageRows = new Map<string, number[]>();
  const allItemRows: number[] = [];

  for (const st of summary.flatStages) {
    const rowNum = sintRows.length + 1;
    stageExcelRow.set(st.stage.id, rowNum);
    stageChildItemRows.set(st.stage.id, []);
    stageDirectSubstageRows.set(st.stage.id, []);
    if (st.stage.parentId) {
      const siblings = stageDirectSubstageRows.get(st.stage.parentId) ?? [];
      siblings.push(rowNum);
      stageDirectSubstageRows.set(st.stage.parentId, siblings);
    }

    sintRows.push([
      st.codePath,
      "",
      "",
      "",
      "",
      "",
      st.stage.name.toUpperCase(),
      "",
      "",
      "",
      "",
      "",
      "",
      st.subtotalWithoutBdi.toNumber(),
      st.subtotalWithBdi.toNumber(),
      st.weightPercent.div(100).toNumber(),
    ]);

    for (const ci of st.items) {
      const itemRowNum = sintRows.length + 1;
      allItemRows.push(itemRowNum);
      stageChildItemRows.get(st.stage.id)!.push(itemRowNum);

      const meta = getPriceStatusMeta(
        ci.effectivePriceStatus,
        ci.effectiveUnitPrice?.toString() ?? null
      );
      sintRows.push([
        ci.itemCodePath,
        ci.item.source_key,
        ci.item.reference_key,
        ci.item.region,
        ci.item.regime,
        String(ci.item.code),
        ci.item.description,
        ci.item.unit,
        d(ci.item.quantity).toNumber(),
        meta.label,
        ci.effectiveUnitPrice ? ci.effectiveUnitPrice.toNumber() : 0,
        ci.bdiRatePercent.toNumber(),
        ci.unitPriceWithBdi ? ci.unitPriceWithBdi.toNumber() : 0,
        ci.totalWithoutBdi.toNumber(),
        ci.totalWithBdi.toNumber(),
        ci.weightPercent.div(100).toNumber(),
      ]);
    }
  }

  // Blank separator + Totals block
  const sintTotalRow = sintRows.length + 1;
  sintRows.push([
    "",
    "",
    "",
    "",
    "",
    "",
    "TOTAL GERAL DO ORÇAMENTO",
    "",
    "",
    "",
    "",
    "",
    "",
    summary.totalWithoutBdi.toNumber(),
    summary.totalWithBdi.toNumber(),
    1,
  ]);
  const sintBdiRow = sintRows.length + 1;
  sintRows.push([
    "",
    "",
    "",
    "",
    "",
    "",
    "VALOR TOTAL DO BDI",
    "",
    "",
    "",
    "",
    "",
    "",
    "",
    summary.totalBdi.toNumber(),
    "",
  ]);

  const wsSint = XLSX.utils.aoa_to_sheet(sintRows);

  // Inject native Excel formulas into Sintético
  for (const st of summary.flatStages) {
    const sRow = stageExcelRow.get(st.stage.id)!;
    const itemRows = stageChildItemRows.get(st.stage.id) ?? [];
    const subRows = stageDirectSubstageRows.get(st.stage.id) ?? [];

    // Item row formulas
    for (let idx = 0; idx < st.items.length; idx++) {
      const ci = st.items[idx];
      const r = itemRows[idx];
      const upDec = rounding.unitPriceDecimals;
      const totDec = rounding.totalDecimals;

      setNumberFmt(wsSint, `I${r}`, FMT_NUM);
      setNumberFmt(wsSint, `K${r}`, FMT_BRL);
      setNumberFmt(wsSint, `L${r}`, FMT_NUM);

      setFormula(
        wsSint,
        `M${r}`,
        `ROUND(K${r}*(1+L${r}/100),${upDec})`,
        ci.unitPriceWithBdi ? ci.unitPriceWithBdi.toNumber() : 0,
        FMT_BRL
      );
      setFormula(
        wsSint,
        `N${r}`,
        `ROUND(I${r}*K${r},${totDec})`,
        ci.totalWithoutBdi.toNumber(),
        FMT_BRL
      );
      setFormula(
        wsSint,
        `O${r}`,
        `ROUND(I${r}*M${r},${totDec})`,
        ci.totalWithBdi.toNumber(),
        FMT_BRL
      );
      setFormula(
        wsSint,
        `P${r}`,
        `IF($O$${sintTotalRow}=0,0,O${r}/$O$${sintTotalRow})`,
        ci.weightPercent.div(100).toNumber(),
        FMT_PCT
      );
    }

    // Stage subtotal formulas (sum direct items + direct child stages)
    const refsN: string[] = [];
    const refsO: string[] = [];
    if (itemRows.length > 0) {
      refsN.push(`N${itemRows[0]}:N${itemRows[itemRows.length - 1]}`);
      refsO.push(`O${itemRows[0]}:O${itemRows[itemRows.length - 1]}`);
    }
    for (const sr of subRows) {
      refsN.push(`N${sr}`);
      refsO.push(`O${sr}`);
    }
    if (refsN.length > 0) {
      setFormula(wsSint, `N${sRow}`, `SUM(${refsN.join(",")})`, st.subtotalWithoutBdi.toNumber(), FMT_BRL);
      setFormula(wsSint, `O${sRow}`, `SUM(${refsO.join(",")})`, st.subtotalWithBdi.toNumber(), FMT_BRL);
    }
    setFormula(
      wsSint,
      `P${sRow}`,
      `IF($O$${sintTotalRow}=0,0,O${sRow}/$O$${sintTotalRow})`,
      st.weightPercent.div(100).toNumber(),
      FMT_PCT
    );
  }

  // Grand total formulas in Sintético (sum root stages)
  const rootStageRows = summary.stagesTree
    .map((st) => stageExcelRow.get(st.stage.id))
    .filter((n): n is number => n !== undefined);

  if (rootStageRows.length > 0) {
    setFormula(
      wsSint,
      `N${sintTotalRow}`,
      `SUM(${rootStageRows.map((r) => `N${r}`).join(",")})`,
      summary.totalWithoutBdi.toNumber(),
      FMT_BRL
    );
    setFormula(
      wsSint,
      `O${sintTotalRow}`,
      `SUM(${rootStageRows.map((r) => `O${r}`).join(",")})`,
      summary.totalWithBdi.toNumber(),
      FMT_BRL
    );
  }
  setFormula(wsSint, `P${sintTotalRow}`, `IF(O${sintTotalRow}=0,0,1)`, 1, FMT_PCT);
  setFormula(
    wsSint,
    `O${sintBdiRow}`,
    `O${sintTotalRow}-N${sintTotalRow}`,
    summary.totalBdi.toNumber(),
    FMT_BRL
  );

  wsSint["!cols"] = [
    { wch: 10 }, { wch: 12 }, { wch: 15 }, { wch: 6 }, { wch: 16 },
    { wch: 12 }, { wch: 52 }, { wch: 7 }, { wch: 11 }, { wch: 15 },
    { wch: 16 }, { wch: 9 }, { wch: 16 }, { wch: 16 }, { wch: 16 }, { wch: 10 },
  ];

  // =========================================================================
  // 2. BDI (TCU 2622/2013) with native TCU formula
  // =========================================================================
  const bdiRows: unknown[][] = [
    ["COMPOSIÇÃO DO BDI — ACÓRDÃO TCU Nº 2622/2013"],
    ["Fórmula Oficial: BDI = (((1 + AC + S + R + G) × (1 + DF) × (1 + L)) / (1 - I)) - 1"],
    [],
    ["Parâmetro", "Sigla", "BDI Padrão", "BDI Diferenciado"],
    ["Administração Central", "AC", d(budget.bdiParams.ac).div(100).toNumber(), d(budget.bdiDiffParams.ac).div(100).toNumber()], // Row 5
    ["Seguro e Garantia", "S+G", d(budget.bdiParams.sg).div(100).toNumber(), d(budget.bdiDiffParams.sg).div(100).toNumber()],      // Row 6
    ["Risco", "R", d(budget.bdiParams.r).div(100).toNumber(), d(budget.bdiDiffParams.r).div(100).toNumber()],                    // Row 7
    ["Despesas Financeiras", "DF", d(budget.bdiParams.df).div(100).toNumber(), d(budget.bdiDiffParams.df).div(100).toNumber()],   // Row 8
    ["Lucro", "L", d(budget.bdiParams.l).div(100).toNumber(), d(budget.bdiDiffParams.l).div(100).toNumber()],                    // Row 9
    ["PIS", "PIS", d(budget.bdiParams.pis).div(100).toNumber(), d(budget.bdiDiffParams.pis).div(100).toNumber()],                 // Row 10
    ["COFINS", "COFINS", d(budget.bdiParams.cofins).div(100).toNumber(), d(budget.bdiDiffParams.cofins).div(100).toNumber()],    // Row 11
    ["ISS", "ISS", d(budget.bdiParams.iss).div(100).toNumber(), d(budget.bdiDiffParams.iss).div(100).toNumber()],                 // Row 12
    ["CPRB (Desoneração)", "CPRB", d(budget.bdiParams.cprb).div(100).toNumber(), d(budget.bdiDiffParams.cprb).div(100).toNumber()], // Row 13
    ["Total de Tributos (I)", "I", bdiStdCalc.totalTributosPercent.div(100).toNumber(), bdiDiffCalc.totalTributosPercent.div(100).toNumber()],            // Row 14
    ["BDI CALCULADO (TCU 2622/2013)", "BDI", bdiStdCalc.bdiPercent.div(100).toNumber(), bdiDiffCalc.bdiPercent.div(100).toNumber()], // Row 15
    ["BDI APLICADO NA PLANILHA", "ADOTADO", d(budget.bdiPadrao).div(100).toNumber(), d(budget.bdiDiferenciado).div(100).toNumber()], // Row 16
    [],
    ["Tipo de Obra (Referência TCU)", bdiStdCalc.range?.label ?? budget.bdiParams.obraType],
    ["Faixa TCU — Mínimo / Médio / Máximo", bdiStdCalc.range ? `${bdiStdCalc.range.q1}% / ${bdiStdCalc.range.medio}% / ${bdiStdCalc.range.q3}%` : "N/D"],
  ];
  const wsBdi = XLSX.utils.aoa_to_sheet(bdiRows);
  for (let r = 5; r <= 16; r++) {
    setNumberFmt(wsBdi, `C${r}`, FMT_PCT);
    setNumberFmt(wsBdi, `D${r}`, FMT_PCT);
  }
  setFormula(wsBdi, "C14", "SUM(C10:C13)", bdiStdCalc.totalTributosPercent.div(100).toNumber(), FMT_PCT);
  setFormula(wsBdi, "D14", "SUM(D10:D13)", bdiDiffCalc.totalTributosPercent.div(100).toNumber(), FMT_PCT);
  setFormula(
    wsBdi,
    "C15",
    "(((1+C5+C6+C7)*(1+C8)*(1+C9))/(1-C14))-1",
    bdiStdCalc.bdiPercent.div(100).toNumber(),
    FMT_PCT
  );
  setFormula(
    wsBdi,
    "D15",
    "(((1+D5+D6+D7)*(1+D8)*(1+D9))/(1-D14))-1",
    bdiDiffCalc.bdiPercent.div(100).toNumber(),
    FMT_PCT
  );
  wsBdi["!cols"] = [{ wch: 34 }, { wch: 12 }, { wch: 16 }, { wch: 18 }];

  // =========================================================================
  // 3. CAPA / RESUMO (links natively to Sintético and BDI)
  // =========================================================================
  const resumoRows: unknown[][] = [
    [
      mode === "LICITACAO_CAIXA"
        ? "FOLHA DE ROSTO — PACOTE DE LICITAÇÃO (CAIXA / TCU)"
        : "ORÇAMENTO DE OBRA — RESUMO EXECUTIVO",
    ],
    ["Empresa", company.razaoSocial, "CNPJ", company.cnpj],
    ["Obra", budget.name, "Cliente / Órgão", budget.client],
    ["Local", `${budget.city} / ${budget.uf}`, "Área Construída (m²)", d(budget.areaM2).toNumber()],
    ["Responsável Técnico", budget.responsavelTecnico, "CREA/CAU", budget.creaCau],
    ["Base Padrão", budget.defaultSourceKey.toUpperCase(), "Referência", budget.defaultReferenceKey],
    ["UF Padrão", budget.defaultRegion, "Regime Tributário", budget.defaultRegime],
    ["BDI Padrão (%)", d(budget.bdiPadrao).div(100).toNumber(), "BDI Diferenciado (%)", d(budget.bdiDiferenciado).div(100).toNumber()],
    [],
    ["INDICADORES FINANCEIROS CONSOLIDADOS (FÓRMULAS VINCULADAS)"],
    ["Total Sem BDI (R$)", summary.totalWithoutBdi.toNumber()],     // Row 11
    ["Total de BDI (R$)", summary.totalBdi.toNumber()],             // Row 12
    ["VALOR GLOBAL COM BDI (R$)", summary.totalWithBdi.toNumber()], // Row 13
    ["Custo / m² Sem BDI (R$)", summary.costPerM2WithoutBdi.toNumber()], // Row 14
    ["Custo / m² Com BDI (R$)", summary.costPerM2WithBdi.toNumber()],    // Row 15
    ["Itens sem preço na base", summary.missingPriceCount],         // Row 16
    [],
    ["RESUMO POR ETAPA", "Descrição", "Subtotal s/ BDI (R$)", "BDI (R$)", "Subtotal c/ BDI (R$)", "Peso (%)"],
  ];

  const resumoStageStartRow = resumoRows.length + 1;
  for (const st of summary.stagesTree) {
    resumoRows.push([
      st.codePath,
      st.stage.name,
      st.subtotalWithoutBdi.toNumber(),
      st.subtotalBdi.toNumber(),
      st.subtotalWithBdi.toNumber(),
      st.weightPercent.div(100).toNumber(),
    ]);
  }
  const resumoStageEndRow = resumoRows.length;
  resumoRows.push([
    "",
    "TOTAL GERAL",
    summary.totalWithoutBdi.toNumber(),
    summary.totalBdi.toNumber(),
    summary.totalWithBdi.toNumber(),
    1,
  ]);
  const resumoTotalRow = resumoRows.length;

  const wsResumo = XLSX.utils.aoa_to_sheet(resumoRows);
  setNumberFmt(wsResumo, "D4", FMT_NUM);
  setFormula(wsResumo, "B8", "'BDI (TCU)'!C16", d(budget.bdiPadrao).div(100).toNumber(), FMT_PCT);
  setFormula(wsResumo, "D8", "'BDI (TCU)'!D16", d(budget.bdiDiferenciado).div(100).toNumber(), FMT_PCT);
  setFormula(wsResumo, "B11", `'Sintético'!N${sintTotalRow}`, summary.totalWithoutBdi.toNumber(), FMT_BRL);
  setFormula(wsResumo, "B12", `B13-B11`, summary.totalBdi.toNumber(), FMT_BRL);
  setFormula(wsResumo, "B13", `'Sintético'!O${sintTotalRow}`, summary.totalWithBdi.toNumber(), FMT_BRL);
  setFormula(wsResumo, "B14", `IF(D4=0,0,B11/D4)`, summary.costPerM2WithoutBdi.toNumber(), FMT_BRL);
  setFormula(wsResumo, "B15", `IF(D4=0,0,B13/D4)`, summary.costPerM2WithBdi.toNumber(), FMT_BRL);

  summary.stagesTree.forEach((st, idx) => {
    const r = resumoStageStartRow + idx;
    const sRow = stageExcelRow.get(st.stage.id);
    if (sRow) {
      setFormula(wsResumo, `C${r}`, `'Sintético'!N${sRow}`, st.subtotalWithoutBdi.toNumber(), FMT_BRL);
      setFormula(wsResumo, `D${r}`, `E${r}-C${r}`, st.subtotalBdi.toNumber(), FMT_BRL);
      setFormula(wsResumo, `E${r}`, `'Sintético'!O${sRow}`, st.subtotalWithBdi.toNumber(), FMT_BRL);
      setFormula(wsResumo, `F${r}`, `IF($E$${resumoTotalRow}=0,0,E${r}/$E$${resumoTotalRow})`, st.weightPercent.div(100).toNumber(), FMT_PCT);
    }
  });
  if (summary.stagesTree.length > 0) {
    setFormula(wsResumo, `C${resumoTotalRow}`, `SUM(C${resumoStageStartRow}:C${resumoStageEndRow})`, summary.totalWithoutBdi.toNumber(), FMT_BRL);
    setFormula(wsResumo, `D${resumoTotalRow}`, `SUM(D${resumoStageStartRow}:D${resumoStageEndRow})`, summary.totalBdi.toNumber(), FMT_BRL);
    setFormula(wsResumo, `E${resumoTotalRow}`, `SUM(E${resumoStageStartRow}:E${resumoStageEndRow})`, summary.totalWithBdi.toNumber(), FMT_BRL);
    setFormula(wsResumo, `F${resumoTotalRow}`, `SUM(F${resumoStageStartRow}:F${resumoStageEndRow})`, 1, FMT_PCT);
  }
  wsResumo["!cols"] = [{ wch: 26 }, { wch: 40 }, { wch: 22 }, { wch: 22 }, { wch: 22 }, { wch: 12 }];

  // =========================================================================
  // 4. ANALÍTICO (CPU) with native coefficient * price and SUM formulas
  // =========================================================================
  const anaRows: unknown[][] = [
    ["PLANILHA ORÇAMENTÁRIA ANALÍTICA — COMPOSIÇÕES DE PREÇO UNITÁRIO (CPU)"],
    ["Composição / Item", "Tipo", "Código", "Descrição", "Und", "Coeficiente", "Preço Unit. (R$)", "Custo Total (R$)"],
  ];
  const anaFormulas: Array<{ row: number; kind: "ITEM" | "COMP_TOTAL"; start?: number; end?: number; val: number }> = [];
  const seenCompKeys = new Set<string>();

  for (const st of summary.flatStages) {
    for (const ci of st.items) {
      if (ci.item.kind !== "COMPOSICAO") continue;
      const key = `${ci.item.source_key}||${ci.item.reference_key}||${ci.item.code}`;
      if (seenCompKeys.has(key)) continue;
      seenCompKeys.add(key);

      const base = bases.find((b) => b.source_key === ci.item.source_key);
      if (!base) continue;

      const tree = resolveCompositionTree(
        base,
        ci.item.code,
        ci.item.reference_key,
        ci.item.region,
        ci.item.regime
      );

      const headerRow = anaRows.length + 1;
      anaRows.push([
        `${ci.item.source_key.toUpperCase()} ${ci.item.code}`,
        "COMPOSICAO",
        ci.item.code,
        ci.item.description,
        ci.item.unit,
        1,
        ci.effectiveUnitPrice ? ci.effectiveUnitPrice.toNumber() : 0,
        ci.effectiveUnitPrice ? ci.effectiveUnitPrice.toNumber() : 0,
      ]);

      const childStart = anaRows.length + 1;
      for (const node of tree.nodes) {
        const r = anaRows.length + 1;
        const coef = d(node.item.coefficient).toNumber();
        const up = node.unitCost ? node.unitCost.toNumber() : 0;
        const tot = node.partialCost.toNumber();
        anaRows.push([
          "",
          node.item.item_type,
          node.item.item_code,
          node.item.description,
          node.item.unit,
          coef,
          up,
          tot,
        ]);
        anaFormulas.push({ row: r, kind: "ITEM", val: tot });
      }
      const childEnd = anaRows.length;
      if (childEnd >= childStart) {
        anaFormulas.push({
          row: headerRow,
          kind: "COMP_TOTAL",
          start: childStart,
          end: childEnd,
          val: tree.calculatedUnitCost.toNumber(),
        });
      }
      anaRows.push([]);
    }
  }
  const wsAna = XLSX.utils.aoa_to_sheet(anaRows);
  for (const f of anaFormulas) {
    if (f.kind === "ITEM") {
      setNumberFmt(wsAna, `F${f.row}`, FMT_COEF);
      setNumberFmt(wsAna, `G${f.row}`, FMT_BRL);
      setFormula(wsAna, `H${f.row}`, `ROUND(F${f.row}*G${f.row},4)`, f.val, FMT_BRL);
    } else if (f.kind === "COMP_TOTAL" && f.start && f.end) {
      setFormula(wsAna, `H${f.row}`, `SUM(H${f.start}:H${f.end})`, f.val, FMT_BRL);
      setFormula(wsAna, `G${f.row}`, `H${f.row}`, f.val, FMT_BRL);
    }
  }
  wsAna["!cols"] = [
    { wch: 18 }, { wch: 12 }, { wch: 12 }, { wch: 50 },
    { wch: 7 }, { wch: 12 }, { wch: 16 }, { wch: 16 },
  ];

  // =========================================================================
  // 5. ENCARGOS SOCIAIS (with native SUM per group and grand total)
  // =========================================================================
  const encRows: unknown[][] = [
    [`ENCARGOS SOCIAIS — REGIME ${budget.encargos.regime}`],
    ["Grupo", "Código", "Descrição", "Horista (%)", "Mensalista (%)"],
  ];
  const groupSubtotalRows: number[] = [];
  for (const grp of ["A", "B", "C", "D"] as const) {
    const items = budget.encargos.items.filter((i) => i.group === grp);
    const startRow = encRows.length + 1;
    for (const it of items) {
      encRows.push([
        grp,
        it.code,
        it.description,
        d(it.horista).div(100).toNumber(),
        d(it.mensalista).div(100).toNumber(),
      ]);
    }
    const endRow = encRows.length;
    const subRow = encRows.length + 1;
    groupSubtotalRows.push(subRow);
    const gObj = grp === "A" ? encTotals.groupA : grp === "B" ? encTotals.groupB : grp === "C" ? encTotals.groupC : encTotals.groupD;
    const gHor = gObj.horista;
    const gMen = gObj.mensalista;
    encRows.push([grp, `SUB-${grp}`, `Subtotal Grupo ${grp}`, gHor.div(100).toNumber(), gMen.div(100).toNumber()]);
    // store start/end for formula injection below
    (encRows[subRow - 1] as unknown[] & { __meta?: [number, number] }).__meta = [startRow, endRow];
  }
  const encTotalRow = encRows.length + 1;
  encRows.push([
    "TOTAL",
    "GERAL",
    "TOTAL GERAL DOS ENCARGOS SOCIAIS",
    encTotals.total.horista.div(100).toNumber(),
    encTotals.total.mensalista.div(100).toNumber(),
  ]);
  const wsEnc = XLSX.utils.aoa_to_sheet(encRows);
  for (let r = 3; r <= encTotalRow; r++) {
    setNumberFmt(wsEnc, `D${r}`, FMT_PCT);
    setNumberFmt(wsEnc, `E${r}`, FMT_PCT);
  }
  groupSubtotalRows.forEach((sr) => {
    const meta = (encRows[sr - 1] as unknown[] & { __meta?: [number, number] }).__meta;
    if (meta && meta[1] >= meta[0]) {
      setFormula(wsEnc, `D${sr}`, `SUM(D${meta[0]}:D${meta[1]})`, (wsEnc[`D${sr}`]?.v as number) ?? 0, FMT_PCT);
      setFormula(wsEnc, `E${sr}`, `SUM(E${meta[0]}:E${meta[1]})`, (wsEnc[`E${sr}`]?.v as number) ?? 0, FMT_PCT);
    }
  });
  setFormula(
    wsEnc,
    `D${encTotalRow}`,
    `SUM(${groupSubtotalRows.map((r) => `D${r}`).join(",")})`,
    encTotals.total.horista.div(100).toNumber(),
    FMT_PCT
  );
  setFormula(
    wsEnc,
    `E${encTotalRow}`,
    `SUM(${groupSubtotalRows.map((r) => `E${r}`).join(",")})`,
    encTotals.total.mensalista.div(100).toNumber(),
    FMT_PCT
  );
  wsEnc["!cols"] = [{ wch: 8 }, { wch: 10 }, { wch: 52 }, { wch: 14 }, { wch: 16 }];

  // =========================================================================
  // 6. CURVA ABC — INSUMOS (with native %, cumulative % and Classe A/B/C formulas)
  // =========================================================================
  const abcInsumosRows: unknown[][] = [
    ["CURVA ABC DE INSUMOS (EXPLOSÃO ANALÍTICA RECURSIVA)"],
    ["Fonte", "Código", "Descrição", "Und", "Categoria", "Qtd Total", "Preço Unit.", "Custo Total", "% Ind.", "% Acum.", "Classe"],
  ];
  const abcInStart = 3;
  for (const row of abcInputs.rows) {
    abcInsumosRows.push([
      row.source_key,
      String(row.code),
      row.description,
      row.unit,
      row.category,
      row.quantity.toNumber(),
      row.unitPrice.toNumber(),
      row.totalCost.toNumber(),
      row.percent.div(100).toNumber(),
      row.cumulativePercent.div(100).toNumber(),
      row.abcClass,
    ]);
  }
  const abcInEnd = abcInsumosRows.length;
  const abcInTotalRow = abcInEnd + 1;
  abcInsumosRows.push(["", "", "TOTAL", "", "", "", "", abcInputs.totalCost.toNumber(), 1, "", ""]);
  const wsAbcIn = XLSX.utils.aoa_to_sheet(abcInsumosRows);
  if (abcInEnd >= abcInStart) {
    setFormula(wsAbcIn, `H${abcInTotalRow}`, `SUM(H${abcInStart}:H${abcInEnd})`, abcInputs.totalCost.toNumber(), FMT_BRL);
    setFormula(wsAbcIn, `I${abcInTotalRow}`, `SUM(I${abcInStart}:I${abcInEnd})`, 1, FMT_PCT);
    for (let r = abcInStart; r <= abcInEnd; r++) {
      const entry = abcInputs.rows[r - abcInStart];
      setNumberFmt(wsAbcIn, `F${r}`, FMT_NUM);
      setNumberFmt(wsAbcIn, `G${r}`, FMT_BRL);
      setFormula(wsAbcIn, `H${r}`, `ROUND(F${r}*G${r},2)`, entry.totalCost.toNumber(), FMT_BRL);
      setFormula(wsAbcIn, `I${r}`, `IF($H$${abcInTotalRow}=0,0,H${r}/$H$${abcInTotalRow})`, entry.percent.div(100).toNumber(), FMT_PCT);
      setFormula(wsAbcIn, `J${r}`, r === abcInStart ? `I${r}` : `J${r - 1}+I${r}`, entry.cumulativePercent.div(100).toNumber(), FMT_PCT);
      setFormula(wsAbcIn, `K${r}`, `IF(J${r}<=0.8,"A",IF(J${r}<=0.95,"B","C"))`, entry.abcClass);
    }
  }
  wsAbcIn["!cols"] = [
    { wch: 12 }, { wch: 12 }, { wch: 46 }, { wch: 7 }, { wch: 14 },
    { wch: 12 }, { wch: 14 }, { wch: 15 }, { wch: 10 }, { wch: 10 }, { wch: 8 },
  ];

  // =========================================================================
  // 7. CURVA ABC — SERVIÇOS (with native formulas)
  // =========================================================================
  const abcServRows: unknown[][] = [
    ["CURVA ABC DE SERVIÇOS"],
    ["Fonte", "Código", "Descrição", "Und", "Qtd", "Preço c/ BDI", "Total c/ BDI", "% Ind.", "% Acum.", "Classe"],
  ];
  const abcSvStart = 3;
  for (const row of abcServices.rows) {
    abcServRows.push([
      row.source_key,
      String(row.code),
      row.description,
      row.unit,
      row.quantity.toNumber(),
      row.unitPrice.toNumber(),
      row.totalCost.toNumber(),
      row.percent.div(100).toNumber(),
      row.cumulativePercent.div(100).toNumber(),
      row.abcClass,
    ]);
  }
  const abcSvEnd = abcServRows.length;
  const abcSvTotalRow = abcSvEnd + 1;
  abcServRows.push(["", "", "TOTAL", "", "", "", abcServices.totalCost.toNumber(), 1, "", ""]);
  const wsAbcSv = XLSX.utils.aoa_to_sheet(abcServRows);
  if (abcSvEnd >= abcSvStart) {
    setFormula(wsAbcSv, `G${abcSvTotalRow}`, `SUM(G${abcSvStart}:G${abcSvEnd})`, abcServices.totalCost.toNumber(), FMT_BRL);
    setFormula(wsAbcSv, `H${abcSvTotalRow}`, `SUM(H${abcSvStart}:H${abcSvEnd})`, 1, FMT_PCT);
    for (let r = abcSvStart; r <= abcSvEnd; r++) {
      const entry = abcServices.rows[r - abcSvStart];
      setNumberFmt(wsAbcSv, `E${r}`, FMT_NUM);
      setNumberFmt(wsAbcSv, `F${r}`, FMT_BRL);
      setFormula(wsAbcSv, `G${r}`, `ROUND(E${r}*F${r},2)`, entry.totalCost.toNumber(), FMT_BRL);
      setFormula(wsAbcSv, `H${r}`, `IF($G$${abcSvTotalRow}=0,0,G${r}/$G$${abcSvTotalRow})`, entry.percent.div(100).toNumber(), FMT_PCT);
      setFormula(wsAbcSv, `I${r}`, r === abcSvStart ? `H${r}` : `I${r - 1}+H${r}`, entry.cumulativePercent.div(100).toNumber(), FMT_PCT);
      setFormula(wsAbcSv, `J${r}`, `IF(I${r}<=0.8,"A",IF(I${r}<=0.95,"B","C"))`, entry.abcClass);
    }
  }
  wsAbcSv["!cols"] = [
    { wch: 12 }, { wch: 12 }, { wch: 48 }, { wch: 7 }, { wch: 12 },
    { wch: 15 }, { wch: 16 }, { wch: 10 }, { wch: 10 }, { wch: 8 },
  ];

  // =========================================================================
  // 8. CRONOGRAMA FÍSICO-FINANCEIRO (with native monthly & cumulative formulas)
  // =========================================================================
  const monthHeaders: string[] = [];
  for (let m = 1; m <= schedule.months; m++) {
    monthHeaders.push(`Mês ${m} (%)`, `Mês ${m} (R$)`);
  }
  const schedRows: unknown[][] = [
    ["CRONOGRAMA FÍSICO-FINANCEIRO"],
    ["Item", "Etapa", "Total Etapa (R$)", "Soma (%)", ...monthHeaders],
  ];
  const schedStartRow = 3;
  for (const sr of schedule.stageRows) {
    const cells: unknown[] = [sr.codePath, sr.name, sr.totalValue.toNumber(), sr.sumPercent.div(100).toNumber()];
    for (let m = 0; m < schedule.months; m++) {
      cells.push(sr.monthlyPercents[m].div(100).toNumber(), sr.monthlyValues[m].toNumber());
    }
    schedRows.push(cells);
  }
  const schedEndRow = schedRows.length;
  const schedSimpleTotalRow = schedEndRow + 1;
  const schedAccTotalRow = schedEndRow + 2;

  const simpleRow: unknown[] = ["", "DESEMBOLSO MENSAL SIMPLES", schedule.totalBudget.toNumber(), 1];
  const accRow: unknown[] = ["", "DESEMBOLSO ACUMULADO (CURVA S)", schedule.totalBudget.toNumber(), 1];
  for (let m = 0; m < schedule.months; m++) {
    const mt = schedule.monthlyTotals[m];
    simpleRow.push(mt.percent.div(100).toNumber(), mt.value.toNumber());
    accRow.push(mt.cumulativePercent.div(100).toNumber(), mt.cumulativeValue.toNumber());
  }
  schedRows.push(simpleRow, accRow);

  const wsSched = XLSX.utils.aoa_to_sheet(schedRows);
  if (schedEndRow >= schedStartRow) {
    for (let i = 0; i < schedule.stageRows.length; i++) {
      const r = schedStartRow + i;
      const sr = schedule.stageRows[i];
      setNumberFmt(wsSched, `C${r}`, FMT_BRL);
      const pctCols: string[] = [];
      for (let m = 0; m < schedule.months; m++) {
        const pctCol = colLetter(4 + m * 2);
        const valCol = colLetter(5 + m * 2);
        pctCols.push(`${pctCol}${r}`);
        setNumberFmt(wsSched, `${pctCol}${r}`, FMT_PCT);
        setFormula(wsSched, `${valCol}${r}`, `ROUND($C${r}*${pctCol}${r},2)`, sr.monthlyValues[m].toNumber(), FMT_BRL);
      }
      setFormula(wsSched, `D${r}`, `SUM(${pctCols.join(",")})`, sr.sumPercent.div(100).toNumber(), FMT_PCT);
    }

    setFormula(wsSched, `C${schedSimpleTotalRow}`, `SUM(C${schedStartRow}:C${schedEndRow})`, schedule.totalBudget.toNumber(), FMT_BRL);
    setFormula(wsSched, `C${schedAccTotalRow}`, `C${schedSimpleTotalRow}`, schedule.totalBudget.toNumber(), FMT_BRL);

    for (let m = 0; m < schedule.months; m++) {
      const mt = schedule.monthlyTotals[m];
      const pctCol = colLetter(4 + m * 2);
      const valCol = colLetter(5 + m * 2);
      const prevValCol = m > 0 ? colLetter(5 + (m - 1) * 2) : null;

      setFormula(
        wsSched,
        `${valCol}${schedSimpleTotalRow}`,
        `SUM(${valCol}${schedStartRow}:${valCol}${schedEndRow})`,
        mt.value.toNumber(),
        FMT_BRL
      );
      setFormula(
        wsSched,
        `${pctCol}${schedSimpleTotalRow}`,
        `IF($C$${schedSimpleTotalRow}=0,0,${valCol}${schedSimpleTotalRow}/$C$${schedSimpleTotalRow})`,
        mt.percent.div(100).toNumber(),
        FMT_PCT
      );
      setFormula(
        wsSched,
        `${valCol}${schedAccTotalRow}`,
        prevValCol ? `${prevValCol}${schedAccTotalRow}+${valCol}${schedSimpleTotalRow}` : `${valCol}${schedSimpleTotalRow}`,
        mt.cumulativeValue.toNumber(),
        FMT_BRL
      );
      setFormula(
        wsSched,
        `${pctCol}${schedAccTotalRow}`,
        `IF($C$${schedSimpleTotalRow}=0,0,${valCol}${schedAccTotalRow}/$C$${schedSimpleTotalRow})`,
        mt.cumulativePercent.div(100).toNumber(),
        FMT_PCT
      );
    }
  }
  wsSched["!cols"] = [{ wch: 10 }, { wch: 36 }, { wch: 18 }, { wch: 11 }, ...monthHeaders.map(() => ({ wch: 14 }))];

  // =========================================================================
  // 9. MEMÓRIA DE CÁLCULO & 10. MEMORIAL DESCRITIVO & 11. MEDIÇÕES
  // =========================================================================
  const memRows: unknown[][] = [
    ["MEMÓRIA DE CÁLCULO DE QUANTITATIVOS"],
    ["Item EAP", "Código", "Serviço", "Und", "Local / Ambiente", "Sinal", "Fórmula / Dimensões", "Resultado", "Observação"],
  ];
  for (const st of summary.flatStages) {
    for (const ci of st.items) {
      if (!ci.item.memoryLines || ci.item.memoryLines.length === 0) continue;
      for (const line of ci.item.memoryLines) {
        const res = evaluateMemoryLine(line);
        memRows.push([
          ci.itemCodePath,
          String(ci.item.code),
          ci.item.description,
          ci.item.unit,
          line.location,
          line.operation,
          line.formula || [line.length, line.width, line.height, line.repetitions].filter(Boolean).join(" × "),
          res.value ? res.value.toNumber() : 0,
          line.notes ?? "",
        ]);
      }
    }
  }
  const wsMem = XLSX.utils.aoa_to_sheet(memRows);
  wsMem["!cols"] = [
    { wch: 10 }, { wch: 12 }, { wch: 42 }, { wch: 7 }, { wch: 28 },
    { wch: 7 }, { wch: 22 }, { wch: 13 }, { wch: 34 },
  ];

  const mdRows: unknown[][] = [
    ["MEMORIAL DESCRITIVO — ESPECIFICAÇÕES TÉCNICAS"],
    ["Item EAP", "Fonte", "Código", "Serviço", "Und", "Especificação Técnica / Memorial Descritivo"],
  ];
  for (const st of summary.flatStages) {
    for (const ci of st.items) {
      if (!ci.item.memorialDescritivo?.trim()) continue;
      mdRows.push([
        ci.itemCodePath,
        ci.item.source_key,
        String(ci.item.code),
        ci.item.description,
        ci.item.unit,
        ci.item.memorialDescritivo,
      ]);
    }
  }
  const wsMd = XLSX.utils.aoa_to_sheet(mdRows);
  wsMd["!cols"] = [{ wch: 10 }, { wch: 12 }, { wch: 12 }, { wch: 40 }, { wch: 7 }, { wch: 64 }];

  const medRows: unknown[][] = [
    ["BOLETINS DE MEDIÇÃO"],
    ["Boletim", "Data", "Período", "Valor Período (R$)", "Acumulado (R$)", "% Físico"],
  ];
  for (const b of budget.measurements) {
    const calc = calculateBulletin(budget, b.id);
    if (!calc) continue;
    medRows.push([
      `#${b.number} - ${b.title}`,
      b.date,
      `${b.periodStart} a ${b.periodEnd}`,
      calc.totalCurrent.toNumber(),
      calc.totalAccumulated.toNumber(),
      calc.executedPercent.div(100).toNumber(),
    ]);
  }
  const wsMed = XLSX.utils.aoa_to_sheet(medRows);
  wsMed["!cols"] = [{ wch: 28 }, { wch: 14 }, { wch: 24 }, { wch: 18 }, { wch: 18 }, { wch: 12 }];

  // Append sheets in official CAIXA / TCU order
  XLSX.utils.book_append_sheet(wb, wsResumo, mode === "LICITACAO_CAIXA" ? "Capa e Resumo" : "Resumo");
  XLSX.utils.book_append_sheet(wb, wsSint, "Sintético");
  XLSX.utils.book_append_sheet(wb, wsAna, "Analítico (CPU)");
  XLSX.utils.book_append_sheet(wb, wsBdi, "BDI (TCU)");
  XLSX.utils.book_append_sheet(wb, wsEnc, "Encargos Sociais");
  XLSX.utils.book_append_sheet(wb, wsAbcIn, "Curva ABC Insumos");
  XLSX.utils.book_append_sheet(wb, wsAbcSv, "Curva ABC Serviços");
  XLSX.utils.book_append_sheet(wb, wsSched, "Cronograma");
  XLSX.utils.book_append_sheet(wb, wsMem, "Memória de Cálculo");
  XLSX.utils.book_append_sheet(wb, wsMd, "Memorial Descritivo");
  if (budget.measurements.length > 0) {
    XLSX.utils.book_append_sheet(wb, wsMed, "Medições");
  }

  return wb;
}

export function exportBudgetToExcel(
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: ExcelExportOptions = {}
): void {
  const wb = buildBudgetWorkbook(budget, bases, company, options);
  const safeName = budget.name
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-zA-Z0-9_-]+/g, "_")
    .slice(0, 40);
  const suffix = options.mode === "LICITACAO_CAIXA" ? "_Pacote_Licitacao_CAIXA" : "_Orcamento";
  XLSX.writeFile(wb, `${safeName || "orcamento"}${suffix}.xlsx`);
}


export function exportAbcOnlyToExcel(
  title: string,
  rows: Array<{
    rank: number;
    source_key: string;
    code: string;
    description: string;
    unit: string;
    category: string;
    quantity: { toNumber(): number };
    unitPrice: { toNumber(): number };
    totalCost: { toNumber(): number };
    percent: { div(n: number): { toNumber(): number } };
    cumulativePercent: { div(n: number): { toNumber(): number } };
    abcClass: string;
  }>
): void {
  const wb = XLSX.utils.book_new();
  const aoa: unknown[][] = [
    [title],
    ["Rank", "Fonte", "Código", "Descrição", "Und", "Categoria", "Qtd", "Preço Unit.", "Custo Total", "% Ind.", "% Acum.", "Classe"],
    ...rows.map((r) => [
      r.rank,
      r.source_key,
      String(r.code),
      r.description,
      r.unit,
      r.category,
      r.quantity.toNumber(),
      r.unitPrice.toNumber(),
      r.totalCost.toNumber(),
      r.percent.div(100).toNumber(),
      r.cumulativePercent.div(100).toNumber(),
      r.abcClass,
    ]),
  ];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const start = 3;
  const end = aoa.length;
  const totalRow = end + 1;
  if (end >= start) {
    const grandTotal = rows.reduce((acc, r) => acc + r.totalCost.toNumber(), 0);
    XLSX.utils.sheet_add_aoa(ws, [["", "", "", "TOTAL", "", "", "", "", grandTotal, 1, "", ""]], { origin: `A${totalRow}` });
    setFormula(ws, `I${totalRow}`, `SUM(I${start}:I${end})`, grandTotal, FMT_BRL);
    setFormula(ws, `J${totalRow}`, `SUM(J${start}:J${end})`, 1, FMT_PCT);
    for (let r = start; r <= end; r++) {
      const entry = rows[r - start];
      setFormula(ws, `I${r}`, `ROUND(G${r}*H${r},2)`, entry.totalCost.toNumber(), FMT_BRL);
      setFormula(ws, `J${r}`, `IF($I$${totalRow}=0,0,I${r}/$I$${totalRow})`, entry.percent.div(100).toNumber(), FMT_PCT);
      setFormula(ws, `K${r}`, r === start ? `J${r}` : `K${r - 1}+J${r}`, entry.cumulativePercent.div(100).toNumber(), FMT_PCT);
      setFormula(ws, `L${r}`, `IF(K${r}<=0.8,"A",IF(K${r}<=0.95,"B","C"))`, entry.abcClass);
    }
  }
  XLSX.utils.book_append_sheet(wb, ws, "Curva ABC");
  XLSX.writeFile(wb, `${title.replace(/[^a-zA-Z0-9_-]+/g, "_")}.xlsx`);
}
