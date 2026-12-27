import { describe, it, expect } from "vitest";
import {
  detectHeaderAndColumns,
  parseDecimalValue,
  previewBudgetImport,
  buildStagesFromImport,
  importCompositionsToCustomBase,
} from "../excelImporter";
import { buildBudgetWorkbook } from "../exportExcel";
import {
  parseIfcContent,
  getDemoIfcContent,
  buildMemoryLinesFromBimGroup,
} from "../ifcParser";
import { auditBudgetForEdital } from "../editalAudit";
import { generateBudgetPdf } from "../exportPdf";
import { createDemoBudget } from "../../data/demoBudget";
import { DEMO_BASES, createDefaultCustomBase } from "../../data/demoBases";
import type { CompanySettings } from "../../types";

const DEMO_COMPANY: CompanySettings = {
  razaoSocial: "OrçaObras Engenharia Ltda",
  cnpj: "12.345.678/0001-99",
  endereco: "Av. Santos Dumont, 1500",
  cidadeUf: "Fortaleza / CE",
  telefone: "(85) 3333-4444",
  email: "contato@orcaobras.com.br",
  responsavelTecnico: "Eng. Lucas Moreira",
  creaCau: "CREA-CE 123456",
  logoDataUrl: null,
};

describe("Fase 2 — Importação de Planilhas Excel / CSV (CAIXA & SINAPI)", () => {
  it("faz parse decimal de formatos BR e US corretamente", () => {
    expect(parseDecimalValue("R$ 1.234,56")).toBe("1234.56");
    expect(parseDecimalValue("45,90")).toBe("45.9");
    expect(parseDecimalValue("1,234.56")).toBe("1234.56");
    expect(parseDecimalValue(98.75)).toBe("98.75");
    expect(parseDecimalValue("—")).toBeNull();
  });

  it("detecta cabeçalho, hierarquia EAP e reconcilia códigos contra as bases carregadas", () => {
    const sinapi = DEMO_BASES[0];
    const sampleComp = sinapi.compositions[0];
    const samplePrice = sinapi.composition_prices.find(
      (p) => p.code === sampleComp.code && p.reference_key === sampleComp.reference_key
    );

    const rows: (string | number | null)[][] = [
      ["PLANILHA ORÇAMENTÁRIA — OBRA ESCOLA MUNICIPAL"],
      ["Item", "Fonte", "Código", "Descrição", "Und", "Qtd", "Preço Unit. s/ BDI"],
      ["1", null, null, "SERVIÇOS PRELIMINARES", null, null, null],
      ["1.1", null, null, "CANTEIRO DE OBRAS", null, null, null],
      [
        "1.1.1",
        sinapi.source_key.toUpperCase(),
        String(sampleComp.code),
        sampleComp.description,
        sampleComp.unit,
        "12,50",
        samplePrice?.base_unit_cost ?? "100,00",
      ],
      ["1.1.2", "SINAPI", "999999", "SERVIÇO CUSTOMIZADO FORA DA BASE", "m²", "20", "R$ 55,40"],
      ["", "", "", "TOTAL GERAL", "", "", ""],
    ];

    const mapping = detectHeaderAndColumns(rows);
    expect(mapping.headerRowIndex).toBe(1);
    expect(mapping.itemPathCol).toBe(0);
    expect(mapping.codeCol).toBe(2);
    expect(mapping.descriptionCol).toBe(3);

    const opts = {
      defaultSourceKey: sinapi.source_key,
      defaultReferenceKey: sampleComp.reference_key,
      defaultRegion: sinapi.regions[0],
      defaultRegime: sinapi.regimes[0],
      priceStrategy: "KEEP_SHEET" as const,
      bases: DEMO_BASES,
    };

    const preview = previewBudgetImport(rows, mapping, opts);
    expect(preview.stagesCount).toBe(2);
    expect(preview.itemsCount).toBe(2);
    expect(preview.matchedCount).toBe(1);
    expect(preview.notFoundCount).toBe(1);

    const stages = buildStagesFromImport(preview, opts);
    expect(stages.length).toBe(2);
    expect(stages[1].parentId).toBe(stages[0].id);
    expect(stages[1].items.length).toBe(2);
    expect(typeof stages[1].items[0].code).toBe("string");
    expect(stages[1].items[0].code).toBe(String(sampleComp.code));
  });

  it("importa composições direto para a Base Própria", () => {
    const custom = createDefaultCustomBase();
    const rows: (string | number | null)[][] = [
      ["Código", "Descrição", "Und", "Preço Unit."],
      ["CPU-901", "PINTURA EPÓXI PISO INDUSTRIAL", "m²", "84,50"],
      ["CPU-902", "IMPERMEABILIZAÇÃO COM MANTA 4MM", "m²", "112,00"],
    ];
    const mapping = detectHeaderAndColumns(rows);
    const res = importCompositionsToCustomBase(rows, mapping, custom);
    expect(res.importedCount).toBe(2);
    expect(res.updatedBase.compositions.some((c) => c.code === "CPU-901")).toBe(true);
  });
});

