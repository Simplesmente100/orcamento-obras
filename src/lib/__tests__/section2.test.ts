import { describe, expect, it } from "vitest";
import type { Budget, BudgetLineItem, CompanySettings, PriceBaseDataset } from "../../types";
import { createDefaultBdiParams } from "../bdi";
import { createEncargosPreset } from "../encargos";
import { evaluateBudgetEngine } from "../budgetEngine";
import {
  applyManualPriceChange,
  getManualPriceSummary,
  restoreOfficialPrice,
} from "../priceHistory";
import { finalizeBudgetWithGate } from "../budgetIntegrity";
import { fromCloudBudgetPayload, toCloudBudgetPayload } from "../budgetSyncContract";
import { buildBudgetWorkbook } from "../exportExcel";

const TEST_COMPANY: CompanySettings = {
  razaoSocial: "Construtora Teste Engenharia Ltda",
  cnpj: "12.345.678/0001-99",
  endereco: "Av. Santos Dumont, 1000",
  cidadeUf: "Fortaleza/CE",
  telefone: "(85) 3000-0000",
  email: "engenharia@teste.com.br",
  responsavelTecnico: "Eng. Lucas Moreira",
  creaCau: "CREA-CE 123456",
  logoDataUrl: null,
};

function makeOfficialBase(): PriceBaseDataset {
  return {
    source_key: "sinapi",
    label: "SINAPI 2026-11 CE",
    isDemo: false,
    references: [
      {
        reference_key: "2026-11",
        reference_code: "2026-11",
        region: "CE",
        regime: "SEM_DESONERACAO",
        imported_at: "2026-12-01T00:00:00.000Z",
        status: "ACTIVE",
      },
    ],
    regions: ["CE"],
    regimes: ["SEM_DESONERACAO"],
    items: [
      {
        reference_key: "2026-11",
        code: "1379",
        description: "Cimento Portland CP II-32",
        description_norm: "cimento portland cp ii-32",
        unit: "KG",
        category: "MATERIAL",
      },
      {
        reference_key: "2026-11",
        code: "4750",
        description: "Pedreiro com encargos complementares",
        description_norm: "pedreiro com encargos complementares",
        unit: "H",
        category: "MAO_DE_OBRA",
      },
      {
        reference_key: "2026-11",
        code: "9999",
        description: "Insumo sem preço publicado",
        description_norm: "insumo sem preco publicado",
        unit: "UN",
        category: "MATERIAL",
      },
    ],
    item_prices: [
      {
        reference_key: "2026-11",
        code: "1379",
        region: "CE",
        regime: "SEM_DESONERACAO",
        unit_price: "0.87",
        currency: "BRL",
        price_status: "AVAILABLE",
      },
      {
        reference_key: "2026-11",
        code: "4750",
        region: "CE",
        regime: "SEM_DESONERACAO",
        unit_price: "28.50",
        currency: "BRL",
        price_status: "AVAILABLE",
      },
      {
        reference_key: "2026-11",
        code: "9999",
        region: "CE",
        regime: "SEM_DESONERACAO",
        unit_price: null,
        currency: "BRL",
        price_status: "MISSING",
      },
    ],
    compositions: [
      {
        reference_key: "2026-11",
        code: "COMP-OK",
        description: "Alvenaria completa",
        description_norm: "alvenaria completa",
        unit: "M2",
        category: "SERVICO",
      },
      {
        reference_key: "2026-11",
        code: "COMP-NO-ANA",
        description: "Composição sem analítico",
        description_norm: "composicao sem analitico",
        unit: "M2",
        category: "SERVICO",
      },
      {
        reference_key: "2026-11",
        code: "COMP-PARTIAL",
        description: "Composição parcial",
        description_norm: "composicao parcial",
        unit: "M2",
        category: "SERVICO",
      },
      {
        reference_key: "2026-11",
        code: "COMP-CYCLE-A",
        description: "Composição cíclica A",
        description_norm: "composicao ciclica a",
        unit: "M2",
        category: "SERVICO",
      },
      {
        reference_key: "2026-11",
        code: "COMP-CYCLE-B",
        description: "Composição cíclica B",
        description_norm: "composicao ciclica b",
        unit: "M2",
        category: "SERVICO",
      },
    ],
    composition_prices: [
      {
        reference_key: "2026-11",
        code: "COMP-OK",
        region: "CE",
        regime: "SEM_DESONERACAO",
        base_unit_cost: "37.20",
        currency: "BRL",
        price_status: "AVAILABLE",
      },
      {
        reference_key: "2026-11",
        code: "COMP-NO-ANA",
        region: "CE",
        regime: "SEM_DESONERACAO",
        base_unit_cost: "50.00",
        currency: "BRL",
        price_status: "AVAILABLE",
      },
      {
        reference_key: "2026-11",
        code: "COMP-PARTIAL",
        region: "CE",
        regime: "SEM_DESONERACAO",
        base_unit_cost: "20.00",
        currency: "BRL",
        price_status: "AVAILABLE",
      },
    ],
    composition_items: [
      // COMP-OK: 10 kg cimento (8.70) + 1 h pedreiro (28.50) = 37.20
      {
        reference_key: "2026-11",
        composition_code: "COMP-OK",
        sequence_no: 1,
        item_type: "INSUMO",
        item_code: "1379",
        description: "Cimento Portland CP II-32",
        unit: "KG",
        coefficient: "10",
        category: "MATERIAL",
      },
      {
        reference_key: "2026-11",
        composition_code: "COMP-OK",
        sequence_no: 2,
        item_type: "INSUMO",
        item_code: "4750",
        description: "Pedreiro com encargos complementares",
        unit: "H",
        coefficient: "1",
        category: "MAO_DE_OBRA",
      },
      // COMP-PARTIAL: 1 priced + 1 missing
      {
        reference_key: "2026-11",
        composition_code: "COMP-PARTIAL",
        sequence_no: 1,
        item_type: "INSUMO",
        item_code: "1379",
        description: "Cimento Portland CP II-32",
        unit: "KG",
        coefficient: "5",
        category: "MATERIAL",
      },
      {
        reference_key: "2026-11",
        composition_code: "COMP-PARTIAL",
        sequence_no: 2,
        item_type: "INSUMO",
        item_code: "9999",
        description: "Insumo sem preço publicado",
        unit: "UN",
        coefficient: "1",
        category: "MATERIAL",
      },
      // COMP-CYCLE-A <-> COMP-CYCLE-B
      {
        reference_key: "2026-11",
        composition_code: "COMP-CYCLE-A",
        sequence_no: 1,
        item_type: "COMPOSICAO",
        item_code: "COMP-CYCLE-B",
        description: "Composição cíclica B",
        unit: "M2",
        coefficient: "1",
        category: "SERVICO",
      },
      {
        reference_key: "2026-11",
        composition_code: "COMP-CYCLE-B",
        sequence_no: 1,
        item_type: "COMPOSICAO",
        item_code: "COMP-CYCLE-A",
        description: "Composição cíclica A",
        unit: "M2",
        coefficient: "1",
        category: "SERVICO",
      },
    ],
  };
}

