import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { DEFAULT_INCC_INDICES, calculateInccAdjustment, evaluateContractAdditives } from "../contractAdditives";
import { parsePtBrDecimal } from "../decimal";
import { getBidBaseStages } from "../bidComparison";
import { getMeasurementStatus, normalizeMeasurementBulletin } from "../measurements";
import type { ContractAdditive, MeasurementBulletin } from "../../types";

describe("Correções do plano", () => {
  it("compõe a série SGS 192 de janeiro a novembro de 2026", () => {
    const first = DEFAULT_INCC_INDICES.find(x => x.month === "2025-12")!;
    const last = DEFAULT_INCC_INDICES.find(x => x.month === "2026-11")!;
    expect(calculateInccAdjustment(100, first.value, last.value).percentChange.toFixed(2)).toBe("6.43");
    expect(DEFAULT_INCC_INDICES.some(x => x.month === "2026-12")).toBe(false);
  });
  it("interpreta números brasileiros apenas no campo de entrada", () => {
    expect(parsePtBrDecimal("1.500")?.toString()).toBe("1500");
    expect(parsePtBrDecimal("1.500,25")?.toString()).toBe("1500.25");
    expect(parsePtBrDecimal("abc")).toBeNull();
    expect(parsePtBrDecimal("1.50")).toBeNull();
  });
  it("não aprova status desconhecido e preserva a migração sem status", () => {
    expect(getMeasurementStatus({ status: "INVALID" } as unknown as MeasurementBulletin)).toBe("DRAFT");
    expect(normalizeMeasurementBulletin({ status: "INVALID" } as unknown as Partial<MeasurementBulletin>).status).toBe("DRAFT");
    expect(normalizeMeasurementBulletin({}).status).toBe("APPROVED");
  });
  it("não incorpora aditivos em rascunho aos totais aprovados", () => {
    const budget = createDemoBudget();
    const additive: ContractAdditive = {
      id: "test", number: 1, title: "Teste", date: "2026-01-01",
      status: "RASCUNHO", workCategory: "OBRA_NOVA", extraDays: 5,
      justification: "", changes: [],
    };
    expect(evaluateContractAdditives(budget, [additive]).totalExtraDays).toBe(0);
    expect(evaluateContractAdditives(budget, [{ ...additive, status: "APROVADO" }]).totalExtraDays).toBe(5);
  });
  it("não duplica os filhos na comparação de etapas", () => {
    const budget = createDemoBudget();
    const item = budget.stages.flatMap(s => s.items)[0];
    const line = { ...item, quantity: "1", baseUnitPrice: "100", manualUnitPrice: null, priceStatus: "AVAILABLE" as const };
    budget.bdiPadrao = "0";
    budget.bdiDiferenciado = "0";
    budget.groupDiscounts = {};
    budget.stages = [
      { id: "parent", parentId: null, name: "Pai", order: 1, items: [line] },
      { id: "child", parentId: "parent", name: "Filho", order: 1, items: [line] },
    ];
    const total = getBidBaseStages(budget).reduce((sum, stage) => sum + stage.baseTotal.toNumber(), 0);
    expect(total).toBe(200);
  });
});
