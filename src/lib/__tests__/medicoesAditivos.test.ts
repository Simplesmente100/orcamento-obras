import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { approveMeasurementBulletin, calculateApprovedAccumulated, calculateBulletin, normalizeMeasurementBulletin } from "../measurements";
import type { Budget, ContractAdditive } from "../../types";

function fixture(): Budget {
  const budget = createDemoBudget();
  const item = { ...budget.stages.flatMap(s => s.items)[0], id: "item", quantity: "10",
    baseUnitPrice: "100", manualUnitPrice: null, priceStatus: "AVAILABLE" as const, useDifferentiatedBdi: false };
  budget.stages = [{ id: "stage", parentId: null, name: "Etapa", order: 1, items: [item] }];
  budget.bdiPadrao = "0";
  budget.bdiDiferenciado = "0";
  budget.groupDiscounts = {};
  budget.additives = [];
  budget.measurements = [normalizeMeasurementBulletin({ id: "bm", number: 1, status: "SUBMITTED", entries: { item: "2" } })];
  return budget;
}

describe("Medições e aditivos", () => {
  it("considera alterações e itens novos aprovados no saldo", () => {
    const budget = fixture();
    const additive: ContractAdditive = {
      id: "ad", number: 1, title: "Aditivo", date: "2026-01-01", status: "APROVADO",
      workCategory: "OBRA_NOVA", extraDays: 0, justification: "",
      changes: [
        { id: "change", kind: "ALTERACAO", itemId: "item", stageId: "stage", code: "1", description: "Item",
          unit: "M2", originalQuantity: "10", deltaQuantity: "5", unitPriceWithBdi: "100" },
        { id: "new", kind: "ITEM_NOVO", stageId: "stage", code: "2", description: "Novo",
          unit: "M2", originalQuantity: "0", deltaQuantity: "3", unitPriceWithBdi: "20" },
      ],
    };
    budget.additives = [additive];
    budget.measurements = [normalizeMeasurementBulletin({ id: "bm", number: 1, status: "DRAFT", entries: { item: "15", new: "3" } })];
    const result = calculateBulletin(budget, "bm")!;
    expect(result.totalContracted.toString()).toBe("1560");
    expect(result.totalCurrent.toString()).toBe("1560");
    expect(result.hasValidationErrors).toBe(false);
    budget.additives = [{ ...additive, status: "RASCUNHO" }];
    expect(calculateBulletin(budget, "bm")!.hasValidationErrors).toBe(true);
  });
  it("preserva preços aprovados após alteração do orçamento", () => {
    const budget = fixture();
    const approval = approveMeasurementBulletin(budget, "bm", "Responsável");
    expect(approval.ok).toBe(true);
    budget.measurements = [approval.bulletin!];
    budget.bdiPadrao = "30";
    budget.stages[0].items[0].baseUnitPrice = "200";
    expect(calculateBulletin(budget, "bm")!.totalCurrent.toString()).toBe("200");
    expect(calculateApprovedAccumulated(budget).totalApproved.toString()).toBe("200");
    budget.measurements.push(normalizeMeasurementBulletin({ id: "next", number: 2, status: "DRAFT", entries: { item: "1" } }));
    const next = calculateBulletin(budget, "next")!;
    expect(next.totalPrevious.toString()).toBe("200");
    expect(next.totalCurrent.toString()).toBe("260");
  });
});
