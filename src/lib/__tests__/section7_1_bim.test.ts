import { describe, expect, it } from "vitest";
import {
  applyBimAssignmentsToBudget,
  createMinimalIfcFixture,
  matchBimMappingRule,
  parseIfcWithWebIfc,
} from "../webIfcEngine";
import { buildBimQtoWorkbook } from "../exportBimQto";
import { createDemoBudget } from "../../data/demoBudget";

describe("Seção 7.1 — BIM/IFC com web-ifc (WASM)", () => {
  it("lê elementos construtivos, pavimentos, materiais, quantidades Qto_* e sinaliza sem quantidade", async () => {
    const ifcText = createMinimalIfcFixture();
    const data = new TextEncoder().encode(ifcText);
    const stages: string[] = [];
    const res = await parseIfcWithWebIfc(data, "obra_demo_minimo.ifc", {
      onProgress: (p) => stages.push(p.stage),
    });

    expect(res.engine).toBe("web-ifc");
    expect(res.projectName).toBe("Residência Demo BIM");
    expect(res.totalElements).toBe(6); // 2 walls, 1 slab, 1 column, 1 door, 1 beam
    expect(res.elementsWithoutQuantities).toBe(1); // IfcBeam without Qto
    expect(res.storeys).toContain("Térreo");
    expect(res.storeys).toContain("Pavimento Superior");
    expect(stages).toContain("DONE");

    const wallGroup = res.groups.find((g) => g.ifcClass === "IfcWall");
    expect(wallGroup).toBeDefined();
    expect(wallGroup!.elementCount).toBe(2);
    expect(wallGroup!.material).toBe("Bloco Cerâmico 14cm");
    expect(Number(wallGroup!.totalAreaM2)).toBeCloseTo(36.0, 2);
    expect(Number(wallGroup!.totalVolumeM3)).toBeCloseTo(5.04, 2);
    expect(Number(wallGroup!.totalLengthM)).toBeCloseTo(12.0, 2);
    expect(wallGroup!.guids).toEqual(["2W00000000000000000001", "2W00000000000000000002"]);

    const beamEl = res.elements.find((e) => e.ifcClass === "IfcBeam");
    expect(beamEl).toBeDefined();
    expect(beamEl!.hasQuantities).toBe(false);
    expect(beamEl!.quantityWarning).toBe("sem quantidade");
  });

  it("salva regra por tipo/material, gera/atualiza quantitativo no orçamento com rastreabilidade GUID e exporta Excel", async () => {
    const data = new TextEncoder().encode(createMinimalIfcFixture());
    const res = await parseIfcWithWebIfc(data, "obra_demo_minimo.ifc");
    const wallGroup = res.groups.find((g) => g.ifcClass === "IfcWall")!;
    const budget = createDemoBudget();

    const firstApply = applyBimAssignmentsToBudget(budget, [
      {
        group: wallGroup,
        metric: "area",
        composition: {
          sourceKey: "sinapi",
          code: "87519",
          description: "Alvenaria de vedação de blocos cerâmicos 14cm",
          unit: "m²",
          unitPrice: "89.50",
          category: "SERVICO",
        },
        saveAsRule: true,
      },
    ]);

    expect(firstApply.createdCount).toBe(1);
    expect(firstApply.savedRulesCount).toBe(1);
    expect(firstApply.budget.bimMappingRules?.length).toBe(1);

    const matched = matchBimMappingRule(wallGroup, firstApply.budget.bimMappingRules ?? []);
    expect(matched?.compositionCode).toBe("87519");

    const bimStage = firstApply.budget.stages.find((s) => s.name === "Quantitativos BIM / IFC");
    expect(bimStage?.items[0].bimSourceGuids).toEqual(["2W00000000000000000001", "2W00000000000000000002"]);
    expect(Number(bimStage?.items[0].quantity)).toBeCloseTo(36.0, 2);

    // Re-applying updates the existing item via GUID traceability instead of duplicating
    const secondApply = applyBimAssignmentsToBudget(firstApply.budget, [
      {
        group: wallGroup,
        metric: "area",
        composition: {
          sourceKey: "sinapi",
          code: "87519",
          description: "Alvenaria de vedação de blocos cerâmicos 14cm",
          unit: "m²",
          unitPrice: "89.50",
          category: "SERVICO",
        },
      },
    ]);
    expect(secondApply.updatedCount).toBe(1);
    expect(secondApply.createdCount).toBe(0);

    // Excel workbook export
    const wb = await buildBimQtoWorkbook(res);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Quantitativos_Grupos", "Elementos_GUID"]);
    expect(wb.getWorksheet("Elementos_GUID")!.rowCount).toBe(7); // header + 6 elements
  });
});