function makeCleanBudget(): Budget {
  const bdiParams = createDefaultBdiParams("EDIFICIOS");
  const bdiDiffParams = createDefaultBdiParams("FORNECIMENTO_MATERIAIS");
  return {
    id: "bud-sec2-clean",
    name: "Obra Limpa Seção 2",
    client: "Prefeitura Teste",
    city: "Fortaleza",
    uf: "CE",
    obraType: "EDIFICIOS",
    areaM2: "100",
    responsavelTecnico: "Eng. Lucas Moreira",
    creaCau: "CREA-CE 123456",
    defaultSourceKey: "sinapi",
    defaultReferenceKey: "2026-11",
    defaultRegion: "CE",
    defaultRegime: "SEM_DESONERACAO",
    bdiPadrao: "22.12",
    bdiDiferenciado: "14.02",
    bdiParams,
    bdiDiffParams,
    encargos: createEncargosPreset("SEM_DESONERACAO"),
    stages: [
      {
        id: "st-1",
        parentId: null,
        name: "Alvenaria e Vedações",
        order: 1,
        items: [
          {
            id: "it-1",
            kind: "COMPOSICAO",
            source_key: "sinapi",
            reference_key: "2026-11",
            region: "CE",
            regime: "SEM_DESONERACAO",
            code: "COMP-OK",
            description: "Alvenaria completa",
            unit: "M2",
            quantity: "50",
            baseUnitPrice: "37.20",
            priceStatus: "AVAILABLE",
            manualUnitPrice: null,
            useDifferentiatedBdi: false,
            category: "SERVICO",
          },
          {
            id: "it-2",
            kind: "INSUMO",
            source_key: "sinapi",
            reference_key: "2026-11",
            region: "CE",
            regime: "SEM_DESONERACAO",
            code: "1379",
            description: "Cimento Portland CP II-32",
            unit: "KG",
            quantity: "200",
            baseUnitPrice: "0.87",
            priceStatus: "AVAILABLE",
            manualUnitPrice: null,
            useDifferentiatedBdi: true,
            category: "MATERIAL",
          },
        ],
      },
    ],
    scheduleMonths: 3,
    schedule: { "st-1": ["33.33", "33.33", "33.34"] },
    measurements: [],
    createdAt: "2026-12-28T10:00:00.000Z",
    updatedAt: "2026-12-28T10:00:00.000Z",
  };
}

