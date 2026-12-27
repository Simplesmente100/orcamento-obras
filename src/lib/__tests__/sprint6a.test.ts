import { describe, it, expect } from "vitest";
import { buildBudgetWorkbook } from "../exportExcel";
import {
  buildIfc3dScene,
  getDemoIfcContent,
  getStoreyElevation,
  parseIfcContent,
  project3dPoint,
} from "../ifcParser";
import { getNetworkStatusMeta, isOfflineCapable, isStandaloneDisplay } from "../pwa";
import { createDemoBudget } from "../../data/demoBudget";
import { DEMO_BASES } from "../../data/demoBases";
import type { CompanySettings } from "../../types";

const DEMO_COMPANY_WITH_LOGO: CompanySettings = {
  razaoSocial: "OrçaObras Engenharia Ltda",
  cnpj: "12.345.678/0001-99",
  endereco: "Av. Santos Dumont, 1500",
  cidadeUf: "Fortaleza / CE",
  telefone: "(85) 3333-4444",
  email: "contato@orcaobras.com.br",
  responsavelTecnico: "Eng. Lucas Moreira",
  creaCau: "CREA-CE 123456",
  // 1x1 transparent PNG data URL
  logoDataUrl:
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==",
};

describe("Sprint 6A — Exportador Comercial ExcelJS (CAIXA / TCU)", () => {
  it("gera workbook ExcelJS estilizado com fórmulas nativas, bordas, freeze panes, A4 pageSetup e logo", async () => {
    const budget = createDemoBudget();
    const wb = await buildBudgetWorkbook(budget, DEMO_BASES, DEMO_COMPANY_WITH_LOGO, {
      mode: "LICITACAO_CAIXA",
    });

    const names = wb.worksheets.map((ws) => ws.name);
    expect(names).toContain("Capa e Resumo");
    expect(names).toContain("Sintético");
    expect(names).toContain("BDI (TCU)");
    expect(names).toContain("Cronograma");

    // Verify Sintético header styling, borders, freeze panes & A4 landscape print setup
    const wsSint = wb.getWorksheet("Sintético")!;
    expect(wsSint.views[0]?.state).toBe("frozen");
    expect((wsSint.views[0] as { ySplit?: number } | undefined)?.ySplit).toBe(4);
    expect(wsSint.pageSetup.paperSize).toBe(9);
    expect(wsSint.pageSetup.orientation).toBe("landscape");
    expect(wsSint.pageSetup.fitToPage).toBe(true);
    expect(wsSint.pageSetup.fitToWidth).toBe(1);

    const headerCell = wsSint.getCell("A4");
    expect(headerCell.font?.bold).toBe(true);
    expect((headerCell.fill as { fgColor?: { argb?: string } })?.fgColor?.argb).toBe("FF1E293B");
    expect(headerCell.border?.bottom?.style).toBe("thin");

    // Verify BDI TCU formula
    const wsBdi = wb.getWorksheet("BDI (TCU)")!;
    const bdiFormula = (wsBdi.getCell("C15").value as { formula?: string })?.formula;
    expect(bdiFormula).toContain("(((1+C5+C6+C7)*(1+C8)*(1+C9))/(1-C14))-1");

    // Verify company logo image was embedded on Capa e Resumo
    const wsCapa = wb.getWorksheet("Capa e Resumo")!;
    expect(wsCapa.getImages().length).toBe(1);

    // Verify workbook serializes cleanly to an .xlsx ArrayBuffer
    const buf = await wb.xlsx.writeBuffer();
    expect(buf.byteLength).toBeGreaterThan(5000);
  });
});

describe("Sprint 6A — Visualizador 3D Leve BIM / IFC", () => {
  it("constrói cena 3D com bounding boxes coerentes por pavimento e classe IFC", () => {
    const parsed = parseIfcContent(getDemoIfcContent(), "residencia_demo_bim.ifc");
    const scene = buildIfc3dScene(parsed);

    expect(scene.elements.length).toBeGreaterThanOrEqual(20);
    expect(scene.storeys).toContain("01 - Térreo");
    expect(scene.storeys).toContain("02 - Pavimento Superior");
    expect(scene.classes.some((c) => c.ifcClass === "IFCWALLSTANDARDCASE")).toBe(true);
    expect(scene.radius).toBeGreaterThan(4);

    // Storey elevations stack bottom-to-top
    expect(getStoreyElevation("00 - Infraestrutura", 0)).toBeLessThan(
      getStoreyElevation("01 - Térreo", 1)
    );
    expect(getStoreyElevation("01 - Térreo", 1)).toBeLessThan(
      getStoreyElevation("02 - Pavimento Superior", 2)
    );

    // Elements filtered by storey
    const terreoEls = scene.elements.filter((e) => e.storeyName === "01 - Térreo");
    expect(terreoEls.length).toBeGreaterThan(5);
    for (const el of terreoEls) {
      expect(el.bounds.dx).toBeGreaterThan(0);
      expect(el.bounds.dy).toBeGreaterThan(0);
      expect(el.bounds.dz).toBeGreaterThan(0);
    }
  });

  it("projeta pontos 3D com precisão para órbita isométrica", () => {
    const center = { x: 0, y: 0, z: 0 };
    const pOrigin = project3dPoint({ x: 0, y: 0, z: 0 }, center, Math.PI / 4, 0.58, 20, 600, 400);
    expect(pOrigin.sx).toBeCloseTo(300, 5);
    expect(pOrigin.sy).toBeCloseTo(200, 5);

    const pHigher = project3dPoint({ x: 0, y: 0, z: 3 }, center, Math.PI / 4, 0.58, 20, 600, 400);
    // Higher Z must project higher on screen (smaller sy)
    expect(pHigher.sy).toBeLessThan(pOrigin.sy);
  });
});

describe("Sprint 6A — PWA Offline & Status de Rede", () => {
  it("retorna metadados claros para estados Online e Offline no canteiro", () => {
    const online = getNetworkStatusMeta(true);
    const offline = getNetworkStatusMeta(false);

    expect(online.shortLabel).toBe("Online");
    expect(offline.shortLabel).toBe("Offline");
    expect(offline.label).toContain("IndexedDB");
    expect(typeof isOfflineCapable()).toBe("boolean");
    expect(typeof isStandaloneDisplay()).toBe("boolean");
  });
});
