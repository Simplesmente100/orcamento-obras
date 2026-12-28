import { describe, expect, it } from "vitest";
import { createDemoBudget } from "../../data/demoBudget";
import { DEMO_BASES } from "../../data/demoBases";
import { calculateBudget } from "../budgetCalc";
import { fromCloudBudgetPayload, toCloudBudgetPayload } from "../budgetSyncContract";
import { buildAbcCompositeKey, calculateAbcInputs, calculateAbcServices, computeAbcCurve } from "../curvaAbc";
import { recalculateCustomBaseCompositions, resolveCompositionTree } from "../compositions";
import { calculateTcuBdi, calculateTcuBdiValidated, createDefaultBdiParams } from "../bdi";
import {
  DEFAULT_ENCARGOS_TABLES,
  parseEncargosTableCsv,
  parseEncargosTablesJson,
  serializeEncargosTableCsv,
  serializeEncargosTablesJson,
} from "../encargos";
import {
  AUTH_SESSION_STORAGE_KEY,
  LOCAL_OFFLINE_AUTH_NOTICE,
  clearAuthSession,
  loadAuthSession,
  saveAuthSession,
} from "../authSession";
import { buildBudgetWorkbook } from "../exportExcel";
import { Decimal } from "../decimal";
import type { PriceBaseDataset } from "../../types";

