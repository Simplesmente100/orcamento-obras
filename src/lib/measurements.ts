import type {
  Budget,
  MeasurementBulletin,
  MeasurementHistoryAction,
  MeasurementHistoryEvent,
  MeasurementStatus,
  MsProjectSchedule,
  PriceBaseDataset,
  UserRole,
} from "../types";
import type { ComputedLineItem } from "./budgetCalc";
import { evaluateBudgetEngine } from "./budgetEngine";
import { d, Decimal } from "./decimal";

export const VALID_MEASUREMENT_STATUSES: MeasurementStatus[] = [
  "DRAFT",
  "SUBMITTED",
  "APPROVED",
  "REJECTED",
];

export const MEASUREMENT_STATUS_META: Record<
  MeasurementStatus,
  {
    label: string;
    shortLabel: string;
    badgeClass: string;
    watermark: string | null;
  }
> = {
  DRAFT: {
    label: "Rascunho",
    shortLabel: "Rascunho",
    badgeClass: "bg-slate-100 text-slate-700 border-slate-300",
    watermark: "RASCUNHO",
  },
  SUBMITTED: {
    label: "Enviada p/ Aprovação",
    shortLabel: "Enviada",
    badgeClass: "bg-amber-50 text-amber-800 border-amber-300",
    watermark: "AGUARDANDO APROVAÇÃO",
  },
  APPROVED: {
    label: "Aprovada",
    shortLabel: "Aprovada",
    badgeClass: "bg-emerald-50 text-emerald-800 border-emerald-300",
    watermark: null,
  },
  REJECTED: {
    label: "Rejeitada",
    shortLabel: "Rejeitada",
    badgeClass: "bg-rose-50 text-rose-800 border-rose-300",
    watermark: "REJEITADA",
  },
};

export const MEASUREMENT_ACTION_LABELS: Record<MeasurementHistoryAction, string> = {
  CREATED: "Criada",
  EDITED: "Editada",
  SUBMITTED: "Enviada para aprovação",
  APPROVED: "Aprovada",
  REJECTED: "Rejeitada",
  REOPENED: "Reaberta como rascunho",
};

export interface MeasurementValidationIssue {
  itemId: string;
  itemCode: string;
  itemDescription: string;
  kind: "NEGATIVE" | "EXCEEDS_BALANCE";
  message: string;
  availableBalance: Decimal;
  enteredQty: Decimal;
}

export interface MeasuredLineRow {
  computed: ComputedLineItem;
  contractedQty: Decimal;
  /** Acumulado de medições APROVADAS anteriores */
  previousQty: Decimal;
  /** Quantidade medida nesta medição */
  currentQty: Decimal;
  /** Acumulado anterior aprovado + medido no período */
  accumulatedQty: Decimal;
  /** Saldo disponível antes desta medição (contratado - acumulado anterior aprovado) */
  availableBalanceQty: Decimal;
  /** Saldo contratual restante (contratado - acumulado atual) */
  balanceQty: Decimal;
  /** Percentual físico acumulado do item (0..100+) */
  executedPercent: Decimal;
  /** Percentual físico medido neste período */
  periodPercent: Decimal;
  unitPriceWithBdi: Decimal;
  previousValue: Decimal;
  currentValue: Decimal;
  accumulatedValue: Decimal;
  balanceValue: Decimal;
  itemNote: string;
  isNegative: boolean;
  exceedsBalance: boolean;
  validationError: string | null;
}

export interface MeasuredStageSummary {
  stageId: string;
  stageCode: string;
  stageName: string;
  rows: MeasuredLineRow[];
  totalContracted: Decimal;
  totalPrevious: Decimal;
  totalCurrent: Decimal;
  totalAccumulated: Decimal;
  totalBalance: Decimal;
  executedPercent: Decimal;
  periodPercent: Decimal;
}

export interface BulletinSummary {
  bulletin: MeasurementBulletin;
  status: MeasurementStatus;
  rows: MeasuredLineRow[];
  stageSummaries: MeasuredStageSummary[];
  totalContracted: Decimal;
  totalPrevious: Decimal;
  totalCurrent: Decimal;
  totalAccumulated: Decimal;
  totalBalance: Decimal;
  /** Percentual financeiro/físico global executado (acumulado / contrato) */
  executedPercent: Decimal;
  /** Percentual executado neste período */
  periodPercent: Decimal;
  validationIssues: MeasurementValidationIssue[];
  hasValidationErrors: boolean;
  canSubmit: boolean;
}