describe("Seção 2.1 — Motor Único de Cálculo (evaluateBudgetEngine)", () => {
  it("produz totais, BDI e Curva ABC idênticos entre engine, contrato de sync e Excel", async () => {
    const base = makeOfficialBase();
    const budget = makeCleanBudget();

    const engine = evaluateBudgetEngine(budget, [base]);

    // Clean budget must have valid BDI, complete composition, and 0 blockers/warnings
    expect(engine.engineVersion).toBe("2.1");
    expect(engine.bdi.isValid).toBe(true);
    expect(engine.compositionStats.complete).toBe(1);
    expect(engine.integrityReport.blockerCount).toBe(0);
    expect(engine.integrityReport.warningCount).toBe(0);
    expect(engine.integrityReport.score).toBe(100);
    expect(engine.abcServices.rows.length).toBe(2);
    expect(engine.abcInputs.rows.length).toBe(2);

    // Sync contract must carry exact same canonical totals
    const syncPayload = toCloudBudgetPayload(budget);
    expect(syncPayload.payload.sync_contract_version).toBe("2.1");
    expect(syncPayload.payload.engine_totals.total_without_bdi).toBe(
      engine.totals.direct.toFixed(2)
    );
    expect(syncPayload.payload.engine_totals.total_bdi).toBe(
      engine.totals.bdi.toFixed(2)
    );
    expect(syncPayload.payload.engine_totals.total_with_bdi).toBe(
      engine.totals.sale.toFixed(2)
    );

    // Excel workbook must match engine totals and ABC rows
    const wb = await buildBudgetWorkbook(budget, [base], TEST_COMPANY);
    const wsAbcSv = wb.getWorksheet("Curva ABC Serviços");
    expect(wsAbcSv).toBeDefined();
    expect(wsAbcSv!.getRow(3).getCell(2).value).toBe(engine.abcServices.rows[0].code);
    const abcCellVal = wsAbcSv!.getRow(3).getCell(7).value as
      | number
      | { formula: string; result: number };
    const abcNumeric = typeof abcCellVal === "number" ? abcCellVal : abcCellVal.result;
    expect(abcNumeric).toBe(engine.abcServices.rows[0].totalCost.toNumber());
    // Clean budget with no manual prices does not add Precos_Manuais sheet
    expect(wb.getWorksheet("Precos_Manuais")).toBeUndefined();
  });
});

