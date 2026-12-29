import type { Budget, CompanySettings } from "../types";
import { calculateBudget } from "./budgetCalc";
import { calculateBulletin, getMeasurementStatus } from "./measurements";
import { directStageTotalWithBdi, resolveEffectiveSchedule } from "./schedule";
import { d, Decimal, formatBRL, formatNumber } from "./decimal";

export type EvmAcMode = "PAID_ONLY" | "PAID_PLUS_COMMITTED" | "MEASURED_FALLBACK";
export type EvmEacFormula = "TYPICAL" | "ATYPICAL" | "COMBINED";
export type EvmHealth = "SAUDAVEL" | "ATENCAO" | "CRITICO" | "SEM_DADOS";

export interface EvmPeriodPoint {
  period: number; // 1-based month index
  label: string;
  pvMonthly: Decimal;
  pvCumulative: Decimal;
  evCumulative: Decimal | null;
  acCumulative: Decimal | null;
  eacProjected: Decimal | null;
}

export interface EvmStageRow {
  stageId: string;
  stageCode: string;
  stageName: string;
  bac: Decimal;
  pv: Decimal;
  ev: Decimal;
  ac: Decimal;
  cv: Decimal;
  sv: Decimal;
  cpi: Decimal | null;
  spi: Decimal | null;
  health: EvmHealth;
}

export interface EvmResult {
  periodIndex: number;
  totalPeriods: number;
  acMode: EvmAcMode;
  acUsedFallback: boolean;
  acSourceNote: string;
  bac: Decimal;
  pv: Decimal;
  ev: Decimal;
  ac: Decimal;
  cv: Decimal; // EV - AC
  sv: Decimal; // EV - PV
  cpi: Decimal | null; // EV / AC
  spi: Decimal | null; // EV / PV
  eacTypical: Decimal; // BAC / CPI
  eacAtypical: Decimal; // AC + (BAC - EV)
  eacCombined: Decimal; // AC + (BAC - EV) / (CPI * SPI)
  eacSelected: Decimal;
  etc: Decimal; // EAC - AC
  vac: Decimal; // BAC - EAC
  tcpi: Decimal | null; // (BAC - EV) / (BAC - AC)
  physicalProgressPct: Decimal; // EV / BAC * 100
  plannedProgressPct: Decimal; // PV / BAC * 100
  scheduleHealth: EvmHealth;
  costHealth: EvmHealth;
  overallHealth: EvmHealth;
  scheduleDiagnosis: string;
  costDiagnosis: string;
  series: EvmPeriodPoint[];
  stageRows: EvmStageRow[];
}

export function classifyEvmIndex(index: Decimal | null): EvmHealth {
  if (index === null) return "SEM_DADOS";
  if (index.gte(new Decimal("0.98"))) return "SAUDAVEL";
  if (index.gte(new Decimal("0.90"))) return "ATENCAO";
  return "CRITICO";
}

function worstHealth(a: EvmHealth, b: EvmHealth): EvmHealth {
  const rank: Record<EvmHealth, number> = { SEM_DADOS: 0, SAUDAVEL: 1, ATENCAO: 2, CRITICO: 3 };
  return rank[a] >= rank[b] ? a : b;
}

