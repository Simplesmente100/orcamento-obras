import Decimal from "decimal.js";
import { aoaToObjects, readSafeWorkbook } from "./safeSpreadsheet";
import type { Budget, PriceBaseDataset } from "../types";
import { evaluateBudgetEngine } from "./budgetEngine";

export type AuditSeverity = "CRITICO" | "ALERTA" | "INFO";
export type AuditCategory =
  | "PRECO_ACIMA"
  | "PRECO_ABAIXO"
  | "PRECO_ZERADO"
  | "COMPOSICAO_INCOMPLETA"
  | "UNIDADE_INCOMPATIVEL"
  | "UNIDADE_NORMALIZACAO"
  | "INTEGRIDADE";

export interface AutoAuditFinding {
  id: string;
  severity: AuditSeverity;
  category: AuditCategory;
  stageName: string;
  itemId?: string;
  code: string;
  description: string;
  message: string;
  budgetValue?: string;
  referenceValue?: string;
  diffPercent?: number;
  impactBrl?: string;
}

export interface AutoAuditReport {
  budgetName: string;
  thresholdPercent: number;
  totalItemsChecked: number;
  criticalCount: number;
  alertCount: number;
  infoCount: number;
  findings: AutoAuditFinding[];
  generatedAt: string;
}

export interface ProposedBudgetItem {
  stageName?: string;
  code: string;
  description: string;
  unit: string;
  quantity: string;
  unitPrice: string;
}

export interface ProposalComparisonRow {
  code: string;
  description: string;
  stageName: string;
  unit: string;
  status: "OK" | "ACIMA" | "ABAIXO" | "FALTANTE" | "EXCEDENTE";
  estimatedQty: string;
  proposedQty: string;
  estimatedUnitPrice: string;
  proposedUnitPrice: string;
  estimatedTotal: string;
  proposedTotal: string;
  diffBrl: string;
  diffPercent: number | null;
}

export interface ProposalStageDiff {
  stageName: string;
  estimatedTotal: string;
  proposedTotal: string;
  diffBrl: string;
  diffPercent: number | null;
}

export interface ProposalComparisonReport {
  sourceName: string;
  thresholdPercent: number;
  estimatedTotal: string;
  proposedTotal: string;
  diffBrl: string;
  diffPercent: number | null;
  missingCount: number;
  extraCount: number;
  overpricedCount: number;
  underpricedCount: number;
  stages: ProposalStageDiff[];
  rows: ProposalComparisonRow[];
}

const UNIT_CANONICAL_MAP: Record<string, string> = {
  m2: "m²", "m²": "m²", mq: "m²",
  m3: "m³", "m³": "m³", mc: "m³",
  m: "m", ml: "m", mt: "m", metro: "m", metros: "m",
  un: "un", und: "un", unid: "un", unidade: "un", pc: "un", "pç": "un", cj: "cj", conj: "cj",
  kg: "kg", quilo: "kg",
  t: "t", ton: "t", tonelada: "t",
  l: "l", lt: "l", litro: "l",
  h: "h", hr: "h", hora: "h",
  chp: "chp", chi: "chi",
  vb: "vb", verba: "vb",
  mes: "mês", "mês": "mês",
  dia: "dia",
};

export function normalizeUnit(raw: string | undefined | null): string {
  const clean = (raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/\./g, "")
    .replace(/\s+/g, "");
  return UNIT_CANONICAL_MAP[clean] ?? clean;
}