describe("Seção 2.2 — Controle e Histórico de Preços Manuais", () => {
  it("registra histórico cronológico, restaura preço oficial, sobrevive ao sync e gera aba no Excel", async () => {
    const base = makeOfficialBase();
    const budget = makeCleanBudget();
    const origItem: BudgetLineItem = budget.stages[0].items[0];

    // 1. Primeira alteração manual
    const edited1 = applyManualPriceChange(origItem, {
      newPrice: "42.50",
      changedBy: "lucas@orcaobras.com.br",
      justification: "Cotação fornecedor local nº 2026-84",
      referenceSource: "Cotação fornecedor local",
      changedAt: "2026-12-28T10:15:00.000Z",
    });

    expect(edited1.manualUnitPrice).toBe("42.50");
    expect(edited1.priceHistory).toHaveLength(1);
    expect(edited1.priceHistory![0]).toMatchObject({
      originalPrice: "37.20",
      newPrice: "42.50",
      changedBy: "lucas@orcaobras.com.br",
      justification: "Cotação fornecedor local nº 2026-84",
      referenceSource: "Cotação fornecedor local",
      action: "MANUAL_OVERRIDE",
    });

    // 2. Segunda alteração manual (atualizando sobre o manual anterior)
    const edited2 = applyManualPriceChange(edited1, {
      newPrice: "41.00",
      changedBy: "maria@orcaobras.com.br",
      justification: "Negociação de desconto comercial",
      referenceSource: "Acordo comercial",
      changedAt: "2026-12-28T10:30:00.000Z",
    });

    expect(edited2.priceHistory).toHaveLength(2);
    expect(edited2.priceHistory![1].originalPrice).toBe("42.50");
    expect(edited2.priceHistory![1].newPrice).toBe("41.00");

    // Verificar resumo de preços manuais + persistência no contrato de sync + aba Excel
    const budgetWithManual: Budget = {
      ...budget,
      stages: [{ ...budget.stages[0], items: [edited2, budget.stages[0].items[1]] }],
    };

    const manualSummary = getManualPriceSummary(budgetWithManual);
    expect(manualSummary.activeManualCount).toBe(1);
    expect(manualSummary.totalChangeRecords).toBe(2);

    const cloudPayload = toCloudBudgetPayload(budgetWithManual);
    const roundTripped = fromCloudBudgetPayload({
      id: cloudPayload.id,
      name: cloudPayload.name,
      version: 3,
      updated_at: "2026-12-28T10:35:00.000Z",
      payload: cloudPayload.payload,
      uf: cloudPayload.uf,
      default_source_key: cloudPayload.default_source_key,
      default_regime: cloudPayload.default_regime,
    });

    expect(roundTripped.stages[0].items[0].manualUnitPrice).toBe("41.00");
    expect(roundTripped.stages[0].items[0].priceHistory).toHaveLength(2);
    expect(roundTripped.stages[0].items[0].priceHistory![0].justification).toBe(
      "Cotação fornecedor local nº 2026-84"
    );

    const wb = await buildBudgetWorkbook(budgetWithManual, [base], TEST_COMPANY);
    const wsManual = wb.getWorksheet("Precos_Manuais");
    expect(wsManual).toBeDefined();
    expect(wsManual!.getRow(3).getCell(2).value).toBe("COMP-OK");
    expect(wsManual!.getRow(3).getCell(10).value).toBe("lucas@orcaobras.com.br");
    expect(wsManual!.getRow(4).getCell(10).value).toBe("maria@orcaobras.com.br");

    // 3. Restauração em 1 clique para o preço oficial
    const restored = restoreOfficialPrice(edited2, {
      changedBy: "lucas@orcaobras.com.br",
      changedAt: "2026-12-28T11:00:00.000Z",
    });

    expect(restored.manualUnitPrice).toBeNull();
    expect(restored.priceHistory).toHaveLength(3);
    expect(restored.priceHistory![2]).toMatchObject({
      originalPrice: "41.00",
      newPrice: null,
      action: "RESTORE_OFFICIAL",
      changedBy: "lucas@orcaobras.com.br",
    });
  });
});

