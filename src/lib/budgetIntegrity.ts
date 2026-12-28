import type {
  ActiveTab,
  Budget,
  BudgetLineItem,
  PriceBaseDataset,
} from "../types";
import type { BudgetSummary } from "./budgetCalc";
import type { BdiCalculationResult } from "./bdi";
import type { CompositionTreeResult } from "./compositions";
import { calculateEncargosTotals } from "./encargos";
import { tryDecimal } from "./decimal";

export type IntegritySeverity = "BLOCKER" | "WARNING" | "INFO";

export type IntegrityCheckCode =
  | "MISSING_INPUT_PRICE"
  | "NO_ANALYTIC"
  | "NEGATIVE_QUANTITY"
  | "INCOMPATIBLE_UNIT"
  | "ZERO_PRICE"
  | "PARTIAL_COMPOSITION"
  | "CYCLIC_COMPOSITION"
  | "INVALID_BDI"
  | "UNDEFINED_ENCARGOS"
  | "DUPLICATE_ITEM"
  | "INCOMPATIBLE_REFERENCE";

export interface IntegrityFinding {
  id: string;
  code: IntegrityCheckCode;
  severity: IntegritySeverity;
  categoryLabel: string;
  title: string;
  reason: string;
  recommendation: string;
  targetTab: ActiveTab;
  stageId?: string;
  stageName?: string;
  itemId?: string;
  itemCode?: string;
  itemDescription?: string;
}

export interface IntegrityCheckStatus {
  code: IntegrityCheckCode;
  label: string;
  passed: boolean;
  blockerCount: number;
  warningCount: number;
  infoCount: number;
}

export interface FinalizeGateResult {
  allowed: boolean;
  blockerCount: number;
  reason: string | null;
}

export interface BudgetIntegrityReport {
  score: number; // 0-100
  blockerCount: number;
  warningCount: number;
  infoCount: number;
  totalFindings: number;
  canFinalize: boolean;
  finalizeGate: FinalizeGateResult;
  findings: IntegrityFinding[];
  checksSummary: IntegrityCheckStatus[];
}

export const INTEGRITY_CHECK_LABELS: Record<IntegrityCheckCode, string> = {
  MISSING_INPUT_PRICE: "Insumos sem preço",
  NO_ANALYTIC: "Composições sem analítico",
  NEGATIVE_QUANTITY: "Quantidades negativas ou inválidas",
  INCOMPATIBLE_UNIT: "Unidades incompatíveis",
  ZERO_PRICE: "Preços zerados",
  PARTIAL_COMPOSITION: "Composições com custo parcial",
  CYCLIC_COMPOSITION: "Composições cíclicas",
  INVALID_BDI: "BDI inválido",
  UNDEFINED_ENCARGOS: "Encargos sociais não definidos",
  DUPLICATE_ITEM: "Itens duplicados",
  INCOMPATIBLE_REFERENCE: "Referências incompatíveis",
};

const ALL_CHECK_CODES: IntegrityCheckCode[] = [
  "MISSING_INPUT_PRICE",
  "NO_ANALYTIC",
  "NEGATIVE_QUANTITY",
  "INCOMPATIBLE_UNIT",
  "ZERO_PRICE",
  "PARTIAL_COMPOSITION",
  "CYCLIC_COMPOSITION",
  "INVALID_BDI",
  "UNDEFINED_ENCARGOS",
  "DUPLICATE_ITEM",
  "INCOMPATIBLE_REFERENCE",
];

function normalizeUnit(unit: string | null | undefined): string {
  if (!unit) return "";
  return unit
    .trim()
    .toUpperCase()
    .replace(/²/g, "2")
    .replace(/³/g, "3")
    .replace(/\s+/g, "");
}

function findBaseUnit(
  item: BudgetLineItem,
  bases: PriceBaseDataset[]
): string | null {
  const base = bases.find((b) => b.source_key === item.source_key);
  if (!base) return null;

  if (item.kind === "INSUMO") {
    const exact = base.items.find(
      (i) => i.code === item.code && i.reference_key === item.reference_key
    );
    if (exact) return exact.unit;
    const fallback = base.items.find((i) => i.code === item.code);
    return fallback ? fallback.unit : null;
  }

  const exactComp = base.compositions.find(
    (c) => c.code === item.code && c.reference_key === item.reference_key
  );
  if (exactComp) return exactComp.unit;
  const fallbackComp = base.compositions.find((c) => c.code === item.code);
  return fallbackComp ? fallbackComp.unit : null;
}