export interface ApprovedAccumulatedItem {
  itemId: string;
  contractedQty: Decimal;
  approvedQty: Decimal;
  balanceQty: Decimal;
  executedPercent: Decimal;
  approvedValue: Decimal;
  contractedValue: Decimal;
}

export interface ApprovedAccumulatedSummary {
  approvedBulletinCount: number;
  totalContracted: Decimal;
  totalApproved: Decimal;
  totalBalance: Decimal;
  executedPercent: Decimal;
  byItemId: Record<string, ApprovedAccumulatedItem>;
}

export interface MeasurementActionResult {
  ok: boolean;
  bulletin?: MeasurementBulletin;
  error?: string;
}

export interface ScheduleMeasurementSyncResult {
  ok: boolean;
  schedule?: MsProjectSchedule;
  updatedCount: number;
  itemsMatched: number;
  error?: string;
}

function isValidStatus(value: unknown): value is MeasurementStatus {
  return (
    typeof value === "string" &&
    (VALID_MEASUREMENT_STATUSES as string[]).includes(value)
  );
}

function makeEventId(): string {
  return `mh-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

/**
 * Normaliza e migra retrocompatibilmente boletins de medição salvos em versões anteriores.
 * Boletins legados sem `status` são migrados para `APPROVED` para preservar históricos
 * e acumulados de orçamentos existentes.
 */
export function normalizeMeasurementBulletin(
  raw: Partial<MeasurementBulletin> | null | undefined,
  fallbackNumber = 1
): MeasurementBulletin {
  const safe = raw ?? {};
  const id =
    typeof safe.id === "string" && safe.id.trim()
      ? safe.id
      : `bm-migrated-${fallbackNumber}`;
  const number =
    typeof safe.number === "number" && Number.isFinite(safe.number) && safe.number > 0
      ? Math.floor(safe.number)
      : fallbackNumber;
  const date =
    typeof safe.date === "string" && safe.date.trim()
      ? safe.date
      : new Date().toISOString().slice(0, 10);
  const periodStart =
    typeof safe.periodStart === "string" && safe.periodStart.trim()
      ? safe.periodStart
      : date;
  const periodEnd =
    typeof safe.periodEnd === "string" && safe.periodEnd.trim()
      ? safe.periodEnd
      : date;
  const title =
    typeof safe.title === "string" && safe.title.trim()
      ? safe.title
      : `Medição nº ${number}`;
  const responsible = typeof safe.responsible === "string" ? safe.responsible : "";
  const notes = typeof safe.notes === "string" ? safe.notes : "";

  const entries: Record<string, string> = {};
  if (safe.entries && typeof safe.entries === "object") {
    for (const [k, v] of Object.entries(safe.entries)) {
      if (v !== undefined && v !== null) {
        entries[k] = String(v);
      }
    }
  }

  const entryNotes: Record<string, string> = {};
  if (safe.entryNotes && typeof safe.entryNotes === "object") {
    for (const [k, v] of Object.entries(safe.entryNotes)) {
      if (typeof v === "string" && v.trim()) {
        entryNotes[k] = v;
      }
    }
  }

  const isLegacy = safe.status === undefined || safe.status === null;
  const status: MeasurementStatus = isLegacy ? "APPROVED" : isValidStatus(safe.status) ? safe.status : "DRAFT";

  const createdAt =
    typeof safe.createdAt === "string" && safe.createdAt
      ? safe.createdAt
      : `${date}T12:00:00.000Z`;
  const updatedAt =
    typeof safe.updatedAt === "string" && safe.updatedAt ? safe.updatedAt : createdAt;

  const history: MeasurementHistoryEvent[] = Array.isArray(safe.history)
    ? safe.history
        .filter((ev): ev is MeasurementHistoryEvent => Boolean(ev && typeof ev === "object"))
        .map((ev, idx) => ({
          id: typeof ev.id === "string" && ev.id ? ev.id : `mh-${id}-${idx}`,
          action: ev.action ?? "EDITED",
          timestamp: typeof ev.timestamp === "string" && ev.timestamp ? ev.timestamp : updatedAt,
          actor: typeof ev.actor === "string" && ev.actor ? ev.actor : "Sistema",
          ...(typeof ev.note === "string" && ev.note ? { note: ev.note } : {}),
        }))
    : [
        {
          id: `mh-migrated-${id}`,
          action: isLegacy ? "APPROVED" : "CREATED",
          timestamp: createdAt,
          actor: responsible || "Sistema (migração)",
          note: isLegacy
            ? "Medição legada migrada automaticamente como aprovada."
            : "Medição criada.",
        },
      ];

  return {
    id,
    number,
    title,
    date,
    periodStart,
    periodEnd,
    responsible,
    notes,
    entries,
    entryNotes,
    approvedSnapshot: safe.approvedSnapshot,
    status,
    submittedAt: typeof safe.submittedAt === "string" ? safe.submittedAt : null,
    submittedBy: typeof safe.submittedBy === "string" ? safe.submittedBy : null,
    approvedAt:
      typeof safe.approvedAt === "string"
        ? safe.approvedAt
        : status === "APPROVED"
          ? createdAt
          : null,
    approvedBy:
      typeof safe.approvedBy === "string"
        ? safe.approvedBy
        : status === "APPROVED"
          ? responsible || "Sistema (migração)"
          : null,
    rejectedAt: typeof safe.rejectedAt === "string" ? safe.rejectedAt : null,
    rejectedBy: typeof safe.rejectedBy === "string" ? safe.rejectedBy : null,
    rejectionReason: typeof safe.rejectionReason === "string" ? safe.rejectionReason : null,
    history,
    createdAt,
    updatedAt,
  };
}

export function normalizeMeasurementsList(
  rawList: MeasurementBulletin[] | null | undefined
): MeasurementBulletin[] {
  if (!Array.isArray(rawList)) return [];
  return rawList.map((b, idx) => normalizeMeasurementBulletin(b, idx + 1));
}

export function getMeasurementStatus(bulletin: MeasurementBulletin): MeasurementStatus {
  return isValidStatus(bulletin.status) ? bulletin.status : "DRAFT";
}

type ApprovedSnapshot = NonNullable<MeasurementBulletin["approvedSnapshot"]>;

function snapshotLine(line: ComputedLineItem): ApprovedSnapshot[string] {
  return {
    item: { ...line.item },
    stageId: line.stageId,
    itemCodePath: line.itemCodePath,
    contractedQty: line.item.quantity,
    unitPriceWithBdi: (line.unitPriceWithBdi ?? new Decimal(0)).toString(),
    contractedValue: line.totalWithBdi.toString(),
  };
}

function lineFromSnapshot(s: ApprovedSnapshot[string]): ComputedLineItem {
  const price = d(s.unitPriceWithBdi);
  const total = d(s.contractedValue);
  return {
    item: { ...s.item, quantity: s.contractedQty },
    stageId: s.stageId,
    itemCodePath: s.itemCodePath,
    grossUnitPrice: price,
    discountPercent: new Decimal(0),
    effectiveUnitPrice: price,
    effectivePriceStatus: "AVAILABLE",
    isManualPrice: false,
    bdiRatePercent: new Decimal(0),
    unitPriceWithBdi: price,
    totalWithoutBdi: total,
    bdiValue: new Decimal(0),
    totalWithBdi: total,
    weightPercent: new Decimal(0),
  };
}

/** Apply approved contractual changes without modifying the original budget. */
function measurementContractLines(budget: Budget, original: ComputedLineItem[]): ComputedLineItem[] {
  const lines = new Map(original.map(line => [line.item.id, { ...line, item: { ...line.item } }]));
  const stageIds = new Set(budget.stages.map(stage => stage.id));
  for (const additive of budget.additives ?? []) {
    if (additive.status !== "APROVADO") continue;
    for (const change of additive.changes) {
      const delta = d(change.deltaQuantity);
      if (delta.isZero()) continue;
      if (change.kind === "ALTERACAO") {
        const line = change.itemId ? lines.get(change.itemId) : undefined;
        if (!line) continue;
        const oldQty = d(line.item.quantity);
        const nextQty = oldQty.plus(delta);
        if (nextQty.lt(0)) continue;
        const nextValue = line.totalWithBdi.plus(delta.mul(d(change.unitPriceWithBdi))).toDecimalPlaces(2);
        if (nextValue.lt(0)) continue;
        line.item.quantity = nextQty.toString();
        line.totalWithBdi = nextValue;
        line.unitPriceWithBdi = nextQty.gt(0) ? nextValue.div(nextQty) : new Decimal(0);
      } else if (change.kind === "ITEM_NOVO" && delta.gt(0) && stageIds.has(change.stageId)) {
        const id = change.id;
        if (lines.has(id)) continue;
        const price = d(change.unitPriceWithBdi);
        if (price.lt(0)) continue;
        const total = delta.mul(price).toDecimalPlaces(2);
        lines.set(id, lineFromSnapshot({
          item: {
            id, kind: "COMPOSICAO", source_key: "ADITIVO", reference_key: additive.date,
            region: budget.uf, regime: budget.defaultRegime, code: change.code,
            description: change.description, unit: change.unit, quantity: delta.toString(),
            baseUnitPrice: price.toString(), manualUnitPrice: null, priceStatus: "AVAILABLE",
            useDifferentiatedBdi: false,
          },
          stageId: change.stageId, itemCodePath: change.code,
          contractedQty: delta.toString(), unitPriceWithBdi: price.toString(), contractedValue: total.toString(),
        }));
      }
    }
  }
  return [...lines.values()];
}

export function isMeasurementEditable(bulletin: MeasurementBulletin): boolean {
  return getMeasurementStatus(bulletin) === "DRAFT";
}

/**
 * RBAC simples para aprovação/rejeição de medições:
 * - VISUALIZADOR nunca edita nem aprova.
 * - OWNER, ADMIN e ENGENHEIRO_OBRA podem aprovar/rejeitar.
 */
export function canEditMeasurement(role: UserRole): boolean {
  return role !== "VISUALIZADOR";
}

export function canApproveMeasurement(role: UserRole): boolean {
  return role === "OWNER" || role === "ADMIN" || role === "ENGENHEIRO_OBRA";
}

/**
 * Calcula um boletim de medição utilizando Decimal e os preços unitários com BDI
 * do motor único `evaluateBudgetEngine`.
 * Apenas medições anteriores com status `APPROVED` compõem o acumulado anterior.
 */
export function calculateBulletin(
  budget: Budget,
  bulletinId: string,
  bases: PriceBaseDataset[] = []
): BulletinSummary | null {
  const normalized = normalizeMeasurementsList(budget.measurements).sort(
    (a, b) => a.number - b.number || a.id.localeCompare(b.id)
  );
  const idx = normalized.findIndex((b) => b.id === bulletinId);
  if (idx === -1) return null;

  const bulletin = normalized[idx];
  const status = getMeasurementStatus(bulletin);

  // Somente medições APROVADAS anteriores entram no acumulado anterior
  const previousApproved = normalized
    .slice(0, idx)
    .filter((b) => getMeasurementStatus(b) === "APPROVED");

  const engine = evaluateBudgetEngine(budget, bases, {
    includeAbc: false,
    includeIntegrity: false,
    includeCompositions: false,
  });
  const budgetSummary = engine.summary;
  const contractLines = status === "APPROVED" && bulletin.approvedSnapshot
    ? Object.values(bulletin.approvedSnapshot).map(lineFromSnapshot)
    : measurementContractLines(budget, budgetSummary.flatItems);
  const totalContracted = contractLines.reduce((sum, line) => sum.plus(line.totalWithBdi), new Decimal(0));

  let totalPrevious = new Decimal(0);
  let totalCurrent = new Decimal(0);
  let totalAccumulated = new Decimal(0);
  let totalBalance = new Decimal(0);
  const validationIssues: MeasurementValidationIssue[] = [];

  const rows: MeasuredLineRow[] = contractLines.map((computed) => {
    const itemId = computed.item.id;
    const contractedQty = d(computed.item.quantity);
    let previousQty = new Decimal(0);
    for (const prev of previousApproved) {
      previousQty = previousQty.plus(d(prev.entries[itemId] ?? "0"));
    }

    const currentQty = d(bulletin.entries[itemId] ?? "0");
    const availableBalanceQty = contractedQty.minus(previousQty);
    const accumulatedQty = previousQty.plus(currentQty);
    const balanceQty = contractedQty.minus(accumulatedQty);

    const unitPriceWithBdi = computed.unitPriceWithBdi ?? new Decimal(0);
    const previousValue = previousApproved.reduce((sum, prev) => {
      const price = prev.approvedSnapshot?.[itemId]?.unitPriceWithBdi;
      return sum.plus(d(prev.entries[itemId] ?? "0").mul(price === undefined ? unitPriceWithBdi : d(price))
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
    }, new Decimal(0));
    const currentValue = currentQty
      .mul(unitPriceWithBdi)
      .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const accumulatedValue = previousValue.plus(currentValue);
    const balanceValue = computed.totalWithBdi.minus(accumulatedValue);

    const executedPercent = contractedQty.gt(0)
      ? accumulatedQty.div(contractedQty).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    const periodPercent = contractedQty.gt(0)
      ? currentQty.div(contractedQty).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    const isNegative = currentQty.lt(0);
    const exceedsBalance = currentQty.gt(0) && accumulatedQty.gt(contractedQty);
    let validationError: string | null = null;
    if (isNegative) {
      validationError = "Quantidade negativa não é permitida.";
      validationIssues.push({
        itemId,
        itemCode: computed.item.code,
        itemDescription: computed.item.description,
        kind: "NEGATIVE",
        message: validationError,
        availableBalance: availableBalanceQty,
        enteredQty: currentQty,
      });
    } else if (exceedsBalance) {
      validationError = `Excede o saldo contratual disponível (${availableBalanceQty.toFixed(2)} ${computed.item.unit}).`;
      validationIssues.push({
        itemId,
        itemCode: computed.item.code,
        itemDescription: computed.item.description,
        kind: "EXCEEDS_BALANCE",
        message: validationError,
        availableBalance: availableBalanceQty,
        enteredQty: currentQty,
      });
    }

    totalPrevious = totalPrevious.plus(previousValue);
    totalCurrent = totalCurrent.plus(currentValue);
    totalAccumulated = totalAccumulated.plus(accumulatedValue);
    totalBalance = totalBalance.plus(balanceValue);

    return {
      computed,
      contractedQty,
      previousQty,
      currentQty,
      accumulatedQty,
      availableBalanceQty,
      balanceQty,
      executedPercent,
      periodPercent,
      unitPriceWithBdi,
      previousValue,
      currentValue,
      accumulatedValue,
      balanceValue,
      itemNote: bulletin.entryNotes?.[itemId] ?? "",
      isNegative,
      exceedsBalance,
      validationError,
    };
  });

  // Agrupamento por etapa mantendo a ordem da EAP
  const rowsByStage = new Map<string, MeasuredLineRow[]>();
  for (const row of rows) {
    const list = rowsByStage.get(row.computed.stageId) ?? [];
    list.push(row);
    rowsByStage.set(row.computed.stageId, list);
  }

  const stageSummaries: MeasuredStageSummary[] = [];
  for (const stage of budget.stages) {
    const stageRows = rowsByStage.get(stage.id);
    if (!stageRows || stageRows.length === 0) continue;

    let stContracted = new Decimal(0);
    let stPrev = new Decimal(0);
    let stCurr = new Decimal(0);
    let stAccum = new Decimal(0);
    let stBal = new Decimal(0);
    for (const r of stageRows) {
      stContracted = stContracted.plus(r.computed.totalWithBdi);
      stPrev = stPrev.plus(r.previousValue);
      stCurr = stCurr.plus(r.currentValue);
      stAccum = stAccum.plus(r.accumulatedValue);
      stBal = stBal.plus(r.balanceValue);
    }

    const stExecPct = stContracted.gt(0)
      ? stAccum.div(stContracted).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    const stPeriodPct = stContracted.gt(0)
      ? stCurr.div(stContracted).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    stageSummaries.push({
      stageId: stage.id,
      stageCode: stageRows[0]?.computed.itemCodePath.split(".").slice(0, -1).join(".") || String(stage.order),
      stageName: stage.name,
      rows: stageRows,
      totalContracted: stContracted,
      totalPrevious: stPrev,
      totalCurrent: stCurr,
      totalAccumulated: stAccum,
      totalBalance: stBal,
      executedPercent: stExecPct,
      periodPercent: stPeriodPct,
    });
  }

  const executedPercent = totalContracted.gt(0)
    ? totalAccumulated
        .div(totalContracted)
        .mul(100)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  const periodPercent = totalContracted.gt(0)
    ? totalCurrent
        .div(totalContracted)
        .mul(100)
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  const hasValidationErrors = validationIssues.length > 0;

  return {
    bulletin,
    status,
    rows,
    stageSummaries,
    totalContracted,
    totalPrevious,
    totalCurrent,
    totalAccumulated,
    totalBalance,
    executedPercent,
    periodPercent,
    validationIssues,
    hasValidationErrors,
    canSubmit: status === "DRAFT" && !hasValidationErrors,
  };
}

/**
 * Calcula o acumulado global considerando EXCLUSIVAMENTE medições APROVADAS.
 */
export function calculateApprovedAccumulated(
  budget: Budget,
  bases: PriceBaseDataset[] = []
): ApprovedAccumulatedSummary {
  const approvedBulletins = normalizeMeasurementsList(budget.measurements).filter(
    (b) => getMeasurementStatus(b) === "APPROVED"
  );
  const engine = evaluateBudgetEngine(budget, bases, {
    includeAbc: false,
    includeIntegrity: false,
    includeCompositions: false,
  });

  const byItemId: Record<string, ApprovedAccumulatedItem> = {};
  let totalApproved = new Decimal(0);
  let totalBalance = new Decimal(0);

  const contractLines = measurementContractLines(budget, engine.summary.flatItems);
  for (const computed of contractLines) {
    const itemId = computed.item.id;
    const contractedQty = d(computed.item.quantity);
    let approvedQty = new Decimal(0);
    for (const b of approvedBulletins) {
      approvedQty = approvedQty.plus(d(b.entries[itemId] ?? "0"));
    }
    const balanceQty = contractedQty.minus(approvedQty);
    const unitWithBdi = computed.unitPriceWithBdi ?? new Decimal(0);
    const approvedValue = approvedBulletins.reduce((sum, bulletin) => {
      const frozenPrice = bulletin.approvedSnapshot?.[itemId]?.unitPriceWithBdi;
      return sum.plus(d(bulletin.entries[itemId] ?? "0")
        .mul(frozenPrice === undefined ? unitWithBdi : d(frozenPrice))
        .toDecimalPlaces(2, Decimal.ROUND_HALF_UP));
    }, new Decimal(0));
    const executedPercent = contractedQty.gt(0)
      ? approvedQty.div(contractedQty).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);

    totalApproved = totalApproved.plus(approvedValue);
    totalBalance = totalBalance.plus(computed.totalWithBdi.minus(approvedValue));

    byItemId[itemId] = {
      itemId,
      contractedQty,
      approvedQty,
      balanceQty,
      executedPercent,
      approvedValue,
      contractedValue: computed.totalWithBdi,
    };
  }

  const totalContracted = contractLines.reduce((sum, line) => sum.plus(line.totalWithBdi), new Decimal(0));
  const executedPercent = totalContracted.gt(0)
    ? totalApproved.div(totalContracted).mul(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  return {
    approvedBulletinCount: approvedBulletins.length,
    totalContracted,
    totalApproved,
    totalBalance,
    executedPercent,
    byItemId,
  };
}

function appendHistory(
  bulletin: MeasurementBulletin,
  action: MeasurementHistoryAction,
  actor: string,
  note?: string,
  nowIso?: string
): MeasurementHistoryEvent[] {
  const ts = nowIso ?? new Date().toISOString();
  const base = Array.isArray(bulletin.history) ? bulletin.history : [];
  return [
    ...base,
    {
      id: makeEventId(),
      action,
      timestamp: ts,
      actor: actor || "Usuário",
      ...(note && note.trim() ? { note: note.trim() } : {}),
    },
  ];
}

export function createMeasurementBulletin(
  budget: Budget,
  input: {
    actor: string;
    responsible?: string;
    title?: string;
    date?: string;
    periodStart?: string;
    periodEnd?: string;
    notes?: string;
    nowIso?: string;
  }
): MeasurementBulletin {
  const existing = normalizeMeasurementsList(budget.measurements);
  const nextNum = existing.length > 0 ? Math.max(...existing.map((b) => b.number)) + 1 : 1;
  const nowIso = input.nowIso ?? new Date().toISOString();
  const today = input.date ?? nowIso.slice(0, 10);

  return {
    id: `bm-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
    number: nextNum,
    title: input.title?.trim() || `Medição nº ${nextNum}`,
    date: today,
    periodStart: input.periodStart ?? today,
    periodEnd: input.periodEnd ?? today,
    responsible: input.responsible ?? budget.responsavelTecnico ?? input.actor,
    notes: input.notes ?? "",
    entries: {},
    entryNotes: {},
    status: "DRAFT",
    submittedAt: null,
    submittedBy: null,
    approvedAt: null,
    approvedBy: null,
    rejectedAt: null,
    rejectedBy: null,
    rejectionReason: null,
    createdAt: nowIso,
    updatedAt: nowIso,
    history: [
      {
        id: makeEventId(),
        action: "CREATED",
        timestamp: nowIso,
        actor: input.actor || "Usuário",
        note: `Medição nº ${nextNum} criada em rascunho.`,
      },
    ],
  };
}

