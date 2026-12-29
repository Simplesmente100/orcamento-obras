import { d } from "./decimal";
import { calculateBudget } from "./budgetCalc";
import { calculateTcuBdi } from "./bdi";
import { calculateSchedule } from "./schedule";
import { resolveCompositionTree } from "./compositions";
import type { ActiveTab, Budget, CompanySettings, PriceBaseDataset } from "../types";

export type AuditSeverity = "ERROR" | "WARNING" | "INFO";

export interface AuditFinding {
  id: string;
  severity: AuditSeverity;
  category:
    | "PRECOS"
    | "QUANTITATIVOS"
    | "BDI_TCU"
    | "CRONOGRAMA"
    | "RASTREABILIDADE"
    | "COMPOSICOES"
    | "DOCUMENTACAO";
  title: string;
  detail: string;
  targetTab: ActiveTab;
  itemCodePath?: string;
}

export interface EditalAuditReport {
  score: number;
  readyForBidding: boolean;
  errorCount: number;
  warningCount: number;
  infoCount: number;
  passedChecks: string[];
  findings: AuditFinding[];
}

export function auditBudgetForEdital(
  budget: Budget,
  bases: PriceBaseDataset[],
  company?: CompanySettings
): EditalAuditReport {
  const findings: AuditFinding[] = [];
  const passedChecks: string[] = [];
  const summary = calculateBudget(budget);
  const bdiStd = calculateTcuBdi(budget.bdiParams);
  const bdiDiff = calculateTcuBdi(budget.bdiDiffParams);
  const schedule = calculateSchedule(budget);

  // 1. Missing prices
  if (summary.missingPriceCount > 0) {
    findings.push({
      id: "missing-prices",
      severity: "ERROR",
      category: "PRECOS",
      title: `${summary.missingPriceCount} item(ns) sem preço (MISSING / SEM_CUSTO)`,
      detail:
        "Itens sem custo unitário distorcem o valor global e impedem a aprovação em licitação CAIXA/TCU. Informe preço manual ou troque a data-base/insumo.",
      targetTab: "planilha",
    });
  } else {
    passedChecks.push("Todos os itens possuem preço unitário definido.");
  }

  // 2. Published zero prices
  let publishedZeroCount = 0;
  let zeroQtyCount = 0;
  let missingMetaCount = 0;
  let missingMemoryCount = 0;
  let totalItems = 0;

  for (const st of summary.flatStages) {
    for (const ci of st.items) {
      totalItems++;
      if (ci.effectivePriceStatus === "PUBLISHED_ZERO") {
        publishedZeroCount++;
      }
      if (d(ci.item.quantity).lte(0)) {
        zeroQtyCount++;
      }
      if (
        !ci.item.source_key ||
        !ci.item.reference_key ||
        !ci.item.region ||
        !ci.item.code.trim()
      ) {
        missingMetaCount++;
      }
      if (!ci.item.memoryLines || ci.item.memoryLines.length === 0) {
        missingMemoryCount++;
      }
    }
  }

  if (publishedZeroCount > 0) {
    findings.push({
      id: "published-zero",
      severity: "WARNING",
      category: "PRECOS",
      title: `${publishedZeroCount} item(ns) com preço publicado igual a R$ 0,00 (PUBLISHED_ZERO)`,
      detail:
        "Verifique se o preço zero publicado pela fonte oficial é intencional ou requer cotação complementar.",
      targetTab: "planilha",
    });
  }

  // 3. Zero or negative quantities
  if (zeroQtyCount > 0) {
    findings.push({
      id: "zero-qty",
      severity: "ERROR",
      category: "QUANTITATIVOS",
      title: `${zeroQtyCount} item(ns) com quantidade igual ou menor que zero`,
      detail:
        "Planilhas orçamentárias de edital não devem conter itens com quantitativo zerado ou negativo.",
      targetTab: "planilha",
    });
  } else if (totalItems > 0) {
    passedChecks.push("Todos os itens possuem quantidades positivas.");
  }

  // 4. BDI TCU 2622/2013 bounds
  const bdiPadraoNum = d(budget.bdiPadrao);
  if (bdiStd.range) {
    if (
      bdiPadraoNum.lt(bdiStd.range.q1) ||
      bdiPadraoNum.gt(bdiStd.range.q3)
    ) {
      findings.push({
        id: "bdi-std-out-of-range",
        severity: "WARNING",
        category: "BDI_TCU",
        title: `BDI Padrão (${bdiPadraoNum.toFixed(2)}%) fora da faixa do Acórdão TCU 2622/2013`,
        detail: `Faixa de referência para ${bdiStd.range.label}: ${bdiStd.range.q1.toFixed(2)}% a ${bdiStd.range.q3.toFixed(2)}% (Médio: ${bdiStd.range.medio.toFixed(2)}%). Justifique tecnicamente no edital ou ajuste os parâmetros.`,
        targetTab: "bdi",
      });
    } else {
      passedChecks.push(
        `BDI Padrão (${bdiPadraoNum.toFixed(2)}%) dentro da faixa do Acórdão TCU 2622/2013.`
      );
    }
  }

  if (bdiDiff.range) {
    const bdiDiffNum = d(budget.bdiDiferenciado);
    if (
      bdiDiffNum.lt(bdiDiff.range.q1) ||
      bdiDiffNum.gt(bdiDiff.range.q3)
    ) {
      findings.push({
        id: "bdi-diff-out-of-range",
        severity: "WARNING",
        category: "BDI_TCU",
        title: `BDI Diferenciado (${bdiDiffNum.toFixed(2)}%) fora da faixa do TCU`,
        detail: `Faixa de referência para ${bdiDiff.range.label}: ${bdiDiff.range.q1.toFixed(2)}% a ${bdiDiff.range.q3.toFixed(2)}%.`,
        targetTab: "bdi",
      });
    }
  }

  // 5. Schedule allocation sums to 100% per root stage
  const invalidScheduleStages = schedule.stageRows.filter(
    (row) => !row.isValid100 && (row.totalValue.gt(0) || row.sumPercent.gt(0))
  );
  if (invalidScheduleStages.length > 0) {
    findings.push({
      id: "schedule-not-100",
      severity: "ERROR",
      category: "CRONOGRAMA",
      title: `${invalidScheduleStages.length} etapa(s) no Cronograma não somam 100%`,
      detail: `Etapas com divergência: ${invalidScheduleStages.map((r) => `${r.codePath} (${r.sumPercent.toFixed(1)}%)`).join(", ")}. Ajuste os percentuais mensais no Cronograma Físico-Financeiro.`,
      targetTab: "cronograma",
    });
  } else if (schedule.stageRows.length > 0) {
    passedChecks.push("Cronograma Físico-Financeiro fecha 100% em todas as etapas.");
  }

  // 6. Traceability (source_key, reference_key, region, code)
  if (missingMetaCount > 0) {
    findings.push({
      id: "missing-traceability",
      severity: "WARNING",
      category: "RASTREABILIDADE",
      title: `${missingMetaCount} item(ns) sem código ou rastreabilidade de fonte/referência/UF`,
      detail:
        "Cada item deve manter explicitamente source_key, reference_key, UF e regime para auditoria de preço.",
      targetTab: "planilha",
    });
  } else if (totalItems > 0) {
    passedChecks.push("Rastreabilidade de fonte, referência, UF e regime preservada em 100% dos itens.");
  }

  // 7. Composition cycle check
  let cycleCount = 0;
  for (const base of bases) {
    if (!base.isCustom) continue;
    for (const comp of base.compositions) {
      const tree = resolveCompositionTree(
        base,
        comp.code,
        comp.reference_key,
        base.regions[0] ?? "BR",
        budget.defaultRegime
      );
      if (tree.hasCycle) {
        cycleCount++;
      }
    }
  }
  if (cycleCount > 0) {
    findings.push({
      id: "composition-cycles",
      severity: "ERROR",
      category: "COMPOSICOES",
      title: `${cycleCount} composição(ões) própria(s) com referência circular (ciclo)`,
      detail:
        "Remova a dependência cíclica nas Composições Próprias para garantir o cálculo analítico correto.",
      targetTab: "composicoes",
    });
  } else {
    passedChecks.push("Nenhuma referência circular detectada nas composições.");
  }

  // 8. Required bidding header metadata
  const missingDocFields: string[] = [];
  if (!budget.responsavelTecnico?.trim()) missingDocFields.push("Responsável Técnico");
  if (!budget.creaCau?.trim()) missingDocFields.push("CREA/CAU");
  if (!budget.client?.trim()) missingDocFields.push("Cliente / Órgão Contratante");
  if (d(budget.areaM2).lte(0)) missingDocFields.push("Área Construída (m²)");
  if (company && !company.cnpj?.trim()) missingDocFields.push("CNPJ da Empresa");

  if (missingDocFields.length > 0) {
    findings.push({
      id: "missing-doc-fields",
      severity: "WARNING",
      category: "DOCUMENTACAO",
      title: "Dados obrigatórios de capa/edital incompletos",
      detail: `Preencha: ${missingDocFields.join(", ")}.`,
      targetTab: missingDocFields.includes("CNPJ da Empresa") ? "empresa" : "orcamentos",
    });
  } else {
    passedChecks.push("Metadados de capa (RT, CREA/CAU, Cliente, Área e CNPJ) preenchidos.");
  }

  // 9. Memory of calculation coverage (INFO)
  if (totalItems > 0 && missingMemoryCount > 0) {
    findings.push({
      id: "memory-coverage",
      severity: "INFO",
      category: "DOCUMENTACAO",
      title: `${missingMemoryCount} de ${totalItems} item(ns) sem Memória de Cálculo detalhada`,
      detail:
        "Recomenda-se registrar a Memória de Cálculo ou vincular quantitativos BIM para facilitar a conferência pela fiscalização.",
      targetTab: "planilha",
    });
  } else if (totalItems > 0) {
    passedChecks.push("Todos os itens possuem Memória de Cálculo registrada.");
  }

  const errorCount = findings.filter((f) => f.severity === "ERROR").length;
  const warningCount = findings.filter((f) => f.severity === "WARNING").length;
  const infoCount = findings.filter((f) => f.severity === "INFO").length;

  const rawScore = 100 - errorCount * 22 - warningCount * 8 - infoCount * 2;
  const score = Math.max(0, Math.min(100, rawScore));

  return {
    score,
    readyForBidding: errorCount === 0,
    errorCount,
    warningCount,
    infoCount,
    passedChecks,
    findings,
  };
}
