import { describe, expect, it } from "vitest";
import { comparePriceBases } from "../baseComparator";
import { buildBaseComparisonPdf, buildBaseComparisonWorkbook } from "../exportBaseComparison";
import type { PriceBaseDataset } from "../../types";

const baseSinapi: PriceBaseDataset = {
  source_key: "sinapi", label: "SINAPI CE 2026-11",
  references: [], regions: ["CE"], regimes: ["SEM_DESONERACAO"],
  items: [
    { reference_key: "2026-11", code: "100", description: "Cimento Portland CP II 50kg", description_norm: "cimento portland cp ii 50kg", unit: "kg", category: "MATERIAL" },
    { reference_key: "2026-11", code: "200", description: "Areia média lavada para concreto", description_norm: "areia media lavada para concreto", unit: "m³", category: "MATERIAL" },
  ],
  item_prices: [
    { reference_key: "2026-11", code: "100", region: "CE", regime: "SEM_DESONERACAO", unit_price: "0.80", currency: "BRL", price_status: "AVAILABLE" },
    { reference_key: "2026-11", code: "200", region: "CE", regime: "SEM_DESONERACAO", unit_price: "120.00", currency: "BRL", price_status: "AVAILABLE" },
  ],
  compositions: [
    { reference_key: "2026-11", code: "87519", description: "Alvenaria vedação bloco cerâmico 14cm", description_norm: "alvenaria vedacao bloco ceramico 14cm", unit: "m²" },
  ],
  composition_prices: [
    { reference_key: "2026-11", code: "87519", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "90.00", currency: "BRL", price_status: "AVAILABLE" },
  ],
  composition_items: [
    { reference_key: "2026-11", composition_code: "87519", sequence_no: 1, item_type: "INSUMO", item_code: "100", description: "Cimento", unit: "kg", coefficient: "5.0" },
    { reference_key: "2026-11", composition_code: "87519", sequence_no: 2, item_type: "INSUMO", item_code: "ONLY-A", description: "Insumo Só A", unit: "un", coefficient: "1.0" },
  ],
};

const baseSeinfra: PriceBaseDataset = {
  source_key: "seinfra", label: "SEINFRA-CE 028",
  references: [], regions: ["CE"], regimes: ["SEM_DESONERACAO"],
  items: [
    { reference_key: "028", code: "100", description: "Cimento Portland CP II 50kg", description_norm: "cimento portland cp ii 50kg", unit: "kg", category: "MATERIAL" },
    { reference_key: "028", code: "I999", description: "Areia média lavada concreto", description_norm: "areia media lavada concreto", unit: "M3", category: "MATERIAL" },
  ],
  item_prices: [
    { reference_key: "028", code: "100", region: "CE", regime: "SEM_DESONERACAO", unit_price: "0.88", currency: "BRL", price_status: "AVAILABLE" },
    { reference_key: "028", code: "I999", region: "CE", regime: "SEM_DESONERACAO", unit_price: "110.00", currency: "BRL", price_status: "AVAILABLE" },
  ],
  compositions: [
    { reference_key: "028", code: "C0123", description: "Alvenaria de vedação bloco cerâmico 14cm", description_norm: "alvenaria de vedacao bloco ceramico 14cm", unit: "M2" },
  ],
  composition_prices: [
    { reference_key: "028", code: "C0123", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "99.00", currency: "BRL", price_status: "AVAILABLE" },
  ],
  composition_items: [
    { reference_key: "028", composition_code: "C0123", sequence_no: 1, item_type: "INSUMO", item_code: "100", description: "Cimento", unit: "kg", coefficient: "5.5" },
    { reference_key: "028", composition_code: "C0123", sequence_no: 2, item_type: "INSUMO", item_code: "ONLY-B", description: "Insumo Só B", unit: "un", coefficient: "2.0" },
  ],
};

describe("Seção 7.5 — Comparador de Bases de Custos", () => {
  it("compara por código exato, sugere correspondência por descrição/unidade, detecta diferenças de coeficientes e exporta Excel/PDF", async () => {
    const report = comparePriceBases(baseSinapi, baseSeinfra);
    expect(report.stats.exactMatches).toBe(1); // item 100
    expect(report.stats.suggestedMatches).toBe(2); // item 200~I999 and comp 87519~C0123
    expect(report.stats.compositionsWithCoeffDiffs).toBe(1);

    const compRow = report.compositionRows[0];
    expect(compRow.matchType).toBe("SUGERIDA");
    expect(compRow.diffPercent).toBeCloseTo(10, 1);

    const statuses = report.coefficientDiffs.map((c) => c.status);
    expect(statuses).toContain("COEF_DIFERENTE");
    expect(statuses).toContain("SOMENTE_A");
    expect(statuses).toContain("SOMENTE_B");

    const wb = await buildBaseComparisonWorkbook(report);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Resumo", "Composicoes", "Insumos", "Coeficientes_CPU"]);
    const pdf = buildBaseComparisonPdf(report);
    expect(pdf.getNumberOfPages()).toBeGreaterThanOrEqual(1);
  });
});