export function updateMeasurementEntry(
  rawBulletin: MeasurementBulletin,
  itemId: string,
  quantity: string,
  actor: string,
  itemNote?: string,
  nowIso?: string
): MeasurementActionResult {
  const bulletin = normalizeMeasurementBulletin(rawBulletin);
  const status = getMeasurementStatus(bulletin);
  if (status === "APPROVED") {
    return {
      ok: false,
      error: "Medição aprovada é imutável e não pode ser alterada.",
    };
  }
  if (status !== "DRAFT") {
    return {
      ok: false,
      error: "Somente medições em rascunho podem ser editadas. Reabra a medição antes de alterar.",
    };
  }

  const ts = nowIso ?? new Date().toISOString();
  const nextEntryNotes = { ...(bulletin.entryNotes ?? {}) };
  if (itemNote !== undefined) {
    if (itemNote.trim()) {
      nextEntryNotes[itemId] = itemNote;
    } else {
      delete nextEntryNotes[itemId];
    }
  }

  const lastEvent = bulletin.history?.[bulletin.history.length - 1];
  const shouldThrottleEditEvent =
    lastEvent &&
    lastEvent.action === "EDITED" &&
    lastEvent.actor === actor &&
    Math.abs(Date.parse(ts) - Date.parse(lastEvent.timestamp)) < 30_000;

  const history = shouldThrottleEditEvent
    ? bulletin.history
    : appendHistory(bulletin, "EDITED", actor, "Quantidades ou observações atualizadas.", ts);

  return {
    ok: true,
    bulletin: {
      ...bulletin,
      entries: { ...bulletin.entries, [itemId]: quantity },
      entryNotes: nextEntryNotes,
      updatedAt: ts,
      history,
    },
  };
}