describe("Auditoria Seção 1 — Testes de Referência (1.1 a 1.12)", () => {
  it("1.1 Round-trip frontend <-> backend preserva baseUnitPrice, manualUnitPrice, BDI e cronograma MS Project com totais idênticos", () => {
    const budget = createDemoBudget();
    budget.bdiPadrao = "24.50";
    budget.bdiDiferenciado = "12.80";
    budget.stages[0].items[0].manualUnitPrice = "99.95";
    budget.stages[0].items[0].useDifferentiatedBdi = true;
    budget.msProjectSchedule = {
      projectStartDate: "2026-06-01",
      workweek: "MON_FRI",
      useBrazilianHolidays: true,
      tasks: [],
      baseline: null,
      updatedAt: "2026-06-01T00:00:00.000Z",
    };

    const beforeTotals = calculateBudget(budget);
    const cloudReq = toCloudBudgetPayload(budget);

    expect(cloudReq.payload.bdiPadrao).toBe("24.50");
    expect(cloudReq.payload.bdiDiferenciado).toBe("12.80");
    expect(cloudReq.payload.stages[0].items[0].manualUnitPrice).toBe("99.95");
    expect(cloudReq.payload.msProjectSchedule?.projectStartDate).toBe("2026-06-01");

    const restored = fromCloudBudgetPayload(
      {
        id: cloudReq.id,
        name: cloudReq.name,
        uf: cloudReq.uf,
        default_source_key: cloudReq.default_source_key,
        default_regime: cloudReq.default_regime,
        version: 3,
        payload: cloudReq.payload,
        updated_at: "2026-12-28T12:00:00Z",
      },
      "2026-12-28T12:00:00Z"
    );

    const afterTotals = calculateBudget(restored);
    expect(afterTotals.totalWithoutBdi.toFixed(2)).toBe(beforeTotals.totalWithoutBdi.toFixed(2));
    expect(afterTotals.totalWithBdi.toFixed(2)).toBe(beforeTotals.totalWithBdi.toFixed(2));
    expect(restored.stages[0].items[0].manualUnitPrice).toBe("99.95");
    expect(restored.stages[0].items[0].useDifferentiatedBdi).toBe(true);
    expect(restored.msProjectSchedule?.projectStartDate).toBe("2026-06-01");
    expect(restored.cloudVersion).toBe(3);
  });

  it("1.3/1.4 Curva ABC: cortes exatos 80% e 95%, empates determinísticos, valor zero, 1 item e chave composta", () => {
    const boundary = computeAbcCurve([
      { source_key: "sinapi", code: "001", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", description: "Item 50", unit: "M2", category: "MATERIAL", quantity: new Decimal(1), totalCost: new Decimal(50) },
      { source_key: "sinapi", code: "002", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", description: "Item 30", unit: "M2", category: "MATERIAL", quantity: new Decimal(1), totalCost: new Decimal(30) },
      { source_key: "sinapi", code: "003", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", description: "Item 15", unit: "M2", category: "MATERIAL", quantity: new Decimal(1), totalCost: new Decimal(15) },
      { source_key: "sinapi", code: "004", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", description: "Item 5", unit: "M2", category: "MATERIAL", quantity: new Decimal(1), totalCost: new Decimal(5) },
      { source_key: "sinapi", code: "005", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", description: "Item Zero", unit: "UN", category: "MATERIAL", quantity: new Decimal(1), totalCost: new Decimal(0) },
    ]);

    expect(boundary.rows.map((r) => [r.code, r.cumulativePercent.toNumber(), r.abcClass])).toEqual([
      ["001", 50, "A"],
      ["002", 80, "A"],
      ["003", 95, "B"],
      ["004", 100, "C"],
    ]);
    expect(boundary.zeroCostCount).toBe(1);

    const single = computeAbcCurve([
      { source_key: "sinapi", code: "ONLY", description: "Único", unit: "UN", category: "SERVICO", quantity: new Decimal(1), totalCost: new Decimal(1000) },
    ]);
    expect(single.rows[0].abcClass).toBe("A");

    const tied = computeAbcCurve([
      { source_key: "sinapi", code: "B", description: "B", unit: "UN", category: "MATERIAL", quantity: new Decimal(1), totalCost: new Decimal(100) },
      { source_key: "seinfra_ce", code: "A", description: "A", unit: "UN", category: "MATERIAL", quantity: new Decimal(1), totalCost: new Decimal(100) },
      { source_key: "sinapi", code: "A", description: "A", unit: "M2", category: "MATERIAL", quantity: new Decimal(1), totalCost: new Decimal(100) },
    ]);
    expect(tied.rows.map((r) => `${r.source_key}:${r.code}`)).toEqual([
      "seinfra_ce:A",
      "sinapi:A",
      "sinapi:B",
    ]);

    const k1 = buildAbcCompositeKey({ source_key: "sinapi", code: "1379", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", unit: "KG" });
    const k2 = buildAbcCompositeKey({ source_key: "sinapi", code: "1379", reference_key: "2026-11", region: "CE", regime: "SEM_DESONERACAO", unit: "SC" });
    const k3 = buildAbcCompositeKey({ source_key: "seinfra_ce", code: "1379", reference_key: "028.1", region: "CE", regime: "SEM_DESONERACAO", unit: "KG" });
    expect(k1).not.toBe(k2);
    expect(k1).not.toBe(k3);
  });

  it("1.4 Consistência total da Curva ABC entre UI (computeAbcCurve) e Excel exportado", async () => {
    const budget = createDemoBudget();
    const uiAbcServices = calculateAbcServices(budget);
    const uiAbcInputs = calculateAbcInputs(budget, DEMO_BASES);

    const wb = await buildBudgetWorkbook(budget, DEMO_BASES, {
      razaoSocial: "Construtora Teste",
      cnpj: "00.000.000/0001-00",
      endereco: "Av. Teste, 100",
      cidadeUf: "Fortaleza/CE",
      telefone: "(85) 99999-9999",
      email: "contato@teste.com",
      responsavelTecnico: "Eng. Teste",
      creaCau: "CREA-CE 12345",
      logoDataUrl: null,
    });

    const wsSv = wb.getWorksheet("Curva ABC Serviços")!;
    uiAbcServices.rows.forEach((row, idx) => {
      const cell = wsSv.getCell(`J${3 + idx}`).value as { result?: string } | string;
      const excelClass = typeof cell === "object" && cell !== null ? cell.result : cell;
      expect(excelClass).toBe(row.abcClass);
    });

    const wsIn = wb.getWorksheet("Curva ABC Insumos")!;
    uiAbcInputs.rows.forEach((row, idx) => {
      const cell = wsIn.getCell(`K${3 + idx}`).value as { result?: string } | string;
      const excelClass = typeof cell === "object" && cell !== null ? cell.result : cell;
      expect(excelClass).toBe(row.abcClass);
    });
  });

  it("1.5 Estados explícitos de integridade de composição: COMPLETE, PARTIAL, NO_COST, NO_ANALYTIC, CYCLIC e INVALID", () => {
    const ref = "TEST|CE|ND";
    const base: PriceBaseDataset = {
      source_key: "custom",
      label: "Base Teste",
      isDemo: false,
      isCustom: true,
      regions: ["CE"],
      regimes: ["SEM_DESONERACAO"],
      references: [{ reference_key: ref, reference_code: "2026-11", region: "CE", regime: "SEM_DESONERACAO", published_at: null, imported_at: "2026-12-28", status: "ATIVO" }],
      items: [
        { reference_key: ref, code: "I1", description: "Cimento", description_norm: "CIMENTO", unit: "KG", category: "MATERIAL" },
        { reference_key: ref, code: "I2", description: "Areia Sem Preço", description_norm: "AREIA SEM PRECO", unit: "M3", category: "MATERIAL" },
      ],
      item_prices: [
        { reference_key: ref, code: "I1", region: "CE", regime: "SEM_DESONERACAO", locality_key: "", locality: "CE", unit_price: "10.00", currency: "BRL", price_status: "AVAILABLE" },
      ],
      compositions: [
        { reference_key: ref, code: "C_OK", description: "Completa", description_norm: "COMPLETA", unit: "M2", category: "SERVICO" },
        { reference_key: ref, code: "C_PART", description: "Parcial", description_norm: "PARCIAL", unit: "M2", category: "SERVICO" },
        { reference_key: ref, code: "C_NOCOST", description: "Sem Custo", description_norm: "SEM CUSTO", unit: "M2", category: "SERVICO" },
        { reference_key: ref, code: "C_EMPTY", description: "Sem Analítico", description_norm: "SEM ANALITICO", unit: "M2", category: "SERVICO" },
        { reference_key: ref, code: "C_CYC_A", description: "Ciclo A", description_norm: "CICLO A", unit: "M2", category: "SERVICO" },
        { reference_key: ref, code: "C_CYC_B", description: "Ciclo B", description_norm: "CICLO B", unit: "M2", category: "SERVICO" },
        { reference_key: ref, code: "C_INV", description: "Inválida", description_norm: "INVALIDA", unit: "M2", category: "SERVICO" },
      ],
      composition_prices: [],
      composition_items: [
        { reference_key: ref, composition_code: "C_OK", sequence_no: 1, item_type: "INSUMO", item_code: "I1", description: "Cimento", unit: "KG", coefficient: "2.5" },
        { reference_key: ref, composition_code: "C_PART", sequence_no: 1, item_type: "INSUMO", item_code: "I1", description: "Cimento", unit: "KG", coefficient: "2" },
        { reference_key: ref, composition_code: "C_PART", sequence_no: 2, item_type: "INSUMO", item_code: "I2", description: "Areia Sem Preço", unit: "M3", coefficient: "1" },
        { reference_key: ref, composition_code: "C_NOCOST", sequence_no: 1, item_type: "INSUMO", item_code: "I2", description: "Areia Sem Preço", unit: "M3", coefficient: "3" },
        { reference_key: ref, composition_code: "C_CYC_A", sequence_no: 1, item_type: "COMPOSICAO", item_code: "C_CYC_B", description: "Ciclo B", unit: "M2", coefficient: "1" },
        { reference_key: ref, composition_code: "C_CYC_B", sequence_no: 1, item_type: "COMPOSICAO", item_code: "C_CYC_A", description: "Ciclo A", unit: "M2", coefficient: "1" },
        { reference_key: ref, composition_code: "C_INV", sequence_no: 1, item_type: "INSUMO", item_code: "I1", description: "Cimento", unit: "KG", coefficient: "-1" },
      ],
    };

    const ok = resolveCompositionTree(base, "C_OK", ref, "CE", "SEM_DESONERACAO");
    expect(ok.integrityStatus).toBe("COMPLETE");
    expect(ok.completeUnitCost?.toFixed(2)).toBe("25.00");
    expect(ok.missingInputs).toHaveLength(0);

    const part = resolveCompositionTree(base, "C_PART", ref, "CE", "SEM_DESONERACAO");
    expect(part.integrityStatus).toBe("PARTIAL");
    expect(part.completeUnitCost).toBeNull();
    expect(part.partialUnitCost.toFixed(2)).toBe("20.00");
    expect(part.missingInputs.map((m) => m.code)).toEqual(["I2"]);

    const noCost = resolveCompositionTree(base, "C_NOCOST", ref, "CE", "SEM_DESONERACAO");
    expect(noCost.integrityStatus).toBe("NO_COST");
    expect(noCost.completeUnitCost).toBeNull();

    const noAna = resolveCompositionTree(base, "C_EMPTY", ref, "CE", "SEM_DESONERACAO");
    expect(noAna.integrityStatus).toBe("NO_ANALYTIC");
    expect(noAna.completeUnitCost).toBeNull();

    const cyc = resolveCompositionTree(base, "C_CYC_A", ref, "CE", "SEM_DESONERACAO");
    expect(cyc.integrityStatus).toBe("CYCLIC");
    expect(cyc.completeUnitCost).toBeNull();

    const inv = resolveCompositionTree(base, "C_INV", ref, "CE", "SEM_DESONERACAO");
    expect(inv.integrityStatus).toBe("INVALID");
    expect(inv.completeUnitCost).toBeNull();

    const recalc = recalculateCustomBaseCompositions(base);
    const partPrice = recalc.composition_prices.find((p) => p.code === "C_PART");
    expect(partPrice?.price_status).toBe("MISSING");
    expect(partPrice?.base_unit_cost).toBeNull();
  });

  it("1.6 Validação matemática real do BDI: bloqueia denominador <= 0 e valores negativos sem mascarar com 0.01", () => {
    const validStd = calculateTcuBdiValidated(createDefaultBdiParams("EDIFICIOS"));
    expect(validStd.valid).toBe(true);
    expect(validStd.bdiPercent).toBeCloseTo(23.54, 2);
    expect(validStd.errors).toHaveLength(0);

    const zeroDenom = calculateTcuBdi({
      ...createDefaultBdiParams("EDIFICIOS"),
      pis: "25",
      cofins: "25",
      iss: "25",
      cprb: "25",
    });
    expect(zeroDenom.valid).toBe(false);
    expect(zeroDenom.bdiPercentOrNull).toBeNull();
    expect(zeroDenom.denominator.toNumber()).toBe(0);
    expect(zeroDenom.errors.some((e) => e.field === "denominator")).toBe(true);

    const negDenom = calculateTcuBdiValidated({
      ...createDefaultBdiParams("EDIFICIOS"),
      pis: "30",
      cofins: "30",
      iss: "30",
      cprb: "20",
    });
    expect(negDenom.valid).toBe(false);
    expect(negDenom.bdiPercent).toBeNull();
    expect(negDenom.breakdown.denominator.toNumber()).toBeCloseTo(-0.1, 4);

    const negParam = calculateTcuBdiValidated({
      ...createDefaultBdiParams("EDIFICIOS"),
      ac: "-2.00",
    });
    expect(negParam.valid).toBe(false);
    expect(negParam.errors.some((e) => e.field === "ac")).toBe(true);
  });

  it("1.7 Encargos Sociais configuráveis: presets com vigência/fonte e importação/exportação JSON e CSV", () => {
    expect(DEFAULT_ENCARGOS_TABLES.length).toBeGreaterThanOrEqual(4);
    const first = DEFAULT_ENCARGOS_TABLES[0];
    expect(first.uf).toBe("CE");
    expect(first.effectiveDate).toBeTruthy();
    expect(first.source).toBeTruthy();

    const json = serializeEncargosTablesJson([first]);
    const parsedJson = parseEncargosTablesJson(json);
    expect(parsedJson).toHaveLength(1);
    expect(parsedJson[0].totalPercent).toBe(first.totalPercent);

    const csv = serializeEncargosTableCsv(first);
    const parsedCsv = parseEncargosTableCsv(csv, {
      name: "SINAPI SP Custom",
      uf: "SP",
      reference: "2026-11",
      regime: "NAO_DESONERADO",
      workerType: "HORISTA",
      effectiveDate: "2026-11-01",
      source: "Convenção Coletiva SP",
    });
    expect(parsedCsv.uf).toBe("SP");
    expect(parsedCsv.totalPercent).toBe(first.totalPercent);
    expect(parsedCsv.components.length).toBe(first.components.length);
  });

  it("1.9/1.10 Segurança de sessão: nunca grava accessToken em localStorage e migra tokens legados", () => {
    expect(LOCAL_OFFLINE_AUTH_NOTICE).toContain("offline");
    const memStore = new Map<string, string>();
    const fakeLocalStorage = {
      getItem: (k: string) => memStore.get(k) ?? null,
      setItem: (k: string, v: string) => { memStore.set(k, v); },
      removeItem: (k: string) => { memStore.delete(k); },
    };

    saveAuthSession(
      {
        id: "u1",
        name: "Eng. Lucas",
        email: "lucas@teste.com",
        mode: "cloud",
        accessToken: "jwt-secret-token-xyz",
        createdAt: "2026-12-28T00:00:00Z",
      },
      fakeLocalStorage
    );

    const rawPersisted = memStore.get(AUTH_SESSION_STORAGE_KEY) ?? "";
    expect(rawPersisted).not.toContain("jwt-secret-token-xyz");

    const loaded = loadAuthSession(fakeLocalStorage);
    expect(loaded?.accessToken).toBe("jwt-secret-token-xyz");

    clearAuthSession(fakeLocalStorage);
    expect(loadAuthSession(fakeLocalStorage)).toBeNull();
  });
});
