import type {
  Budget,
  ContractAdditive,
  ContractWorkCategory,
  InccIndexEntry,
} from "../types";
import { Decimal, d } from "./decimal";
import { calculateBudget } from "./budgetCalc";

export type LegalLimitStatus = "OK" | "ALERTA" | "EXCEDIDO";

export interface AdditiveEvaluation {
  additiveId: string;
  number: number;
  title: string;
  additionsValue: Decimal;
  suppressionsValue: Decimal; // positive magnitude
  netDelta: Decimal;
  additionPercent: Decimal;
  suppressionPercent: Decimal;
  extraDays: number;
}

export interface ContractAdditivesSummary {
  originalContractTotal: Decimal;
  workCategory: ContractWorkCategory;
  additionLegalLimitPercent: Decimal; // 25% obra nova, 50% reforma (Lei 14.133/2021 Art. 125)
  suppressionLegalLimitPercent: Decimal; // 25% unilateral (Lei 14.133/2021 Art. 125)
  totalAdditions: Decimal;      // Acréscimos acumulados SEM compensação
  totalSuppressions: Decimal;   // Supressões acumuladas (magnitude positiva) SEM compensação
  netDelta: Decimal;
  newContractTotal: Decimal;
  additionPercent: Decimal;
  suppressionPercent: Decimal;
  totalExtraDays: number;
  additionStatus: LegalLimitStatus;
  suppressionStatus: LegalLimitStatus;
  legalAlerts: string[];
  perAdditive: AdditiveEvaluation[];
}

export interface InccAdjustmentResult {
  baseValue: Decimal;
  i0: Decimal;
  i1: Decimal;
  factor: Decimal;          // (I1 - I0) / I0
  percentChange: Decimal;   // factor * 100
  adjustmentValue: Decimal; // baseValue * factor
  adjustedTotal: Decimal;   // baseValue + adjustmentValue
}

/** BCB SGS 192 (INCC-DI), monthly rates compounded with Dec/2025 = 100.
 * Source: https://api.bcb.gov.br/dados/serie/bcdata.sgs.192/dados
 * These normalized levels share the same base. Do not mix with other index bases.
 */
export const DEFAULT_INCC_INDICES: InccIndexEntry[] = [
  { month: "2025-12", label: "Dez/2025", value: "100.000000", series: "INCC-DI" },
  { month: "2026-01", label: "Jan/2026", value: "100.720000", series: "INCC-DI" },
  { month: "2026-02", label: "Fev/2026", value: "101.002016", series: "INCC-DI" },
  { month: "2026-03", label: "Mar/2026", value: "101.547427", series: "INCC-DI" },
  { month: "2026-04", label: "Abr/2026", value: "102.562901", series: "INCC-DI" },
  { month: "2026-05", label: "Mai/2026", value: "103.465455", series: "INCC-DI" },
  { month: "2026-06", label: "Jun/2026", value: "104.272485", series: "INCC-DI" },
  { month: "2026-07", label: "Jul/2026", value: "104.908547", series: "INCC-DI" },
  { month: "2026-08", label: "Ago/2026", value: "105.600944", series: "INCC-DI" },
  { month: "2026-09", label: "Set/2026", value: "105.833266", series: "INCC-DI" },
  { month: "2026-10", label: "Out/2026", value: "106.224849", series: "INCC-DI" },
  { month: "2026-11", label: "Nov/2026", value: "106.426676", series: "INCC-DI" },
];

/**
 * Evaluate contract additives under Lei 14.133/2021 Art. 125 & TCU Acórdão 2059/2013:
 * Additions and suppressions are accumulated SEPARATELY (no netting / sem compensação!).
 */