export function updateMeasurementMeta(
  rawBulletin: MeasurementBulletin,
  patch: Partial<
    Pick<
      MeasurementBulletin,
      "title" | "date" | "periodStart" | "periodEnd" | "responsible" | "notes"
    >
  >,
  actor: string,
  nowIso?: string
): MeasurementActionResult {
  const bulletin = normalizeMeasurementBulletin(rawBulletin);
  const status = getMeasurementStatus(bulletin);
  if (status === "APPROVED") {
    return {
      ok: false,
      error: "Medição aprovada é imutável e não pode ser alterada.",
    };
  }
  if (status !== "DRAFT") {
    return {
      ok: false,
      error: "Somente medições em rascunho podem ser editadas.",
    };
  }

  const ts = nowIso ?? new Date().toISOString();
  return {
    ok: true,
    bulletin: {
      ...bulletin,
      ...patch,
      updatedAt: ts,
      history: appendHistory(bulletin, "EDITED", actor, "Dados da medição atualizados.", ts),
    },
  };
}

export function submitMeasurementBulletin(
  budget: Budget,
  bulletinId: string,
  actor: string,
  role: UserRole = "OWNER",
  bases: PriceBaseDataset[] = [],
  nowIso?: string
): MeasurementActionResult {
  if (!canEditMeasurement(role)) {
    return { ok: false, error: "Seu perfil não tem permissão para enviar medições." };
  }
  const summary = calculateBulletin(budget, bulletinId, bases);
  if (!summary) {
    return { ok: false, error: "Medição não encontrada." };
  }
  if (summary.status !== "DRAFT") {
    return {
      ok: false,
      error: "Apenas medições em rascunho podem ser enviadas para aprovação.",
    };
  }
  if (summary.hasValidationErrors) {
    const first = summary.validationIssues[0];
    return {
      ok: false,
      error: `Não é possível enviar: ${summary.validationIssues.length} item(ns) com erro (${first.itemCode}: ${first.message}).`,
    };
  }

  const ts = nowIso ?? new Date().toISOString();
  return {
    ok: true,
    bulletin: {
      ...summary.bulletin,
      status: "SUBMITTED",
      submittedAt: ts,
      submittedBy: actor,
      rejectionReason: null,
      updatedAt: ts,
      history: appendHistory(
        summary.bulletin,
        "SUBMITTED",
        actor,
        "Medição enviada para aprovação.",
        ts
      ),
    },
  };
}

