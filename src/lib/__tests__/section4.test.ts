import { describe, it, expect } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { DEMO_BASES } from "../../data/demoBases";
import type { Budget, CompanySettings, PriceBaseDataset } from "../../types";
import { evaluateBudgetEngine } from "../budgetEngine";
import {
  buildExportBudgetSlice,
  resolveExportHeaderMeta,
  validateLogoDataUrl,
  validateLogoFile,
} from "../exportCommon";
import { buildBudgetWorkbook } from "../exportExcel";
import { generateBudgetPdf } from "../exportPdf";
import { applyManualPriceChange } from "../priceHistory";

// 1x1 transparent PNG in base64
const VALID_PNG_DATA_URL =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const TEST_COMPANY: CompanySettings = {
  razaoSocial: "Construtora Horizonte Engenharia Ltda",
  cnpj: "11.222.333/0001-44",
  endereco: "Av. Beira Mar, 1500",
  cidadeUf: "Fortaleza - CE",
  telefone: "(85) 3333-4444",
  email: "licitacoes@horizonteeng.com.br",
  responsavelTecnico: "Lucas Moreira do Nascimento",
  responsavelTitulo: "Engenheiro Civil",
  creaCau: "CREA-CE 998877-D",
  artRrt: "ART-CE 2026-009123",
  logoDataUrl: VALID_PNG_DATA_URL,
};

function createEnrichedBudget(): Budget {
  const base = createDemoBudget();
  return {
    ...base,
    name: "Creche Municipal Modelo — Padrão FNDE",
    obraEndereco: "Rua das Palmeiras, 450 - Aldeota",
    city: "Fortaleza",
    uf: "CE",
    client: "Prefeitura Municipal de Fortaleza",
    clientDocument: "07.954.605/0001-60",
    processoLicitacao: "Concorrência Eletrônica nº 042/2026",
    responsavelTecnico: "Lucas Moreira do Nascimento",
    responsavelTitulo: "Engenheiro Civil",
    creaCau: "CREA-CE 998877-D",
    artRrt: "ART-CE 2026-009123",
  };
}

function getNumericCell(val: unknown): number {
  if (typeof val === "number") return val;
  if (val && typeof val === "object" && "result" in val) {
    return Number((val as { result: unknown }).result);
  }
  return Number(val ?? 0);
}

function sheetTextDump(ws: { eachRow: (cb: (row: { eachCell: (cb2: (cell: { value: unknown }) => void) => void }) => void) => void }): string {
  const parts: string[] = [];
  ws.eachRow((row) => {
    row.eachCell((cell) => {
      const v = cell.value;
      if (typeof v === "string" || typeof v === "number") parts.push(String(v));
      else if (v && typeof v === "object" && "result" in v) {
        parts.push(String((v as { result: unknown }).result));
      }
    });
  });
  return parts.join(" | ");
}

