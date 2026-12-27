import { describe, expect, it } from "vitest";
import { d, Decimal } from "../decimal";
import { calculateTcuBdi, createDefaultBdiParams } from "../bdi";
import { calculateBudget } from "../budgetCalc";
import { calculateAbcInputs, calculateAbcServices } from "../curvaAbc";
import { getPriceStatusMeta, normalizePriceStatus } from "../priceStatus";
import { createDemoBudget } from "../../data/demoBudget";
import { DEMO_BASES } from "../../data/demoBases";

describe("Decimal.js precision", () => {
  it("avoids binary float drift on 0.1 + 0.2 and Brazilian number strings", () => {
    expect(d("0.1").plus(d("0.2")).toFixed(2)).toBe("0.30");
    expect(d("1.234,56").toFixed(2)).toBe("1234.56");
    expect(d("R$ 2.500,75").toFixed(2)).toBe("2500.75");
  });
});

describe("BDI TCU Acórdão 2622/2013", () => {
  it("calculates exact TCU formula and compliance for Construção de Edifícios", () => {
    const params = createDefaultBdiParams("EDIFICIOS");
    const res = calculateTcuBdi(params);
    // ((1 + 0.04 + 0.008 + 0.0127) * 1.0123 * 1.074) / (1 - 0.0665) - 1 = 23.54%
    expect(res.bdiPercent.toFixed(2)).toBe("23.54");
    expect(res.compliance).toBe("DENTRO_FAIXA");
  });

  it("flags values above 3rd quartile as ACIMA_Q3", () => {
    const params = { ...createDefaultBdiParams("EDIFICIOS"), l: "15.00" };
    const res = calculateTcuBdi(params);
    expect(res.compliance).toBe("ACIMA_Q3");
  });

  it("calculates differentiated BDI for Fornecimento de Materiais", () => {
    const params = createDefaultBdiParams("FORNECIMENTO_MATERIAIS");
    const res = calculateTcuBdi(params);
    expect(res.bdiPercent.gte(11.1)).toBe(true);
    expect(res.bdiPercent.lte(16.8)).toBe(true);
    expect(res.compliance).toBe("DENTRO_FAIXA");
  });
});

describe("price_status handling", () => {
  it("distinguishes AVAILABLE, PUBLISHED_ZERO, and SEM_CUSTO/MISSING", () => {
    expect(normalizePriceStatus("AVAILABLE", "12.50")).toBe("AVAILABLE");
    expect(normalizePriceStatus("PUBLISHED_ZERO", "0.00")).toBe("PUBLISHED_ZERO");
    expect(normalizePriceStatus("SEM_CUSTO", null)).toBe("SEM_CUSTO");
    expect(normalizePriceStatus("AVAILABLE", null)).toBe("MISSING");

    const semCustoMeta = getPriceStatusMeta("SEM_CUSTO", null);
    expect(semCustoMeta.isUsable).toBe(false);
    expect(semCustoMeta.tone).toBe("missing");

    const zeroMeta = getPriceStatusMeta("PUBLISHED_ZERO", "0.00");
    expect(zeroMeta.isUsable).toBe(true);
    expect(zeroMeta.tone).toBe("zero");
  });
});

describe("EAP / Budget Rollup", () => {
  it("computes stage subtotals, standard & differentiated BDI, cost/m2, and missing price count", () => {
    const budget = createDemoBudget();
    // Add a substage with a SEM_CUSTO item to test nested rollup & missing price tracking
    budget.stages.push({
      id: "st-sub-test",
      parentId: "st-1",
      name: "Subetapa Teste",
      order: 1,
      items: [
        {
          id: "it-missing",
          kind: "COMPOSICAO",
          source_key: "sinapi",
          reference_key: "2026-11|BR|ALL",
          region: "CE",
          regime: "SEM_DESONERACAO",
          code: "99990",
          description: "Item sem custo",
          unit: "UN",
          quantity: "5.00",
          baseUnitPrice: null,
          priceStatus: "SEM_CUSTO",
          manualUnitPrice: null,
          useDifferentiatedBdi: false,
        },
      ],
    });

    const summary = calculateBudget(budget);
    expect(summary.totalWithBdi.gt(summary.totalWithoutBdi)).toBe(true);
    expect(summary.totalBdi.equals(summary.totalWithBdi.minus(summary.totalWithoutBdi))).toBe(true);
    expect(summary.costPerM2WithBdi.gt(0)).toBe(true);
    expect(summary.missingPriceCount).toBe(1);
    expect(summary.stagesTree[0].children.length).toBe(1);
    expect(summary.stagesTree[0].children[0].codePath).toBe("1.1");
  });
});

describe("Curva ABC explosion & Pareto classification", () => {
  it("explodes analytical compositions into inputs and classifies A, B, C", () => {
    const budget = createDemoBudget();
    const abcInputs = calculateAbcInputs(budget, DEMO_BASES);
    const abcServices = calculateAbcServices(budget);

    expect(abcInputs.rows.length).toBeGreaterThan(10);
    expect(abcInputs.totalCost.gt(0)).toBe(true);
    expect(abcInputs.counts.A).toBeGreaterThan(0);
    // Cumulative percent of last item should be ~100%
    const last = abcInputs.rows[abcInputs.rows.length - 1];
    expect(last.cumulativePercent.gte(new Decimal("99.5"))).toBe(true);

    // Ensure source_key isolation: SINAPI and SEINFRA inputs remain separate keys
    const sources = new Set(abcInputs.rows.map((r) => r.source_key));
    expect(sources.has("sinapi")).toBe(true);
    expect(sources.has("seinfra_ce")).toBe(true);

    expect(abcServices.rows.length).toBeGreaterThan(10);
  });
});