export function approveMeasurementBulletin(
  budget: Budget,
  bulletinId: string,
  actor: string,
  role: UserRole = "OWNER",
  note?: string,
  bases: PriceBaseDataset[] = [],
  nowIso?: string
): MeasurementActionResult {
  if (!canApproveMeasurement(role)) {
    return {
      ok: false,
      error: "Seu perfil não tem permissão para aprovar medições.",
    };
  }
  const summary = calculateBulletin(budget, bulletinId, bases);
  if (!summary) {
    return { ok: false, error: "Medição não encontrada." };
  }
  if (summary.status !== "SUBMITTED") {
    return {
      ok: false,
      error: "Somente medições enviadas podem ser aprovadas.",
    };
  }
  if (summary.hasValidationErrors) {
    const first = summary.validationIssues[0];
    return {
      ok: false,
      error: `Aprovação bloqueada por saldo contratual insuficiente (${first.itemCode}: ${first.message}).`,
    };
  }

  const ts = nowIso ?? new Date().toISOString();
  return {
    ok: true,
    bulletin: {
      ...summary.bulletin,
      status: "APPROVED",
      approvedSnapshot: Object.fromEntries(summary.rows.map(row => [row.computed.item.id, snapshotLine(row.computed)])),
      approvedAt: ts,
      approvedBy: actor,
      rejectedAt: null,
      rejectedBy: null,
      rejectionReason: null,
      updatedAt: ts,
      history: appendHistory(
        summary.bulletin,
        "APPROVED",
        actor,
        note?.trim() || "Medição aprovada.",
        ts
      ),
    },
  };
}