export function evaluateContractAdditives(
  budget: Budget,
  additives: ContractAdditive[],
  workCategoryOverride?: ContractWorkCategory
): ContractAdditivesSummary {
  const calc = calculateBudget(budget);
  const originalContractTotal = calc.totalWithBdi;

  const workCategory: ContractWorkCategory =
    workCategoryOverride ??
    additives[0]?.workCategory ??
    (/reforma/i.test(budget.obraType) ? "REFORMA" : "OBRA_NOVA");

  const additionLegalLimitPercent = new Decimal(workCategory === "REFORMA" ? 50 : 25);
  const suppressionLegalLimitPercent = new Decimal(25);

  let totalAdditions = new Decimal(0);
  let totalSuppressions = new Decimal(0);
  let totalExtraDays = 0;

  const perAdditive: AdditiveEvaluation[] = additives.map((ta) => {
    let addVal = new Decimal(0);
    let supVal = new Decimal(0);

    for (const ch of ta.changes) {
      const deltaQty = d(ch.deltaQuantity);
      const unitPrice = d(ch.unitPriceWithBdi);
      const amount = deltaQty.times(unitPrice).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      if (amount.gte(0)) {
        addVal = addVal.plus(amount);
      } else {
        supVal = supVal.plus(amount.abs());
      }
    }

    if (ta.status === "APROVADO") {
      totalAdditions = totalAdditions.plus(addVal);
      totalSuppressions = totalSuppressions.plus(supVal);
      totalExtraDays += ta.extraDays || 0;
    }

    const addPct = originalContractTotal.gt(0)
      ? addVal.div(originalContractTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    const supPct = originalContractTotal.gt(0)
      ? supVal.div(originalContractTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    return {
      additiveId: ta.id,
      number: ta.number,
      title: ta.title,
      additionsValue: addVal,
      suppressionsValue: supVal,
      netDelta: addVal.minus(supVal),
      additionPercent: addPct,
      suppressionPercent: supPct,
      extraDays: ta.extraDays || 0,
    };
  });

  const additionPercent = originalContractTotal.gt(0)
    ? totalAdditions.div(originalContractTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);
  const suppressionPercent = originalContractTotal.gt(0)
    ? totalSuppressions.div(originalContractTotal).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  const additionStatus: LegalLimitStatus = additionPercent.gt(additionLegalLimitPercent)
    ? "EXCEDIDO"
    : additionPercent.gte(additionLegalLimitPercent.times("0.8"))
      ? "ALERTA"
      : "OK";

  const suppressionStatus: LegalLimitStatus = suppressionPercent.gt(suppressionLegalLimitPercent)
    ? "EXCEDIDO"
    : suppressionPercent.gte(suppressionLegalLimitPercent.times("0.8"))
      ? "ALERTA"
      : "OK";

  const legalAlerts: string[] = [];
  if (additionStatus === "EXCEDIDO") {
    legalAlerts.push(
      `Acréscimos acumulados (${additionPercent.toFixed(2)}%) excedem o limite legal de ${additionLegalLimitPercent.toFixed(0)}% da Lei 14.133/2021 Art. 125 para ${workCategory === "REFORMA" ? "Reforma" : "Obra Nova"} (sem compensação com supressões).`
    );
  } else if (additionStatus === "ALERTA") {
    legalAlerts.push(
      `Acréscimos acumulados (${additionPercent.toFixed(2)}%) atingiram mais de 80% do limite legal de ${additionLegalLimitPercent.toFixed(0)}% (Lei 14.133/2021).`
    );
  }

  if (suppressionStatus === "EXCEDIDO") {
    legalAlerts.push(
      `Supressões acumuladas (${suppressionPercent.toFixed(2)}%) excedem o limite unilateral de 25% da Lei 14.133/2021 Art. 125 (vedada compensação com acréscimos; exige acordo bilateral se aplicável).`
    );
  } else if (suppressionStatus === "ALERTA") {
    legalAlerts.push(
      `Supressões acumuladas (${suppressionPercent.toFixed(2)}%) aproximam-se do limite unilateral de 25% (Lei 14.133/2021).`
    );
  }

  const netDelta = totalAdditions.minus(totalSuppressions);
  const newContractTotal = originalContractTotal.plus(netDelta);

  return {
    originalContractTotal,
    workCategory,
    additionLegalLimitPercent,
    suppressionLegalLimitPercent,
    totalAdditions,
    totalSuppressions,
    netDelta,
    newContractTotal,
    additionPercent,
    suppressionPercent,
    totalExtraDays,
    additionStatus,
    suppressionStatus,
    legalAlerts,
    perAdditive,
  };
}

/** Exact INCC price adjustment: R = V * ((I1 - I0) / I0) in Decimal.js */
export function calculateInccAdjustment(
  baseValueInput: Decimal.Value,
  i0Input: Decimal.Value,
  i1Input: Decimal.Value
): InccAdjustmentResult {
  const baseValue = d(baseValueInput);
  const i0 = d(i0Input);
  const i1 = d(i1Input);

  if (i0.lte(0)) {
    return {
      baseValue,
      i0,
      i1,
      factor: new Decimal(0),
      percentChange: new Decimal(0),
      adjustmentValue: new Decimal(0),
      adjustedTotal: baseValue,
    };
  }

  const factor = i1.minus(i0).div(i0);
  const percentChange = factor.times(100).toDecimalPlaces(4, Decimal.ROUND_HALF_UP);
  const adjustmentValue = baseValue.times(factor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const adjustedTotal = baseValue.plus(adjustmentValue).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  return {
    baseValue,
    i0,
    i1,
    factor,
    percentChange,
    adjustmentValue,
    adjustedTotal,
  };
}
