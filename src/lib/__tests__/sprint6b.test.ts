import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { DEFAULT_COMPANY } from "../storage";
import {
  DEFAULT_EXTRA_CUB_ITEMS,
  DEFAULT_MACRO_STAGES,
  calculateCubParametric,
  generateAnalyticalBudgetFromCub,
  getSuggestedCubM2,
  normalizeStagePercents,
} from "../cubParametric";
import { calculateEvm } from "../evm";
import { calculateBidComparison, parseBidCsvPaste } from "../bidComparison";
import {
  buildClientPortalSnapshot,
  buildStandalonePortalHtml,
  decodePortalSnapshot,
  encodePortalSnapshot,
  extractPortalTokenFromHash,
} from "../clientPortal";
import { calculateBudget } from "../budgetCalc";

describe("Sprint 6B — Orçamento Paramétrico CUB-SINDUSCON", () => {
  it("calcula CUB com fator regional UF, itens fora do CUB, BDI e precisão Decimal.js", () => {
    const suggestedCe = getSuggestedCubM2("R1-N", "CE");
    // 2692.80 * 0.925 = 2490.84
    expect(suggestedCe.toFixed(2)).toBe("2490.84");

    const calc = calculateCubParametric({
      obraName: "Casa Teste CUB",
      client: "Cliente Teste",
      areaM2: "200",
      uf: "CE",
      typologyCode: "R1-N",
      referenceMonth: "2026-12",
      cubValueOverride: null,
      bdiPercent: "20",
      stages: DEFAULT_MACRO_STAGES,
      extraItems: [
        { ...DEFAULT_EXTRA_CUB_ITEMS[2], enabled: true, value: "10000.00" },
        { ...DEFAULT_EXTRA_CUB_ITEMS[4], enabled: false, value: "25000.00" },
      ],
    });

    // directCost = 200 * 2490.84 = 498168.00
    expect(calc.directCost.toFixed(2)).toBe("498168.00");
    expect(calc.extraCubTotal.toFixed(2)).toBe("10000.00");
    expect(calc.subtotalBeforeBdi.toFixed(2)).toBe("508168.00");
    // BDI 20% = 101633.60 -> Total = 609801.60
    expect(calc.bdiValue.toFixed(2)).toBe("101633.60");
    expect(calc.totalEstimated.toFixed(2)).toBe("609801.60");
    expect(calc.finalCostPerM2.toFixed(2)).toBe("3049.01");
    expect(calc.isStageSumValid).toBe(true);
    expect(calc.stagePercentSum.toFixed(2)).toBe("100.00");
  });

  it("gera orçamento analítico EAP válido a partir da estimativa paramétrica", () => {
    const input = {
      obraName: "Galpão Logístico",
      client: "Logística BR",
      areaM2: "500",
      uf: "SP",
      typologyCode: "GI",
      referenceMonth: "2026-12",
      cubValueOverride: "1500.00",
      bdiPercent: "22.12",
      stages: normalizeStagePercents(
        DEFAULT_MACRO_STAGES.map((s, idx) => (idx === 0 ? { ...s, percent: "10.00" } : s))
      ),
      extraItems: [{ ...DEFAULT_EXTRA_CUB_ITEMS[2], enabled: true, value: "20000.00" }],
    };
    const calc = calculateCubParametric(input);
    expect(calc.isStageSumValid).toBe(true);

    const budget = generateAnalyticalBudgetFromCub(input, calc);
    expect(budget.name).toBe("Galpão Logístico");
    expect(budget.stages.length).toBe(DEFAULT_MACRO_STAGES.length + 1); // +1 extras stage
    expect(budget.bdiPadrao).toBe("22.12");

    const analytical = calculateBudget(budget);
    expect(analytical.totalWithBdi.gt(0)).toBe(true);
    expect(analytical.totalWithoutBdi.minus(calc.subtotalBeforeBdi).abs().lte(5)).toBe(true);
  });
});