export function rejectMeasurementBulletin(
  rawBulletin: MeasurementBulletin,
  actor: string,
  role: UserRole = "OWNER",
  reason: string,
  nowIso?: string
): MeasurementActionResult {
  if (!canApproveMeasurement(role)) {
    return {
      ok: false,
      error: "Seu perfil não tem permissão para rejeitar medições.",
    };
  }
  const bulletin = normalizeMeasurementBulletin(rawBulletin);
  const status = getMeasurementStatus(bulletin);
  if (status === "APPROVED") {
    return {
      ok: false,
      error: "Medição aprovada é imutável e não pode ser rejeitada.",
    };
  }
  if (status !== "SUBMITTED") {
    return {
      ok: false,
      error: "Somente medições enviadas para aprovação podem ser rejeitadas.",
    };
  }
  const trimmedReason = (reason ?? "").trim();
  if (!trimmedReason) {
    return {
      ok: false,
      error: "Informe o motivo da rejeição.",
    };
  }

  const ts = nowIso ?? new Date().toISOString();
  return {
    ok: true,
    bulletin: {
      ...bulletin,
      status: "REJECTED",
      rejectedAt: ts,
      rejectedBy: actor,
      rejectionReason: trimmedReason,
      updatedAt: ts,
      history: appendHistory(bulletin, "REJECTED", actor, trimmedReason, ts),
    },
  };
}

