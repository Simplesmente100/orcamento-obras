import { describe, expect, it } from "vitest";
import {
  buildDimensionsFormula,
  calculateMemoryTotal,
  evaluateFormula,
} from "../formulaEval";
import {
  recalculateCustomBaseCompositions,
  resolveCompositionTree,
  wouldCreateCycle,
} from "../compositions";
import { calculateAbcInputs } from "../curvaAbc";
import {
  applyDatabaseSwap,
  previewDatabaseSwap,
  swapItemSource,
} from "../databaseSwap";
import {
  compareRevisions,
  createBudgetRevision,
  createHistoryState,
  pushHistory,
  redoHistory,
  restoreBudgetRevision,
  undoHistory,
} from "../revisions";
import { calculateBudget } from "../budgetCalc";
import {
  createDefaultCustomBase,
  DEMO_BASES,
  SINAPI_REF_FEV,
  SINAPI_REF_JAN,
} from "../../data/demoBases";
import { createDemoBudget } from "../../data/demoBudget";
import type { PriceBaseDataset } from "../../types";

describe("Fase 1 — Avaliador Seguro de Fórmulas (Memória de Cálculo em Decimal.js)", () => {
  it("avalia expressões com aritmética decimal exata sem erro de ponto flutuante", () => {
    const res = evaluateFormula("0.1 + 0.2");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.toString()).toBe("0.3");
  });

  it("suporta vírgula pt-BR, parênteses, precedência e multiplicação implícita", () => {
    const res = evaluateFormula("(14,5 + 10,5) * 2 * 3,00");
    expect(res.ok).toBe(true);
    if (res.ok) expect(res.value.toFixed(2)).toBe("150.00");

    const imp = evaluateFormula("2(3 + 4)");
    expect(imp.ok).toBe(true);
    if (imp.ok) expect(imp.value.toString()).toBe("14");
  });

  it("rejeita divisão por zero, parênteses desbalanceados e código malicioso", () => {
    expect(evaluateFormula("10 / 0").ok).toBe(false);
    expect(evaluateFormula("(5 + 2").ok).toBe(false);
    expect(evaluateFormula("process.exit(1)").ok).toBe(false);
    expect(evaluateFormula("alert(1)").ok).toBe(false);
  });

  it("soma e desconta linhas na Memória de Cálculo corretamente", () => {
    const calc = calculateMemoryTotal([
      { id: "1", location: "Fachada", operation: "+", formula: "10 * 3" },
      { id: "2", location: "Vão Porta", operation: "-", formula: "0,80 * 2,10 * 2" },
    ], 2);
    expect(calc.hasErrors).toBe(false);
    expect(calc.total.toFixed(2)).toBe("26.64");
    expect(buildDimensionsFormula("4.5", "3.0", "2.8", "2")).toBe("4.5 * 3.0 * 2.8 * 2");
  });
});

describe("Fase 1 — Composições Recursivas Multi-Nível & Proteção contra Ciclos", () => {
  it("calcula composição multi-nível SINAPI (103324 -> auxiliar 88629 -> insumos) bottom-up", () => {
    const sinapi = DEMO_BASES[0];
    const tree = resolveCompositionTree(sinapi, "103324", SINAPI_REF_JAN, "CE", "SEM_DESONERACAO");
    expect(tree.hasCycle).toBe(false);
    expect(tree.nodes.some((n) => n.item.item_type === "COMPOSICAO" && n.item.item_code === "88629")).toBe(true);

    const auxNode = tree.nodes.find((n) => n.item.item_code === "88629")!;
    expect(auxNode.children.length).toBeGreaterThanOrEqual(4);
    expect(auxNode.unitCost?.gt(0)).toBe(true);
    expect(tree.calculatedUnitCost.gt(0)).toBe(true);
  });

  it("detecta referência circular em composições e impede loop infinito", () => {
    const cyclicBase: PriceBaseDataset = {
      ...createDefaultCustomBase(),
      composition_items: [
        {
          reference_key: "PROPRIA|BR|ALL",
          composition_code: "COMP-A",
          sequence_no: 1,
          item_type: "COMPOSICAO",
          item_code: "COMP-B",
          description: "Comp B",
          unit: "UN",
          coefficient: "1.00",
        },
        {
          reference_key: "PROPRIA|BR|ALL",
          composition_code: "COMP-B",
          sequence_no: 1,
          item_type: "COMPOSICAO",
          item_code: "COMP-A",
          description: "Comp A",
          unit: "UN",
          coefficient: "1.00",
        },
      ],
    };

    expect(wouldCreateCycle(cyclicBase.composition_items, "COMP-A", "COMP-B", "PROPRIA|BR|ALL")).toBe(true);
    const tree = resolveCompositionTree(cyclicBase, "COMP-A", "PROPRIA|BR|ALL", "CE", "SEM_DESONERACAO");
    expect(tree.hasCycle).toBe(true);
    expect(tree.cyclePath).toContain("COMP-A");
  });

  it("recalcula composições próprias multi-nível (PROP-C001 -> PROP-AUX01)", () => {
    const custom = createDefaultCustomBase();
    const recalc = recalculateCustomBaseCompositions(custom);
    const price = recalc.composition_prices.find(
      (cp) => cp.code === "PROP-C001" && cp.region === "CE" && cp.regime === "SEM_DESONERACAO"
    );
    // PROP-MO01: 0.50 * 37.00 = 18.50; PROP-AUX01: 0.10*37 + 0.10*14.50 = 5.15 -> Total = 23.65
    expect(price?.base_unit_cost).toBe("23.65");
  });
});