describe("Fase 2 — Exportação Excel (.xlsx) com Fórmulas Nativas (CAIXA / TCU)", () => {
  it("gera fórmulas nativas em Sintético, BDI TCU, Encargos, Curva ABC, Cronograma e Capa via ExcelJS", async () => {
    const budget = createDemoBudget();
    const wb = await buildBudgetWorkbook(budget, DEMO_BASES, DEMO_COMPANY, {
      mode: "LICITACAO_CAIXA",
    });

    const sheetNames = wb.worksheets.map((ws) => ws.name);
    expect(sheetNames).toContain("Capa e Resumo");
    expect(sheetNames).toContain("Sintético");
    expect(sheetNames).toContain("Analítico (CPU)");
    expect(sheetNames).toContain("BDI (TCU)");
    expect(sheetNames).toContain("Encargos Sociais");
    expect(sheetNames).toContain("Curva ABC Insumos");
    expect(sheetNames).toContain("Cronograma");

    const getFormula = (ws: { getCell: (addr: string) => { value: unknown } } | undefined, addr: string): string | undefined => {
      const val = ws?.getCell(addr).value;
      if (val && typeof val === "object" && "formula" in val) {
        return String((val as { formula: string }).formula);
      }
      return undefined;
    };

    const collectFormulas = (ws: { eachRow: (cb: (row: { eachCell: (cb2: (cell: { value: unknown }) => void) => void }) => void) => void } | undefined): string[] => {
      const out: string[] = [];
      ws?.eachRow((row) => {
        row.eachCell((cell) => {
          const val = cell.value;
          if (val && typeof val === "object" && "formula" in val) {
            out.push(String((val as { formula: string }).formula));
          }
        });
      });
      return out;
    };

    // Verify BDI TCU official formula
    const wsBdi = wb.getWorksheet("BDI (TCU)");
    expect(getFormula(wsBdi, "C14")).toBe("SUM(C10:C13)");
    expect(getFormula(wsBdi, "C15")).toContain("(((1+C5+C6+C7)*(1+C8)*(1+C9))/(1-C14))-1");

    // Verify cross-sheet links on Capa e Resumo
    const wsCapa = wb.getWorksheet("Capa e Resumo");
    expect(getFormula(wsCapa, "B11")).toMatch(/^'Sintético'!N\d+$/);
    expect(getFormula(wsCapa, "B13")).toMatch(/^'Sintético'!O\d+$/);
    expect(getFormula(wsCapa, "B12")).toBe("B13-B11");

    // Verify Sintético has ROUND and SUM formulas
    const wsSint = wb.getWorksheet("Sintético");
    const sintFormulas = collectFormulas(wsSint);
    expect(sintFormulas.some((f) => f.startsWith("ROUND("))).toBe(true);
    expect(sintFormulas.some((f) => f.startsWith("SUM("))).toBe(true);

    // Verify Curva ABC has cumulative percentage and Classe A/B/C formulas
    const wsAbc = wb.getWorksheet("Curva ABC Insumos");
    const abcFormulas = collectFormulas(wsAbc);
    expect(abcFormulas.some((f) => f.includes("IF(J"))).toBe(true);

    // Verify Cronograma has monthly ROUND & SUM formulas
    const wsSched = wb.getWorksheet("Cronograma");
    const schedFormulas = collectFormulas(wsSched);
    expect(schedFormulas.some((f) => f.startsWith("ROUND($C"))).toBe(true);
    expect(schedFormulas.some((f) => f.startsWith("SUM("))).toBe(true);
  });
});