describe("Sprint 6B — Análise de Valor Agregado (EVM)", () => {
  it("calcula BAC, PV, EV, AC, CPI, SPI, EAC, ETC, VAC e TCPI no orçamento demo", () => {
    const demo = createDemoBudget();
    const evm = calculateEvm(demo, { periodIndex: 2, acMode: "PAID_ONLY", eacFormula: "TYPICAL" });

    expect(evm.bac.gt(0)).toBe(true);
    expect(evm.pv.gt(0)).toBe(true);
    expect(evm.ev.gt(0)).toBe(true);
    expect(evm.ac.gt(0)).toBe(true);
    expect(evm.cv.toFixed(2)).toBe(evm.ev.minus(evm.ac).toFixed(2));
    expect(evm.sv.toFixed(2)).toBe(evm.ev.minus(evm.pv).toFixed(2));
    expect(evm.cpi).not.toBeNull();
    expect(evm.spi).not.toBeNull();
    expect(evm.eacSelected.toFixed(2)).toBe(evm.eacTypical.toFixed(2));
    expect(evm.vac.toFixed(2)).toBe(evm.bac.minus(evm.eacSelected).toFixed(2));
    expect(evm.series.length).toBe(demo.scheduleMonths);
    expect(evm.stageRows.length).toBeGreaterThan(0);
  });

  it("trata casos-limite (AC = 0, PV = 0, fallback de CR e alerta de estouro/atraso)", () => {
    const demo = createDemoBudget();
    const noExpenses = { ...demo, expenses: [] };

    const evmZeroAc = calculateEvm(noExpenses, { periodIndex: 1, acMode: "PAID_ONLY" });
    expect(evmZeroAc.ac.toNumber()).toBe(0);
    expect(evmZeroAc.cpi).toBeNull();

    const evmFallback = calculateEvm(noExpenses, { periodIndex: 1, acMode: "MEASURED_FALLBACK" });
    expect(evmFallback.acUsedFallback).toBe(true);
    expect(evmFallback.ac.toFixed(2)).toBe(evmFallback.ev.toFixed(2));
    expect(evmFallback.cpi?.toFixed(2)).toBe("1.00");

    // Zero PV edge case (cronograma explícito zerado)
    const zeroSchedule = {
      ...demo,
      msProjectSchedule: undefined,
      schedule: Object.fromEntries(demo.stages.map((s) => [s.id, ["0", "0", "0", "0", "0", "0"]])),
    };
    const evmZeroPv = calculateEvm(zeroSchedule, { periodIndex: 1 });
    expect(evmZeroPv.pv.toNumber()).toBe(0);
    expect(evmZeroPv.spi).toBeNull();

    // Over-budget scenario -> CPI < 0.90 -> CRITICO
    const overBudget = {
      ...demo,
      expenses: [
        {
          id: "exp-huge",
          invoiceNumber: "NF-999",
          description: "Custo estourado",
          stageId: "st-2",
          supplierId: null,
          supplierName: "Fornecedor X",
          purchaseOrderId: null,
          costCenter: "Fundações",
          dueDate: "2026-12-01",
          paidDate: "2026-12-01",
          amount: "150000.00",
          status: "PAGO" as const,
        },
      ],
    };
    const evmCrit = calculateEvm(overBudget, { periodIndex: 2, acMode: "PAID_ONLY" });
    expect(evmCrit.costHealth).toBe("CRITICO");
    expect(evmCrit.vac.lt(0)).toBe(true);
    expect(evmCrit.costDiagnosis).toContain("estouro projetado");
  });
});

