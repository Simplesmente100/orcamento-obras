import type {
  Budget,
  EncargosConfig,
  PriceBaseDataset,
} from "../types";
import { calculateBudget, type BudgetSummary } from "./budgetCalc";
import { calculateTcuBdi, type BdiCalculationResult } from "./bdi";
import { calculateEncargosTotals, type EncargosTotals } from "./encargos";
import {
  resolveCompositionTree,
  type CompositionTreeResult,
} from "./compositions";
import {
  calculateAbcInputs,
  calculateAbcServices,
  type AbcResult,
} from "./curvaAbc";
import {
  evaluateBudgetIntegrity,
  type BudgetIntegrityReport,
} from "./budgetIntegrity";
import {
  getManualPriceSummary,
  type ManualPriceSummary,
} from "./priceHistory";
import { d, Decimal } from "./decimal";

export interface BudgetEngineOptions {
  includeAbc?: boolean;
  includeIntegrity?: boolean;
  includeCompositions?: boolean;
}

export interface CompositionStatsSummary {
  total: number;
  complete: number;
  partial: number;
  noCost: number;
  noAnalytic: number;
  invalid: number;
  cyclic: number;
}

export interface BudgetEngineSnapshot {
  engineVersion: "2.1";
  evaluatedAt: string;
  budgetId: string;
  summary: BudgetSummary;
  totals: {
    direct: Decimal;
    bdi: Decimal;
    sale: Decimal;
    costPerM2Direct: Decimal;
    costPerM2Sale: Decimal;
    itemCount: number;
    stageCount: number;
    manualPriceCount: number;
  };
  bdi: {
    standard: BdiCalculationResult;
    differentiated: BdiCalculationResult;
    appliedStandardPercent: Decimal;
    appliedDifferentiatedPercent: Decimal;
    isValid: boolean;
  };
  encargos: {
    config: EncargosConfig | null;
    totals: EncargosTotals | null;
    isDefined: boolean;
  };
  compositions: Record<string, CompositionTreeResult>;
  compositionStats: CompositionStatsSummary;
  abcServices: AbcResult;
  abcInputs: AbcResult;
  manualPrices: ManualPriceSummary;
  integrityReport: BudgetIntegrityReport;
}

const EMPTY_ABC: AbcResult = {
  rows: [],
  totalCost: new Decimal(0),
  counts: { A: 0, B: 0, C: 0 },
  zeroCostCount: 0,
};

const EMPTY_INTEGRITY: BudgetIntegrityReport = {
  score: 100,
  blockerCount: 0,
  warningCount: 0,
  infoCount: 0,
  totalFindings: 0,
  canFinalize: true,
  finalizeGate: { allowed: true, blockerCount: 0, reason: null },
  findings: [],
  checksSummary: [],
};

/**
 * Motor Único de Cálculo do OrçaObras Pro (Seção 2.1).
 * Fonte única da verdade compartilhada entre Interface, Sincronização em Nuvem, Excel e PDF.
 */
