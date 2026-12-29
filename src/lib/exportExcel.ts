import type ExcelJS from "exceljs";
import type { Budget, CompanySettings, PriceBaseDataset } from "../types";
import { getBudgetRounding } from "./budgetCalc";
import { evaluateBudgetEngine } from "./budgetEngine";
import { calculateSchedule } from "./schedule";
import { calculateBulletin } from "./measurements";
import { calculateEncargosTotals } from "./encargos";
import { resolveCompositionTree } from "./compositions";
import { evaluateMemoryLine } from "./formulaEval";
import { d } from "./decimal";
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

export type ExcelExportMode =
  | "STANDARD"
  | "LICITACAO_CAIXA"
  | "LEI_14133"
  | "PROPOSTA_COMERCIAL"
  | "COMPOSICOES_CPU";

export interface ExcelExportOptions {
  mode?: ExcelExportMode;
  selectedStageIds?: string[];
  protectFormulas?: boolean;
  protectionPassword?: string;
}

const FMT_BRL = '"R$" #,##0.00';
const FMT_NUM = "#,##0.00";
const FMT_COEF = "#,##0.0000";
const FMT_PCT = "0.00%";

const NAVY_DARK = "FF0F172A";
const NAVY_MID = "FF1E293B";
const STAGE_BG = "FFE2E8F0";
const SUBSTAGE_BG = "FFF1F5F9";
const ZEBRA_BG = "FFF8FAFC";
const TOTAL_BG = "FFDBEAFE";
const BORDER_COLOR = "FFCBD5E1";
const NAVY_BORDER = "FF0F172A";

const THIN_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "thin", color: { argb: BORDER_COLOR } },
  left: { style: "thin", color: { argb: BORDER_COLOR } },
  bottom: { style: "thin", color: { argb: BORDER_COLOR } },
  right: { style: "thin", color: { argb: BORDER_COLOR } },
};

const TOTAL_BORDER: Partial<ExcelJS.Borders> = {
  top: { style: "medium", color: { argb: NAVY_BORDER } },
  left: { style: "thin", color: { argb: BORDER_COLOR } },
  bottom: { style: "double", color: { argb: NAVY_BORDER } },
  right: { style: "thin", color: { argb: BORDER_COLOR } },
};

async function loadExcelJS(): Promise<typeof import("exceljs")> {
  const mod = await import("exceljs");
  return ((mod as unknown as { default?: typeof import("exceljs") }).default ?? mod) as typeof import("exceljs");
}

function colLetter(colIdx0: number): string {
  let n = colIdx0;
  let s = "";
  while (n >= 0) {
    s = String.fromCharCode((n % 26) + 65) + s;
    n = Math.floor(n / 26) - 1;
  }
  return s;
}

function setFormula(
  ws: ExcelJS.Worksheet,
  addr: string,
  formula: string,
  result: number | string,
  numFmt?: string
): void {
  const cell = ws.getCell(addr);
  cell.value = { formula, result };
  if (numFmt) cell.numFmt = numFmt;
}

function styleBannerRow(ws: ExcelJS.Worksheet, rowIdx: number, colCount: number, title: string, subtitle?: string): void {
  ws.mergeCells(rowIdx, 1, rowIdx, colCount);
  const cell = ws.getCell(rowIdx, 1);
  cell.value = title;
  cell.font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY_DARK } };
  cell.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
  ws.getRow(rowIdx).height = 28;

  if (subtitle) {
    ws.mergeCells(rowIdx + 1, 1, rowIdx + 1, colCount);
    const sub = ws.getCell(rowIdx + 1, 1);
    sub.value = subtitle;
    sub.font = { name: "Calibri", size: 9.5, italic: true, color: { argb: "FFE2E8F0" } };
    sub.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY_MID } };
    sub.alignment = { vertical: "middle", horizontal: "left", indent: 1 };
    ws.getRow(rowIdx + 1).height = 20;
  }
}

function styleHeaderRow(ws: ExcelJS.Worksheet, rowIdx: number, colCount: number): void {
  const row = ws.getRow(rowIdx);
  row.height = 24;
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY_MID } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = THIN_BORDER;
  }
}

function styleDataRow(
  ws: ExcelJS.Worksheet,
  rowIdx: number,
  colCount: number,
  variant: "normal" | "zebra" | "stage" | "substage" | "total" = "normal",
  wrapCols: number[] = []
): void {
  const row = ws.getRow(rowIdx);
  if (!row.height) row.height = variant === "total" ? 23 : variant === "stage" ? 21 : 19;

  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    const isWrap = wrapCols.includes(c);
    cell.font = {
      name: "Calibri",
      size: variant === "total" ? 10.5 : 9.5,
      bold: variant === "stage" || variant === "substage" || variant === "total",
      color: { argb: NAVY_DARK },
    };
    if (variant === "stage") {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: STAGE_BG } };
    } else if (variant === "substage") {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: SUBSTAGE_BG } };
    } else if (variant === "zebra") {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: ZEBRA_BG } };
    } else if (variant === "total") {
      cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: TOTAL_BG } };
    }
    cell.border = variant === "total" ? TOTAL_BORDER : THIN_BORDER;
    const isNum = typeof cell.value === "number" || (typeof cell.value === "object" && cell.value !== null && "formula" in cell.value);
    cell.alignment = {
      vertical: "middle",
      horizontal: isNum ? "right" : "left",
      wrapText: isWrap,
    };
  }
}

function configureSheetPrint(
  ws: ExcelJS.Worksheet,
  orientation: "landscape" | "portrait",
  freezeRow: number,
  colWidths: number[]
): void {
  ws.columns = colWidths.map((width) => ({ width }));
  ws.views = [{ state: "frozen", ySplit: freezeRow, showGridLines: true }];
  ws.pageSetup = {
    paperSize: 9, // A4
    orientation,
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    horizontalCentered: true,
    margins: {
      left: 0.4,
      right: 0.4,
      top: 0.5,
      bottom: 0.5,
      header: 0.25,
      footer: 0.25,
    },
  };
}

function parseLogoDataUrl(dataUrl: string | null | undefined): { base64: string; extension: "png" | "jpeg" } | null {
  const parsed = validateLogoDataUrl(dataUrl);
  if (!parsed.valid || !parsed.base64 || !parsed.extension) return null;
  return { base64: parsed.base64, extension: parsed.extension };
}

const WARN_BG = "FFFEF3C7";
const WARN_TEXT = "FF92400E";

function styleMissingInputRow(ws: ExcelJS.Worksheet, rowIdx: number, colCount: number): void {
  const row = ws.getRow(rowIdx);
  for (let c = 1; c <= colCount; c++) {
    const cell = row.getCell(c);
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: WARN_BG } };
    cell.font = { name: "Calibri", size: 9.5, bold: c === 3 || c === 7 || c === 9, color: { argb: WARN_TEXT } };
  }
}

async function applySheetProtection(
  ws: ExcelJS.Worksheet,
  unlockedAddresses: string[],
  password = ""
): Promise<void> {
  const unlockedSet = new Set(unlockedAddresses);
  ws.eachRow((row) => {
    row.eachCell((cell) => {
      const addr = cell.address;
      if (unlockedSet.has(addr)) {
        cell.protection = { locked: false };
      } else {
        cell.protection = { locked: true };
      }
    });
  });
  for (const addr of unlockedSet) {
    ws.getCell(addr).protection = { locked: false };
  }
  await ws.protect(password, {
    selectLockedCells: true,
    selectUnlockedCells: true,
    formatCells: false,
    formatColumns: true,
    formatRows: true,
    insertRows: false,
    deleteRows: false,
    sort: false,
    autoFilter: false,
  });
}

function resolveTemplateKey(mode: ExcelExportMode): ExportTemplateKey {
  if (mode === "STANDARD") return "LICITACAO_CAIXA";
  return mode;
}

