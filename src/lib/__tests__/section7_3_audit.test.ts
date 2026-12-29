import { describe, expect, it } from "vitest";
import {
  compareEstimatedVsProposed,
  normalizeUnit,
  runAutoAudit,
} from "../autoAudit";
import { buildAutoAuditPdf, buildAutoAuditWorkbook } from "../exportAuditReport";
import { createDemoBudget } from "../../data/demoBudget";
import type { PriceBaseDataset } from "../../types";

const syntheticBase: PriceBaseDataset = {
  source_key: "sinapi",
  label: "SINAPI Sintética",
  references: [{ reference_key: "2026-11", reference_code: "2026-11", region: "CE", regime: "SEM_DESONERACAO", imported_at: "2026-12-01", status: "ACTIVE" }],
  regions: ["CE"],
  regimes: ["SEM_DESONERACAO"],
  items: [],
  item_prices: [{ reference_key: "2026-11", code: "INS-1", region: "CE", regime: "SEM_DESONERACAO", unit_price: "10.00", currency: "BRL", price_status: "AVAILABLE" }],
  compositions: [
    { reference_key: "2026-11", code: "C-HIGH", description: "Serviço Caro", description_norm: "servico caro", unit: "m²" },
    { reference_key: "2026-11", code: "C-LOW", description: "Serviço Barato", description_norm: "servico barato", unit: "m²" },
    { reference_key: "2026-11", code: "C-UNIT", description: "Serviço Unidade", description_norm: "servico unidade", unit: "m³" },
    { reference_key: "2026-11", code: "C-NORM", description: "Serviço Grafia", description_norm: "servico grafia", unit: "m²" },
    { reference_key: "2026-11", code: "C-INCOMP", description: "Composição Sem CPU", description_norm: "composicao sem cpu", unit: "un" },
  ],
  composition_prices: [
    { reference_key: "2026-11", code: "C-HIGH", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "100.00", currency: "BRL", price_status: "AVAILABLE" },
    { reference_key: "2026-11", code: "C-LOW", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "100.00", currency: "BRL", price_status: "AVAILABLE" },
    { reference_key: "2026-11", code: "C-UNIT", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "50.00", currency: "BRL", price_status: "AVAILABLE" },
    { reference_key: "2026-11", code: "C-NORM", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "80.00", currency: "BRL", price_status: "AVAILABLE" },
    { reference_key: "2026-11", code: "C-INCOMP", region: "CE", regime: "SEM_DESONERACAO", base_unit_cost: "20.00", currency: "BRL", price_status: "AVAILABLE" },
  ],
  composition_items: [
    { reference_key: "2026-11", composition_code: "C-HIGH", sequence_no: 1, item_type: "INSUMO", item_code: "INS-1", description: "Insumo 1", unit: "un", coefficient: "10" },
    { reference_key: "2026-11", composition_code: "C-LOW", sequence_no: 1, item_type: "INSUMO", item_code: "INS-1", description: "Insumo 1", unit: "un", coefficient: "10" },
    { reference_key: "2026-11", composition_code: "C-UNIT", sequence_no: 1, item_type: "INSUMO", item_code: "INS-1", description: "Insumo 1", unit: "un", coefficient: "5" },
    { reference_key: "2026-11", composition_code: "C-NORM", sequence_no: 1, item_type: "INSUMO", item_code: "INS-1", description: "Insumo 1", unit: "un", coefficient: "8" },
  ],
};

