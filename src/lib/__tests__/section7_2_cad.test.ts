import { describe, expect, it } from "vitest";
import {
  applyCadAssignmentsToBudget,
  createDemoDxfFixture,
  matchCadMappingRule,
  parseDxfContent,
  recomputeDxfWithScale,
  validateCadFileName,
} from "../dxfEngine";
import { buildDxfQtoWorkbook } from "../exportDxfQto";
import { createDemoBudget } from "../../data/demoBudget";

describe("Seção 7.2 — CAD DXF (comprimentos, bulges, shoelace, blocos, $INSUNITS)", () => {
  it("recusa arquivos .DWG com mensagem clara", () => {
    const res = validateCadFileName("planta_baixa.dwg");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("DXF");
  });

  it("calcula comprimentos, área shoelace, arcos com bulge, círculos, blocos e aplica $INSUNITS + escala", () => {
    const res = parseDxfContent(createDemoDxfFixture(), "planta_demo.dxf", 1);
    expect(res.insUnitsCode).toBe(5); // cm
    expect(res.unitToMeters).toBe(0.01);

    const alv = res.layers.find((l) => l.layer === "ALVENARIA")!;
    expect(Number(alv.totalLengthM)).toBeCloseTo(8.0, 3);

    const piso = res.layers.find((l) => l.layer === "PISO")!;
    expect(Number(piso.totalLengthM)).toBeCloseTo(14.0, 3);
    expect(Number(piso.totalAreaM2)).toBeCloseTo(12.0, 3);

    const curva = res.layers.find((l) => l.layer === "CURVA")!;
    expect(Number(curva.totalLengthM)).toBeCloseTo(Math.PI, 3);

    const hidr = res.layers.find((l) => l.layer === "HIDRAULICA")!;
    expect(Number(hidr.totalLengthM)).toBeCloseTo(Math.PI / 2 + 2 * Math.PI, 3);
    expect(Number(hidr.totalAreaM2)).toBeCloseTo(Math.PI, 3);

    expect(res.totalBlocks).toBe(5);
    expect(res.blocks.find((b) => b.blockName === "PORTA_80")?.count).toBe(2);
    expect(res.blocks.find((b) => b.blockName === "TOMADA_2P")?.count).toBe(3);

    // Scale factor x2 -> length x2, area x4
    const scaled = recomputeDxfWithScale(res, 2);
    const pisoScaled = scaled.layers.find((l) => l.layer === "PISO")!;
    expect(Number(pisoScaled.totalLengthM)).toBeCloseTo(28.0, 3);
    expect(Number(pisoScaled.totalAreaM2)).toBeCloseTo(48.0, 3);
  });

  it("associa camadas/blocos ao orçamento, salva regra reutilizável e exporta Excel", async () => {
    const res = parseDxfContent(createDemoDxfFixture(), "planta_demo.dxf", 1);
    const piso = res.layers.find((l) => l.layer === "PISO")!;
    const budget = createDemoBudget();

    const applied = applyCadAssignmentsToBudget(budget, [
      {
        kind: "LAYER",
        name: piso.layer,
        layer: piso.layer,
        metric: "area",
        quantity: piso.totalAreaM2,
        unit: "m²",
        composition: {
          sourceKey: "sinapi",
          code: "87251",
          description: "Revestimento cerâmico para piso",
          unit: "m²",
          unitPrice: "74.20",
        },
        saveAsRule: true,
      },
    ]);

    expect(applied.createdCount).toBe(1);
    expect(applied.savedRulesCount).toBe(1);
    expect(matchCadMappingRule("LAYER", "PISO", applied.budget.cadMappingRules ?? [])?.compositionCode).toBe("87251");

    const wb = await buildDxfQtoWorkbook(res);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Camadas_DXF", "Blocos_DXF"]);
  });
});