function findReferenceEntry(
  bases: PriceBaseDataset[],
  sourceKey: string,
  code: string,
  region: string,
  regime: string,
  referenceKey: string
): { unit: string; unitPrice: string | null; isComposition: boolean; hasAnalyticItems: boolean; analyticMissingPrices: number; analyticZeroCoeff: number } | null {
  const candidates = bases.filter((b) => b.source_key === sourceKey);
  const pool = candidates.length > 0 ? candidates : bases;

  for (const base of pool) {
    const comp = base.compositions.find((c) => c.code === code);
    if (comp) {
      const price =
        base.composition_prices.find(
          (p) => p.code === code && p.region === region && p.regime === regime && p.reference_key === referenceKey
        ) ??
        base.composition_prices.find((p) => p.code === code && p.region === region && p.regime === regime) ??
        base.composition_prices.find((p) => p.code === code);
      const analytic = base.composition_items.filter((ci) => ci.composition_code === code);
      const analyticZeroCoeff = analytic.filter((ci) => {
        const n = Number(ci.coefficient);
        return !Number.isFinite(n) || n <= 0;
      }).length;
      let analyticMissingPrices = 0;
      if (analytic.length > 0) {
        const itemPriceSet = new Set(base.item_prices.filter((ip) => ip.unit_price && Number(ip.unit_price) > 0).map((ip) => ip.code));
        const compPriceSet = new Set(base.composition_prices.filter((cp) => cp.base_unit_cost && Number(cp.base_unit_cost) > 0).map((cp) => cp.code));
        for (const ci of analytic) {
          const hasExplicit = ci.unit_price && Number(ci.unit_price) > 0;
          if (!hasExplicit && !itemPriceSet.has(ci.item_code) && !compPriceSet.has(ci.item_code)) {
            analyticMissingPrices++;
          }
        }
      }
      return {
        unit: comp.unit,
        unitPrice: price?.base_unit_cost ?? null,
        isComposition: true,
        hasAnalyticItems: analytic.length > 0,
        analyticMissingPrices,
        analyticZeroCoeff,
      };
    }

    const item = base.items.find((i) => i.code === code);
    if (item) {
      const price =
        base.item_prices.find(
          (p) => p.code === code && p.region === region && p.regime === regime && p.reference_key === referenceKey
        ) ??
        base.item_prices.find((p) => p.code === code && p.region === region && p.regime === regime) ??
        base.item_prices.find((p) => p.code === code);
      return {
        unit: item.unit,
        unitPrice: price?.unit_price ?? null,
        isComposition: false,
        hasAnalyticItems: true,
        analyticMissingPrices: 0,
        analyticZeroCoeff: 0,
      };
    }
  }
  return null;
}