describe("Seção 7.3 — Auditoria Automática de Orçamentos", () => {
  it("normaliza unidades corretamente", () => {
    expect(normalizeUnit("M2")).toBe("m²");
    expect(normalizeUnit("m²")).toBe("m²");
    expect(normalizeUnit("UNID.")).toBe("un");
    expect(normalizeUnit("m3")).toBe("m³");
  });

  it("detecta preço acima/abaixo, zerado, composição incompleta e unidade incompatível/normalização", () => {
    const baseBudget = createDemoBudget();
    baseBudget.defaultSourceKey = "sinapi";
    baseBudget.defaultReferenceKey = "2026-11";
    baseBudget.defaultRegion = "CE";
    baseBudget.defaultRegime = "SEM_DESONERACAO";
    baseBudget.stages = [
      {
        id: "st-1", parentId: null, name: "Etapa Teste", order: 1,
        items: [
          { id: "i1", kind: "COMPOSICAO", source_key: "sinapi", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", code: "C-HIGH", description: "Acima", unit: "m²", quantity: "10", baseUnitPrice: "100.00", manualUnitPrice: "130.00", priceStatus: "AVAILABLE", useDifferentiatedBdi: false },
          { id: "i2", kind: "COMPOSICAO", source_key: "sinapi", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", code: "C-LOW", description: "Abaixo", unit: "m²", quantity: "10", baseUnitPrice: "100.00", manualUnitPrice: "70.00", priceStatus: "AVAILABLE", useDifferentiatedBdi: false },
          { id: "i3", kind: "COMPOSICAO", source_key: "sinapi", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", code: "C-ZERO", description: "Zerado", unit: "un", quantity: "5", baseUnitPrice: "0.00", manualUnitPrice: null, priceStatus: "PUBLISHED_ZERO", useDifferentiatedBdi: false },
          { id: "i4", kind: "COMPOSICAO", source_key: "sinapi", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", code: "C-UNIT", description: "Unidade errada", unit: "m²", quantity: "2", baseUnitPrice: "50.00", manualUnitPrice: null, priceStatus: "AVAILABLE", useDifferentiatedBdi: false },
          { id: "i5", kind: "COMPOSICAO", source_key: "sinapi", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", code: "C-NORM", description: "Grafia M2", unit: "M2", quantity: "2", baseUnitPrice: "80.00", manualUnitPrice: null, priceStatus: "AVAILABLE", useDifferentiatedBdi: false },
          { id: "i6", kind: "COMPOSICAO", source_key: "sinapi", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", code: "C-INCOMP", description: "Sem CPU", unit: "un", quantity: "1", baseUnitPrice: "20.00", manualUnitPrice: null, priceStatus: "AVAILABLE", useDifferentiatedBdi: false },
        ],
      },
    ];

    const report = runAutoAudit(baseBudget, [syntheticBase], { thresholdPercent: 10 });
    const cats = report.findings.map((f) => f.category);
    expect(cats).toContain("PRECO_ACIMA");
    expect(cats).toContain("PRECO_ABAIXO");
    expect(cats).toContain("PRECO_ZERADO");
    expect(cats).toContain("UNIDADE_INCOMPATIVEL");
    expect(cats).toContain("UNIDADE_NORMALIZACAO");
    expect(cats).toContain("COMPOSICAO_INCOMPLETA");
    expect(report.criticalCount).toBeGreaterThanOrEqual(2);
  });

  it("compara Estimado x Proposto (faltantes, excedentes, desvios) e gera Excel e PDF", async () => {
    const budget = createDemoBudget();
    budget.stages = [
      {
        id: "st-1", parentId: null, name: "Estrutura", order: 1,
        items: [
          { id: "a", kind: "COMPOSICAO", source_key: "sinapi", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", code: "1001", description: "Concreto", unit: "m³", quantity: "10", baseUnitPrice: "500.00", manualUnitPrice: null, priceStatus: "AVAILABLE", useDifferentiatedBdi: false },
          { id: "b", kind: "COMPOSICAO", source_key: "sinapi", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", code: "1002", description: "Aço", unit: "kg", quantity: "100", baseUnitPrice: "10.00", manualUnitPrice: null, priceStatus: "AVAILABLE", useDifferentiatedBdi: false },
        ],
      },
    ];

    const comp = compareEstimatedVsProposed(
      budget,
      [
        { code: "1001", description: "Concreto", unit: "m³", quantity: "10", unitPrice: "600.00" },
        { code: "9999", description: "Item Extra", unit: "un", quantity: "2", unitPrice: "100.00", stageName: "Extras" },
      ],
      "proposta_construtora_x.xlsx",
      10
    );

    expect(comp.missingCount).toBe(1); // 1002
    expect(comp.extraCount).toBe(1); // 9999
    expect(comp.overpricedCount).toBe(1); // 1001 (+20%)
    expect(Number(comp.estimatedTotal)).toBeCloseTo(6000, 2);
    expect(Number(comp.proposedTotal)).toBeCloseTo(6200, 2);

    const report = runAutoAudit(budget, [syntheticBase]);
    const wb = await buildAutoAuditWorkbook(report, comp);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Divergencias_Auditoria", "Estimado_vs_Proposto"]);
    const pdf = buildAutoAuditPdf(report, comp);
    expect(pdf.getNumberOfPages()).toBeGreaterThanOrEqual(2);
  });
});