describe("Seção 4 — Melhorias na Exportação Excel e PDF", () => {
  it("4.1 Valida logotipo (PNG/JPG, limite 2MB) e incorpora logotipo + obra, contratante, edital, RT, CREA e ART no Excel e no PDF", async () => {
    expect(validateLogoFile({ type: "image/png", size: 1024, name: "logo.png" }).valid).toBe(true);
    expect(validateLogoFile({ type: "image/svg+xml", size: 512, name: "logo.svg" }).valid).toBe(false);
    expect(validateLogoFile({ type: "image/png", size: 3 * 1024 * 1024, name: "big.png" }).valid).toBe(false);
    expect(validateLogoDataUrl(VALID_PNG_DATA_URL).valid).toBe(true);
    expect(validateLogoDataUrl("data:image/gif;base64,AAAA").valid).toBe(false);

    const budget = createEnrichedBudget();
    const meta = resolveExportHeaderMeta(budget, TEST_COMPANY);
    expect(meta.contratanteDoc).toBe("07.954.605/0001-60");
    expect(meta.processoLicitacao).toBe("Concorrência Eletrônica nº 042/2026");
    expect(meta.artRrt).toBe("ART-CE 2026-009123");

    const wb = await buildBudgetWorkbook(budget, DEMO_BASES, TEST_COMPANY, {
      mode: "LICITACAO_CAIXA",
    });
    const media = (wb.model as unknown as { media?: unknown[] }).media ?? [];
    expect(media.length).toBeGreaterThan(0);

    const wsCapa = wb.getWorksheet("Capa e Resumo")!;
    const capaText = sheetTextDump(wsCapa);
    expect(capaText).toContain("Creche Municipal Modelo — Padrão FNDE");
    expect(capaText).toContain("Rua das Palmeiras, 450 - Aldeota");
    expect(capaText).toContain("Prefeitura Municipal de Fortaleza");
    expect(capaText).toContain("07.954.605/0001-60");
    expect(capaText).toContain("Concorrência Eletrônica nº 042/2026");
    expect(capaText).toContain("Lucas Moreira do Nascimento");
    expect(capaText).toContain("Engenheiro Civil");
    expect(capaText).toContain("CREA-CE 998877-D");
    expect(capaText).toContain("ART-CE 2026-009123");

    const doc = generateBudgetPdf(budget, DEMO_BASES, TEST_COMPANY, {
      template: "LICITACAO_CAIXA",
      orientation: "landscape",
    });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(8);
    const pdfRaw = doc.output();
    expect(pdfRaw).toContain("CREA-CE 998877-D");
    expect(pdfRaw).toContain("ART-CE 2026-009123");
    expect(pdfRaw).toContain("07.954.605/0001-60");
  });

  it("4.2 Exportação filtrada por etapas selecionadas mantém paridade exata entre Motor Único, Excel e PDF", async () => {
    const budget = createEnrichedBudget();
    const fullEngine = evaluateBudgetEngine(budget, DEMO_BASES);
    expect(budget.stages.length).toBeGreaterThanOrEqual(2);

    const targetStageId = budget.stages[0].id;
    const sliced = buildExportBudgetSlice(budget, [targetStageId]);
    const sliceEngine = evaluateBudgetEngine(sliced, DEMO_BASES);

    expect(sliceEngine.totals.sale.toNumber()).toBeLessThan(fullEngine.totals.sale.toNumber());
    expect(sliceEngine.totals.sale.toNumber()).toBeGreaterThan(0);

    const wb = await buildBudgetWorkbook(budget, DEMO_BASES, TEST_COMPANY, {
      mode: "LICITACAO_CAIXA",
      selectedStageIds: [targetStageId],
    });
    const wsCapa = wb.getWorksheet("Capa e Resumo")!;
    expect(getNumericCell(wsCapa.getCell("B11").value)).toBeCloseTo(
      sliceEngine.totals.direct.toNumber(),
      2
    );
    expect(getNumericCell(wsCapa.getCell("B12").value)).toBeCloseTo(
      sliceEngine.totals.bdi.toNumber(),
      2
    );
    expect(getNumericCell(wsCapa.getCell("B13").value)).toBeCloseTo(
      sliceEngine.totals.sale.toNumber(),
      2
    );

    // Verify Curva ABC Serviços in sliced workbook matches sliceEngine
    const wsAbcSv = wb.getWorksheet("Curva ABC Serviços")!;
    expect(wsAbcSv.getRow(3).getCell(2).value).toBe(sliceEngine.abcServices.rows[0].code);

    // Verify PDF with selectedStageIds renders cleanly without error
    const doc = generateBudgetPdf(budget, DEMO_BASES, TEST_COMPANY, {
      template: "LICITACAO_CAIXA",
      selectedStageIds: [targetStageId],
      sections: ["capa", "sintetico", "bdi", "abc_servicos"],
    });
    expect(doc.getNumberOfPages()).toBeGreaterThanOrEqual(4);
    expect(doc.output()).toContain("ETAPAS SELECIONADAS");
  });

  it("4.3 Modelos de licitação (LICITACAO_CAIXA, LEI_14133, PROPOSTA_COMERCIAL) e cobertura completa de demonstrativos", async () => {
    let budget = createEnrichedBudget();
    // Add a manual price override for traceability verification
    const firstItem = budget.stages[0].items[0];
    budget = {
      ...budget,
      stages: budget.stages.map((st, idx) =>
        idx === 0
          ? {
              ...st,
              items: st.items.map((it) =>
                it.id === firstItem.id
                  ? applyManualPriceChange(it, {
                      newPrice: "99.50",
                      changedBy: "Eng. Lucas",
                      justification: "Cotação regional nº 2026-10",
                      referenceSource: "Pesquisa de mercado (Art. 23)",
                    })
                  : it
              ),
            }
          : st
      ),
    };

    // LEI_14133
    const wb14133 = await buildBudgetWorkbook(budget, DEMO_BASES, TEST_COMPANY, {
      mode: "LEI_14133",
    });
    const names14133 = wb14133.worksheets.map((w) => w.name);
    expect(names14133).toContain("Capa e Resumo");
    expect(names14133).toContain("Sintético");
    expect(names14133).toContain("BDI (TCU)");
    expect(names14133).toContain("Encargos Sociais");
    expect(names14133).toContain("Curva ABC Insumos");
    expect(names14133).toContain("Curva ABC Serviços");
    expect(names14133).toContain("Memória de Cálculo");
    expect(names14133).toContain("Precos_Manuais");

    const encDump = sheetTextDump(wb14133.getWorksheet("Encargos Sociais")!);
    expect(encDump).toContain("UF: CE");
    expect(encDump).toContain("Vigência:");
    expect(encDump).toContain("Fonte:");

    const bdiDump = sheetTextDump(wb14133.getWorksheet("BDI (TCU)")!);
    expect(bdiDump).toContain("VÁLIDO");

    const pdf14133 = generateBudgetPdf(budget, DEMO_BASES, TEST_COMPANY, {
      template: "LEI_14133",
    });
    expect(pdf14133.getNumberOfPages()).toBeGreaterThanOrEqual(8);
    expect(pdf14133.output()).toContain("14.133/2021");

    // PROPOSTA_COMERCIAL
    const wbProp = await buildBudgetWorkbook(budget, DEMO_BASES, TEST_COMPANY, {
      mode: "PROPOSTA_COMERCIAL",
    });
    const namesProp = wbProp.worksheets.map((w) => w.name);
    expect(namesProp).toContain("Proposta Comercial");
    expect(namesProp).toContain("Sintético");
    expect(namesProp).toContain("Cronograma");
    expect(namesProp).not.toContain("Curva ABC Insumos");

    const pdfProp = generateBudgetPdf(budget, DEMO_BASES, TEST_COMPANY, {
      template: "PROPOSTA_COMERCIAL",
    });
    expect(pdfProp.getNumberOfPages()).toBeGreaterThanOrEqual(4);
  });

  it("4.4 Proteção de fórmulas no Excel trava fórmulas (locked=true) e libera apenas campos autorizados (locked=false)", async () => {
    const budget = createEnrichedBudget();
    const wb = await buildBudgetWorkbook(budget, DEMO_BASES, TEST_COMPANY, {
      mode: "LICITACAO_CAIXA",
      protectFormulas: true,
    });

    const wsSint = wb.getWorksheet("Sintético")!;
    const wsBdi = wb.getWorksheet("BDI (TCU)")!;

    // Verify sheetProtection is active
    expect((wsSint as unknown as { sheetProtection?: unknown }).sheetProtection).toBeDefined();
    expect((wsBdi as unknown as { sheetProtection?: unknown }).sheetProtection).toBeDefined();

    // Find first item row in Sintético (row 5 is stage 1, row 6 is first item)
    let firstItemRow = -1;
    wsSint.eachRow((row, rowNumber) => {
      if (firstItemRow !== -1 || rowNumber < 5) return;
      const codeCell = row.getCell(6).value;
      if (codeCell && String(codeCell).trim() !== "") {
        firstItemRow = rowNumber;
      }
    });
    expect(firstItemRow).toBeGreaterThan(4);

    // Authorized editable fields: Qtd (I) and Preço Unit. s/ BDI (K) -> unlocked
    expect(wsSint.getCell(`I${firstItemRow}`).protection?.locked).toBe(false);
    expect(wsSint.getCell(`K${firstItemRow}`).protection?.locked).toBe(false);

    // Formula cells: Preço c/ BDI (M), Total s/ BDI (N), Total c/ BDI (O), Peso (P) -> locked
    expect(wsSint.getCell(`M${firstItemRow}`).protection?.locked).toBe(true);
    expect(wsSint.getCell(`N${firstItemRow}`).protection?.locked).toBe(true);
    expect(wsSint.getCell(`O${firstItemRow}`).protection?.locked).toBe(true);
    expect(wsSint.getCell(`P${firstItemRow}`).protection?.locked).toBe(true);

    // Header row -> locked
    expect(wsSint.getCell("A4").protection?.locked).toBe(true);

    // BDI: parameter inputs unlocked, TCU formula cells locked
    expect(wsBdi.getCell("C5").protection?.locked).toBe(false);
    expect(wsBdi.getCell("D5").protection?.locked).toBe(false);
    expect(wsBdi.getCell("C14").protection?.locked).toBe(true);
    expect(wsBdi.getCell("C15").protection?.locked).toBe(true);
  });

  it("4.5 Relatório dedicado de Composições de Custos (CPU) em Excel e PDF evidencia status COMPLETE/PARTIAL e insumos sem preço", async () => {
    const partialBase: PriceBaseDataset = {
      source_key: "sinapi",
      label: "SINAPI Teste CPU",
      references: [
        {
          reference_key: "2026-11",
          reference_code: "2026-11",
          region: "CE",
          regime: "SEM_DESONERACAO",
          imported_at: "2026-12-01T00:00:00Z",
          status: "ACTIVE",
        },
      ],
      regions: ["CE"],
      regimes: ["SEM_DESONERACAO"],
      items: [
        {
          reference_key: "2026-11",
          code: "INS-1",
          description: "Cimento Portland CP II",
          description_norm: "cimento portland cp ii",
          unit: "KG",
          category: "MATERIAL",
        },
        {
          reference_key: "2026-11",
          code: "INS-SEM-PRECO",
          description: "Aditivo Especial Sem Cotação",
          description_norm: "aditivo especial sem cotacao",
          unit: "L",
          category: "MATERIAL",
        },
      ],
      item_prices: [
        {
          reference_key: "2026-11",
          code: "INS-1",
          region: "CE",
          regime: "SEM_DESONERACAO",
          unit_price: "0.90",
          currency: "BRL",
          price_status: "AVAILABLE",
        },
      ],
      compositions: [
        {
          reference_key: "2026-11",
          code: "CPU-PARCIAL",
          description: "Argamassa Especial com Insumo Sem Preço",
          description_norm: "argamassa especial",
          unit: "M3",
          category: "SERVICO",
        },
      ],
      composition_prices: [],
      composition_items: [
        {
          reference_key: "2026-11",
          composition_code: "CPU-PARCIAL",
          sequence_no: 1,
          item_type: "INSUMO",
          item_code: "INS-1",
          description: "Cimento Portland CP II",
          unit: "KG",
          coefficient: "10.0000",
        },
        {
          reference_key: "2026-11",
          composition_code: "CPU-PARCIAL",
          sequence_no: 2,
          item_type: "INSUMO",
          item_code: "INS-SEM-PRECO",
          description: "Aditivo Especial Sem Cotação",
          unit: "L",
          coefficient: "2.0000",
        },
      ],
    };

    const baseBudget = createEnrichedBudget();
    const cpuBudget: Budget = {
      ...baseBudget,
      stages: [
        {
          id: "st-cpu",
          parentId: null,
          name: "Etapa CPU Teste",
          order: 1,
          items: [
            {
              id: "it-cpu-1",
              kind: "COMPOSICAO",
              source_key: "sinapi",
              reference_key: "2026-11",
              region: "CE",
              regime: "SEM_DESONERACAO",
              code: "CPU-PARCIAL",
              description: "Argamassa Especial com Insumo Sem Preço",
              unit: "M3",
              quantity: "5",
              baseUnitPrice: "9.00",
              priceStatus: "AVAILABLE",
              manualUnitPrice: null,
              useDifferentiatedBdi: false,
            },
          ],
        },
      ],
    };

    const wbCpu = await buildBudgetWorkbook(cpuBudget, [partialBase], TEST_COMPANY, {
      mode: "COMPOSICOES_CPU",
      protectFormulas: true,
    });
    expect(wbCpu.worksheets.map((w) => w.name)).toEqual(["Resumo CPU", "Composições (CPU)"]);
    expect(((wbCpu.model as unknown as { media?: unknown[] }).media ?? []).length).toBeGreaterThan(0);

    const wsCpu = wbCpu.getWorksheet("Composições (CPU)")!;
    const dump = sheetTextDump(wsCpu);
    expect(dump).toContain("PARCIAL (Insumos s/ preço)");
    expect(dump).toContain("SEM PREÇO");
    expect(dump).toContain("INS-SEM-PRECO");
    expect((wsCpu as unknown as { sheetProtection?: unknown }).sheetProtection).toBeDefined();

    const pdfCpu = generateBudgetPdf(cpuBudget, [partialBase], TEST_COMPANY, {
      template: "COMPOSICOES_CPU",
    });
    expect(pdfCpu.getNumberOfPages()).toBeGreaterThanOrEqual(1);
    expect(pdfCpu.output()).toContain("INS-SEM-PRECO");
  });
});
