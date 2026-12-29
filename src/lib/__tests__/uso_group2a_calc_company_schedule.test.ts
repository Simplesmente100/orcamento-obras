import { describe, expect, it } from "vitest";
import { calculateBudget, resolveDiscountGroupKey } from "../budgetCalc";
import { DEFAULT_COMPANY } from "../storage";
import { createDemoBudget } from "../../data/demoBudget";
import { computeMsProjectSchedule, generateScheduleFromBudget } from "../msproject";
import { Decimal } from "../decimal";
import type { Budget } from "../../types";

describe("Grupo 2A — Cálculo, Empresa e Cronograma (U-005, U-001, U-010, U-034, U-035)", () => {
  it("U-005: desconto por grupo altera o total centavo a centavo inclusive para categorias SINAPI", () => {
    const baseBudget: Budget = {
      ...createDemoBudget(),
      bdiPadrao: "20.00",
      bdiDiferenciado: "10.00",
      groupDiscounts: {
        SERVICO: "10",
        MATERIAL: "5",
      },
      stages: [
        {
          id: "st-a",
          parentId: null,
          name: "Alvenaria",
          order: 1,
          items: [
            {
              id: "i-1",
              kind: "COMPOSICAO",
              source_key: "sinapi",
              reference_key: "2026-11|BR|ALL",
              region: "CE",
              regime: "SEM_DESONERACAO",
              code: "103328",
              description: "ALVENARIA DE VEDAÇÃO",
              unit: "M2",
              quantity: "50",
              baseUnitPrice: "100.00",
              priceStatus: "AVAILABLE",
              manualUnitPrice: null,
              useDifferentiatedBdi: false,
              // Categoria de disciplina vinda da SINAPI (não é "SERVICO" literal)
              category: "PAREDES E PAINÉIS",
            },
            {
              id: "i-2",
              kind: "INSUMO",
              source_key: "sinapi",
              reference_key: "2026-11|BR|ALL",
              region: "CE",
              regime: "SEM_DESONERACAO",
              code: "1379",
              description: "CIMENTO PORTLAND",
              unit: "KG",
              quantity: "200",
              baseUnitPrice: "1.20",
              priceStatus: "AVAILABLE",
              manualUnitPrice: null,
              useDifferentiatedBdi: true,
              category: "MATERIAIS",
            },
          ],
        },
      ],
    };

    expect(resolveDiscountGroupKey(baseBudget.stages[0].items[0])).toBe("SERVICO");
    expect(resolveDiscountGroupKey(baseBudget.stages[0].items[1])).toBe("MATERIAL");

    const summary = calculateBudget(baseBudget);

    // Recálculo independente centavo a centavo:
    // Item 1: 100.00 * (1 - 0.10) = 90.00; com BDI 20% = 108.00; x 50 = 4500.00 s/ BDI, 5400.00 c/ BDI
    const expectedI1NoBdi = new Decimal("100.00").mul("0.90").toDecimalPlaces(2).mul("50");
    const expectedI1WithBdi = new Decimal("100.00").mul("0.90").toDecimalPlaces(2).mul("1.20").toDecimalPlaces(2).mul("50");
    // Item 2: 1.20 * (1 - 0.05) = 1.14; com BDI dif 10% = 1.254 -> 1.25; x 200 = 228.00 s/ BDI, 250.00 c/ BDI
    const expectedI2NoBdi = new Decimal("1.20").mul("0.95").toDecimalPlaces(2).mul("200");
    const expectedI2WithBdi = new Decimal("1.20").mul("0.95").toDecimalPlaces(2).mul("1.10").toDecimalPlaces(2).mul("200");

    expect(summary.totalWithoutBdi.toFixed(2)).toBe(expectedI1NoBdi.plus(expectedI2NoBdi).toFixed(2));
    expect(summary.totalWithBdi.toFixed(2)).toBe(expectedI1WithBdi.plus(expectedI2WithBdi).toFixed(2));
  });

  it("U-001 & U-010: DEFAULT_COMPANY não contém dados fictícios nem nome/CREA hardcoded", () => {
    expect(DEFAULT_COMPANY.razaoSocial).toBe("");
    expect(DEFAULT_COMPANY.cnpj).toBe("");
    expect(DEFAULT_COMPANY.responsavelTecnico).toBe("");
    expect(DEFAULT_COMPANY.creaCau).toBe("");

    const demo = createDemoBudget();
    expect(demo.responsavelTecnico).not.toContain("Lucas Moreira");
    expect(demo.creaCau).not.toContain("123456-D");
  });

  it("U-035 & U-034: cronograma da obra demo bate centavo a centavo com o orçamento e ignora etapas vazias", () => {
    const demo = createDemoBudget();
    demo.stages.push({
      id: "st-empty",
      parentId: null,
      name: "Etapa Vazia de Teste",
      order: 99,
      items: [],
    });

    const summary = calculateBudget(demo);
    const schedule = generateScheduleFromBudget(demo);
    const computed = computeMsProjectSchedule(schedule);

    // Sem duplicar etapa-pai st-6 ("Revestimentos")
    expect(computed.kpis.totalCost.toFixed(2)).toBe(summary.totalWithBdi.toFixed(2));
    // Etapa vazia ignorada (U-034)
    expect(schedule.tasks.some((t) => t.budgetStageId === "st-empty")).toBe(false);
  });
});
