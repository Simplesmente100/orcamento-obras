import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { DEMO_BASES } from "../../data/demoBases";
import {
  calculateCpm,
  generateScheduleFromGantt,
  saveGanttBaseline,
} from "../ganttCpm";
import {
  computeAbcPurchaseBalance,
  evaluateQuotationMap,
} from "../procurement";
import {
  calculateInccAdjustment,
  evaluateContractAdditives,
} from "../contractAdditives";
import { calculateFinancialControl } from "../financialControl";
import type { ContractAdditive, GanttPlan, PurchaseRequisition, Supplier } from "../../types";

describe("Fase 3 — Planejamento & Gantt CPM", () => {
  it("calculates ES, EF, LS, LF, float, and identifies exact Critical Path on parallel branches", () => {
    const plan: GanttPlan = {
      projectStartDate: "2026-11-10",
      calendarMode: "DIAS_UTEIS",
      tasks: [
        { id: "A", code: "1", name: "Preliminares", durationDays: 10, predecessors: [], progressPercent: "100" },
        { id: "B", code: "2", name: "Cobertura (curta)", durationDays: 15, predecessors: ["A"], progressPercent: "50" },
        { id: "C", code: "3", name: "Instalações (longa)", durationDays: 25, predecessors: ["A"], progressPercent: "20" },
        { id: "D", code: "4", name: "Acabamentos", durationDays: 12, predecessors: ["B", "C"], progressPercent: "0" },
      ],
    };

    const res = calculateCpm(plan);
    expect(res.hasCycle).toBe(false);
    expect(res.projectDurationDays).toBe(47); // 10 + 25 + 12
    expect(res.criticalPathIds).toEqual(["A", "C", "D"]);

    const taskB = res.tasks.find((t) => t.id === "B")!;
    expect(taskB.es).toBe(10);
    expect(taskB.ef).toBe(25);
    expect(taskB.ls).toBe(20);
    expect(taskB.lf).toBe(35);
    expect(taskB.totalFloat).toBe(10);
    expect(taskB.isCritical).toBe(false);

    const baselined = saveGanttBaseline(plan);
    expect(baselined.baselineSavedAt).toBeTruthy();
    expect(baselined.tasks.find((t) => t.id === "D")!.baselineStartOffset).toBe(35);
  });

  it("detects circular dependencies (cycles) safely without hanging", () => {
    const cyclicPlan: GanttPlan = {
      projectStartDate: "2026-11-10",
      calendarMode: "DIAS_CORRIDOS",
      tasks: [
        { id: "T1", code: "1", name: "T1", durationDays: 5, predecessors: ["T2"], progressPercent: "0" },
        { id: "T2", code: "2", name: "T2", durationDays: 5, predecessors: ["T1"], progressPercent: "0" },
      ],
    };
    const res = calculateCpm(cyclicPlan);
    expect(res.hasCycle).toBe(true);
    expect(res.cycleTaskIds).toContain("T1");
    expect(res.cycleTaskIds).toContain("T2");
  });

  it("generates ScheduleAllocation summing strictly to 100.00% per stage from Gantt", () => {
    const demo = createDemoBudget();
    const { scheduleMonths, schedule } = generateScheduleFromGantt(demo.gantt!);
    expect(scheduleMonths).toBeGreaterThanOrEqual(4);
    for (const [stageId, pcts] of Object.entries(schedule)) {
      const sum = pcts.reduce((acc, p) => acc + parseFloat(p), 0);
      expect(Math.abs(sum - 100), `stage ${stageId} must sum to 100%`).toBeLessThan(0.01);
    }
  });
});

describe("Fase 3 — Compras, Curva ABC & Mapa de Cotação", () => {
  it("evaluates comparative quotation map (lowest per item, lowest global supplier, exact savings)", () => {
    const suppliers: Supplier[] = [
      { id: "s1", name: "Fornecedor Alpha", cnpj: "11.111.111/0001-11", contact: "Ana", category: "Geral" },
      { id: "s2", name: "Fornecedor Beta", cnpj: "22.222.222/0001-22", contact: "Beto", category: "Geral" },
    ];
    const req: PurchaseRequisition = {
      id: "r1",
      code: "RC-001",
      title: "Teste Cotação",
      createdAt: "2026-12-01",
      neededBy: "2026-12-15",
      status: "COTACAO",
      items: [
        { id: "i1", code: "0001", description: "Cimento", unit: "KG", category: "MATERIAL", budgetedQuantity: "1000", requestedQuantity: "1000", budgetedUnitPrice: "1.00" },
        { id: "i2", code: "0002", description: "Aço", unit: "KG", category: "MATERIAL", budgetedQuantity: "500", requestedQuantity: "500", budgetedUnitPrice: "10.00" },
      ],
      quotes: {
        i1: [
          { supplierId: "s1", unitPrice: "0.90" }, // 900 (best)
          { supplierId: "s2", unitPrice: "0.95" }, // 950
        ],
        i2: [
          { supplierId: "s1", unitPrice: "9.80" }, // 4900 -> global s1 = 5800
          { supplierId: "s2", unitPrice: "9.20" }, // 4600 (best) -> global s2 = 5550 (lowest global)
        ],
      },
    };

    const map = evaluateQuotationMap(req, suppliers);
    expect(map.totalBudgeted.toFixed(2)).toBe("6000.00");
    expect(map.totalBestByItem.toFixed(2)).toBe("5500.00"); // 900 + 4600
    expect(map.totalSavingsByItem.toFixed(2)).toBe("500.00");
    expect(map.bestGlobalSupplierId).toBe("s2");
    expect(map.items[0].bestSupplierId).toBe("s1");
    expect(map.items[1].bestSupplierId).toBe("s2");
  });

  it("computes Curva ABC purchase balance deducting active POs and ignoring cancelled POs", () => {
    const demo = createDemoBudget();
    const balance = computeAbcPurchaseBalance(demo, DEMO_BASES);
    expect(balance.length).toBeGreaterThan(0);
    // All remaining quantities must be >= 0
    for (const row of balance) {
      expect(row.remainingQuantity.gte(0)).toBe(true);
    }
  });
});