describe("Seção 2.3 — Painel de Integridade (10 verificações + trava de conclusão)", () => {
  it("detecta todas as 10 inconsistências e bloqueia a conclusão enquanto houver BLOCKER", () => {
    const officialBase = makeOfficialBase();
    const demoBase: PriceBaseDataset = {
      ...makeOfficialBase(),
      source_key: "seinfra_demo",
      label: "SEINFRA-CE (Demo)",
      isDemo: true,
    };

    const brokenBudget = makeCleanBudget();
    // 7. BDI inválido (denominador <= 0)
    brokenBudget.bdiParams = {
      ...brokenBudget.bdiParams,
      pis: "40.00",
      cofins: "40.00",
      iss: "25.00",
    };
    // 8. Encargos sociais não definidos
    brokenBudget.encargos = { regime: "SEM_DESONERACAO", items: [] };

    brokenBudget.stages = [
      {
        id: "st-1",
        parentId: null,
        name: "Etapa Crítica",
        order: 1,
        items: [
          // 1. Insumo sem preço (MISSING_INPUT_PRICE)
          {
            id: "i-missing",
            kind: "INSUMO",
            source_key: "sinapi",
            reference_key: "2026-11",
            region: "CE",
            regime: "SEM_DESONERACAO",
            code: "9999",
            description: "Insumo sem preço publicado",
            unit: "UN",
            quantity: "10",
            baseUnitPrice: null,
            priceStatus: "MISSING",
            manualUnitPrice: null,
            useDifferentiatedBdi: false,
          },
          // 2. Composição sem analítico (NO_ANALYTIC)
          {
            id: "i-no-ana",
            kind: "COMPOSICAO",
            source_key: "sinapi",
            reference_key: "2026-11",
            region: "CE",
            regime: "SEM_DESONERACAO",
            code: "COMP-NO-ANA",
            description: "Composição sem analítico",
            unit: "M2",
            quantity: "5",
            baseUnitPrice: "50.00",
            priceStatus: "AVAILABLE",
            manualUnitPrice: null,
            useDifferentiatedBdi: false,
          },
          // 3. Quantidade negativa (NEGATIVE_QUANTITY) + 4. Unidade incompatível (INCOMPATIBLE_UNIT)
          {
            id: "i-neg-unit",
            kind: "INSUMO",
            source_key: "sinapi",
            reference_key: "2026-11",
            region: "CE",
            regime: "SEM_DESONERACAO",
            code: "1379",
            description: "Cimento com unidade errada e qtd negativa",
            unit: "M3",
            quantity: "-12",
            baseUnitPrice: "0.87",
            priceStatus: "AVAILABLE",
            manualUnitPrice: null,
            useDifferentiatedBdi: false,
          },
          // 9. Duplicado na mesma etapa (DUPLICATE_ITEM) + 5. Preço zerado (ZERO_PRICE)
          {
            id: "i-dup-zero",
            kind: "INSUMO",
            source_key: "sinapi",
            reference_key: "2026-11",
            region: "SP", // 10. UF incompatível (INCOMPATIBLE_REFERENCE)
            regime: "DESONERADA", // 10. Regime incompatível
            code: "1379",
            description: "Cimento duplicado zerado",
            unit: "KG",
            quantity: "10",
            baseUnitPrice: "0.00",
            priceStatus: "PUBLISHED_ZERO",
            manualUnitPrice: null,
            useDifferentiatedBdi: false,
          },
          // 6a. Composição parcial (PARTIAL_COMPOSITION)
          {
            id: "i-partial",
            kind: "COMPOSICAO",
            source_key: "sinapi",
            reference_key: "2026-11",
            region: "CE",
            regime: "SEM_DESONERACAO",
            code: "COMP-PARTIAL",
            description: "Composição parcial",
            unit: "M2",
            quantity: "8",
            baseUnitPrice: "20.00",
            priceStatus: "AVAILABLE",
            manualUnitPrice: null,
            useDifferentiatedBdi: false,
          },
          // 6b. Composição cíclica (CYCLIC_COMPOSITION)
          {
            id: "i-cyclic",
            kind: "COMPOSICAO",
            source_key: "sinapi",
            reference_key: "2026-11",
            region: "CE",
            regime: "SEM_DESONERACAO",
            code: "COMP-CYCLE-A",
            description: "Composição cíclica A",
            unit: "M2",
            quantity: "2",
            baseUnitPrice: "10.00",
            priceStatus: "AVAILABLE",
            manualUnitPrice: null,
            useDifferentiatedBdi: false,
          },
          // 10. Base demonstrativa misturada
          {
            id: "i-demo",
            kind: "INSUMO",
            source_key: "seinfra_demo",
            reference_key: "2026-09",
            region: "CE",
            regime: "SEM_DESONERACAO",
            code: "4750",
            description: "Pedreiro demo",
            unit: "H",
            quantity: "4",
            baseUnitPrice: "28.50",
            priceStatus: "AVAILABLE",
            manualUnitPrice: null,
            useDifferentiatedBdi: false,
          },
        ],
      },
    ];

    const engine = evaluateBudgetEngine(brokenBudget, [officialBase, demoBase]);
    const report = engine.integrityReport;
    const codes = new Set(report.findings.map((f) => f.code));

    expect(codes.has("MISSING_INPUT_PRICE")).toBe(true);
    expect(codes.has("NO_ANALYTIC")).toBe(true);
    expect(codes.has("NEGATIVE_QUANTITY")).toBe(true);
    expect(codes.has("INCOMPATIBLE_UNIT")).toBe(true);
    expect(codes.has("ZERO_PRICE")).toBe(true);
    expect(codes.has("PARTIAL_COMPOSITION")).toBe(true);
    expect(codes.has("CYCLIC_COMPOSITION")).toBe(true);
    expect(codes.has("INVALID_BDI")).toBe(true);
    expect(codes.has("UNDEFINED_ENCARGOS")).toBe(true);
    expect(codes.has("DUPLICATE_ITEM")).toBe(true);
    expect(codes.has("INCOMPATIBLE_REFERENCE")).toBe(true);

    // Bloqueio real de conclusão
    expect(report.blockerCount).toBeGreaterThan(0);
    expect(report.canFinalize).toBe(false);
    expect(() =>
      finalizeBudgetWithGate(brokenBudget, report, "lucas@orcaobras.com.br")
    ).toThrow(/bloqueante/i);
  });

  it("libera conclusão e persiste completionStatus=FINALIZED quando orçamento está íntegro", () => {
    const base = makeOfficialBase();
    const clean = makeCleanBudget();
    const engine = evaluateBudgetEngine(clean, [base]);

    expect(engine.integrityReport.blockerCount).toBe(0);
    expect(engine.integrityReport.canFinalize).toBe(true);

    const finalized = finalizeBudgetWithGate(
      clean,
      engine.integrityReport,
      "lucas@orcaobras.com.br"
    );
    expect(finalized.completionStatus).toBe("FINALIZED");
    expect(finalized.finalizedBy).toBe("lucas@orcaobras.com.br");
    expect(finalized.finalizedAt).toBeTruthy();

    // Round-trip sync preserves completionStatus
    const cloud = toCloudBudgetPayload(finalized);
    const restored = fromCloudBudgetPayload({
      id: cloud.id,
      name: cloud.name,
      version: 2,
      updated_at: "2026-12-28T12:00:00.000Z",
      payload: cloud.payload,
    });
    expect(restored.completionStatus).toBe("FINALIZED");
    expect(restored.finalizedBy).toBe("lucas@orcaobras.com.br");
  });
});