export interface IntegrityAuditContext {
  budget: Budget;
  bases: PriceBaseDataset[];
  summary: BudgetSummary;
  bdiStandard: BdiCalculationResult;
  bdiDifferentiated: BdiCalculationResult;
  compositions: Record<string, CompositionTreeResult>;
}

/**
 * Audita o orçamento completo cobrindo todas as 10 verificações da Seção 2.3.
 */
export function evaluateBudgetIntegrity(ctx: IntegrityAuditContext): BudgetIntegrityReport {
  const { budget, bases, summary, bdiStandard, bdiDifferentiated, compositions } = ctx;
  const findings: IntegrityFinding[] = [];
  let seq = 0;

  const pushFinding = (f: Omit<IntegrityFinding, "id" | "categoryLabel">) => {
    seq += 1;
    findings.push({
      id: "int-" + f.code + "-" + seq,
      categoryLabel: INTEGRITY_CHECK_LABELS[f.code],
      ...f,
    });
  };

  const stageNameById = new Map<string, string>();
  for (const st of budget.stages ?? []) {
    stageNameById.set(st.id, st.name);
  }

  const baseByKey = new Map<string, PriceBaseDataset>();
  for (const b of bases) {
    baseByKey.set(b.source_key, b);
  }

  // Track duplicates: per-stage and cross-stage
  const perStageKeyCounts = new Map<
    string,
    Array<{ stageId: string; stageName: string; item: BudgetLineItem }>
  >();
  const globalKeyStages = new Map<
    string,
    Array<{ stageId: string; stageName: string; item: BudgetLineItem }>
  >();

  // Track reference consistency
  const distinctRegions = new Set<string>();
  const distinctReferences = new Set<string>();
  const distinctRegimes = new Set<string>();
  let hasDemoBaseItems = false;
  let hasOfficialBaseItems = false;

  for (const ci of summary.flatItems) {
    const it = ci.item;
    const stageName = stageNameById.get(ci.stageId) ?? "Etapa";

    // 1. Insumos / itens sem preço (MISSING_INPUT_PRICE)
    if (ci.effectiveUnitPrice === null) {
      pushFinding({
        code: "MISSING_INPUT_PRICE",
        severity: "BLOCKER",
        title: `Item sem preço unitário: ${it.code}`,
        reason: `O item "${it.description}" (${it.kind}) está com status "${ci.effectivePriceStatus}" e sem preço manual informado.`,
        recommendation:
          "Informe um preço manual com justificativa na Planilha EAP ou selecione uma referência/UF com preço publicado.",
        targetTab: "planilha",
        stageId: ci.stageId,
        stageName,
        itemId: it.id,
        itemCode: it.code,
        itemDescription: it.description,
      });
    }

    // 3. Quantidades negativas ou inválidas (NEGATIVE_QUANTITY)
    const qtyDec = tryDecimal(it.quantity);
    if (qtyDec === null || !qtyDec.isFinite() || qtyDec.lt(0)) {
      pushFinding({
        code: "NEGATIVE_QUANTITY",
        severity: "BLOCKER",
        title: `Quantidade negativa ou inválida: ${it.code}`,
        reason: `O item "${it.description}" possui quantidade "${it.quantity}", que é negativa ou não numérica.`,
        recommendation: "Corrija a quantidade na Planilha EAP para um número maior ou igual a zero.",
        targetTab: "planilha",
        stageId: ci.stageId,
        stageName,
        itemId: it.id,
        itemCode: it.code,
        itemDescription: it.description,
      });
    }

    // 4. Unidades incompatíveis ou ausentes (INCOMPATIBLE_UNIT)
    const normItemUnit = normalizeUnit(it.unit);
    if (!normItemUnit) {
      pushFinding({
        code: "INCOMPATIBLE_UNIT",
        severity: "BLOCKER",
        title: `Unidade ausente no item ${it.code}`,
        reason: `O item "${it.description}" não possui unidade de medida preenchida.`,
        recommendation: "Preencha a unidade compatível (ex.: M2, M3, KG, UN) na Planilha EAP.",
        targetTab: "planilha",
        stageId: ci.stageId,
        stageName,
        itemId: it.id,
        itemCode: it.code,
        itemDescription: it.description,
      });
    } else {
      const baseUnit = findBaseUnit(it, bases);
      if (baseUnit && normalizeUnit(baseUnit) && normalizeUnit(baseUnit) !== normItemUnit) {
        pushFinding({
          code: "INCOMPATIBLE_UNIT",
          severity: "WARNING",
          title: `Unidade divergente da base: ${it.code}`,
          reason: `O item "${it.description}" usa unidade "${it.unit}", mas a base ${it.source_key.toUpperCase()} define "${baseUnit}".`,
          recommendation: `Alinhe a unidade para "${baseUnit}" ou revise o fator de conversão do preço unitário.`,
          targetTab: "planilha",
          stageId: ci.stageId,
          stageName,
          itemId: it.id,
          itemCode: it.code,
          itemDescription: it.description,
        });
      }
    }

    // 5. Preços zerados (ZERO_PRICE)
    if (ci.effectiveUnitPrice !== null && ci.effectiveUnitPrice.isZero()) {
      pushFinding({
        code: "ZERO_PRICE",
        severity: "WARNING",
        title: `Preço unitário zerado (R$ 0,00): ${it.code}`,
        reason: `O item "${it.description}" está sendo calculado com custo unitário R$ 0,00 (${ci.isManualPrice ? "preço manual" : "zero publicado"}).`,
        recommendation: "Confirme se o custo é realmente nulo ou atualize o preço unitário na Planilha EAP.",
        targetTab: "planilha",
        stageId: ci.stageId,
        stageName,
        itemId: it.id,
        itemCode: it.code,
        itemDescription: it.description,
      });
    }

    // 2 & 6. Composições sem analítico, parciais ou cíclicas
    if (it.kind === "COMPOSICAO") {
      const tree = compositions[it.id];
      if (tree) {
        if (tree.integrityStatus === "CYCLIC" || tree.hasCycle) {
          pushFinding({
            code: "CYCLIC_COMPOSITION",
            severity: "BLOCKER",
            title: `Dependência circular na composição ${it.code}`,
            reason: `A composição "${it.description}" contém ciclo analítico (${tree.cyclePath.join(" → ") || it.code}).`,
            recommendation: "Remova a referência circular na aba Composições (CPU).",
            targetTab: "composicoes",
            stageId: ci.stageId,
            stageName,
            itemId: it.id,
            itemCode: it.code,
            itemDescription: it.description,
          });
        } else if (tree.integrityStatus === "NO_ANALYTIC") {
          pushFinding({
            code: "NO_ANALYTIC",
            severity: ci.effectiveUnitPrice === null ? "BLOCKER" : "WARNING",
            title: `Composição sem analítico detalhado: ${it.code}`,
            reason: `A composição "${it.description}" não possui insumos/subcomposições analíticas carregadas na base ${it.source_key.toUpperCase()}.`,
            recommendation:
              "Carregue a tabela analítica completa da base ou edite a CPU em Composições (CPU) para rastreabilidade completa.",
            targetTab: "composicoes",
            stageId: ci.stageId,
            stageName,
            itemId: it.id,
            itemCode: it.code,
            itemDescription: it.description,
          });
        } else if (
          tree.integrityStatus === "PARTIAL" ||
          tree.integrityStatus === "NO_COST" ||
          tree.integrityStatus === "INVALID"
        ) {
          const missingList = tree.missingInputs
            .slice(0, 4)
            .map((m) => m.code)
            .join(", ");
          pushFinding({
            code: "PARTIAL_COMPOSITION",
            severity: ci.isManualPrice ? "WARNING" : "BLOCKER",
            title: `Composição com custo parcial/incompleto: ${it.code}`,
            reason: `A composição "${it.description}" tem status "${tree.integrityStatus}" com ${tree.missingInputs.length} insumo(s) sem preço${missingList ? " (" + missingList + ")" : ""}.`,
            recommendation:
              "Complete os preços dos insumos pendentes na CPU ou informe preço manual justificado.",
            targetTab: "composicoes",
            stageId: ci.stageId,
            stageName,
            itemId: it.id,
            itemCode: it.code,
            itemDescription: it.description,
          });
        }
      }
    }

    // 9. Duplicate tracking
    const itemIdentity = `${(it.source_key || "").toLowerCase()}::${(it.code || "").trim().toUpperCase()}`;
    if (it.code && it.code.trim()) {
      const stageDupKey = `${ci.stageId}::${itemIdentity}`;
      const stList = perStageKeyCounts.get(stageDupKey) ?? [];
      stList.push({ stageId: ci.stageId, stageName, item: it });
      perStageKeyCounts.set(stageDupKey, stList);

      const gList = globalKeyStages.get(itemIdentity) ?? [];
      gList.push({ stageId: ci.stageId, stageName, item: it });
      globalKeyStages.set(itemIdentity, gList);
    }

    // 10. Reference tracking
    if (it.region) distinctRegions.add(it.region.toUpperCase());
    if (it.reference_key) distinctReferences.add(it.reference_key);
    if (it.regime) distinctRegimes.add(it.regime);

    const itemBase = baseByKey.get(it.source_key);
    if (itemBase?.isDemo) {
      hasDemoBaseItems = true;
    } else if (itemBase && !itemBase.isCustom) {
      hasOfficialBaseItems = true;
    }
  }

  // 7. BDI inválido (INVALID_BDI)
  const bdiStdRate = tryDecimal(budget.bdiPadrao);
  const bdiDiffRate = tryDecimal(budget.bdiDiferenciado);

  if (!bdiStandard.valid) {
    const details = bdiStandard.errors.map((e) => e.message).join(" ");
    pushFinding({
      code: "INVALID_BDI",
      severity: "BLOCKER",
      title: "BDI Padrão matematicamente inválido",
      reason: details || "Os parâmetros do BDI Padrão geram denominador <= 0 ou estão fora de faixa.",
      recommendation: "Acesse a aba BDI (TCU 2622/2013) e corrija os percentuais de tributos e componentes.",
      targetTab: "bdi",
    });
  } else if (bdiStdRate === null || bdiStdRate.lt(0)) {
    pushFinding({
      code: "INVALID_BDI",
      severity: "BLOCKER",
      title: "Taxa de BDI Padrão inválida",
      reason: `O percentual de BDI Padrão ("${budget.bdiPadrao}") é negativo ou não numérico.`,
      recommendation: "Recalcule e aplique um BDI Padrão válido na aba BDI.",
      targetTab: "bdi",
    });
  }

  if (!bdiDifferentiated.valid) {
    const details = bdiDifferentiated.errors.map((e) => e.message).join(" ");
    pushFinding({
      code: "INVALID_BDI",
      severity: "BLOCKER",
      title: "BDI Diferenciado matematicamente inválido",
      reason:
        details || "Os parâmetros do BDI Diferenciado geram denominador <= 0 ou estão fora de faixa.",
      recommendation: "Corrija os parâmetros do BDI Diferenciado na aba BDI (TCU 2622/2013).",
      targetTab: "bdi",
    });
  } else if (bdiDiffRate === null || bdiDiffRate.lt(0)) {
    pushFinding({
      code: "INVALID_BDI",
      severity: "BLOCKER",
      title: "Taxa de BDI Diferenciado inválida",
      reason: `O percentual de BDI Diferenciado ("${budget.bdiDiferenciado}") é negativo ou não numérico.`,
      recommendation: "Recalcule e aplique um BDI Diferenciado válido na aba BDI.",
      targetTab: "bdi",
    });
  }

  // 8. Encargos sociais não definidos (UNDEFINED_ENCARGOS)
  if (!budget.encargos || !Array.isArray(budget.encargos.items) || budget.encargos.items.length === 0) {
    pushFinding({
      code: "UNDEFINED_ENCARGOS",
      severity: "BLOCKER",
      title: "Tabela de Encargos Sociais não definida",
      reason: "O orçamento não possui itens de encargos sociais configurados (Grupos A, B, C e D).",
      recommendation: "Configure ou importe uma tabela de Encargos Sociais na aba Encargos Sociais.",
      targetTab: "encargos",
    });
  } else {
    const encTotals = calculateEncargosTotals(budget.encargos);
    if (encTotals.total.horista.lte(0) && encTotals.total.mensalista.lte(0)) {
      pushFinding({
        code: "UNDEFINED_ENCARGOS",
        severity: "BLOCKER",
        title: "Encargos Sociais zerados",
        reason: "Os totais de Encargos Sociais (Horista e Mensalista) estão ambos em 0,00%.",
        recommendation: "Aplique o preset oficial para a UF/regime ou importe uma tabela na aba Encargos Sociais.",
        targetTab: "encargos",
      });
    } else if (budget.encargos.regime !== budget.defaultRegime) {
      pushFinding({
        code: "UNDEFINED_ENCARGOS",
        severity: "WARNING",
        title: "Regime de Encargos diverge do regime padrão do orçamento",
        reason: `Os Encargos Sociais estão em "${budget.encargos.regime}", enquanto o orçamento está configurado como "${budget.defaultRegime}".`,
        recommendation: "Alinhe o regime tributário na aba Encargos Sociais.",
        targetTab: "encargos",
      });
    }
  }

  // 9. Itens duplicados (DUPLICATE_ITEM)
  const reportedSameStage = new Set<string>();
  for (const [key, list] of perStageKeyCounts.entries()) {
    if (list.length > 1) {
      reportedSameStage.add(key);
      const sample = list[0];
      pushFinding({
        code: "DUPLICATE_ITEM",
        severity: "WARNING",
        title: `Item duplicado na mesma etapa: ${sample.item.code}`,
        reason: `O código ${sample.item.code} (${sample.item.source_key.toUpperCase()}) aparece ${list.length} vezes na etapa "${sample.stageName}".`,
        recommendation: "Consolide as quantidades em uma única linha ou verifique se a duplicidade é intencional.",
        targetTab: "planilha",
        stageId: sample.stageId,
        stageName: sample.stageName,
        itemId: sample.item.id,
        itemCode: sample.item.code,
        itemDescription: sample.item.description,
      });
    }
  }

  for (const [, list] of globalKeyStages.entries()) {
    const distinctStageIds = new Set(list.map((x) => x.stageId));
    if (distinctStageIds.size > 1) {
      const sample = list[0];
      const stageNames = Array.from(new Set(list.map((x) => x.stageName))).join(", ");
      pushFinding({
        code: "DUPLICATE_ITEM",
        severity: "INFO",
        title: `Código repetido em múltiplas etapas: ${sample.item.code}`,
        reason: `O item ${sample.item.code} (${sample.item.source_key.toUpperCase()}) aparece em ${distinctStageIds.size} etapas (${stageNames}).`,
        recommendation: "Verifique se a repetição entre etapas reflete frentes de serviço distintas.",
        targetTab: "planilha",
        stageId: sample.stageId,
        stageName: sample.stageName,
        itemId: sample.item.id,
        itemCode: sample.item.code,
        itemDescription: sample.item.description,
      });
    }
  }

  // 10. Referências incompatíveis (INCOMPATIBLE_REFERENCE)
  if (distinctRegions.size > 1) {
    pushFinding({
      code: "INCOMPATIBLE_REFERENCE",
      severity: "WARNING",
      title: "Múltiplas UFs misturadas no mesmo orçamento",
      reason: `Foram encontradas referências de ${distinctRegions.size} estados distintos: ${Array.from(distinctRegions).join(", ")}.`,
      recommendation: "Padronize a UF dos itens usando 'Trocar Base / Referência' na Planilha EAP.",
      targetTab: "planilha",
    });
  }

  if (distinctReferences.size > 1) {
    pushFinding({
      code: "INCOMPATIBLE_REFERENCE",
      severity: "WARNING",
      title: "Múltiplas datas-base misturadas no orçamento",
      reason: `Os itens utilizam ${distinctReferences.size} referências mensais distintas: ${Array.from(distinctReferences).join(", ")}.`,
      recommendation: "Unifique a data-base de referência para evitar distorções de reajuste/licitação.",
      targetTab: "planilha",
    });
  }

  if (distinctRegimes.size > 1) {
    pushFinding({
      code: "INCOMPATIBLE_REFERENCE",
      severity: "WARNING",
      title: "Regimes Desonerado e Não Desonerado misturados",
      reason: `O orçamento mistura itens em regimes distintos (${Array.from(distinctRegimes).join(" e ")}).`,
      recommendation: "Padronize todos os itens para um único regime tributário.",
      targetTab: "planilha",
    });
  }

  const defaultBase = baseByKey.get(budget.defaultSourceKey);
  if (hasDemoBaseItems || defaultBase?.isDemo) {
    pushFinding({
      code: "INCOMPATIBLE_REFERENCE",
      severity: "WARNING",
      title: hasOfficialBaseItems
        ? "Mistura de base oficial com base demonstrativa"
        : "Uso de base demonstrativa no orçamento",
      reason: hasOfficialBaseItems
        ? "O orçamento combina itens de base oficial com itens de uma base demonstrativa (DEMO)."
        : "O orçamento utiliza itens ou base padrão marcada como demonstrativa (DEMO), não indicada para licitação oficial.",
      recommendation: "Substitua os itens demonstrativos por uma base oficial (ex.: SINAPI 2026-11) na aba Bases de Dados.",
      targetTab: "bases",
    });
  }

  // Tally counts & score
  let blockerCount = 0;
  let warningCount = 0;
  let infoCount = 0;

  for (const f of findings) {
    if (f.severity === "BLOCKER") blockerCount += 1;
    else if (f.severity === "WARNING") warningCount += 1;
    else infoCount += 1;
  }

  const rawScore = 100 - blockerCount * 20 - warningCount * 6 - infoCount * 1;
  const score = Math.max(0, Math.min(100, rawScore));

  const checksSummary: IntegrityCheckStatus[] = ALL_CHECK_CODES.map((code) => {
    const matches = findings.filter((f) => f.code === code);
    const b = matches.filter((f) => f.severity === "BLOCKER").length;
    const w = matches.filter((f) => f.severity === "WARNING").length;
    const inf = matches.filter((f) => f.severity === "INFO").length;
    return {
      code,
      label: INTEGRITY_CHECK_LABELS[code],
      passed: b === 0 && w === 0,
      blockerCount: b,
      warningCount: w,
      infoCount: inf,
    };
  });

  const finalizeGate = canFinalizeBudgetReport(blockerCount);

  return {
    score,
    blockerCount,
    warningCount,
    infoCount,
    totalFindings: findings.length,
    canFinalize: finalizeGate.allowed,
    finalizeGate,
    findings,
    checksSummary,
  };
}

export function canFinalizeBudgetReport(blockerCount: number): FinalizeGateResult {
  if (blockerCount > 0) {
    return {
      allowed: false,
      blockerCount,
      reason: `Não é possível concluir o orçamento enquanto houver ${blockerCount} pendência(s) bloqueante(s) no Painel de Integridade.`,
    };
  }
  return {
    allowed: true,
    blockerCount: 0,
    reason: null,
  };
}

/**
 * Aplica a trava real de conclusão ao objeto Budget.
 * Lança erro se houver qualquer BLOCKER ativo.
 */
export function finalizeBudgetWithGate(
  budget: Budget,
  report: BudgetIntegrityReport,
  finalizedBy: string
): Budget {
  if (!report.canFinalize || report.blockerCount > 0) {
    throw new Error(
      report.finalizeGate.reason ||
        "Orçamento possui bloqueios de integridade e não pode ser concluído."
    );
  }
  return {
    ...budget,
    completionStatus: "FINALIZED",
    finalizedAt: new Date().toISOString(),
    finalizedBy: finalizedBy || "usuario@local",
    updatedAt: new Date().toISOString(),
  };
}