export function runAutoAudit(
  budget: Budget,
  bases: PriceBaseDataset[],
  options?: { thresholdPercent?: number }
): AutoAuditReport {
  const threshold = options?.thresholdPercent ?? 10;
  const engine = evaluateBudgetEngine(budget, bases, {
    includeAbc: false,
    includeIntegrity: true,
    includeCompositions: true,
  });

  const findings: AutoAuditFinding[] = [];
  let totalItemsChecked = 0;
  let seq = 1;
  const push = (f: Omit<AutoAuditFinding, "id">) => {
    findings.push({ id: "aud-" + seq++, ...f });
  };

  for (const st of engine.summary.flatStages) {
    for (const ci of st.items) {
      totalItemsChecked++;
      const item = ci.item;
      const effPrice = ci.effectiveUnitPrice ? new Decimal(ci.effectiveUnitPrice) : null;
      const qty = new Decimal(item.quantity || "0");

      // 1. Preço zerado ou ausente
      if (!effPrice || effPrice.lte(0)) {
        push({
          severity: "CRITICO",
          category: "PRECO_ZERADO",
          stageName: st.stage.name,
          itemId: item.id,
          code: item.code,
          description: item.description,
          message: effPrice && effPrice.isZero() ? "Item com preço unitário zerado (R$ 0,00)." : "Item sem preço unitário definido.",
          budgetValue: effPrice ? effPrice.toFixed(2) : "Ausente",
        });
      }

      const ref = findReferenceEntry(
        bases,
        item.source_key || budget.defaultSourceKey,
        item.code,
        item.region || budget.defaultRegion,
        item.regime || budget.defaultRegime,
        item.reference_key || budget.defaultReferenceKey
      );

      if (ref) {
        // 2. Comparação de preço unitário com a referência cadastrada
        if (effPrice && effPrice.gt(0) && ref.unitPrice && new Decimal(ref.unitPrice).gt(0)) {
          const refPrice = new Decimal(ref.unitPrice);
          const diffPct = effPrice.minus(refPrice).div(refPrice).times(100).toNumber();
          const impact = effPrice.minus(refPrice).times(qty);
          if (diffPct > threshold) {
            push({
              severity: diffPct > threshold * 2 ? "CRITICO" : "ALERTA",
              category: "PRECO_ACIMA",
              stageName: st.stage.name,
              itemId: item.id,
              code: item.code,
              description: item.description,
              message: "Preço unitário +" + diffPct.toFixed(1) + "% acima da referência cadastrada (limite: ±" + threshold + "%).",
              budgetValue: effPrice.toFixed(2),
              referenceValue: refPrice.toFixed(2),
              diffPercent: Number(diffPct.toFixed(2)),
              impactBrl: impact.toDecimalPlaces(2).toFixed(2),
            });
          } else if (diffPct < -threshold) {
            push({
              severity: "ALERTA",
              category: "PRECO_ABAIXO",
              stageName: st.stage.name,
              itemId: item.id,
              code: item.code,
              description: item.description,
              message: "Preço unitário " + diffPct.toFixed(1) + "% abaixo da referência (risco de inexequibilidade; limite: ±" + threshold + "%).",
              budgetValue: effPrice.toFixed(2),
              referenceValue: refPrice.toFixed(2),
              diffPercent: Number(diffPct.toFixed(2)),
              impactBrl: impact.toDecimalPlaces(2).toFixed(2),
            });
          }
        }

        // 3. Inconsistências de unidade (real vs normalização)
        const normBudgetUnit = normalizeUnit(item.unit);
        const normRefUnit = normalizeUnit(ref.unit);
        if (normBudgetUnit !== normRefUnit) {
          push({
            severity: "CRITICO",
            category: "UNIDADE_INCOMPATIVEL",
            stageName: st.stage.name,
            itemId: item.id,
            code: item.code,
            description: item.description,
            message: "Unidade incompatível: orçamento usa \"" + item.unit + "\" mas a referência usa \"" + ref.unit + "\".",
            budgetValue: item.unit,
            referenceValue: ref.unit,
          });
        } else if (item.unit.trim() !== ref.unit.trim()) {
          push({
            severity: "INFO",
            category: "UNIDADE_NORMALIZACAO",
            stageName: st.stage.name,
            itemId: item.id,
            code: item.code,
            description: item.description,
            message: "Grafia de unidade divergente (equivalentes): \"" + item.unit + "\" × \"" + ref.unit + "\" (padronizar para \"" + normRefUnit + "\").",
            budgetValue: item.unit,
            referenceValue: ref.unit,
          });
        }

        // 4. Composições incompletas
        if (ref.isComposition) {
          if (!ref.hasAnalyticItems) {
            push({
              severity: "ALERTA",
              category: "COMPOSICAO_INCOMPLETA",
              stageName: st.stage.name,
              itemId: item.id,
              code: item.code,
              description: item.description,
              message: "Composição sem itens analíticos (CPU) cadastrados na base.",
            });
          } else if (ref.analyticZeroCoeff > 0 || ref.analyticMissingPrices > 0) {
            push({
              severity: "ALERTA",
              category: "COMPOSICAO_INCOMPLETA",
              stageName: st.stage.name,
              itemId: item.id,
              code: item.code,
              description: item.description,
              message:
                "Composição analítica incompleta: " +
                (ref.analyticZeroCoeff > 0 ? ref.analyticZeroCoeff + " coeficiente(s) zerado(s)" : "") +
                (ref.analyticZeroCoeff > 0 && ref.analyticMissingPrices > 0 ? " e " : "") +
                (ref.analyticMissingPrices > 0 ? ref.analyticMissingPrices + " insumo(s) sem preço" : "") + ".",
            });
          }
        }
      } else if (item.kind === "COMPOSICAO") {
        push({
          severity: "INFO",
          category: "COMPOSICAO_INCOMPLETA",
          stageName: st.stage.name,
          itemId: item.id,
          code: item.code,
          description: item.description,
          message: "Código não localizado nas bases cadastradas (item próprio ou base não importada).",
        });
      }
    }
  }

  // Reuse integrity warnings not already captured (e.g. BDI / negative qty)
  for (const issue of engine.integrityReport?.findings ?? []) {
    if (issue.code === "INVALID_BDI" || issue.code === "NEGATIVE_QUANTITY" || issue.code === "DUPLICATE_ITEM") {
      push({
        severity: issue.severity === "BLOCKER" ? "CRITICO" : "ALERTA",
        category: "INTEGRIDADE",
        stageName: issue.stageName || "Geral",
        itemId: issue.itemId,
        code: issue.itemCode || issue.code,
        description: issue.title,
        message: issue.reason,
      });
    }
  }

  const severityOrder: Record<AuditSeverity, number> = { CRITICO: 0, ALERTA: 1, INFO: 2 };
  findings.sort((a, b) => severityOrder[a.severity] - severityOrder[b.severity]);

  return {
    budgetName: budget.name,
    thresholdPercent: threshold,
    totalItemsChecked,
    criticalCount: findings.filter((f) => f.severity === "CRITICO").length,
    alertCount: findings.filter((f) => f.severity === "ALERTA").length,
    infoCount: findings.filter((f) => f.severity === "INFO").length,
    findings,
    generatedAt: new Date().toISOString(),
  };
}