export function reopenMeasurementBulletin(
  rawBulletin: MeasurementBulletin,
  actor: string,
  role: UserRole = "OWNER",
  note?: string,
  nowIso?: string
): MeasurementActionResult {
  if (!canEditMeasurement(role)) {
    return { ok: false, error: "Seu perfil não tem permissão para reabrir medições." };
  }
  const bulletin = normalizeMeasurementBulletin(rawBulletin);
  const status = getMeasurementStatus(bulletin);
  if (status === "APPROVED") {
    return {
      ok: false,
      error: "Medição aprovada é imutável e não pode ser reaberta.",
    };
  }
  if (status !== "REJECTED" && status !== "SUBMITTED") {
    return {
      ok: false,
      error: "Apenas medições rejeitadas ou enviadas podem ser reabertas como rascunho.",
    };
  }

  const ts = nowIso ?? new Date().toISOString();
  return {
    ok: true,
    bulletin: {
      ...bulletin,
      status: "DRAFT",
      updatedAt: ts,
      history: appendHistory(
        bulletin,
        "REOPENED",
        actor,
        note?.trim() || "Medição reaberta para edição em rascunho.",
        ts
      ),
    },
  };
}

/**
 * Integração explícita com o Cronograma MS Project:
 * Atualiza `percentComplete` das tarefas vinculadas a itens (`budgetItemId`)
 * usando o percentual físico acumulado das medições APROVADAS, permitindo que
 * a Curva S "Realizado" reflita as medições oficiais.
 */