describe("Sprint 6B — Mapa Comparativo de Propostas (Lei 14.133/2021)", () => {
  it("ranqueia propostas, detecta inexequibilidade (<75%), sobrepreço (>100%) e jogo de planilha (>+15%)", () => {
    const demo = createDemoBudget();
    const stages = calculateBidComparison(demo, []).stages;

    const makePrices = (factor: number, overrideStageId?: string, overrideFactor?: number) => {
      const map: Record<string, string> = {};
      for (const s of stages) {
        const f = overrideStageId === s.stageId && overrideFactor ? overrideFactor : factor;
        map[s.stageId] = s.baseTotal.times(f).toFixed(2);
      }
      return map;
    };

    const proposals = [
      {
        id: "p-regular",
        contractorName: "Construtora Regular",
        cnpj: "11.111.111/0001-11",
        deliveryDays: 180,
        notes: "",
        stagePrices: makePrices(0.94),
        createdAt: "2026-12-10T00:00:00Z",
      },
      {
        id: "p-inex",
        contractorName: "Empreiteira Inexequível",
        cnpj: "22.222.222/0001-22",
        deliveryDays: 180,
        notes: "",
        stagePrices: makePrices(0.70), // < 75%
        createdAt: "2026-12-10T00:00:00Z",
      },
      {
        id: "p-jogo",
        contractorName: "Construtora Jogo Planilha",
        cnpj: "33.333.333/0001-33",
        deliveryDays: 170,
        notes: "",
        stagePrices: makePrices(1.02, stages[1].stageId, 1.25), // > 100% global & +25% on stage 2
        createdAt: "2026-12-10T00:00:00Z",
      },
    ];

    const res = calculateBidComparison(demo, proposals, "p-regular");
    const pInex = res.proposals.find((p) => p.proposal.id === "p-inex")!;
    const pReg = res.proposals.find((p) => p.proposal.id === "p-regular")!;
    const pJogo = res.proposals.find((p) => p.proposal.id === "p-jogo")!;

    expect(pInex.rank).toBe(1);
    expect(pInex.isInexequivel).toBe(true);
    expect(pReg.rank).toBe(2);
    expect(pReg.isInexequivel).toBe(false);
    expect(pReg.isWinner).toBe(true);
    expect(pJogo.rank).toBe(3);
    expect(pJogo.isSobreprecoGlobal).toBe(true);
    expect(pJogo.jogoDePlanilhaStages.length).toBeGreaterThanOrEqual(1);
    expect(res.lowestFeasibleProposal?.proposal.id).toBe("p-regular");
    expect(res.savingsVsBase.gt(0)).toBe(true);
  });

  it("importa valores colados em formato CSV/TSV por linha ou por etapa", () => {
    const demo = createDemoBudget();
    const stages = calculateBidComparison(demo, []).stages;
    const pasted = `${stages[0].stageCode};5500,50\n${stages[1].stageName}\t21000.00`;
    const parsed = parseBidCsvPaste(pasted, stages);
    expect(parsed[stages[0].stageId]).toBe("5500.50");
    expect(parsed[stages[1].stageId]).toBe("21000.00");
  });
});

describe("Sprint 6B — Portal do Cliente Compartilhável", () => {
  it("codifica e decodifica snapshot respeitando flag de privacidade (ocultar BDI/custos internos)", () => {
    const demo = createDemoBudget();

    const privateSnap = buildClientPortalSnapshot(demo, DEFAULT_COMPANY, {
      hideInternalCosts: true,
      includeRdoPhotos: false,
    });
    expect(privateSnap.project.bdiPadrao).toBeUndefined();
    expect(privateSnap.stages[0].u).toBeUndefined();

    const token = encodePortalSnapshot(privateSnap);
    const extracted = extractPortalTokenFromHash(`#portal=${token}`);
    expect(extracted).toBe(token);

    const decoded = decodePortalSnapshot(extracted!);
    expect(decoded).not.toBeNull();
    expect(decoded!.project.name).toBe(demo.name);
    expect(decoded!.hideInternalCosts).toBe(true);
    expect(decoded!.kpis.contracted).toBeCloseTo(privateSnap.kpis.contracted, 2);

    const fullSnap = buildClientPortalSnapshot(demo, DEFAULT_COMPANY, {
      hideInternalCosts: false,
      includeRdoPhotos: true,
    });
    expect(fullSnap.project.bdiPadrao).toBe(demo.bdiPadrao);
    expect(fullSnap.stages[0].u).toBeDefined();
  });

  it("gera HTML standalone imprimível com Curva S SVG inline", () => {
    const demo = createDemoBudget();
    const snap = buildClientPortalSnapshot(demo, DEFAULT_COMPANY, {
      hideInternalCosts: true,
      includeRdoPhotos: false,
    });
    const html = buildStandalonePortalHtml(snap);
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain(demo.name);
    expect(html).toContain("<svg");
    expect(html).toContain("Modo Privacidade Ativo");
  });
});