export function evaluateBudgetEngine(
  budget: Budget,
  bases: PriceBaseDataset[],
  options: BudgetEngineOptions = {}
): BudgetEngineSnapshot {
  const includeAbc = options.includeAbc ?? true;
  const includeIntegrity = options.includeIntegrity ?? true;
  const includeCompositions = options.includeCompositions ?? true;

  // 1. Totais por item, por etapa e globais (Decimal.js)
  const summary = calculateBudget(budget);

  // 2. Validação e demonstrativo de BDI (padrão e diferenciado)
  const bdiStandard = calculateTcuBdi(budget.bdiParams);
  const bdiDifferentiated = calculateTcuBdi(budget.bdiDiffParams);
  const appliedStandardPercent = d(budget.bdiPadrao);
  const appliedDifferentiatedPercent = d(budget.bdiDiferenciado);

  // 3. Encargos sociais
  const hasEncargos =
    Boolean(budget.encargos) &&
    Array.isArray(budget.encargos.items) &&
    budget.encargos.items.length > 0;
  const encargosTotals = hasEncargos ? calculateEncargosTotals(budget.encargos) : null;

  // 4. Composições analíticas (com subcomposições e estados de integridade)
  const compositions: Record<string, CompositionTreeResult> = {};
  const compositionStats: CompositionStatsSummary = {
    total: 0,
    complete: 0,
    partial: 0,
    noCost: 0,
    noAnalytic: 0,
    invalid: 0,
    cyclic: 0,
  };

  if (includeCompositions) {
    const baseByKey = new Map<string, PriceBaseDataset>();
    for (const b of bases) baseByKey.set(b.source_key, b);

    for (const ci of summary.flatItems) {
      const it = ci.item;
      if (it.kind !== "COMPOSICAO") continue;
      compositionStats.total += 1;

      const base = baseByKey.get(it.source_key);
      if (!base) {
        compositionStats.noAnalytic += 1;
        compositions[it.id] = {
          compositionCode: it.code,
          referenceKey: it.reference_key,
          nodes: [],
          integrityStatus: "NO_ANALYTIC",
          completeUnitCost: null,
          partialUnitCost: new Decimal(0),
          calculatedUnitCost: new Decimal(0),
          missingInputs: [],
          hasMissingPrices: false,
          hasCycle: false,
          cyclePath: [],
        };
        continue;
      }

      const tree = resolveCompositionTree(
        base,
        it.code,
        it.reference_key,
        it.region,
        it.regime
      );
      compositions[it.id] = tree;

      switch (tree.integrityStatus) {
        case "COMPLETE":
          compositionStats.complete += 1;
          break;
        case "PARTIAL":
          compositionStats.partial += 1;
          break;
        case "NO_COST":
          compositionStats.noCost += 1;
          break;
        case "NO_ANALYTIC":
          compositionStats.noAnalytic += 1;
          break;
        case "INVALID":
          compositionStats.invalid += 1;
          break;
        case "CYCLIC":
          compositionStats.cyclic += 1;
          break;
      }
    }
  }

  // 5. Curva ABC unificada (serviços e insumos)
  const abcServices = includeAbc ? calculateAbcServices(budget) : EMPTY_ABC;
  const abcInputs = includeAbc ? calculateAbcInputs(budget, bases) : EMPTY_ABC;

  // 6. Rastreabilidade de preços manuais
  const manualPrices = getManualPriceSummary(budget);

  // 7. Diagnóstico de integridade (10 verificações)
  const integrityReport = includeIntegrity
    ? evaluateBudgetIntegrity({
        budget,
        bases,
        summary,
        bdiStandard,
        bdiDifferentiated,
        compositions,
      })
    : EMPTY_INTEGRITY;

  return {
    engineVersion: "2.1",
    evaluatedAt: new Date().toISOString(),
    budgetId: budget.id,
    summary,
    totals: {
      direct: summary.totalWithoutBdi,
      bdi: summary.totalBdi,
      sale: summary.totalWithBdi,
      costPerM2Direct: summary.costPerM2WithoutBdi,
      costPerM2Sale: summary.costPerM2WithBdi,
      itemCount: summary.itemCount,
      stageCount: summary.flatStages.length,
      manualPriceCount: manualPrices.activeManualCount,
    },
    bdi: {
      standard: bdiStandard,
      differentiated: bdiDifferentiated,
      appliedStandardPercent,
      appliedDifferentiatedPercent,
      isValid: bdiStandard.valid && bdiDifferentiated.valid,
    },
    encargos: {
      config: hasEncargos ? budget.encargos : null,
      totals: encargosTotals,
      isDefined: hasEncargos,
    },
    compositions,
    compositionStats,
    abcServices,
    abcInputs,
    manualPrices,
    integrityReport,
  };
}