export function parseProposedBudgetFromJson(jsonText: string): ProposedBudgetItem[] {
  const parsed = JSON.parse(jsonText) as Partial<Budget> | ProposedBudgetItem[];
  if (Array.isArray(parsed)) {
    return parsed.map((p) => ({
      stageName: p.stageName || "Geral",
      code: String(p.code ?? "").trim(),
      description: String(p.description ?? "").trim(),
      unit: String(p.unit ?? "un").trim(),
      quantity: String(p.quantity ?? "0"),
      unitPrice: String(p.unitPrice ?? "0"),
    })).filter((p) => p.code.length > 0);
  }
  const items: ProposedBudgetItem[] = [];
  for (const st of parsed.stages ?? []) {
    for (const it of st.items ?? []) {
      items.push({
        stageName: st.name,
        code: it.code,
        description: it.description,
        unit: it.unit,
        quantity: it.quantity || "0",
        unitPrice: it.manualUnitPrice ?? it.baseUnitPrice ?? "0",
      });
    }
  }
  return items;
}

export async function parseProposedBudgetFromSpreadsheet(data: ArrayBuffer, fileName?: string): Promise<ProposedBudgetItem[]> {
  const wb = await readSafeWorkbook(data, { fileName });
  const firstSheet = wb.sheetNames[0];
  if (!firstSheet) return [];
  const rows = aoaToObjects(wb.sheetsAoa[firstSheet] ?? []);
  const pick = (row: Record<string, unknown>, keys: string[]): string => {
    for (const [k, v] of Object.entries(row)) {
      const nk = k.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
      if (keys.some((t) => nk.includes(t))) return String(v ?? "").trim();
    }
    return "";
  };
  const parseNum = (raw: string): string => {
    const cleaned = raw.replace(/[R$\s]/g, "").replace(/\.(?=\d{3}(?:[,.]|$))/g, "").replace(",", ".");
    const n = Number(cleaned);
    return Number.isFinite(n) ? String(n) : "0";
  };
  return rows
    .map((r) => ({
      stageName: pick(r, ["etapa", "stage", "grupo"]) || "Geral",
      code: pick(r, ["codigo", "cod", "code"]),
      description: pick(r, ["descricao", "desc", "servico", "item"]),
      unit: pick(r, ["unid", "un", "unit"]) || "un",
      quantity: parseNum(pick(r, ["qtd", "quant", "qty"])),
      unitPrice: parseNum(pick(r, ["preco", "valor_unit", "unit_price", "custo_unit", "unitario"])),
    }))
    .filter((i) => i.code.length > 0);
}

