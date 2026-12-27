import * as XLSX from "xlsx";
import type { Budget, CompanySettings, PriceBaseDataset } from "../types";
import { calculateBudget } from "./budgetCalc";
import { calculateTcuBdi } from "./bdi";
import { calculateAbcInputs, calculateAbcServices } from "./curvaAbc";
import { calculateSchedule } from "./schedule";
import { calculateBulletin } from "./measurements";
import { d } from "./decimal";
import { getPriceStatusMeta } from "./priceStatus";
import { evaluateMemoryLine } from "./formulaEval";

export function exportBudgetToExcel(
  budget: Budget,
  bases: PriceBaseDataset[],
  company: CompanySettings
): void {
  const wb = XLSX.utils.book_new();
  const summary = calculateBudget(budget);
  const abcInputs = calculateAbcInputs(budget, bases);
  const abcServices = calculateAbcServices(budget);
  const schedule = calculateSchedule(budget);
  const bdiStdCalc = calculateTcuBdi(budget.bdiParams);
  const bdiDiffCalc = calculateTcuBdi(budget.bdiDiffParams);

  // 1. Resumo
  const resumoRows = [
    ["ORÇAMENTO DE OBRA — RESUMO EXECUTIVO"],
    ["Empresa", company.razaoSocial, "CNPJ", company.cnpj],
    ["Obra", budget.name, "Cliente", budget.client],
    ["Local", `${budget.city} / ${budget.uf}`, "Área Construída (m²)", d(budget.areaM2).toNumber()],
    ["Responsável Técnico", budget.responsavelTecnico, "CREA/CAU", budget.creaCau],
    ["Base Padrão", budget.defaultSourceKey, "Referência", budget.defaultReferenceKey],
    ["UF Padrão", budget.defaultRegion, "Regime", budget.defaultRegime],
    ["BDI Padrão (%)", d(budget.bdiPadrao).toNumber(), "BDI Diferenciado (%)", d(budget.bdiDiferenciado).toNumber()],
    [],
    ["INDICADORES FINANCEIROS"],
    ["Total Sem BDI (R$)", summary.totalWithoutBdi.toNumber()],
    ["Total de BDI (R$)", summary.totalBdi.toNumber()],
    ["Total Com BDI (R$)", summary.totalWithBdi.toNumber()],
    ["Custo / m² Sem BDI (R$)", summary.costPerM2WithoutBdi.toNumber()],
    ["Custo / m² Com BDI (R$)", summary.costPerM2WithBdi.toNumber()],
    ["Itens sem preço na base", summary.missingPriceCount],
    [],
    ["RESUMO POR ETAPA", "Descrição", "Subtotal s/ BDI (R$)", "BDI (R$)", "Subtotal c/ BDI (R$)", "Peso (%)"],
    ...summary.stagesTree.map((st) => [
      st.codePath,
      st.stage.name,
      st.subtotalWithoutBdi.toNumber(),
      st.subtotalBdi.toNumber(),
      st.subtotalWithBdi.toNumber(),
      st.weightPercent.toNumber(),
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(resumoRows), "Resumo");

  // 2. Sintético
  const sintHeader = [
    "Item",
    "Fonte",
    "Referência",
    "UF",
    "Regime",
    "Código",
    "Descrição",
    "Und",
    "Qtd",
    "Status Preço",
    "Preço Unit. s/ BDI",
    "BDI (%)",
    "Preço Unit. c/ BDI",
    "Total s/ BDI",
    "Total c/ BDI",
    "Peso (%)",
  ];
  const sintRows: unknown[][] = [sintHeader];
  for (const st of summary.flatStages) {
    sintRows.push([
      st.codePath,
      "",
      "",
      "",
      "",
      "",
      st.stage.name.toUpperCase(),
      "",
      "",
      "",
      "",
      "",
      "",
      st.subtotalWithoutBdi.toNumber(),
      st.subtotalWithBdi.toNumber(),
      st.weightPercent.toNumber(),
    ]);
    for (const ci of st.items) {
      const meta = getPriceStatusMeta(ci.effectivePriceStatus, ci.effectiveUnitPrice?.toString() ?? null);
      sintRows.push([
        ci.itemCodePath,
        ci.item.source_key,
        ci.item.reference_key,
        ci.item.region,
        ci.item.regime,
        ci.item.code,
        ci.item.description,
        ci.item.unit,
        d(ci.item.quantity).toNumber(),
        meta.label,
        ci.effectiveUnitPrice ? ci.effectiveUnitPrice.toNumber() : null,
        ci.bdiRatePercent.toNumber(),
        ci.unitPriceWithBdi ? ci.unitPriceWithBdi.toNumber() : null,
        ci.totalWithoutBdi.toNumber(),
        ci.totalWithBdi.toNumber(),
        ci.weightPercent.toNumber(),
      ]);
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sintRows), "Sintético");

  // 3. Analítico
  const analHeader = [
    "Item Planilha",
    "Fonte",
    "Código Composição",
    "Descrição Composição",
    "Tipo",
    "Código Componente",
    "Descrição Componente",
    "Und",
    "Coeficiente",
  ];
  const analRows: unknown[][] = [analHeader];
  const baseMap = new Map(bases.map((b) => [b.source_key, b]));
  for (const ci of summary.flatItems) {
    const base = baseMap.get(ci.item.source_key);
    const children =
      base?.composition_items.filter(
        (x) =>
          x.composition_code === ci.item.code &&
          (x.reference_key === ci.item.reference_key || !x.reference_key)
      ) ?? [];
    if (children.length === 0) {
      analRows.push([
        ci.itemCodePath,
        ci.item.source_key,
        ci.item.code,
        ci.item.description,
        ci.item.kind,
        ci.item.code,
        ci.item.description,
        ci.item.unit,
        1,
      ]);
    } else {
      for (const ch of children) {
        analRows.push([
          ci.itemCodePath,
          ci.item.source_key,
          ci.item.code,
          ci.item.description,
          ch.item_type,
          ch.item_code,
          ch.description,
          ch.unit,
          d(ch.coefficient).toNumber(),
        ]);
      }
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(analRows), "Analítico");

  // 4. Curva ABC Insumos
  const abcInsumoRows = [
    ["Pos", "Fonte", "Código", "Descrição", "Categoria", "Und", "Qtd Total", "Preço Unit.", "Custo Total (R$)", "%", "% Acum.", "Classe"],
    ...abcInputs.rows.map((r) => [
      r.rank,
      r.source_key,
      r.code,
      r.description,
      r.category,
      r.unit,
      r.quantity.toNumber(),
      r.unitPrice.toNumber(),
      r.totalCost.toNumber(),
      r.percent.toNumber(),
      r.cumulativePercent.toNumber(),
      r.abcClass,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(abcInsumoRows), "Curva ABC Insumos");

  // 5. Curva ABC Serviços
  const abcServRows = [
    ["Pos", "Fonte", "Código", "Descrição", "Und", "Qtd Total", "Preço Unit. c/ BDI", "Total c/ BDI (R$)", "%", "% Acum.", "Classe"],
    ...abcServices.rows.map((r) => [
      r.rank,
      r.source_key,
      r.code,
      r.description,
      r.unit,
      r.quantity.toNumber(),
      r.unitPrice.toNumber(),
      r.totalCost.toNumber(),
      r.percent.toNumber(),
      r.cumulativePercent.toNumber(),
      r.abcClass,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(abcServRows), "Curva ABC Serviços");

  // 6. Cronograma
  const cronoHeader = [
    "Etapa",
    "Descrição",
    "Total (R$)",
    ...schedule.monthlyTotals.map((m) => `${m.label} (%)`),
    ...schedule.monthlyTotals.map((m) => `${m.label} (R$)`),
    "Soma (%)",
  ];
  const cronoRows: unknown[][] = [
    cronoHeader,
    ...schedule.stageRows.map((r) => [
      r.codePath,
      r.name,
      r.totalValue.toNumber(),
      ...r.monthlyPercents.map((p) => p.toNumber()),
      ...r.monthlyValues.map((v) => v.toNumber()),
      r.sumPercent.toNumber(),
    ]),
    [
      "",
      "TOTAL MENSAL",
      schedule.totalBudget.toNumber(),
      ...schedule.monthlyTotals.map((m) => m.percent.toNumber()),
      ...schedule.monthlyTotals.map((m) => m.value.toNumber()),
      100,
    ],
    [
      "",
      "TOTAL ACUMULADO",
      schedule.totalBudget.toNumber(),
      ...schedule.monthlyTotals.map((m) => m.cumulativePercent.toNumber()),
      ...schedule.monthlyTotals.map((m) => m.cumulativeValue.toNumber()),
      100,
    ],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(cronoRows), "Cronograma");

  // 7. BDI
  const bdiRows = [
    ["COMPOSIÇÃO DE BDI — ACÓRDÃO TCU Nº 2.622/2013"],
    ["Parâmetro", "BDI Padrão (%)", "BDI Diferenciado (%)"],
    ["Administração Central (AC)", d(budget.bdiParams.ac).toNumber(), d(budget.bdiDiffParams.ac).toNumber()],
    ["Seguro e Garantia (S+G)", d(budget.bdiParams.sg).toNumber(), d(budget.bdiDiffParams.sg).toNumber()],
    ["Risco (R)", d(budget.bdiParams.r).toNumber(), d(budget.bdiDiffParams.r).toNumber()],
    ["Despesas Financeiras (DF)", d(budget.bdiParams.df).toNumber(), d(budget.bdiDiffParams.df).toNumber()],
    ["Lucro (L)", d(budget.bdiParams.l).toNumber(), d(budget.bdiDiffParams.l).toNumber()],
    ["PIS", d(budget.bdiParams.pis).toNumber(), d(budget.bdiDiffParams.pis).toNumber()],
    ["COFINS", d(budget.bdiParams.cofins).toNumber(), d(budget.bdiDiffParams.cofins).toNumber()],
    ["ISS", d(budget.bdiParams.iss).toNumber(), d(budget.bdiDiffParams.iss).toNumber()],
    ["CPRB", d(budget.bdiParams.cprb).toNumber(), d(budget.bdiDiffParams.cprb).toNumber()],
    ["BDI Calculado (%)", bdiStdCalc.bdiPercent.toNumber(), bdiDiffCalc.bdiPercent.toNumber()],
    ["BDI Aplicado no Orçamento (%)", d(budget.bdiPadrao).toNumber(), d(budget.bdiDiferenciado).toNumber()],
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(bdiRows), "BDI");

  // 8. Medições
  const medRows: unknown[][] = [
    ["Boletim", "Data", "Item", "Código", "Descrição", "Und", "Qtd Contratada", "Acum. Anterior", "Medido Período", "Acum. Total", "Saldo", "% Exec.", "Valor Período (R$)", "Valor Acumulado (R$)"],
  ];
  for (const bm of [...budget.measurements].sort((a, b) => a.number - b.number)) {
    const calc = calculateBulletin(budget, bm.id);
    if (!calc) continue;
    for (const r of calc.rows) {
      medRows.push([
        `BM-${String(bm.number).padStart(2, "0")}`,
        bm.date,
        r.computed.itemCodePath,
        r.computed.item.code,
        r.computed.item.description,
        r.computed.item.unit,
        r.contractedQty.toNumber(),
        r.previousQty.toNumber(),
        r.currentQty.toNumber(),
        r.accumulatedQty.toNumber(),
        r.balanceQty.toNumber(),
        r.executedPercent.toNumber(),
        r.currentValue.toNumber(),
        r.accumulatedValue.toNumber(),
      ]);
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(medRows), "Medições");

  // 9. Memória de Cálculo
  const memRows: unknown[][] = [
    ["Item", "Código", "Descrição do Serviço", "Unid.", "Ambiente / Local", "Sinal", "Fórmula", "Parcial", "Observação"],
  ];
  for (const ci of summary.flatItems) {
    const lines = ci.item.memoryLines ?? [];
    for (const ln of lines) {
      const ev = evaluateMemoryLine(ln);
      memRows.push([
        ci.itemCodePath,
        ci.item.code,
        ci.item.description,
        ci.item.unit,
        ln.location,
        ln.operation,
        ln.formula,
        ev.ok ? ev.signedValue.toNumber() : "ERRO",
        ln.notes ?? "",
      ]);
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(memRows), "Memória de Cálculo");

  // 10. Memorial Descritivo
  const mdRows: unknown[][] = [
    ["Item", "Código", "Descrição do Serviço", "Unid.", "Especificação Técnica / Memorial Descritivo"],
  ];
  for (const ci of summary.flatItems) {
    if (ci.item.memorialDescritivo?.trim()) {
      mdRows.push([
        ci.itemCodePath,
        ci.item.code,
        ci.item.description,
        ci.item.unit,
        ci.item.memorialDescritivo.trim(),
      ]);
    }
  }
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(mdRows), "Memorial Descritivo");

  const safeName = budget.name.replace(/[^a-zA-Z0-9_-]+/g, "_").slice(0, 40) || "orcamento";
  XLSX.writeFile(wb, `${safeName}.xlsx`);
}

export function exportAbcOnlyToExcel(
  title: string,
  rows: Array<{
    rank: number;
    source_key: string;
    code: string;
    description: string;
    category: string;
    unit: string;
    quantity: { toNumber: () => number };
    unitPrice: { toNumber: () => number };
    totalCost: { toNumber: () => number };
    percent: { toNumber: () => number };
    cumulativePercent: { toNumber: () => number };
    abcClass: string;
  }>
): void {
  const wb = XLSX.utils.book_new();
  const sheetRows = [
    ["Pos", "Fonte", "Código", "Descrição", "Categoria", "Und", "Qtd", "Unitário (R$)", "Total (R$)", "%", "% Acum.", "Classe"],
    ...rows.map((r) => [
      r.rank,
      r.source_key,
      r.code,
      r.description,
      r.category,
      r.unit,
      r.quantity.toNumber(),
      r.unitPrice.toNumber(),
      r.totalCost.toNumber(),
      r.percent.toNumber(),
      r.cumulativePercent.toNumber(),
      r.abcClass,
    ]),
  ];
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(sheetRows), "Curva ABC");
  XLSX.writeFile(wb, `${title.replace(/[^a-zA-Z0-9_-]+/g, "_")}.xlsx`);
}