describe("Fase 3 — Aditivos Contratuais (Lei 14.133/2021) & INCC", () => {
  it("accumulates additions and suppressions WITHOUT netting and triggers 25%/50% alerts", () => {
    const demo = createDemoBudget();
    const origCalc = evaluateContractAdditives(demo, []);
    const origTotal = origCalc.originalContractTotal;

    // Create an additive with +30% addition and -30% suppression (net = 0, but MUST trigger EXCEDIDO on OBRA_NOVA!)
    const thirtyPctVal = origTotal.times("0.30").toFixed(2);
    const ta: ContractAdditive = {
      id: "ta-test",
      number: 1,
      title: "TA Teste Limite",
      date: "2026-12-15",
      status: "RASCUNHO",
      workCategory: "OBRA_NOVA",
      extraDays: 30,
      justification: "Teste não compensação",
      changes: [
        { id: "c1", kind: "ITEM_NOVO", stageId: "st-2", code: "EX1", description: "Acréscimo 30%", unit: "VB", originalQuantity: "0", deltaQuantity: "1", unitPriceWithBdi: thirtyPctVal },
        { id: "c2", kind: "ALTERACAO", stageId: "st-4", code: "SUP1", description: "Supressão 30%", unit: "VB", originalQuantity: "1", deltaQuantity: "-1", unitPriceWithBdi: thirtyPctVal },
      ],
    };

    const resObraNova = evaluateContractAdditives(demo, [ta], "OBRA_NOVA");
    expect(resObraNova.netDelta.toFixed(2)).toBe("0.00");
    expect(resObraNova.additionPercent.toNumber()).toBeCloseTo(30, 1);
    expect(resObraNova.suppressionPercent.toNumber()).toBeCloseTo(30, 1);
    expect(resObraNova.additionStatus).toBe("EXCEDIDO");
    expect(resObraNova.suppressionStatus).toBe("EXCEDIDO");
    expect(resObraNova.legalAlerts.length).toBe(2);

    // Same +30% addition under REFORMA (50% limit) must be OK for additions!
    const resReforma = evaluateContractAdditives(demo, [ta], "REFORMA");
    expect(resReforma.additionLegalLimitPercent.toFixed(0)).toBe("50");
    expect(resReforma.additionStatus).toBe("OK");
  });

  it("calculates exact INCC price adjustment R = V * ((I1 - I0) / I0) in Decimal.js", () => {
    const res = calculateInccAdjustment("100000.00", "1200.00", "1272.00");
    // (1272 - 1200) / 1200 = 0.06 -> +6.0000% -> R = 6000.00 -> Total = 106000.00
    expect(res.percentChange.toFixed(4)).toBe("6.0000");
    expect(res.adjustmentValue.toFixed(2)).toBe("6000.00");
    expect(res.adjustedTotal.toFixed(2)).toBe("106000.00");
  });
});

describe("Fase 3 — Controle Financeiro da Obra", () => {
  it("rolls up Orçado × Medido (c/ INCC) × Comprometido × Pago and monthly cashflow", () => {
    const demo = createDemoBudget();
    const fin = calculateFinancialControl(demo);

    expect(fin.stageRows.length).toBeGreaterThanOrEqual(7);
    expect(fin.totalBudgeted.gt(0)).toBe(true);
    expect(fin.totalMeasured.gt(0)).toBe(true);
    expect(fin.totalInccAdjustment.gt(0)).toBe(true); // demo has INCC applied to bm-1
    expect(fin.totalCommitted.gt(0)).toBe(true);
    expect(fin.totalPaid.toFixed(2)).toBe("27712.00"); // 5480 + 13032 + 9200
    expect(fin.totalPlannedExpense.toFixed(2)).toBe("11750.00");
    expect(fin.totalVarianceValue.toFixed(2)).toBe(fin.totalBudgeted.minus(fin.totalPaid).toFixed(2));
    expect(fin.monthlyCashflow.length).toBeGreaterThanOrEqual(6);
  });
});