export function compareEstimatedVsProposed(
  budget: Budget,
  proposedItems: ProposedBudgetItem[],
  sourceName: string,
  thresholdPercent = 10
): ProposalComparisonReport {
  const engine = evaluateBudgetEngine(budget, [], { includeAbc: false, includeIntegrity: false, includeCompositions: false });
  const propByCode = new Map<string, ProposedBudgetItem>();
  for (const p of proposedItems) {
    const existing = propByCode.get(p.code);
    if (!existing) {
      propByCode.set(p.code, { ...p });
    } else {
      existing.quantity = new Decimal(existing.quantity || "0").plus(p.quantity || "0").toFixed(4);
    }
  }

  const rows: ProposalComparisonRow[] = [];
  const matchedCodes = new Set<string>();
  const stageAcc = new Map<string, { est: Decimal; prop: Decimal }>();
  const addStage = (name: string, est: Decimal, prop: Decimal) => {
    const cur = stageAcc.get(name) ?? { est: new Decimal(0), prop: new Decimal(0) };
    cur.est = cur.est.plus(est);
    cur.prop = cur.prop.plus(prop);
    stageAcc.set(name, cur);
  };

  let totalEst = new Decimal(0);
  let totalProp = new Decimal(0);

  for (const st of engine.summary.flatStages) {
    for (const ci of st.items) {
      const estQty = new Decimal(ci.item.quantity || "0");
      const estUnit = new Decimal(ci.effectiveUnitPrice ?? "0");
      const estTot = estQty.times(estUnit);
      totalEst = totalEst.plus(estTot);

      const prop = propByCode.get(ci.item.code);
      if (!prop) {
        addStage(st.stage.name, estTot, new Decimal(0));
        rows.push({
          code: ci.item.code,
          description: ci.item.description,
          stageName: st.stage.name,
          unit: ci.item.unit,
          status: "FALTANTE",
          estimatedQty: estQty.toFixed(2),
          proposedQty: "0.00",
          estimatedUnitPrice: estUnit.toFixed(2),
          proposedUnitPrice: "0.00",
          estimatedTotal: estTot.toFixed(2),
          proposedTotal: "0.00",
          diffBrl: estTot.negated().toFixed(2),
          diffPercent: -100,
        });
        continue;
      }

      matchedCodes.add(ci.item.code);
      const pQty = new Decimal(prop.quantity || "0");
      const pUnit = new Decimal(prop.unitPrice || "0");
      const pTot = pQty.times(pUnit);
      totalProp = totalProp.plus(pTot);
      addStage(st.stage.name, estTot, pTot);

      const diff = pTot.minus(estTot);
      const diffPct = estTot.gt(0) ? diff.div(estTot).times(100).toNumber() : null;
      let status: ProposalComparisonRow["status"] = "OK";
      if (diffPct !== null && diffPct > thresholdPercent) status = "ACIMA";
      else if (diffPct !== null && diffPct < -thresholdPercent) status = "ABAIXO";

      rows.push({
        code: ci.item.code,
        description: ci.item.description,
        stageName: st.stage.name,
        unit: ci.item.unit,
        status,
        estimatedQty: estQty.toFixed(2),
        proposedQty: pQty.toFixed(2),
        estimatedUnitPrice: estUnit.toFixed(2),
        proposedUnitPrice: pUnit.toFixed(2),
        estimatedTotal: estTot.toFixed(2),
        proposedTotal: pTot.toFixed(2),
        diffBrl: diff.toFixed(2),
        diffPercent: diffPct !== null ? Number(diffPct.toFixed(2)) : null,
      });
    }
  }

  // Extra items in proposed budget
  for (const [code, prop] of propByCode.entries()) {
    if (matchedCodes.has(code)) continue;
    const pQty = new Decimal(prop.quantity || "0");
    const pUnit = new Decimal(prop.unitPrice || "0");
    const pTot = pQty.times(pUnit);
    totalProp = totalProp.plus(pTot);
    const stName = prop.stageName || "Excedentes";
    addStage(stName, new Decimal(0), pTot);
    rows.push({
      code,
      description: prop.description || "Item excedente",
      stageName: stName,
      unit: prop.unit || "un",
      status: "EXCEDENTE",
      estimatedQty: "0.00",
      proposedQty: pQty.toFixed(2),
      estimatedUnitPrice: "0.00",
      proposedUnitPrice: pUnit.toFixed(2),
      estimatedTotal: "0.00",
      proposedTotal: pTot.toFixed(2),
      diffBrl: pTot.toFixed(2),
      diffPercent: null,
    });
  }

  const stages: ProposalStageDiff[] = Array.from(stageAcc.entries()).map(([stageName, v]) => {
    const diff = v.prop.minus(v.est);
    const pct = v.est.gt(0) ? Number(diff.div(v.est).times(100).toFixed(2)) : null;
    return {
      stageName,
      estimatedTotal: v.est.toFixed(2),
      proposedTotal: v.prop.toFixed(2),
      diffBrl: diff.toFixed(2),
      diffPercent: pct,
    };
  });

  const totalDiff = totalProp.minus(totalEst);
  const totalDiffPct = totalEst.gt(0) ? Number(totalDiff.div(totalEst).times(100).toFixed(2)) : null;

  return {
    sourceName,
    thresholdPercent,
    estimatedTotal: totalEst.toFixed(2),
    proposedTotal: totalProp.toFixed(2),
    diffBrl: totalDiff.toFixed(2),
    diffPercent: totalDiffPct,
    missingCount: rows.filter((r) => r.status === "FALTANTE").length,
    extraCount: rows.filter((r) => r.status === "EXCEDENTE").length,
    overpricedCount: rows.filter((r) => r.status === "ACIMA").length,
    underpricedCount: rows.filter((r) => r.status === "ABAIXO").length,
    stages,
    rows,
  };
}