async function downloadWorkbook(wb: ExcelJS.Workbook, fileName: string): Promise<void> {
  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], {
    type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = fileName;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function buildBudgetWorkbook(
  rawBudget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: ExcelExportOptions = {}
): Promise<ExcelJS.Workbook> {
  const ExcelJSMod = await loadExcelJS();
  const mode: ExcelExportMode = options.mode ?? "LICITACAO_CAIXA";
  const templateKey = resolveTemplateKey(mode);
  const templateSpec = EXPORT_TEMPLATES[templateKey];
  const protectFormulas =
    options.protectFormulas ??
    (mode === "STANDARD" ? false : templateSpec.defaultProtectFormulas);
  const protectionPassword = options.protectionPassword ?? "";

  const isFilteredByStages =
    Array.isArray(options.selectedStageIds) && options.selectedStageIds.length > 0;
  const budget = buildExportBudgetSlice(rawBudget, options.selectedStageIds);
  const meta = resolveExportHeaderMeta(budget, company);
  const encMeta = resolveEncargosExportMeta(budget);

  const wb = new ExcelJSMod.Workbook();
  wb.creator = meta.empresaRazaoSocial;
  wb.created = new Date();
  wb.modified = new Date();

  const engine = evaluateBudgetEngine(budget, bases);
  const summary = engine.summary;
  const rounding = getBudgetRounding(budget);
  const abcInputs = engine.abcInputs;
  const abcServices = engine.abcServices;
  const schedule = calculateSchedule(budget);
  const bdiStdCalc = engine.bdi.standard;
  const bdiDiffCalc = engine.bdi.differentiated;
  const encTotals = engine.encargos.totals ?? calculateEncargosTotals(budget.encargos);

  // =========================================================================
  // MODO DEDICADO: RELATÓRIO DE COMPOSIÇÕES DE CUSTOS UNITÁRIOS (CPU)
  // =========================================================================
  if (mode === "COMPOSICOES_CPU") {
    const wsCpuResumo = wb.addWorksheet("Resumo CPU");
    const wsCpu = wb.addWorksheet("Composições (CPU)");

    styleBannerRow(
      wsCpuResumo,
      1,
      6,
      "RELATÓRIO DE COMPOSIÇÕES DE CUSTOS UNITÁRIOS (CPU)",
      `Obra: ${meta.obraNome} • Contratante: ${meta.contratante}${meta.processoLicitacao ? " • Processo/Edital: " + meta.processoLicitacao : ""}`
    );

    const logoParsedCpu = parseLogoDataUrl(company.logoDataUrl);
    if (logoParsedCpu) {
      try {
        const imageId = wb.addImage({
          base64: logoParsedCpu.base64,
          extension: logoParsedCpu.extension,
        });
        wsCpuResumo.addImage(imageId, {
          tl: { col: 4.8, row: 1.1 },
          ext: { width: 110, height: 48 },
        });
      } catch {
        // Ignore invalid image data gracefully
      }
    }

    const cpuMetaRows: ExcelJS.CellValue[][] = [
      ["Empresa", meta.empresaRazaoSocial, "CNPJ", meta.empresaCnpj],
      ["Obra", meta.obraNome, "Contratante", meta.contratanteDoc ? `${meta.contratante} (${meta.contratanteDoc})` : meta.contratante],
      ["Local / Endereço", meta.obraLocal, "Edital / Processo", meta.processoLicitacao || "—"],
      ["Responsável Técnico", meta.responsavelTitulo ? `${meta.responsavelNome} (${meta.responsavelTitulo})` : meta.responsavelNome, "CREA / CAU", meta.creaCau || "—"],
      ["ART / RRT", meta.artRrt || "—", "Base / Referência", meta.baseReferencia],
      ["Escopo", isFilteredByStages ? `Etapas selecionadas (${summary.flatStages.length})` : "Orçamento completo", "Total de Composições", engine.compositionStats.total],
      ["Completas (COMPLETE)", engine.compositionStats.complete, "Parciais (PARTIAL)", engine.compositionStats.partial],
      ["Sem Custo / Sem Analítico", engine.compositionStats.noCost + engine.compositionStats.noAnalytic, "Inválidas / Cíclicas", engine.compositionStats.invalid + engine.compositionStats.cyclic],
    ];
    cpuMetaRows.forEach((vals, idx) => {
      const r = 3 + idx;
      wsCpuResumo.getRow(r).values = vals;
      styleDataRow(wsCpuResumo, r, 6, idx % 2 === 1 ? "zebra" : "normal", [2, 4]);
      wsCpuResumo.getCell(r, 1).font = { name: "Calibri", size: 9.5, bold: true, color: { argb: NAVY_DARK } };
      wsCpuResumo.getCell(r, 3).font = { name: "Calibri", size: 9.5, bold: true, color: { argb: NAVY_DARK } };
    });
    configureSheetPrint(wsCpuResumo, "portrait", 2, [26, 38, 22, 30, 14, 14]);

    styleBannerRow(
      wsCpu,
      1,
      9,
      "PLANILHA ANALÍTICA — COMPOSIÇÕES DE CUSTOS UNITÁRIOS (CPU)",
      `Obra: ${meta.obraNome} • Base: ${meta.baseReferencia} • Insumos sem preço destacados em amarelo`
    );
    wsCpu.getRow(3).values = [
      "Composição / Item",
      "Tipo",
      "Código",
      "Descrição",
      "Und",
      "Coeficiente",
      "Preço Unit. (R$)",
      "Custo Total (R$)",
      "Integridade / Status",
    ];
    styleHeaderRow(wsCpu, 3, 9);

    const cpuUnlocked: string[] = [];
    let cRow = 4;
    const seenKeys = new Set<string>();
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        if (ci.item.kind !== "COMPOSICAO") continue;
        const key = `${ci.item.source_key}||${ci.item.reference_key}||${ci.item.code}`;
        if (seenKeys.has(key)) continue;
        seenKeys.add(key);

        const base = bases.find((b) => b.source_key === ci.item.source_key);
        const tree =
          engine.compositions[ci.item.id] ??
          (base
            ? resolveCompositionTree(base, ci.item.code, ci.item.reference_key, ci.item.region, ci.item.regime)
            : null);

        const headerRow = cRow++;
        const statusLabel = tree
          ? getCompositionIntegrityLabel(tree.integrityStatus)
          : "SEM ANALÍTICO";
        wsCpu.getRow(headerRow).values = [
          `${ci.item.source_key.toUpperCase()} ${ci.item.code}`,
          "COMPOSICAO",
          ci.item.code,
          ci.item.description,
          ci.item.unit,
          1,
          ci.effectiveUnitPrice ? ci.effectiveUnitPrice.toNumber() : 0,
          ci.effectiveUnitPrice ? ci.effectiveUnitPrice.toNumber() : 0,
          statusLabel,
        ];
        styleDataRow(wsCpu, headerRow, 9, "stage", [4, 9]);
        wsCpu.getCell(`F${headerRow}`).numFmt = FMT_COEF;
        wsCpu.getCell(`G${headerRow}`).numFmt = FMT_BRL;
        wsCpu.getCell(`H${headerRow}`).numFmt = FMT_BRL;

        if (tree && tree.nodes.length > 0) {
          const childStart = cRow;
          tree.nodes.forEach((node, idx) => {
            const r = cRow++;
            const coef = d(node.item.coefficient).toNumber();
            const hasPrice = node.unitCost !== null;
            const up = node.unitCost ? node.unitCost.toNumber() : 0;
            const tot = node.partialCost.toNumber();
            wsCpu.getRow(r).values = [
              "",
              node.item.item_type,
              node.item.item_code,
              node.item.description,
              node.item.unit,
              coef,
              up,
              tot,
              hasPrice ? "OK" : "SEM PREÇO",
            ];
            styleDataRow(wsCpu, r, 9, idx % 2 === 1 ? "zebra" : "normal", [4]);
            if (!hasPrice) {
              styleMissingInputRow(wsCpu, r, 9);
            }
            wsCpu.getCell(`F${r}`).numFmt = FMT_COEF;
            wsCpu.getCell(`G${r}`).numFmt = FMT_BRL;
            setFormula(wsCpu, `H${r}`, `ROUND(F${r}*G${r},4)`, tot, FMT_BRL);
            cpuUnlocked.push(`F${r}`, `G${r}`);
          });
          const childEnd = cRow - 1;
          if (childEnd >= childStart) {
            setFormula(wsCpu, `H${headerRow}`, `SUM(H${childStart}:H${childEnd})`, tree.calculatedUnitCost.toNumber(), FMT_BRL);
            setFormula(wsCpu, `G${headerRow}`, `H${headerRow}`, tree.calculatedUnitCost.toNumber(), FMT_BRL);
          }
        }
        cRow++;
      }
    }
    configureSheetPrint(wsCpu, "landscape", 3, [18, 12, 12, 46, 7, 12, 16, 16, 22]);

    if (protectFormulas) {
      await applySheetProtection(wsCpuResumo, [], protectionPassword);
      await applySheetProtection(wsCpu, cpuUnlocked, protectionPassword);
    }
    return wb;
  }

  // Create sheets in template-appropriate order
  const resumoSheetName =
    mode === "PROPOSTA_COMERCIAL"
      ? "Proposta Comercial"
      : mode === "STANDARD"
        ? "Resumo"
        : "Capa e Resumo";

  const wsResumo = wb.addWorksheet(resumoSheetName);
  const wsSint = wb.addWorksheet("Sintético");
  const wsAna = mode === "PROPOSTA_COMERCIAL" ? null : wb.addWorksheet("Analítico (CPU)");
  const wsBdi = wb.addWorksheet("BDI (TCU)");
  const wsEnc = mode === "PROPOSTA_COMERCIAL" ? null : wb.addWorksheet("Encargos Sociais");
  const wsAbcIn = mode === "PROPOSTA_COMERCIAL" ? null : wb.addWorksheet("Curva ABC Insumos");
  const wsAbcSv = mode === "PROPOSTA_COMERCIAL" ? null : wb.addWorksheet("Curva ABC Serviços");
  const wsSched = wb.addWorksheet("Cronograma");
  const wsMem = wb.addWorksheet("Memória de Cálculo");
  const wsMd = mode === "PROPOSTA_COMERCIAL" ? null : wb.addWorksheet("Memorial Descritivo");
  const wsMed =
    mode !== "PROPOSTA_COMERCIAL" && budget.measurements.length > 0
      ? wb.addWorksheet("Medições")
      : null;
  const wsManual =
    mode === "LEI_14133" || engine.manualPrices.items.length > 0
      ? wb.addWorksheet("Precos_Manuais")
      : null;

  // =========================================================================
  // 1. SINTÉTICO (populate first so we know exact totalRow for cross-sheet links)
  // =========================================================================
  const sintHeader = [
    "Item",
    "Fonte",
    "Referência",
    "UF",
    "Regime",
    "Código",
    "Descrição",
    "Und",
    "Qtd",
    "Status Preço",
    "Preço Unit. s/ BDI",
    "BDI (%)",
    "Preço Unit. c/ BDI",
    "Total s/ BDI",
    "Total c/ BDI",
    "Peso (%)",
  ];

  const sintBannerTitle =
    mode === "LEI_14133"
      ? "PLANILHA ORÇAMENTÁRIA SINTÉTICA — ORÇAMENTO ESTIMADO (LEI Nº 14.133/2021)"
      : mode === "PROPOSTA_COMERCIAL"
        ? "PLANILHA ORÇAMENTÁRIA SINTÉTICA — PROPOSTA COMERCIAL"
        : mode === "LICITACAO_CAIXA"
          ? "PLANILHA ORÇAMENTÁRIA SINTÉTICA — PADRÃO LICITAÇÃO (CAIXA / TCU)"
          : "PLANILHA ORÇAMENTÁRIA SINTÉTICA";
  styleBannerRow(
    wsSint,
    1,
    16,
    sintBannerTitle,
    `Obra: ${meta.obraNome}  •  Contratante: ${meta.contratante}${meta.processoLicitacao ? "  •  Edital/Processo: " + meta.processoLicitacao : ""}  •  Base: ${meta.baseReferencia}${isFilteredByStages ? "  •  [EXPORTAÇÃO POR ETAPAS SELECIONADAS]" : ""}`
  );
  const sintUnlockedCells: string[] = [];
  wsSint.getRow(3).height = 8;
  wsSint.getRow(4).values = sintHeader;
  styleHeaderRow(wsSint, 4, 16);

  const stageExcelRow = new Map<string, number>();
  const stageChildItemRows = new Map<string, number[]>();
  const stageDirectSubstageRows = new Map<string, number[]>();
  let sintRowCursor = 5;

  for (const st of summary.flatStages) {
    const rowNum = sintRowCursor++;
    stageExcelRow.set(st.stage.id, rowNum);
    stageChildItemRows.set(st.stage.id, []);
    stageDirectSubstageRows.set(st.stage.id, []);
    if (st.stage.parentId) {
      const siblings = stageDirectSubstageRows.get(st.stage.parentId) ?? [];
      siblings.push(rowNum);
      stageDirectSubstageRows.set(st.stage.parentId, siblings);
    }

    wsSint.getRow(rowNum).values = [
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
    ];
    styleDataRow(wsSint, rowNum, 16, st.stage.parentId ? "substage" : "stage", [7]);

    let itemIdxInStage = 0;
    for (const ci of st.items) {
      const itemRowNum = sintRowCursor++;
      stageChildItemRows.get(st.stage.id)!.push(itemRowNum);

      const meta = getPriceStatusMeta(
        ci.effectivePriceStatus,
        ci.effectiveUnitPrice?.toString() ?? null
      );
      wsSint.getRow(itemRowNum).values = [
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
      ];
      styleDataRow(wsSint, itemRowNum, 16, itemIdxInStage % 2 === 1 ? "zebra" : "normal", [7]);
      itemIdxInStage++;
    }
  }

  const sintTotalRow = sintRowCursor++;
  wsSint.getRow(sintTotalRow).values = [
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
  ];
  styleDataRow(wsSint, sintTotalRow, 16, "total", [7]);

  const sintBdiRow = sintRowCursor++;
  wsSint.getRow(sintBdiRow).values = [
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
  ];
  styleDataRow(wsSint, sintBdiRow, 16, "substage", [7]);

  // Inject native Excel formulas into Sintético
  for (const st of summary.flatStages) {
    const sRow = stageExcelRow.get(st.stage.id)!;
    const itemRows = stageChildItemRows.get(st.stage.id) ?? [];
    const subRows = stageDirectSubstageRows.get(st.stage.id) ?? [];

    for (let idx = 0; idx < st.items.length; idx++) {
      const ci = st.items[idx];
      const r = itemRows[idx];
      const upDec = rounding.unitPriceDecimals;
      const totDec = rounding.totalDecimals;
      const roundFn = rounding.mode === "DOWN" ? "ROUNDDOWN" : rounding.mode === "UP" ? "ROUNDUP" : "ROUND";

      wsSint.getCell(`I${r}`).numFmt = FMT_NUM;
      wsSint.getCell(`K${r}`).numFmt = FMT_BRL;
      wsSint.getCell(`L${r}`).numFmt = FMT_NUM;
      sintUnlockedCells.push(`I${r}`, `K${r}`);

      setFormula(wsSint, `M${r}`, `${roundFn}(K${r}*(1+L${r}/100),${upDec})`, ci.unitPriceWithBdi ? ci.unitPriceWithBdi.toNumber() : 0, FMT_BRL);
      setFormula(wsSint, `N${r}`, `${roundFn}(I${r}*K${r},${totDec})`, ci.totalWithoutBdi.toNumber(), FMT_BRL);
      setFormula(wsSint, `O${r}`, `${roundFn}(I${r}*M${r},${totDec})`, ci.totalWithBdi.toNumber(), FMT_BRL);
      setFormula(wsSint, `P${r}`, `IF($O$${sintTotalRow}=0,0,O${r}/$O$${sintTotalRow})`, ci.weightPercent.div(100).toNumber(), FMT_PCT);
    }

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
    setFormula(wsSint, `P${sRow}`, `IF($O$${sintTotalRow}=0,0,O${sRow}/$O$${sintTotalRow})`, st.weightPercent.div(100).toNumber(), FMT_PCT);
  }

  const rootStageRows = summary.stagesTree
    .map((st) => stageExcelRow.get(st.stage.id))
    .filter((n): n is number => n !== undefined);

  if (rootStageRows.length > 0) {
    setFormula(wsSint, `N${sintTotalRow}`, `SUM(${rootStageRows.map((r) => `N${r}`).join(",")})`, summary.totalWithoutBdi.toNumber(), FMT_BRL);
    setFormula(wsSint, `O${sintTotalRow}`, `SUM(${rootStageRows.map((r) => `O${r}`).join(",")})`, summary.totalWithBdi.toNumber(), FMT_BRL);
  }
  setFormula(wsSint, `P${sintTotalRow}`, `IF(O${sintTotalRow}=0,0,1)`, 1, FMT_PCT);
  setFormula(wsSint, `O${sintBdiRow}`, `O${sintTotalRow}-N${sintTotalRow}`, summary.totalBdi.toNumber(), FMT_BRL);

  configureSheetPrint(wsSint, "landscape", 4, [
    10, 12, 14, 6, 16, 12, 50, 7, 11, 15, 16, 9, 16, 16, 16, 10,
  ]);

  // =========================================================================
  // 2. BDI (TCU 2622/2013) with native TCU formula
  // =========================================================================
  styleBannerRow(
    wsBdi,
    1,
    4,
    "COMPOSIÇÃO DO BDI — ACÓRDÃO TCU Nº 2622/2013",
    "Fórmula Oficial: BDI = (((1 + AC + S + R + G) × (1 + DF) × (1 + L)) / (1 - I)) - 1"
  );
  wsBdi.getRow(3).height = 8;
  wsBdi.getRow(4).values = ["Parâmetro", "Sigla", "BDI Padrão", "BDI Diferenciado"];
  styleHeaderRow(wsBdi, 4, 4);

  const bdiData: Array<[string, string, number, number]> = [
    ["Administração Central", "AC", d(budget.bdiParams.ac).div(100).toNumber(), d(budget.bdiDiffParams.ac).div(100).toNumber()],
    ["Seguro e Garantia", "S+G", d(budget.bdiParams.sg).div(100).toNumber(), d(budget.bdiDiffParams.sg).div(100).toNumber()],
    ["Risco", "R", d(budget.bdiParams.r).div(100).toNumber(), d(budget.bdiDiffParams.r).div(100).toNumber()],
    ["Despesas Financeiras", "DF", d(budget.bdiParams.df).div(100).toNumber(), d(budget.bdiDiffParams.df).div(100).toNumber()],
    ["Lucro", "L", d(budget.bdiParams.l).div(100).toNumber(), d(budget.bdiDiffParams.l).div(100).toNumber()],
    ["PIS", "PIS", d(budget.bdiParams.pis).div(100).toNumber(), d(budget.bdiDiffParams.pis).div(100).toNumber()],
    ["COFINS", "COFINS", d(budget.bdiParams.cofins).div(100).toNumber(), d(budget.bdiDiffParams.cofins).div(100).toNumber()],
    ["ISS", "ISS", d(budget.bdiParams.iss).div(100).toNumber(), d(budget.bdiDiffParams.iss).div(100).toNumber()],
    ["CPRB (Desoneração)", "CPRB", d(budget.bdiParams.cprb).div(100).toNumber(), d(budget.bdiDiffParams.cprb).div(100).toNumber()],
    ["Total de Tributos (I)", "I", bdiStdCalc.totalTributosPercent.div(100).toNumber(), bdiDiffCalc.totalTributosPercent.div(100).toNumber()],
    ["BDI CALCULADO (TCU 2622/2013)", "BDI", bdiStdCalc.bdiPercent.div(100).toNumber(), bdiDiffCalc.bdiPercent.div(100).toNumber()],
    ["BDI APLICADO NA PLANILHA", "ADOTADO", d(budget.bdiPadrao).div(100).toNumber(), d(budget.bdiDiferenciado).div(100).toNumber()],
  ];

  bdiData.forEach((vals, idx) => {
    const r = 5 + idx;
    wsBdi.getRow(r).values = vals;
    const variant = r === 15 ? "total" : r === 14 || r === 16 ? "stage" : idx % 2 === 1 ? "zebra" : "normal";
    styleDataRow(wsBdi, r, 4, variant);
    wsBdi.getCell(`C${r}`).numFmt = FMT_PCT;
    wsBdi.getCell(`D${r}`).numFmt = FMT_PCT;
  });

  setFormula(wsBdi, "C14", "SUM(C10:C13)", bdiStdCalc.totalTributosPercent.div(100).toNumber(), FMT_PCT);
  setFormula(wsBdi, "D14", "SUM(D10:D13)", bdiDiffCalc.totalTributosPercent.div(100).toNumber(), FMT_PCT);
  setFormula(wsBdi, "C15", "(((1+C5+C6+C7)*(1+C8)*(1+C9))/(1-C14))-1", bdiStdCalc.bdiPercent.div(100).toNumber(), FMT_PCT);
  setFormula(wsBdi, "D15", "(((1+D5+D6+D7)*(1+D8)*(1+D9))/(1-D14))-1", bdiDiffCalc.bdiPercent.div(100).toNumber(), FMT_PCT);

  wsBdi.getRow(18).values = ["Tipo de Obra (Referência TCU)", bdiStdCalc.range?.label ?? budget.bdiParams.obraType];
  wsBdi.getRow(19).values = [
    "Faixa TCU — Mínimo / Médio / Máximo",
    bdiStdCalc.range ? `${bdiStdCalc.range.q1}% / ${bdiStdCalc.range.medio}% / ${bdiStdCalc.range.q3}%` : "N/D",
  ];
  wsBdi.getRow(20).values = [
    "Validação Matemática (Motor Único)",
    engine.bdi.isValid ? "VÁLIDO" : "INVÁLIDO",
    bdiStdCalc.valid ? "Padrão OK" : (bdiStdCalc.errors[0]?.message ?? "Erro"),
    bdiDiffCalc.valid ? "Diferenciado OK" : (bdiDiffCalc.errors[0]?.message ?? "Erro"),
  ];
  styleDataRow(wsBdi, 18, 4, "substage");
  styleDataRow(wsBdi, 19, 4, "normal");
  styleDataRow(wsBdi, 20, 4, "zebra", [3, 4]);
  configureSheetPrint(wsBdi, "portrait", 4, [36, 14, 18, 20]);

  const bdiUnlockedCells: string[] = [];
  for (let r = 5; r <= 13; r++) {
    bdiUnlockedCells.push(`C${r}`, `D${r}`);
  }
  bdiUnlockedCells.push("C16", "D16");

  // =========================================================================
  // 3. CAPA / RESUMO (links natively to Sintético and BDI + optional company logo)
  // =========================================================================
  const resumoTitle =
    mode === "LEI_14133"
      ? "FOLHA DE ROSTO — LICITAÇÃO PÚBLICA (LEI Nº 14.133/2021)"
      : mode === "PROPOSTA_COMERCIAL"
        ? "PROPOSTA COMERCIAL — RESUMO EXECUTIVO"
        : mode === "LICITACAO_CAIXA"
          ? "FOLHA DE ROSTO — PACOTE DE LICITAÇÃO (CAIXA / TCU)"
          : "ORÇAMENTO DE OBRA — RESUMO EXECUTIVO";
  styleBannerRow(wsResumo, 1, 6, resumoTitle);

  const logoParsed = parseLogoDataUrl(company.logoDataUrl);
  if (logoParsed) {
    try {
      const imageId = wb.addImage({
        base64: logoParsed.base64,
        extension: logoParsed.extension,
      });
      wsResumo.addImage(imageId, {
        tl: { col: 4.9, row: 1.1 },
        ext: { width: 110, height: 48 },
      });
    } catch {
      // Ignore invalid image data gracefully
    }
  }

  const metaRows: ExcelJS.CellValue[][] = [
    ["Empresa", meta.empresaRazaoSocial, "CNPJ", meta.empresaCnpj],
    ["Obra", meta.obraNome, "Contratante", meta.contratanteDoc ? `${meta.contratante} (${meta.contratanteDoc})` : meta.contratante],
    ["Local / Endereço", meta.obraLocal, "Área Construída (m²)", d(budget.areaM2).toNumber()],
    ["Responsável Técnico", meta.responsavelTitulo ? `${meta.responsavelNome} — ${meta.responsavelTitulo}` : meta.responsavelNome, "CREA/CAU • ART/RRT", [meta.creaCau, meta.artRrt ? `ART/RRT: ${meta.artRrt}` : ""].filter(Boolean).join(" • ") || "—"],
    ["Base / Referência", `${budget.defaultSourceKey.toUpperCase()} (${budget.defaultReferenceKey})`, "Edital / Processo", meta.processoLicitacao || "—"],
    ["UF / Regime", `${budget.defaultRegion} • ${budget.defaultRegime}`, "Modelo / Escopo", `${templateSpec.shortLabel}${isFilteredByStages ? " (Etapas selecionadas)" : ""}`],
    ["BDI Padrão (%)", d(budget.bdiPadrao).div(100).toNumber(), "BDI Diferenciado (%)", d(budget.bdiDiferenciado).div(100).toNumber()],
  ];
  metaRows.forEach((vals, idx) => {
    const r = 2 + idx;
    wsResumo.getRow(r).values = vals;
    styleDataRow(wsResumo, r, 6, idx % 2 === 1 ? "zebra" : "normal", [2, 4]);
    wsResumo.getCell(r, 1).font = { name: "Calibri", size: 9.5, bold: true, color: { argb: NAVY_DARK } };
    wsResumo.getCell(r, 3).font = { name: "Calibri", size: 9.5, bold: true, color: { argb: NAVY_DARK } };
  });
  wsResumo.getCell("D4").numFmt = FMT_NUM;
  setFormula(wsResumo, "B8", "'BDI (TCU)'!C16", d(budget.bdiPadrao).div(100).toNumber(), FMT_PCT);
  setFormula(wsResumo, "D8", "'BDI (TCU)'!D16", d(budget.bdiDiferenciado).div(100).toNumber(), FMT_PCT);

  wsResumo.getRow(9).height = 8;
  wsResumo.mergeCells(10, 1, 10, 6);
  wsResumo.getCell(10, 1).value = "INDICADORES FINANCEIROS CONSOLIDADOS (FÓRMULAS VINCULADAS)";
  styleHeaderRow(wsResumo, 10, 6);

  const indRows: Array<[string, number]> = [
    ["Total Sem BDI (R$)", summary.totalWithoutBdi.toNumber()],
    ["Total de BDI (R$)", summary.totalBdi.toNumber()],
    ["VALOR GLOBAL COM BDI (R$)", summary.totalWithBdi.toNumber()],
    ["Custo / m² Sem BDI (R$)", summary.costPerM2WithoutBdi.toNumber()],
    ["Custo / m² Com BDI (R$)", summary.costPerM2WithBdi.toNumber()],
    ["Itens sem preço na base", summary.missingPriceCount],
  ];
  indRows.forEach((vals, idx) => {
    const r = 11 + idx;
    wsResumo.getRow(r).values = vals;
    styleDataRow(wsResumo, r, 6, r === 13 ? "total" : idx % 2 === 1 ? "zebra" : "normal");
  });
  setFormula(wsResumo, "B11", `'Sintético'!N${sintTotalRow}`, summary.totalWithoutBdi.toNumber(), FMT_BRL);
  setFormula(wsResumo, "B12", "B13-B11", summary.totalBdi.toNumber(), FMT_BRL);
  setFormula(wsResumo, "B13", `'Sintético'!O${sintTotalRow}`, summary.totalWithBdi.toNumber(), FMT_BRL);
  setFormula(wsResumo, "B14", "IF(D4=0,0,B11/D4)", summary.costPerM2WithoutBdi.toNumber(), FMT_BRL);
  setFormula(wsResumo, "B15", "IF(D4=0,0,B13/D4)", summary.costPerM2WithBdi.toNumber(), FMT_BRL);

  wsResumo.getRow(17).height = 8;
  wsResumo.getRow(18).values = ["RESUMO POR ETAPA", "Descrição", "Subtotal s/ BDI (R$)", "BDI (R$)", "Subtotal c/ BDI (R$)", "Peso (%)"];
  styleHeaderRow(wsResumo, 18, 6);

  const resumoStageStartRow = 19;
  summary.stagesTree.forEach((st, idx) => {
    const r = resumoStageStartRow + idx;
    wsResumo.getRow(r).values = [
      st.codePath,
      st.stage.name,
      st.subtotalWithoutBdi.toNumber(),
      st.subtotalBdi.toNumber(),
      st.subtotalWithBdi.toNumber(),
      st.weightPercent.div(100).toNumber(),
    ];
    styleDataRow(wsResumo, r, 6, idx % 2 === 1 ? "zebra" : "normal", [2]);
    const sRow = stageExcelRow.get(st.stage.id);
    if (sRow) {
      setFormula(wsResumo, `C${r}`, `'Sintético'!N${sRow}`, st.subtotalWithoutBdi.toNumber(), FMT_BRL);
      setFormula(wsResumo, `D${r}`, `E${r}-C${r}`, st.subtotalBdi.toNumber(), FMT_BRL);
      setFormula(wsResumo, `E${r}`, `'Sintético'!O${sRow}`, st.subtotalWithBdi.toNumber(), FMT_BRL);
    }
  });
  const resumoStageEndRow = resumoStageStartRow + summary.stagesTree.length - 1;
  const resumoTotalRow = resumoStageEndRow + 1;
  wsResumo.getRow(resumoTotalRow).values = [
    "",
    "TOTAL GERAL",
    summary.totalWithoutBdi.toNumber(),
    summary.totalBdi.toNumber(),
    summary.totalWithBdi.toNumber(),
    1,
  ];
  styleDataRow(wsResumo, resumoTotalRow, 6, "total");

  summary.stagesTree.forEach((st, idx) => {
    const r = resumoStageStartRow + idx;
    setFormula(wsResumo, `F${r}`, `IF($E$${resumoTotalRow}=0,0,E${r}/$E$${resumoTotalRow})`, st.weightPercent.div(100).toNumber(), FMT_PCT);
  });
  if (summary.stagesTree.length > 0) {
    setFormula(wsResumo, `C${resumoTotalRow}`, `SUM(C${resumoStageStartRow}:C${resumoStageEndRow})`, summary.totalWithoutBdi.toNumber(), FMT_BRL);
    setFormula(wsResumo, `D${resumoTotalRow}`, `SUM(D${resumoStageStartRow}:D${resumoStageEndRow})`, summary.totalBdi.toNumber(), FMT_BRL);
    setFormula(wsResumo, `E${resumoTotalRow}`, `SUM(E${resumoStageStartRow}:E${resumoStageEndRow})`, summary.totalWithBdi.toNumber(), FMT_BRL);
    setFormula(wsResumo, `F${resumoTotalRow}`, `SUM(F${resumoStageStartRow}:F${resumoStageEndRow})`, 1, FMT_PCT);
  }
  let footerRow = resumoTotalRow + 2;
  wsResumo.mergeCells(footerRow, 1, footerRow, 6);
  wsResumo.getCell(footerRow, 1).value = templateSpec.declarationTitle.toUpperCase();
  styleHeaderRow(wsResumo, footerRow, 6);
  footerRow++;

  wsResumo.mergeCells(footerRow, 1, footerRow, 6);
  wsResumo.getCell(footerRow, 1).value = templateSpec.declarationText;
  styleDataRow(wsResumo, footerRow, 6, "normal", [1]);
  wsResumo.getRow(footerRow).height = 34;
  footerRow += 2;

  wsResumo.mergeCells(footerRow, 1, footerRow, 3);
  wsResumo.mergeCells(footerRow, 4, footerRow, 6);
  wsResumo.getCell(footerRow, 1).value = "________________________________________";
  wsResumo.getCell(footerRow, 4).value = "________________________________________";
  wsResumo.getCell(footerRow, 1).alignment = { horizontal: "center", vertical: "middle" };
  wsResumo.getCell(footerRow, 4).alignment = { horizontal: "center", vertical: "middle" };
  footerRow++;

  wsResumo.mergeCells(footerRow, 1, footerRow, 3);
  wsResumo.mergeCells(footerRow, 4, footerRow, 6);
  wsResumo.getCell(footerRow, 1).value = meta.responsavelNome;
  wsResumo.getCell(footerRow, 4).value = meta.contratante;
  wsResumo.getCell(footerRow, 1).font = { name: "Calibri", size: 9.5, bold: true, color: { argb: NAVY_DARK } };
  wsResumo.getCell(footerRow, 4).font = { name: "Calibri", size: 9.5, bold: true, color: { argb: NAVY_DARK } };
  wsResumo.getCell(footerRow, 1).alignment = { horizontal: "center", vertical: "middle" };
  wsResumo.getCell(footerRow, 4).alignment = { horizontal: "center", vertical: "middle" };
  footerRow++;

  wsResumo.mergeCells(footerRow, 1, footerRow, 3);
  wsResumo.mergeCells(footerRow, 4, footerRow, 6);
  wsResumo.getCell(footerRow, 1).value = [
    meta.responsavelTitulo,
    meta.creaCau,
    meta.artRrt ? `ART/RRT: ${meta.artRrt}` : "",
  ]
    .filter(Boolean)
    .join(" • ") || "Responsável Técnico";
  wsResumo.getCell(footerRow, 4).value = meta.contratanteDoc
    ? `Contratante • ${meta.contratanteDoc}`
    : "Contratante / Aprovação";
  wsResumo.getCell(footerRow, 1).font = { name: "Calibri", size: 8.5, color: { argb: "FF475569" } };
  wsResumo.getCell(footerRow, 4).font = { name: "Calibri", size: 8.5, color: { argb: "FF475569" } };
  wsResumo.getCell(footerRow, 1).alignment = { horizontal: "center", vertical: "middle" };
  wsResumo.getCell(footerRow, 4).alignment = { horizontal: "center", vertical: "middle" };

  configureSheetPrint(wsResumo, "portrait", 1, [26, 40, 22, 22, 22, 14]);

  // =========================================================================
  // 4. ANALÍTICO (CPU) with native coefficient * price, SUM formulas & integrity status
  // =========================================================================
  const anaUnlockedCells: string[] = [];
  if (wsAna) {
    styleBannerRow(
      wsAna,
      1,
      9,
      "PLANILHA ORÇAMENTÁRIA ANALÍTICA — COMPOSIÇÕES DE PREÇO UNITÁRIO (CPU)",
      `Obra: ${meta.obraNome} • Completas: ${engine.compositionStats.complete} • Parciais: ${engine.compositionStats.partial}`
    );
    wsAna.getRow(3).values = [
      "Composição / Item",
      "Tipo",
      "Código",
      "Descrição",
      "Und",
      "Coeficiente",
      "Preço Unit. (R$)",
      "Custo Total (R$)",
      "Integridade",
    ];
    styleHeaderRow(wsAna, 3, 9);

    let anaRow = 4;
    const seenCompKeys = new Set<string>();
    for (const st of summary.flatStages) {
      for (const ci of st.items) {
        if (ci.item.kind !== "COMPOSICAO") continue;
        const key = `${ci.item.source_key}||${ci.item.reference_key}||${ci.item.code}`;
        if (seenCompKeys.has(key)) continue;
        seenCompKeys.add(key);

        const base = bases.find((b) => b.source_key === ci.item.source_key);
        const tree =
          engine.compositions[ci.item.id] ??
          (base
            ? resolveCompositionTree(base, ci.item.code, ci.item.reference_key, ci.item.region, ci.item.regime)
            : null);
        if (!tree) continue;

        const headerRow = anaRow++;
        wsAna.getRow(headerRow).values = [
          `${ci.item.source_key.toUpperCase()} ${ci.item.code}`,
          "COMPOSICAO",
          ci.item.code,
          ci.item.description,
          ci.item.unit,
          1,
          ci.effectiveUnitPrice ? ci.effectiveUnitPrice.toNumber() : 0,
          ci.effectiveUnitPrice ? ci.effectiveUnitPrice.toNumber() : 0,
          getCompositionIntegrityLabel(tree.integrityStatus),
        ];
        styleDataRow(wsAna, headerRow, 9, "stage", [4, 9]);

        const childStart = anaRow;
        tree.nodes.forEach((node, idx) => {
          const r = anaRow++;
          const coef = d(node.item.coefficient).toNumber();
          const hasPrice = node.unitCost !== null;
          const up = node.unitCost ? node.unitCost.toNumber() : 0;
          const tot = node.partialCost.toNumber();
          wsAna.getRow(r).values = [
            "",
            node.item.item_type,
            node.item.item_code,
            node.item.description,
            node.item.unit,
            coef,
            up,
            tot,
            hasPrice ? "OK" : "SEM PREÇO",
          ];
          styleDataRow(wsAna, r, 9, idx % 2 === 1 ? "zebra" : "normal", [4]);
          if (!hasPrice) {
            styleMissingInputRow(wsAna, r, 9);
          }
          wsAna.getCell(`F${r}`).numFmt = FMT_COEF;
          wsAna.getCell(`G${r}`).numFmt = FMT_BRL;
          setFormula(wsAna, `H${r}`, `ROUND(F${r}*G${r},4)`, tot, FMT_BRL);
          anaUnlockedCells.push(`F${r}`, `G${r}`);
        });
        const childEnd = anaRow - 1;
        if (childEnd >= childStart) {
          setFormula(wsAna, `H${headerRow}`, `SUM(H${childStart}:H${childEnd})`, tree.calculatedUnitCost.toNumber(), FMT_BRL);
          setFormula(wsAna, `G${headerRow}`, `H${headerRow}`, tree.calculatedUnitCost.toNumber(), FMT_BRL);
        }
        anaRow++;
      }
    }
    configureSheetPrint(wsAna, "landscape", 3, [18, 12, 12, 46, 7, 12, 16, 16, 22]);
  }

  // =========================================================================
  // 5. ENCARGOS SOCIAIS (with native SUM per group, UF/vigência/fonte & grand total)
  // =========================================================================
  const encUnlockedCells: string[] = [];
  if (wsEnc) {
    styleBannerRow(
      wsEnc,
      1,
      5,
      `DEMONSTRATIVO DE ENCARGOS SOCIAIS — UF: ${encMeta.uf} • REGIME: ${encMeta.regime}`,
      `Referência: ${encMeta.reference} • Vigência: ${encMeta.effectiveDate} • Fonte: ${encMeta.source}`
    );
    wsEnc.getRow(3).values = ["Grupo", "Código", "Descrição", "Horista (%)", "Mensalista (%)"];
    styleHeaderRow(wsEnc, 3, 5);

    let encRow = 4;
    const groupSubtotalRows: number[] = [];
    for (const grp of ["A", "B", "C", "D"] as const) {
      const items = budget.encargos.items.filter((i) => i.group === grp);
      const startRow = encRow;
      items.forEach((it, idx) => {
        const r = encRow++;
        wsEnc.getRow(r).values = [
          grp,
          it.code,
          it.description,
          d(it.horista).div(100).toNumber(),
          d(it.mensalista).div(100).toNumber(),
        ];
        styleDataRow(wsEnc, r, 5, idx % 2 === 1 ? "zebra" : "normal", [3]);
        wsEnc.getCell(`D${r}`).numFmt = FMT_PCT;
        wsEnc.getCell(`E${r}`).numFmt = FMT_PCT;
        encUnlockedCells.push(`D${r}`, `E${r}`);
      });
      const endRow = encRow - 1;
      const subRow = encRow++;
      groupSubtotalRows.push(subRow);
      const gObj = grp === "A" ? encTotals.groupA : grp === "B" ? encTotals.groupB : grp === "C" ? encTotals.groupC : encTotals.groupD;
      wsEnc.getRow(subRow).values = [grp, `SUB-${grp}`, `Subtotal Grupo ${grp}`, gObj.horista.div(100).toNumber(), gObj.mensalista.div(100).toNumber()];
      styleDataRow(wsEnc, subRow, 5, "stage", [3]);
      if (endRow >= startRow) {
        setFormula(wsEnc, `D${subRow}`, `SUM(D${startRow}:D${endRow})`, gObj.horista.div(100).toNumber(), FMT_PCT);
        setFormula(wsEnc, `E${subRow}`, `SUM(E${startRow}:E${endRow})`, gObj.mensalista.div(100).toNumber(), FMT_PCT);
      }
    }
    const encTotalRow = encRow;
    wsEnc.getRow(encTotalRow).values = [
      "TOTAL",
      "GERAL",
      "TOTAL GERAL DOS ENCARGOS SOCIAIS",
      encTotals.total.horista.div(100).toNumber(),
      encTotals.total.mensalista.div(100).toNumber(),
    ];
    styleDataRow(wsEnc, encTotalRow, 5, "total", [3]);
    setFormula(wsEnc, `D${encTotalRow}`, `SUM(${groupSubtotalRows.map((r) => `D${r}`).join(",")})`, encTotals.total.horista.div(100).toNumber(), FMT_PCT);
    setFormula(wsEnc, `E${encTotalRow}`, `SUM(${groupSubtotalRows.map((r) => `E${r}`).join(",")})`, encTotals.total.mensalista.div(100).toNumber(), FMT_PCT);
    configureSheetPrint(wsEnc, "portrait", 3, [9, 10, 52, 15, 16]);
  }

  // =========================================================================
  // 6. CURVA ABC — INSUMOS
  // =========================================================================
  if (wsAbcIn) {
  styleBannerRow(wsAbcIn, 1, 11, "CURVA ABC DE INSUMOS (EXPLOSÃO ANALÍTICA RECURSIVA)");
  wsAbcIn.getRow(2).values = ["Fonte", "Código", "Descrição", "Und", "Categoria", "Qtd Total", "Preço Unit.", "Custo Total", "% Ind.", "% Acum.", "Classe"];
  styleHeaderRow(wsAbcIn, 2, 11);

  const abcInStart = 3;
  abcInputs.rows.forEach((row, idx) => {
    const r = abcInStart + idx;
    wsAbcIn.getRow(r).values = [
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
    ];
    styleDataRow(wsAbcIn, r, 11, idx % 2 === 1 ? "zebra" : "normal", [3]);
  });
  const abcInEnd = abcInStart + abcInputs.rows.length - 1;
  const abcInTotalRow = abcInEnd + 1;
  wsAbcIn.getRow(abcInTotalRow).values = ["", "", "TOTAL", "", "", "", "", abcInputs.totalCost.toNumber(), 1, "", ""];
  styleDataRow(wsAbcIn, abcInTotalRow, 11, "total");

  if (abcInEnd >= abcInStart) {
    setFormula(wsAbcIn, `H${abcInTotalRow}`, `SUM(H${abcInStart}:H${abcInEnd})`, abcInputs.totalCost.toNumber(), FMT_BRL);
    setFormula(wsAbcIn, `I${abcInTotalRow}`, `SUM(I${abcInStart}:I${abcInEnd})`, 1, FMT_PCT);
    for (let r = abcInStart; r <= abcInEnd; r++) {
      const entry = abcInputs.rows[r - abcInStart];
      wsAbcIn.getCell(`F${r}`).numFmt = FMT_NUM;
      wsAbcIn.getCell(`G${r}`).numFmt = FMT_BRL;
      setFormula(wsAbcIn, `H${r}`, `ROUND(F${r}*G${r},2)`, entry.totalCost.toNumber(), FMT_BRL);
      setFormula(wsAbcIn, `I${r}`, `IF($H$${abcInTotalRow}=0,0,H${r}/$H$${abcInTotalRow})`, entry.percent.div(100).toNumber(), FMT_PCT);
      setFormula(wsAbcIn, `J${r}`, r === abcInStart ? `I${r}` : `J${r - 1}+I${r}`, entry.cumulativePercent.div(100).toNumber(), FMT_PCT);
      setFormula(wsAbcIn, `K${r}`, r === abcInStart ? `IF(H${r}>0,"A","C")` : `IF(J${r}<=0.80005,"A",IF(J${r}<=0.95005,"B","C"))`, entry.abcClass);
    }
  }
  configureSheetPrint(wsAbcIn, "landscape", 2, [12, 12, 46, 7, 14, 12, 14, 15, 10, 10, 8]);
  }

  // =========================================================================
  // 7. CURVA ABC — SERVIÇOS
  // =========================================================================
  if (wsAbcSv) {
  styleBannerRow(wsAbcSv, 1, 10, "CURVA ABC DE SERVIÇOS");
  wsAbcSv.getRow(2).values = ["Fonte", "Código", "Descrição", "Und", "Qtd", "Preço c/ BDI", "Total c/ BDI", "% Ind.", "% Acum.", "Classe"];
  styleHeaderRow(wsAbcSv, 2, 10);

  const abcSvStart = 3;
  abcServices.rows.forEach((row, idx) => {
    const r = abcSvStart + idx;
    wsAbcSv.getRow(r).values = [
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
    ];
    styleDataRow(wsAbcSv, r, 10, idx % 2 === 1 ? "zebra" : "normal", [3]);
  });
  const abcSvEnd = abcSvStart + abcServices.rows.length - 1;
  const abcSvTotalRow = abcSvEnd + 1;
  wsAbcSv.getRow(abcSvTotalRow).values = ["", "", "TOTAL", "", "", "", abcServices.totalCost.toNumber(), 1, "", ""];
  styleDataRow(wsAbcSv, abcSvTotalRow, 10, "total");

  if (abcSvEnd >= abcSvStart) {
    setFormula(wsAbcSv, `G${abcSvTotalRow}`, `SUM(G${abcSvStart}:G${abcSvEnd})`, abcServices.totalCost.toNumber(), FMT_BRL);
    setFormula(wsAbcSv, `H${abcSvTotalRow}`, `SUM(H${abcSvStart}:H${abcSvEnd})`, 1, FMT_PCT);
    for (let r = abcSvStart; r <= abcSvEnd; r++) {
      const entry = abcServices.rows[r - abcSvStart];
      wsAbcSv.getCell(`E${r}`).numFmt = FMT_NUM;
      wsAbcSv.getCell(`F${r}`).numFmt = FMT_BRL;
      setFormula(wsAbcSv, `G${r}`, `ROUND(E${r}*F${r},2)`, entry.totalCost.toNumber(), FMT_BRL);
      setFormula(wsAbcSv, `H${r}`, `IF($G$${abcSvTotalRow}=0,0,G${r}/$G$${abcSvTotalRow})`, entry.percent.div(100).toNumber(), FMT_PCT);
      setFormula(wsAbcSv, `I${r}`, r === abcSvStart ? `H${r}` : `I${r - 1}+H${r}`, entry.cumulativePercent.div(100).toNumber(), FMT_PCT);
      setFormula(wsAbcSv, `J${r}`, r === abcSvStart ? `IF(G${r}>0,"A","C")` : `IF(I${r}<=0.80005,"A",IF(I${r}<=0.95005,"B","C"))`, entry.abcClass);
    }
  }
  configureSheetPrint(wsAbcSv, "landscape", 2, [12, 12, 48, 7, 12, 15, 16, 10, 10, 8]);
  }

  // =========================================================================
  // 8. CRONOGRAMA FÍSICO-FINANCEIRO
  // =========================================================================
  const monthHeaders: string[] = [];
  for (let m = 1; m <= schedule.months; m++) {
    monthHeaders.push(`Mês ${m} (%)`, `Mês ${m} (R$)`);
  }
  const schedColCount = 4 + monthHeaders.length;
  styleBannerRow(wsSched, 1, schedColCount, "CRONOGRAMA FÍSICO-FINANCEIRO");
  wsSched.getRow(2).values = ["Item", "Etapa", "Total Etapa (R$)", "Soma (%)", ...monthHeaders];
  styleHeaderRow(wsSched, 2, schedColCount);

  const schedStartRow = 3;
  schedule.stageRows.forEach((sr, idx) => {
    const r = schedStartRow + idx;
    const vals: ExcelJS.CellValue[] = [sr.codePath, sr.name, sr.totalValue.toNumber(), sr.sumPercent.div(100).toNumber()];
    for (let m = 0; m < schedule.months; m++) {
      vals.push(sr.monthlyPercents[m].div(100).toNumber(), sr.monthlyValues[m].toNumber());
    }
    wsSched.getRow(r).values = vals;
    styleDataRow(wsSched, r, schedColCount, idx % 2 === 1 ? "zebra" : "normal", [2]);
  });
  const schedEndRow = schedStartRow + schedule.stageRows.length - 1;
  const schedSimpleTotalRow = schedEndRow + 1;
  const schedAccTotalRow = schedEndRow + 2;

  const simpleRow: ExcelJS.CellValue[] = ["", "DESEMBOLSO MENSAL SIMPLES", schedule.totalBudget.toNumber(), 1];
  const accRow: ExcelJS.CellValue[] = ["", "DESEMBOLSO ACUMULADO (CURVA S)", schedule.totalBudget.toNumber(), 1];
  for (let m = 0; m < schedule.months; m++) {
    const mt = schedule.monthlyTotals[m];
    simpleRow.push(mt.percent.div(100).toNumber(), mt.value.toNumber());
    accRow.push(mt.cumulativePercent.div(100).toNumber(), mt.cumulativeValue.toNumber());
  }
  wsSched.getRow(schedSimpleTotalRow).values = simpleRow;
  wsSched.getRow(schedAccTotalRow).values = accRow;
  styleDataRow(wsSched, schedSimpleTotalRow, schedColCount, "stage");
  styleDataRow(wsSched, schedAccTotalRow, schedColCount, "total");

  if (schedEndRow >= schedStartRow) {
    for (let i = 0; i < schedule.stageRows.length; i++) {
      const r = schedStartRow + i;
      const sr = schedule.stageRows[i];
      wsSched.getCell(`C${r}`).numFmt = FMT_BRL;
      const pctCols: string[] = [];
      for (let m = 0; m < schedule.months; m++) {
        const pctCol = colLetter(4 + m * 2);
        const valCol = colLetter(5 + m * 2);
        pctCols.push(`${pctCol}${r}`);
        wsSched.getCell(`${pctCol}${r}`).numFmt = FMT_PCT;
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

      setFormula(wsSched, `${valCol}${schedSimpleTotalRow}`, `SUM(${valCol}${schedStartRow}:${valCol}${schedEndRow})`, mt.value.toNumber(), FMT_BRL);
      setFormula(wsSched, `${pctCol}${schedSimpleTotalRow}`, `IF($C$${schedSimpleTotalRow}=0,0,${valCol}${schedSimpleTotalRow}/$C$${schedSimpleTotalRow})`, mt.percent.div(100).toNumber(), FMT_PCT);
      setFormula(wsSched, `${valCol}${schedAccTotalRow}`, prevValCol ? `${prevValCol}${schedAccTotalRow}+${valCol}${schedSimpleTotalRow}` : `${valCol}${schedSimpleTotalRow}`, mt.cumulativeValue.toNumber(), FMT_BRL);
      setFormula(wsSched, `${pctCol}${schedAccTotalRow}`, `IF($C$${schedSimpleTotalRow}=0,0,${valCol}${schedAccTotalRow}/$C$${schedSimpleTotalRow})`, mt.cumulativePercent.div(100).toNumber(), FMT_PCT);
    }
  }
  configureSheetPrint(wsSched, "landscape", 2, [10, 36, 18, 11, ...monthHeaders.map(() => 14)]);

  // =========================================================================
  // 9. MEMÓRIA DE CÁLCULO
  // =========================================================================
  styleBannerRow(wsMem, 1, 9, "MEMÓRIA DE CÁLCULO DE QUANTITATIVOS");
  wsMem.getRow(2).values = ["Item EAP", "Código", "Serviço", "Und", "Local / Ambiente", "Sinal", "Fórmula / Dimensões", "Resultado", "Observação"];
  styleHeaderRow(wsMem, 2, 9);

  let memRow = 3;
  for (const st of summary.flatStages) {
    for (const ci of st.items) {
      if (!ci.item.memoryLines || ci.item.memoryLines.length === 0) continue;
      for (const line of ci.item.memoryLines) {
        const res = evaluateMemoryLine(line);
        const r = memRow++;
        wsMem.getRow(r).values = [
          ci.itemCodePath,
          String(ci.item.code),
          ci.item.description,
          ci.item.unit,
          line.location,
          line.operation,
          line.formula || [line.length, line.width, line.height, line.repetitions].filter(Boolean).join(" × "),
          res.value ? res.value.toNumber() : 0,
          line.notes ?? "",
        ];
        styleDataRow(wsMem, r, 9, (r - 3) % 2 === 1 ? "zebra" : "normal", [3, 5, 9]);
        wsMem.getCell(`H${r}`).numFmt = FMT_NUM;
      }
    }
  }
  configureSheetPrint(wsMem, "landscape", 2, [10, 12, 42, 7, 28, 7, 22, 13, 34]);

  // =========================================================================
  // 10. MEMORIAL DESCRITIVO
  // =========================================================================
  if (wsMd) {
  styleBannerRow(wsMd, 1, 6, "MEMORIAL DESCRITIVO — ESPECIFICAÇÕES TÉCNICAS");
  wsMd.getRow(2).values = ["Item EAP", "Fonte", "Código", "Serviço", "Und", "Especificação Técnica / Memorial Descritivo"];
  styleHeaderRow(wsMd, 2, 6);

  let mdRow = 3;
  for (const st of summary.flatStages) {
    for (const ci of st.items) {
      if (!ci.item.memorialDescritivo?.trim()) continue;
      const r = mdRow++;
      wsMd.getRow(r).values = [
        ci.itemCodePath,
        ci.item.source_key,
        String(ci.item.code),
        ci.item.description,
        ci.item.unit,
        ci.item.memorialDescritivo,
      ];
      styleDataRow(wsMd, r, 6, (r - 3) % 2 === 1 ? "zebra" : "normal", [4, 6]);
    }
  }
  configureSheetPrint(wsMd, "portrait", 2, [10, 12, 12, 40, 7, 64]);
  }

  // =========================================================================
  // 11. MEDIÇÕES
  // =========================================================================
  if (wsMed) {
    styleBannerRow(wsMed, 1, 6, "BOLETINS DE MEDIÇÃO");
    wsMed.getRow(2).values = ["Boletim", "Data", "Período", "Valor Período (R$)", "Acumulado (R$)", "% Físico"];
    styleHeaderRow(wsMed, 2, 6);
    let medRow = 3;
    for (const b of budget.measurements) {
      const calc = calculateBulletin(budget, b.id);
      if (!calc) continue;
      const r = medRow++;
      wsMed.getRow(r).values = [
        `#${b.number} - ${b.title}`,
        b.date,
        `${b.periodStart} a ${b.periodEnd}`,
        calc.totalCurrent.toNumber(),
        calc.totalAccumulated.toNumber(),
        calc.executedPercent.div(100).toNumber(),
      ];
      styleDataRow(wsMed, r, 6, (r - 3) % 2 === 1 ? "zebra" : "normal");
      wsMed.getCell(`D${r}`).numFmt = FMT_BRL;
      wsMed.getCell(`E${r}`).numFmt = FMT_BRL;
      wsMed.getCell(`F${r}`).numFmt = FMT_PCT;
    }
    configureSheetPrint(wsMed, "landscape", 2, [28, 14, 24, 18, 18, 12]);
  }


  // =========================================================================
  // 12. RASTREABILIDADE DE PREÇOS MANUAIS (AUDITORIA / LICITAÇÃO - SEÇÃO 2.2)
  // =========================================================================
  if (wsManual) {
    wsManual.mergeCells("A1:K1");
    wsManual.getCell("A1").value =
      "RASTREABILIDADE E HISTÓRICO DE PREÇOS MANUAIS — " + (budget.name || "ORÇAMENTO").toUpperCase();
    wsManual.getCell("A1").font = { name: "Calibri", size: 12, bold: true, color: { argb: "FFFFFFFF" } };
    wsManual.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: NAVY_DARK } };
    wsManual.getCell("A1").alignment = { horizontal: "left", vertical: "middle" };
    wsManual.getRow(1).height = 24;

    wsManual.getRow(2).values = [
      "Etapa",
      "Código",
      "Descrição",
      "Unid.",
      "Preço Oficial (R$)",
      "Preço Manual Atual (R$)",
      "Variação (%)",
      "Ação",
      "Data / Hora",
      "Responsável",
      "Justificativa / Fonte de Referência",
    ];
    styleHeaderRow(wsManual, 2, 11);

    let mRow = 3;
    for (const entry of engine.manualPrices.items) {
      const records =
        entry.history.length > 0
          ? entry.history
          : [
              {
                id: "legacy",
                originalPrice: entry.item.baseUnitPrice,
                newPrice: entry.item.manualUnitPrice,
                changedAt: budget.updatedAt,
                changedBy: budget.responsavelTecnico || "usuario",
                justification: "Preço manual informado sem registro anterior",
                referenceSource: "Ajuste manual",
                action: "MANUAL_OVERRIDE" as const,
              },
            ];

      for (const rec of records) {
        const r = mRow++;
        const officialVal = entry.officialPrice !== null ? entry.officialPrice.toNumber() : null;
        const manualVal = rec.newPrice !== null ? Number(rec.newPrice) : null;
        const deltaPct = entry.deltaPercent !== null ? entry.deltaPercent.div(100).toNumber() : null;
        const actionLabel =
          rec.action === "RESTORE_OFFICIAL" ? "Restaurado p/ Oficial" : "Alteração Manual";
        const justSource = [rec.justification, rec.referenceSource ? "Fonte: " + rec.referenceSource : ""]
          .filter(Boolean)
          .join(" | ");

        wsManual.getRow(r).values = [
          entry.stageName,
          entry.item.code,
          entry.item.description,
          entry.item.unit,
          officialVal,
          manualVal,
          deltaPct,
          actionLabel,
          rec.changedAt,
          rec.changedBy,
          justSource,
        ];
        styleDataRow(wsManual, r, 11, (r - 3) % 2 === 1 ? "zebra" : "normal");
        if (officialVal !== null) wsManual.getCell("E" + r).numFmt = FMT_BRL;
        if (manualVal !== null) wsManual.getCell("F" + r).numFmt = FMT_BRL;
        if (deltaPct !== null) wsManual.getCell("G" + r).numFmt = FMT_PCT;
      }
    }

    if (engine.manualPrices.items.length === 0) {
      wsManual.mergeCells("A3:K3");
      wsManual.getCell("A3").value =
        "Nenhuma alteração manual de preço registrada — 100% dos itens seguem as bases referenciais oficiais (Art. 23, Lei nº 14.133/2021).";
      styleDataRow(wsManual, 3, 11, "normal", [1]);
    }
    configureSheetPrint(wsManual, "landscape", 2, [22, 12, 34, 8, 15, 16, 12, 18, 20, 22, 40]);
  }

  // =========================================================================
  // 13. PROTEÇÃO DE FÓRMULAS (LIBERANDO APENAS CAMPOS AUTORIZADOS)
  // =========================================================================
  if (protectFormulas) {
    await applySheetProtection(wsResumo, [], protectionPassword);
    await applySheetProtection(wsSint, sintUnlockedCells, protectionPassword);
    if (wsAna) await applySheetProtection(wsAna, anaUnlockedCells, protectionPassword);
    await applySheetProtection(wsBdi, bdiUnlockedCells, protectionPassword);
    if (wsEnc) await applySheetProtection(wsEnc, encUnlockedCells, protectionPassword);
    if (wsAbcIn) await applySheetProtection(wsAbcIn, [], protectionPassword);
    if (wsAbcSv) await applySheetProtection(wsAbcSv, [], protectionPassword);
    await applySheetProtection(wsSched, [], protectionPassword);
    await applySheetProtection(wsMem, [], protectionPassword);
    if (wsMd) await applySheetProtection(wsMd, [], protectionPassword);
    if (wsMed) await applySheetProtection(wsMed, [], protectionPassword);
    if (wsManual) await applySheetProtection(wsManual, [], protectionPassword);
  }

  return wb;
}