export function calculateEvm(
  budget: Budget,
  options?: {
    periodIndex?: number;
    acMode?: EvmAcMode;
    eacFormula?: EvmEacFormula;
  }
): EvmResult {
  const calc = calculateBudget(budget);
  const effSchedule = resolveEffectiveSchedule(budget);
  const totalPeriods = effSchedule.months;
  const acMode: EvmAcMode = options?.acMode ?? "PAID_ONLY";
  const eacFormula: EvmEacFormula = options?.eacFormula ?? "TYPICAL";

  // B14: somente medições aprovadas compõem o EV
  const approvedBulletins = [...(budget.measurements ?? [])]
    .filter((b) => getMeasurementStatus(b) === "APPROVED")
    .sort((a, b) => a.number - b.number);

  const dateToMonthSlot = (isoDate: string | null | undefined, fallbackSlot: number): number => {
    if (isoDate && /^\d{4}-\d{2}/.test(isoDate)) {
      const y = parseInt(isoDate.slice(0, 4), 10);
      const m = parseInt(isoDate.slice(5, 7), 10);
      if (Number.isFinite(y) && Number.isFinite(m) && m >= 1 && m <= 12) {
        const diff = (y - effSchedule.startYear) * 12 + (m - effSchedule.startMonth);
        return Math.min(totalPeriods - 1, Math.max(0, diff));
      }
    }
    return Math.min(totalPeriods - 1, Math.max(0, fallbackSlot));
  };

  // Determine default reference period: latest approved bulletin month or 1
  const latestBulletinPeriod = approvedBulletins.reduce(
    (maxP, bm, idx) => Math.max(maxP, dateToMonthSlot(bm.date, idx) + 1),
    0
  );
  const defaultPeriod = Math.min(totalPeriods, Math.max(1, latestBulletinPeriod || approvedBulletins.length));
  const periodIndex = Math.min(totalPeriods, Math.max(1, options?.periodIndex ?? defaultPeriod));

  const bac = calc.totalWithBdi;
  const parentIds = new Set(budget.stages.map((s) => s.parentId).filter(Boolean));
  const leafStages = budget.stages.filter((s) => !parentIds.has(s.id) || s.items.length > 0);
  const computedStageById = new Map(calc.flatStages.map((s) => [s.stage.id, s]));

  // Map itemId -> stageId
  const itemToStage = new Map<string, string>();
  for (const st of budget.stages) {
    for (const it of st.items) {
      itemToStage.set(it.id, st.id);
    }
  }

  // 1. Monthly PV per stage and overall — fonte única (B16) e sem contagem dupla (B15)
  const pvMonthlyTotal: Decimal[] = Array.from({ length: totalPeriods }, (_, m) =>
    effSchedule.monthlyTotals[m] ?? new Decimal(0)
  );
  const pvStageUpToPeriod = new Map<string, Decimal>();

  for (const st of leafStages) {
    const vals = effSchedule.directMonthlyValuesByStage.get(st.id) ?? [];
    let stagePvCum = new Decimal(0);
    for (let m = 0; m < Math.min(periodIndex, totalPeriods); m++) {
      stagePvCum = stagePvCum.plus(vals[m] ?? new Decimal(0));
    }
    pvStageUpToPeriod.set(st.id, stagePvCum);
  }

  // 2. EV from approved measurements allocated by calendar date (B14 + B17)
  const evMonthlyTotal: Decimal[] = Array.from({ length: totalPeriods }, () => new Decimal(0));
  const evStageUpToPeriod = new Map<string, Decimal>();

  approvedBulletins.forEach((bm, idx) => {
    const bmCalc = calculateBulletin(budget, bm.id);
    if (!bmCalc) return;
    const pIdx = dateToMonthSlot(bm.date, idx);
    evMonthlyTotal[pIdx] = evMonthlyTotal[pIdx].plus(bmCalc.totalCurrent);

    if (pIdx < periodIndex) {
      for (const row of bmCalc.rows) {
        const stId = row.computed.stageId;
        if (!stId) continue;
        evStageUpToPeriod.set(stId, (evStageUpToPeriod.get(stId) ?? new Decimal(0)).plus(row.currentValue));
      }
    }
  });

  // 3. AC from expenses (status === PAGO) allocated by actual calendar month (B17)
  const paidExpenses = (budget.expenses ?? []).filter((e) => e.status === "PAGO");
  const paidSorted = [...paidExpenses].sort((a, b) =>
    (a.paidDate || a.dueDate || "").localeCompare(b.paidDate || b.dueDate || "")
  );

  const acMonthlyTotal: Decimal[] = Array.from({ length: totalPeriods }, () => new Decimal(0));
  const acStageUpToPeriod = new Map<string, Decimal>();

  for (const exp of paidSorted) {
    const amt = d(exp.amount);
    const clampedSlot = dateToMonthSlot(exp.paidDate || exp.dueDate, 0);
    acMonthlyTotal[clampedSlot] = acMonthlyTotal[clampedSlot].plus(amt);
    if (clampedSlot < periodIndex) {
      acStageUpToPeriod.set(exp.stageId, (acStageUpToPeriod.get(exp.stageId) ?? new Decimal(0)).plus(amt));
    }
  }

  // Optionally add committed purchase orders
  if (acMode === "PAID_PLUS_COMMITTED") {
    const openPos = (budget.purchaseOrders ?? []).filter(
      (po) => po.status !== "CANCELADA" && po.status !== "ENTREGUE"
    );
    for (const po of openPos) {
      const poVal = po.items.reduce((sum, it) => sum.plus(d(it.quantity).times(d(it.unitPrice))), new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const slot = Math.min(totalPeriods - 1, Math.max(0, periodIndex - 1));
      acMonthlyTotal[slot] = acMonthlyTotal[slot].plus(poVal);
      if (po.stageId) {
        acStageUpToPeriod.set(po.stageId, (acStageUpToPeriod.get(po.stageId) ?? new Decimal(0)).plus(poVal));
      }
    }
  }

  // Check cumulative totals at periodIndex
  let pv = new Decimal(0);
  let ev = new Decimal(0);
  let ac = new Decimal(0);
  for (let m = 0; m < periodIndex; m++) {
    pv = pv.plus(pvMonthlyTotal[m]);
    ev = ev.plus(evMonthlyTotal[m]);
    ac = ac.plus(acMonthlyTotal[m]);
  }

  let acUsedFallback = false;
  let acSourceNote =
    acMode === "PAID_PLUS_COMMITTED"
      ? "Custo Real (CR) = Despesas pagas + Ordens de Compra comprometidas."
      : "Custo Real (CR) = Despesas efetivamente pagas no módulo Financeiro.";

  if (acMode === "MEASURED_FALLBACK" && ac.eq(0) && ev.gt(0)) {
    ac = ev;
    acUsedFallback = true;
    acSourceNote = "Sem pagamentos lançados no período — usando Valor Medido (VA) como fallback configurável de CR.";
    for (let m = 0; m < periodIndex; m++) {
      acMonthlyTotal[m] = evMonthlyTotal[m];
    }
    for (const [stId, val] of evStageUpToPeriod.entries()) {
      acStageUpToPeriod.set(stId, val);
    }
  }

  const cv = ev.minus(ac).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const sv = ev.minus(pv).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const cpi = ac.gt(0) ? ev.div(ac).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : null;
  const spi = pv.gt(0) ? ev.div(pv).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : null;

  const eacTypical = cpi && cpi.gt(0) ? bac.div(cpi).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : bac;
  const eacAtypical = ac.plus(bac.minus(ev)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const cpiSpi = cpi && spi ? cpi.times(spi) : null;
  const eacCombined =
    cpiSpi && cpiSpi.gt(0)
      ? ac.plus(bac.minus(ev).div(cpiSpi)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : eacTypical;

  const eacSelected =
    eacFormula === "ATYPICAL" ? eacAtypical : eacFormula === "COMBINED" ? eacCombined : eacTypical;

  const etc = Decimal.max(eacSelected.minus(ac), new Decimal(0)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const vac = bac.minus(eacSelected).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const remainingFunds = bac.minus(ac);
  const tcpi = remainingFunds.gt(0)
    ? bac.minus(ev).div(remainingFunds).toDecimalPlaces(4, Decimal.ROUND_HALF_UP)
    : null;

  const physicalProgressPct = bac.gt(0) ? ev.div(bac).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : new Decimal(0);
  const plannedProgressPct = bac.gt(0) ? pv.div(bac).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP) : new Decimal(0);

  const scheduleHealth = classifyEvmIndex(spi);
  const costHealth = classifyEvmIndex(cpi);
  const overallHealth = worstHealth(scheduleHealth, costHealth);

  // Plain-Portuguese executive diagnosis
  let scheduleDiagnosis = "Sem valor planejado registrado até o período selecionado.";
  if (spi !== null) {
    const diffPct = spi.minus(1).times(100).abs().toDecimalPlaces(1, Decimal.ROUND_HALF_UP);
    if (spi.gte(new Decimal("1.02"))) {
      scheduleDiagnosis = `Obra adiantada em ${formatNumber(diffPct, 1)}% em relação ao cronograma físico-financeiro (IDP = ${formatNumber(spi, 2)}).`;
    } else if (spi.gte(new Decimal("0.98"))) {
      scheduleDiagnosis = `Obra rigorosamente no prazo planejado (IDP = ${formatNumber(spi, 2)}).`;
    } else {
      scheduleDiagnosis = `Obra atrasada em ${formatNumber(diffPct, 1)}% em relação ao previsto (IDP = ${formatNumber(spi, 2)}, desvio de ${formatBRL(sv)}).`;
    }
  }

  let costDiagnosis = "Sem custos reais lançados até o período selecionado.";
  if (cpi !== null) {
    if (vac.gte(0)) {
      costDiagnosis = `Dentro do orçamento — economia projetada de ${formatBRL(vac)} no término (IDC = ${formatNumber(cpi, 2)}).`;
    } else {
      costDiagnosis = `Atenção ao custo — estouro projetado de ${formatBRL(vac.abs())} no término (ENT = ${formatBRL(eacSelected)}, IDC = ${formatNumber(cpi, 2)}).`;
    }
  }

  // Build period-by-period time series for S-Curve
  const series: EvmPeriodPoint[] = [];
  let pvCum = new Decimal(0);
  let evCum = new Decimal(0);
  let acCum = new Decimal(0);
  const remainingPeriods = Math.max(1, totalPeriods - periodIndex);

  for (let m = 0; m < totalPeriods; m++) {
    pvCum = pvCum.plus(pvMonthlyTotal[m]);
    const isPastOrCurrent = m < periodIndex;
    if (isPastOrCurrent) {
      evCum = evCum.plus(evMonthlyTotal[m]);
      acCum = acCum.plus(acMonthlyTotal[m]);
    }
    let eacProj: Decimal | null = null;
    if (m === periodIndex - 1) {
      eacProj = acCum;
    } else if (m >= periodIndex) {
      const step = m - (periodIndex - 1);
      const ratio = new Decimal(step).div(remainingPeriods);
      eacProj = ac.plus(etc.times(ratio)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    }

    series.push({
      period: m + 1,
      label: `Mês ${m + 1}`,
      pvMonthly: pvMonthlyTotal[m],
      pvCumulative: pvCum,
      evCumulative: isPastOrCurrent ? evCum : null,
      acCumulative: isPastOrCurrent ? acCum : null,
      eacProjected: eacProj,
    });
  }

  // Per-stage breakdown
  const stageRows: EvmStageRow[] = leafStages.map((st) => {
    const comp = computedStageById.get(st.id);
    const stBac = directStageTotalWithBdi(comp);
    const stPv = pvStageUpToPeriod.get(st.id) ?? new Decimal(0);
    const stEv = evStageUpToPeriod.get(st.id) ?? new Decimal(0);
    const stAc = acStageUpToPeriod.get(st.id) ?? new Decimal(0);
    const stCv = stEv.minus(stAc).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const stSv = stEv.minus(stPv).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const stCpi = stAc.gt(0) ? stEv.div(stAc).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : null;
    const stSpi = stPv.gt(0) ? stEv.div(stPv).toDecimalPlaces(4, Decimal.ROUND_HALF_UP) : null;
    const health = worstHealth(classifyEvmIndex(stCpi), classifyEvmIndex(stSpi));

    return {
      stageId: st.id,
      stageCode: comp?.codePath ?? "",
      stageName: st.name,
      bac: stBac,
      pv: stPv,
      ev: stEv,
      ac: stAc,
      cv: stCv,
      sv: stSv,
      cpi: stCpi,
      spi: stSpi,
      health,
    };
  });

  return {
    periodIndex,
    totalPeriods,
    acMode,
    acUsedFallback,
    acSourceNote,
    bac,
    pv,
    ev,
    ac,
    cv,
    sv,
    cpi,
    spi,
    eacTypical,
    eacAtypical,
    eacCombined,
    eacSelected,
    etc,
    vac,
    tcpi,
    physicalProgressPct,
    plannedProgressPct,
    scheduleHealth,
    costHealth,
    overallHealth,
    scheduleDiagnosis,
    costDiagnosis,
    series,
    stageRows,
  };
}

const FMT_BRL = '"R$" #,##0.00';
const FMT_IDX = "0.00";

export async function exportEvmToExcel(budget: Budget, evm: EvmResult): Promise<void> {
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

  // Sheet 1: Resumo EVM + Etapas
  const ws = wb.addWorksheet("EVM_Resumo_Etapas");
  ws.mergeCells("A1:K1");
  ws.getCell("A1").value = `ANÁLISE DE VALOR AGREGADO (EVM) — ${budget.name}`;
  ws.getCell("A1").font = { name: "Calibri", size: 13, bold: true, color: { argb: "FFFFFFFF" } };
  ws.getCell("A1").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF0F172A" } };
  ws.getRow(1).height = 26;

  ws.mergeCells("A2:K2");
  ws.getCell("A2").value = `Período de referência: Mês ${evm.periodIndex}/${evm.totalPeriods}  |  ${evm.scheduleDiagnosis}  |  ${evm.costDiagnosis}`;
  ws.getCell("A2").font = { name: "Calibri", size: 9.5, italic: true, color: { argb: "FFE2E8F0" } };
  ws.getCell("A2").fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
  ws.getRow(2).height = 20;

  // KPI block
  const kpis: Array<[string, number, string]> = [
    ["BAC / ONT (Orçamento no Término)", evm.bac.toNumber(), FMT_BRL],
    ["PV / VP (Valor Planejado)", evm.pv.toNumber(), FMT_BRL],
    ["EV / VA (Valor Agregado)", evm.ev.toNumber(), FMT_BRL],
    ["AC / CR (Custo Real)", evm.ac.toNumber(), FMT_BRL],
    ["CPI / IDC (Índice Desempenho Custo)", evm.cpi?.toNumber() ?? 0, FMT_IDX],
    ["SPI / IDP (Índice Desempenho Prazo)", evm.spi?.toNumber() ?? 0, FMT_IDX],
    ["EAC / ENT (Estimativa no Término)", evm.eacSelected.toNumber(), FMT_BRL],
    ["ETC / EPT (Estimativa para Terminar)", evm.etc.toNumber(), FMT_BRL],
    ["VAC / VNT (Variação no Término)", evm.vac.toNumber(), FMT_BRL],
    ["TCPI / IDPT (Índice p/ Terminar)", evm.tcpi?.toNumber() ?? 0, FMT_IDX],
  ];

  kpis.forEach(([label, val, fmt], idx) => {
    const r = 4 + idx;
    ws.getCell(`A${r}`).value = label;
    ws.getCell(`A${r}`).font = { name: "Calibri", size: 9.5, bold: true, color: { argb: "FF334155" } };
    ws.mergeCells(`A${r}:C${r}`);
    ws.getCell(`D${r}`).value = val;
    ws.getCell(`D${r}`).numFmt = fmt;
    ws.getCell(`D${r}`).font = { name: "Calibri", size: 10, bold: true, color: { argb: "FF0F172A" } };
  });

  const headRow = 16;
  ws.getRow(headRow).values = [
    "Item",
    "Etapa EAP",
    "BAC (R$)",
    "PV / VP (R$)",
    "EV / VA (R$)",
    "AC / CR (R$)",
    "CV / VC (R$)",
    "SV / VPR (R$)",
    "CPI / IDC",
    "SPI / IDP",
    "Status",
  ];
  ws.getRow(headRow).height = 24;
  for (let c = 1; c <= 11; c++) {
    const cell = ws.getRow(headRow).getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    cell.alignment = { vertical: "middle", horizontal: "center", wrapText: true };
    cell.border = thinBorder;
  }

  evm.stageRows.forEach((st, idx) => {
    const r = headRow + 1 + idx;
    ws.getRow(r).values = [
      st.stageCode,
      st.stageName,
      st.bac.toNumber(),
      st.pv.toNumber(),
      st.ev.toNumber(),
      st.ac.toNumber(),
      st.cv.toNumber(),
      st.sv.toNumber(),
      st.cpi ? st.cpi.toNumber() : null,
      st.spi ? st.spi.toNumber() : null,
      st.health === "SAUDAVEL" ? "Saudável" : st.health === "ATENCAO" ? "Atenção" : st.health === "CRITICO" ? "Crítico" : "Sem dados",
    ];
    for (let c = 1; c <= 11; c++) {
      const cell = ws.getRow(r).getCell(c);
      cell.border = thinBorder;
      if (idx % 2 === 1) cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FFF8FAFC" } };
      if (c >= 3 && c <= 8) cell.numFmt = FMT_BRL;
      if (c === 9 || c === 10) cell.numFmt = FMT_IDX;
    }
  });

  ws.columns = [
    { width: 10 }, { width: 34 }, { width: 16 }, { width: 16 }, { width: 16 },
    { width: 16 }, { width: 16 }, { width: 16 }, { width: 11 }, { width: 11 }, { width: 13 },
  ];
  ws.views = [{ state: "frozen", ySplit: headRow }];
  ws.pageSetup = { paperSize: 9, orientation: "landscape", fitToPage: true, fitToWidth: 1, fitToHeight: 0 };

  // Sheet 2: Curva S (Série Temporal)
  const ws2 = wb.addWorksheet("Curva_S_EVM");
  ws2.getRow(1).values = ["Período", "PV Mensal (R$)", "PV Acumulado (R$)", "EV Acumulado (R$)", "AC Acumulado (R$)", "Projeção EAC (R$)"];
  for (let c = 1; c <= 6; c++) {
    const cell = ws2.getRow(1).getCell(c);
    cell.font = { name: "Calibri", size: 10, bold: true, color: { argb: "FFFFFFFF" } };
    cell.fill = { type: "pattern", pattern: "solid", fgColor: { argb: "FF1E293B" } };
    cell.border = thinBorder;
  }
  evm.series.forEach((pt, idx) => {
    const r = 2 + idx;
    ws2.getRow(r).values = [
      pt.label,
      pt.pvMonthly.toNumber(),
      pt.pvCumulative.toNumber(),
      pt.evCumulative ? pt.evCumulative.toNumber() : null,
      pt.acCumulative ? pt.acCumulative.toNumber() : null,
      pt.eacProjected ? pt.eacProjected.toNumber() : null,
    ];
    for (let c = 1; c <= 6; c++) {
      const cell = ws2.getRow(r).getCell(c);
      cell.border = thinBorder;
      if (c >= 2) cell.numFmt = FMT_BRL;
    }
  });
  ws2.columns = [{ width: 12 }, { width: 18 }, { width: 20 }, { width: 20 }, { width: 20 }, { width: 20 }];

  const buffer = await wb.xlsx.writeBuffer();
  const blob = new Blob([buffer], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  const slug = (budget.name || "evm").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  a.href = url;
  a.download = `evm-${slug}.xlsx`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function exportEvmToPdf(budget: Budget, evm: EvmResult, company: CompanySettings): Promise<void> {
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
  doc.text(`${company.razaoSocial || "OrçaObras Pro"} — Relatório de Valor Agregado (EVM)`, margin, 14);
  doc.setFont("helvetica", "normal");
  doc.setFontSize(8.5);
  doc.setTextColor(71, 85, 105);
  doc.text(`Obra: ${budget.name}  |  Cliente: ${budget.client || "—"}  |  Referência: Mês ${evm.periodIndex}/${evm.totalPeriods}`, margin, 20);
  doc.text(`Emissão: ${new Date().toLocaleDateString("pt-BR")}`, pageW - margin, 14, { align: "right" });

  doc.setFont("helvetica", "bold");
  doc.setFontSize(8.5);
  doc.setTextColor(15, 23, 42);
  doc.text(`Diagnóstico Prazo: ${evm.scheduleDiagnosis}`, margin, 26);
  doc.text(`Diagnóstico Custo: ${evm.costDiagnosis}`, margin, 31);

  autoTable(doc, {
    startY: 36,
    margin: { left: margin, right: margin },
    theme: "grid",
    headStyles: { fillColor: [15, 23, 42], fontSize: 8 },
    bodyStyles: { fontSize: 8 },
    head: [["BAC (ONT)", "PV (VP)", "EV (VA)", "AC (CR)", "CPI (IDC)", "SPI (IDP)", "EAC (ENT)", "ETC (EPT)", "VAC (VNT)", "TCPI (IDPT)"]],
    body: [[
      formatBRL(evm.bac),
      formatBRL(evm.pv),
      formatBRL(evm.ev),
      formatBRL(evm.ac),
      evm.cpi ? formatNumber(evm.cpi, 2) : "—",
      evm.spi ? formatNumber(evm.spi, 2) : "—",
      formatBRL(evm.eacSelected),
      formatBRL(evm.etc),
      formatBRL(evm.vac),
      evm.tcpi ? formatNumber(evm.tcpi, 2) : "—",
    ]],
  });

  const y2 = (doc as unknown as { lastAutoTable: { finalY: number } }).lastAutoTable.finalY + 7;
  autoTable(doc, {
    startY: y2,
    margin: { left: margin, right: margin },
    theme: "grid",
    headStyles: { fillColor: [30, 41, 59], fontSize: 7.8 },
    bodyStyles: { fontSize: 7.6 },
    head: [["Item", "Etapa EAP", "BAC", "PV (VP)", "EV (VA)", "AC (CR)", "CV (VC)", "SV (VPR)", "CPI", "SPI", "Saúde"]],
    body: evm.stageRows.map((r) => [
      r.stageCode,
      r.stageName,
      formatBRL(r.bac),
      formatBRL(r.pv),
      formatBRL(r.ev),
      formatBRL(r.ac),
      formatBRL(r.cv),
      formatBRL(r.sv),
      r.cpi ? formatNumber(r.cpi, 2) : "—",
      r.spi ? formatNumber(r.spi, 2) : "—",
      r.health === "SAUDAVEL" ? "Saudável" : r.health === "ATENCAO" ? "Atenção" : r.health === "CRITICO" ? "Crítico" : "—",
    ]),
  });

  const slug = (budget.name || "evm").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/(^-|-$)/g, "");
  doc.save(`evm-${slug}.pdf`);
}