describe("Fase 1 — Curva ABC com Explosão Recursiva Multi-Nível", () => {
  it("explode composições auxiliares (88629) até os insumos folha (Cimento, Cal, Areia)", () => {
    const budget = createDemoBudget();
    const abc = calculateAbcInputs(budget, DEMO_BASES);
    expect(abc.rows.length).toBeGreaterThan(5);
    // Cal hidratada (00001106) only exists inside auxiliary composition 88629!
    const cal = abc.rows.find((r) => r.code === "00001106");
    expect(cal).toBeDefined();
    expect(cal!.quantity.gt(0)).toBe(true);
  });
});

describe("Fase 1 — Troca de Data-Base (Competência, UF, Regime) & Troca entre Fontes", () => {
  it("gera prévia item a item de 2026-01 para 2026-02 e aplica criando revisão de segurança", () => {
    const budget = createDemoBudget();
    const prev = previewDatabaseSwap(budget, DEMO_BASES, {
      sourceKey: "sinapi",
      referenceKey: SINAPI_REF_FEV,
      region: "CE",
      regime: "SEM_DESONERACAO",
      keepManualPrices: true,
    });

    expect(prev.items.length).toBeGreaterThan(0);
    expect(prev.increasedCount).toBeGreaterThan(0);
    expect(prev.decreasedCount).toBeGreaterThan(0);
    expect(prev.newTotalWithBdi.eq(prev.oldTotalWithBdi)).toBe(false);

    const revCountBefore = budget.revisions?.length ?? 0;
    const applied = applyDatabaseSwap(
      budget,
      DEMO_BASES,
      {
        sourceKey: "sinapi",
        referenceKey: SINAPI_REF_FEV,
        region: "CE",
        regime: "SEM_DESONERACAO",
        keepManualPrices: true,
      },
      true
    );

    expect(applied.defaultReferenceKey).toBe(SINAPI_REF_FEV);
    expect(applied.revisions?.length).toBe(revCountBefore + 1);
    expect(applied.stages[0].items[0].reference_key).toBe(SINAPI_REF_FEV);
  });

  it("substitui um item por equivalente de outra fonte preservando quantidade e memória", () => {
    const budget = createDemoBudget();
    const item = budget.stages[3].items[0]; // Alvenaria with memoryLines
    const swapped = swapItemSource(item, {
      source_key: "seinfra_ce",
      reference_key: "028.1|CE|ALL",
      region: "CE",
      regime: "SEM_DESONERACAO",
      kind: "COMPOSICAO",
      code: "C0839",
      description: "ALVENARIA SEINFRA",
      unit: "M2",
      baseUnitPrice: "78.50",
      priceStatus: "AVAILABLE",
    });

    expect(swapped.source_key).toBe("seinfra_ce");
    expect(swapped.code).toBe("C0839");
    expect(swapped.quantity).toBe(item.quantity);
    expect(swapped.memoryLines?.length).toBe(item.memoryLines?.length);
  });
});

describe("Fase 1 — Revisões, Comparativo, Undo/Redo, Arredondamento & Descontos", () => {
  it("cria revisões, compara diferenças e restaura com backup automático", () => {
    const budget = createDemoBudget();
    const rev0 = budget.revisions![0];

    // Modify item quantity in current budget
    const modified = structuredClone(budget);
    modified.stages[0].items[0].quantity = "200.00";

    const diff = compareRevisions(modified, rev0, "CURRENT");
    expect(diff.modified.length).toBe(1);
    expect(diff.deltaTotal.gt(0)).toBe(true);

    const rev1 = createBudgetRevision(modified, "Revisão Pós-Ampliação");
    expect(rev1.code).toBe("R01");

    const withRev1 = { ...modified, revisions: [rev1, ...modified.revisions!] };
    const restored = restoreBudgetRevision(withRev1, rev0.id, true);
    expect(restored.stages[0].items[0].quantity).toBe("140.00");
    expect(restored.revisions!.length).toBe(3); // R00, R01, + auto-backup R02
  });

  it("gerencia pilha de Undo/Redo corretamente", () => {
    let hist = createHistoryState({ count: 1 }, 10);
    hist = pushHistory(hist, { count: 2 });
    hist = pushHistory(hist, { count: 3 });
    expect(hist.present.count).toBe(3);

    hist = undoHistory(hist);
    expect(hist.present.count).toBe(2);
    hist = undoHistory(hist);
    expect(hist.present.count).toBe(1);

    hist = redoHistory(hist);
    expect(hist.present.count).toBe(2);
  });

  it("aplica desconto por grupo e arredondamento configurável em Decimal.js", () => {
    const budget = createDemoBudget();
    const baseSum = calculateBudget(budget);

    const discounted = {
      ...budget,
      roundingConfig: {
        unitPriceDecimals: 3,
        totalDecimals: 2,
        quantityDecimals: 4,
        mode: "DOWN" as const,
      },
      groupDiscounts: {
        SERVICO: "10.00",
        MATERIAL: "5.00",
      },
    };
    const discSum = calculateBudget(discounted);
    expect(discSum.totalWithBdi.lt(baseSum.totalWithBdi)).toBe(true);
  });
});