export function syncMeasurementsToMsProjectSchedule(
  budget: Budget,
  bases: PriceBaseDataset[] = [],
  nowIso?: string
): ScheduleMeasurementSyncResult {
  if (!budget.msProjectSchedule || budget.msProjectSchedule.tasks.length === 0) {
    return {
      ok: false,
      updatedCount: 0,
      itemsMatched: 0,
      error: "Cronograma MS Project não encontrado. Gere o cronograma primeiro na aba Cronograma.",
    };
  }

  const approved = calculateApprovedAccumulated(budget, bases);
  let updatedCount = 0;
  let itemsMatched = 0;

  const updatedTasks = budget.msProjectSchedule.tasks.map((task) => {
    if (!task.budgetItemId) return task;
    const itemAcc = approved.byItemId[task.budgetItemId];
    if (!itemAcc) return task;
    itemsMatched++;
    const nextPct = Math.min(
      100,
      Math.max(0, itemAcc.executedPercent.toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber())
    );
    if (task.percentComplete !== nextPct) {
      updatedCount++;
      return { ...task, percentComplete: nextPct };
    }
    return task;
  });

  return {
    ok: true,
    updatedCount,
    itemsMatched,
    schedule: {
      ...budget.msProjectSchedule,
      tasks: updatedTasks,
      updatedAt: nowIso ?? new Date().toISOString(),
    },
  };
}
