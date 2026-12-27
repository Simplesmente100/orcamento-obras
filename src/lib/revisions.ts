import type { Budget, BudgetRevision } from "../types";
import { calculateBudget, resolveItemUnitPrice } from "./budgetCalc";
import { d, Decimal } from "./decimal";

export function nextRevisionCode(revisions: BudgetRevision[] = []): string {
  let maxNum = -1;
  for (const r of revisions) {
    const m = /^R(\d+)$/i.exec(r.code.trim());
    if (m) {
      const n = parseInt(m[1], 10);
      if (n > maxNum) maxNum = n;
    }
  }
  const next = maxNum + 1;
  return `R${String(next).padStart(2, "0")}`;
}

export function createBudgetRevision(
  budget: Budget,
  label: string,
  notes = ""
): BudgetRevision {
  const summary = calculateBudget(budget);
  const code = nextRevisionCode(budget.revisions ?? []);
  return {
    id: `rev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
    code,
    label: label.trim() || `Revisão ${code}`,
    notes: notes.trim(),
    createdAt: new Date().toISOString(),
    totalWithoutBdi: summary.totalWithoutBdi.toFixed(2),
    totalWithBdi: summary.totalWithBdi.toFixed(2),
    itemCount: summary.itemCount,
    defaultSourceKey: budget.defaultSourceKey,
    defaultReferenceKey: budget.defaultReferenceKey,
    defaultRegion: budget.defaultRegion,
    defaultRegime: budget.defaultRegime,
    snapshot: {
      stages: structuredClone(budget.stages),
      bdiPadrao: budget.bdiPadrao,
      bdiDiferenciado: budget.bdiDiferenciado,
      roundingConfig: budget.roundingConfig ? { ...budget.roundingConfig } : undefined,
      groupDiscounts: budget.groupDiscounts ? { ...budget.groupDiscounts } : undefined,
    },
  };
}

export function restoreBudgetRevision(
  budget: Budget,
  revisionId: string,
  createBackupFirst = true
): Budget {
  const target = (budget.revisions ?? []).find((r) => r.id === revisionId);
  if (!target) return budget;

  const revisions = [...(budget.revisions ?? [])];
  if (createBackupFirst) {
    const backup = createBudgetRevision(
      budget,
      `Backup antes de restaurar ${target.code}`,
      `Estado salvo automaticamente ao restaurar ${target.code} (${target.label})`
    );
    revisions.unshift(backup);
  }

  return {
    ...budget,
    defaultSourceKey: target.defaultSourceKey,
    defaultReferenceKey: target.defaultReferenceKey,
    defaultRegion: target.defaultRegion,
    defaultRegime: target.defaultRegime,
    bdiPadrao: target.snapshot.bdiPadrao,
    bdiDiferenciado: target.snapshot.bdiDiferenciado,
    roundingConfig: target.snapshot.roundingConfig
      ? { ...target.snapshot.roundingConfig }
      : budget.roundingConfig,
    groupDiscounts: target.snapshot.groupDiscounts
      ? { ...target.snapshot.groupDiscounts }
      : undefined,
    stages: structuredClone(target.snapshot.stages),
    revisions,
    updatedAt: new Date().toISOString(),
  };
}

export interface RevisionDiffItem {
  itemId: string;
  code: string;
  description: string;
  unit: string;
  stageName: string;
  status: "ADDED" | "REMOVED" | "MODIFIED";
  oldQty: Decimal | null;
  newQty: Decimal | null;
  oldUnitPrice: Decimal | null;
  newUnitPrice: Decimal | null;
  oldTotalWithBdi: Decimal;
  newTotalWithBdi: Decimal;
  deltaTotalWithBdi: Decimal;
  deltaPercent: Decimal | null;
  changes: string[];
}

export interface RevisionDiffResult {
  labelA: string;
  labelB: string;
  totalA: Decimal;
  totalB: Decimal;
  deltaTotal: Decimal;
  deltaPercent: Decimal | null;
  added: RevisionDiffItem[];
  removed: RevisionDiffItem[];
  modified: RevisionDiffItem[];
  unchangedCount: number;
}

function buildTempBudgetFromRevision(baseBudget: Budget, rev: BudgetRevision): Budget {
  return {
    ...baseBudget,
    bdiPadrao: rev.snapshot.bdiPadrao,
    bdiDiferenciado: rev.snapshot.bdiDiferenciado,
    roundingConfig: rev.snapshot.roundingConfig,
    groupDiscounts: rev.snapshot.groupDiscounts,
    stages: rev.snapshot.stages,
  };
}

export function compareBudgets(
  budgetA: Budget,
  labelA: string,
  budgetB: Budget,
  labelB: string
): RevisionDiffResult {
  const sumA = calculateBudget(budgetA);
  const sumB = calculateBudget(budgetB);

  const stageNameA = new Map(budgetA.stages.map((s) => [s.id, s.name]));
  const stageNameB = new Map(budgetB.stages.map((s) => [s.id, s.name]));

  const mapA = new Map(sumA.flatItems.map((ci) => [ci.item.id, ci]));
  const mapB = new Map(sumB.flatItems.map((ci) => [ci.item.id, ci]));

  const added: RevisionDiffItem[] = [];
  const removed: RevisionDiffItem[] = [];
  const modified: RevisionDiffItem[] = [];
  let unchangedCount = 0;

  for (const [id, ciB] of mapB.entries()) {
    const ciA = mapA.get(id);
    if (!ciA) {
      added.push({
        itemId: id,
        code: ciB.item.code,
        description: ciB.item.description,
        unit: ciB.item.unit,
        stageName: stageNameB.get(ciB.stageId) ?? "",
        status: "ADDED",
        oldQty: null,
        newQty: d(ciB.item.quantity),
        oldUnitPrice: null,
        newUnitPrice: ciB.effectiveUnitPrice,
        oldTotalWithBdi: new Decimal(0),
        newTotalWithBdi: ciB.totalWithBdi,
        deltaTotalWithBdi: ciB.totalWithBdi,
        deltaPercent: null,
        changes: ["Item adicionado"],
      });
      continue;
    }

    const qtyA = d(ciA.item.quantity);
    const qtyB = d(ciB.item.quantity);
    const priceA = resolveItemUnitPrice(ciA.item).price;
    const priceB = resolveItemUnitPrice(ciB.item).price;

    const changes: string[] = [];
    if (!qtyA.eq(qtyB)) changes.push("Quantidade");
    if (
      (priceA === null && priceB !== null) ||
      (priceA !== null && priceB === null) ||
      (priceA !== null && priceB !== null && !priceA.eq(priceB))
    ) {
      changes.push("Preço unitário");
    }
    if (ciA.item.description !== ciB.item.description) changes.push("Descrição");
    if (ciA.item.useDifferentiatedBdi !== ciB.item.useDifferentiatedBdi) changes.push("BDI");
    if (ciA.item.code !== ciB.item.code || ciA.item.source_key !== ciB.item.source_key) {
      changes.push("Fonte/Código");
    }
    if (!ciA.totalWithBdi.eq(ciB.totalWithBdi) && changes.length === 0) {
      changes.push("Parâmetro de cálculo");
    }

    if (changes.length > 0) {
      const delta = ciB.totalWithBdi.minus(ciA.totalWithBdi).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      const pct = ciA.totalWithBdi.gt(0)
        ? delta.div(ciA.totalWithBdi).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
        : null;
      modified.push({
        itemId: id,
        code: ciB.item.code,
        description: ciB.item.description,
        unit: ciB.item.unit,
        stageName: stageNameB.get(ciB.stageId) ?? "",
        status: "MODIFIED",
        oldQty: qtyA,
        newQty: qtyB,
        oldUnitPrice: priceA,
        newUnitPrice: priceB,
        oldTotalWithBdi: ciA.totalWithBdi,
        newTotalWithBdi: ciB.totalWithBdi,
        deltaTotalWithBdi: delta,
        deltaPercent: pct,
        changes,
      });
    } else {
      unchangedCount += 1;
    }
  }

  for (const [id, ciA] of mapA.entries()) {
    if (!mapB.has(id)) {
      removed.push({
        itemId: id,
        code: ciA.item.code,
        description: ciA.item.description,
        unit: ciA.item.unit,
        stageName: stageNameA.get(ciA.stageId) ?? "",
        status: "REMOVED",
        oldQty: d(ciA.item.quantity),
        newQty: null,
        oldUnitPrice: ciA.effectiveUnitPrice,
        newUnitPrice: null,
        oldTotalWithBdi: ciA.totalWithBdi,
        newTotalWithBdi: new Decimal(0),
        deltaTotalWithBdi: ciA.totalWithBdi.neg(),
        deltaPercent: new Decimal(-100),
        changes: ["Item removido"],
      });
    }
  }

  const deltaTotal = sumB.totalWithBdi.minus(sumA.totalWithBdi).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const deltaPercent = sumA.totalWithBdi.gt(0)
    ? deltaTotal.div(sumA.totalWithBdi).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : null;

  return {
    labelA,
    labelB,
    totalA: sumA.totalWithBdi,
    totalB: sumB.totalWithBdi,
    deltaTotal,
    deltaPercent,
    added,
    removed,
    modified,
    unchangedCount,
  };
}

export function compareRevisions(
  baseBudget: Budget,
  revA: BudgetRevision,
  revB: BudgetRevision | "CURRENT"
): RevisionDiffResult {
  const bA = buildTempBudgetFromRevision(baseBudget, revA);
  const labelA = `${revA.code} — ${revA.label}`;
  if (revB === "CURRENT") {
    return compareBudgets(bA, labelA, baseBudget, "Versão Atual (Editável)");
  }
  const bB = buildTempBudgetFromRevision(baseBudget, revB);
  return compareBudgets(bA, labelA, bB, `${revB.code} — ${revB.label}`);
}

// ============================================================
// Pure Undo/Redo History State Helpers (for PlanilhaView & tests)
// ============================================================

export interface HistoryState<T> {
  past: T[];
  present: T;
  future: T[];
  maxEntries: number;
}

export function createHistoryState<T>(initial: T, maxEntries = 50): HistoryState<T> {
  return {
    past: [],
    present: structuredClone(initial),
    future: [],
    maxEntries,
  };
}

export function pushHistory<T>(state: HistoryState<T>, next: T): HistoryState<T> {
  const nextPast = [...state.past, structuredClone(state.present)];
  if (nextPast.length > state.maxEntries) {
    nextPast.shift();
  }
  return {
    past: nextPast,
    present: structuredClone(next),
    future: [],
    maxEntries: state.maxEntries,
  };
}

export function undoHistory<T>(state: HistoryState<T>): HistoryState<T> {
  if (state.past.length === 0) return state;
  const previous = state.past[state.past.length - 1];
  return {
    past: state.past.slice(0, -1),
    present: structuredClone(previous),
    future: [structuredClone(state.present), ...state.future],
    maxEntries: state.maxEntries,
  };
}

export function redoHistory<T>(state: HistoryState<T>): HistoryState<T> {
  if (state.future.length === 0) return state;
  const next = state.future[0];
  return {
    past: [...state.past, structuredClone(state.present)],
    present: structuredClone(next),
    future: state.future.slice(1),
    maxEntries: state.maxEntries,
  };
}