describe("Fase 2 — Parser BIM / IFC STEP e vínculo com Memória de Cálculo", () => {
  it("extrai elementos construtivos, pavimentos e quantidades do modelo IFC4 demonstrativo", () => {
    const ifcText = getDemoIfcContent();
    const res = parseIfcContent(ifcText, "residencia_demo_bim.ifc");

    expect(res.schema).toBe("IFC4");
    expect(res.totalElements).toBeGreaterThanOrEqual(20);
    expect(res.storeys).toContain("01 - Térreo");
    expect(res.storeys).toContain("02 - Pavimento Superior");
    expect(res.storeys).toContain("00 - Infraestrutura");

    const wallsTerreo = res.groups.find(
      (g) => g.ifcClass === "IFCWALLSTANDARDCASE" && g.storeyName === "01 - Térreo"
    );
    expect(wallsTerreo).toBeDefined();
    expect(wallsTerreo!.elementCount).toBe(4);
    expect(wallsTerreo!.totalAreaM2).toBe("153.60");
    expect(wallsTerreo!.suggestedUnit).toBe("m²");

    const memLines = buildMemoryLinesFromBimGroup(wallsTerreo!, "area");
    expect(memLines).toHaveLength(1);
    expect(memLines[0].location).toContain("[BIM]");
    expect(memLines[0].formula).toBe("153.60");
  });
});

describe("Fase 2 — Auditoria Pré-Licitação (Conformidade CAIXA / TCU)", () => {
  it("detecta itens sem preço, quantidade zero, BDI fora da faixa TCU e cronograma != 100%", () => {
    const budget = createDemoBudget();
    // Inject deliberate compliance violations
    budget.bdiPadrao = "45.00"; // way above TCU max
    budget.stages[0].items[0].quantity = "0";
    budget.stages[0].items[0].baseUnitPrice = null;
    budget.stages[0].items[0].manualUnitPrice = null;
    budget.stages[0].items[0].priceStatus = "MISSING";
    budget.schedule[budget.stages[0].id] = ["10", "10", "0", "0", "0", "0"]; // sums to 20% != 100%

    const report = auditBudgetForEdital(budget, DEMO_BASES, DEMO_COMPANY);
    expect(report.readyForBidding).toBe(false);
    expect(report.errorCount).toBeGreaterThanOrEqual(3);
    expect(report.findings.some((f) => f.id === "missing-prices")).toBe(true);
    expect(report.findings.some((f) => f.id === "zero-qty")).toBe(true);
    expect(report.findings.some((f) => f.id === "bdi-std-out-of-range")).toBe(true);
    expect(report.findings.some((f) => f.id === "schedule-not-100")).toBe(true);
  });

  it("gera PDF vetorial multi-seção sem erros", () => {
    const budget = createDemoBudget();
    const doc = generateBudgetPdf(budget, DEMO_BASES, DEMO_COMPANY, {
      sections: ["capa", "sintetico", "bdi", "encargos", "cronograma"],
      orientation: "landscape",
    });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(5);
  });
});