export async function exportBudgetToExcel(
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: ExcelExportOptions = {}
): Promise<void> {
  const wb = await buildBudgetWorkbook(budget, bases, company, options);
  const safeName = budget.name.replace(/m²/gi, "m2").replace(/m³/gi, "m3").normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[^a-zA-Z0-9_-]+/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "").slice(0, 48) || "Orcamento";
  const mode = options.mode ?? "LICITACAO_CAIXA";
  const suffixMap: Record<ExcelExportMode, string> = {
    STANDARD: "",
    LICITACAO_CAIXA: "_CAIXA_TCU",
    LEI_14133: "_Lei14133",
    PROPOSTA_COMERCIAL: "_Proposta",
    COMPOSICOES_CPU: "_Composicoes_CPU",
  };
  await downloadWorkbook(wb, `OrcaObras_${safeName}${suffixMap[mode]}.xlsx`);
}

export async function exportCpuReportToExcel(
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings,
  options: Omit<ExcelExportOptions, "mode"> = {}
): Promise<void> {
  await exportBudgetToExcel(budget, bases, company, {
    ...options,
    mode: "COMPOSICOES_CPU",
  });
}

export async function exportAbcOnlyToExcel(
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
): Promise<void> {
  const ExcelJSMod = await loadExcelJS();
  const wb = new ExcelJSMod.Workbook();
  const ws = wb.addWorksheet("Curva ABC");

  styleBannerRow(ws, 1, 12, title);
  ws.getRow(2).values = ["Rank", "Fonte", "Código", "Descrição", "Und", "Categoria", "Qtd", "Preço Unit.", "Custo Total", "% Ind.", "% Acum.", "Classe"];
  styleHeaderRow(ws, 2, 12);

  const start = 3;
  rows.forEach((r, idx) => {
    const rowIdx = start + idx;
    ws.getRow(rowIdx).values = [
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
    ];
    styleDataRow(ws, rowIdx, 12, idx % 2 === 1 ? "zebra" : "normal", [4]);
  });

  const end = start + rows.length - 1;
  const totalRow = end + 1;
  if (end >= start) {
    const grandTotal = rows.reduce((acc, r) => acc + r.totalCost.toNumber(), 0);
    ws.getRow(totalRow).values = ["", "", "", "TOTAL", "", "", "", "", grandTotal, 1, "", ""];
    styleDataRow(ws, totalRow, 12, "total");
    setFormula(ws, `I${totalRow}`, `SUM(I${start}:I${end})`, grandTotal, FMT_BRL);
    setFormula(ws, `J${totalRow}`, `SUM(J${start}:J${end})`, 1, FMT_PCT);
    for (let r = start; r <= end; r++) {
      const entry = rows[r - start];
      ws.getCell(`G${r}`).numFmt = FMT_NUM;
      ws.getCell(`H${r}`).numFmt = FMT_BRL;
      setFormula(ws, `I${r}`, `ROUND(G${r}*H${r},2)`, entry.totalCost.toNumber(), FMT_BRL);
      setFormula(ws, `J${r}`, `IF($I$${totalRow}=0,0,I${r}/$I$${totalRow})`, entry.percent.div(100).toNumber(), FMT_PCT);
      setFormula(ws, `K${r}`, r === start ? `J${r}` : `K${r - 1}+J${r}`, entry.cumulativePercent.div(100).toNumber(), FMT_PCT);
      setFormula(ws, `L${r}`, `IF(K${r}<=0.8,"A",IF(K${r}<=0.95,"B","C"))`, entry.abcClass);
    }
  }
  configureSheetPrint(ws, "landscape", 2, [7, 12, 12, 46, 7, 14, 12, 14, 15, 10, 10, 8]);
  await downloadWorkbook(wb, `${title.replace(/[^a-zA-Z0-9_-]+/g, "_")}.xlsx`);
}
