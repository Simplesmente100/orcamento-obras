import type { Budget, BudgetStage } from "../types";
import { d, Decimal } from "./decimal";
import { TCU_BDI_PRESETS } from "./bdi";
import { createEncargosPreset } from "./encargos";

export interface CubTypology {
  code: string;
  label: string;
  category: "Residencial" | "Comercial" | "Industrial" | "Popular";
  description: string;
  /** Referência base SP (R$/m²) — editável pelo usuário para qualquer mês/UF */
  baseRefSpM2: string;
}

export const CUB_TYPOLOGIES: CubTypology[] = [
  { code: "R1-B", label: "R1-B — Residência Unifamiliar Baixo Padrão", category: "Residencial", description: "Casa térrea, 2 dormitórios, acabamento econômico", baseRefSpM2: "2185.40" },
  { code: "R1-N", label: "R1-N — Residência Unifamiliar Padrão Normal", category: "Residencial", description: "Casa unifamiliar, 3 dormitórios, padrão médio", baseRefSpM2: "2692.80" },
  { code: "R1-A", label: "R1-A — Residência Unifamiliar Alto Padrão", category: "Residencial", description: "Residência 4 suítes, acabamento superior", baseRefSpM2: "3345.60" },
  { code: "PP-4", label: "PP-4 — Prédio Popular (4 pavimentos)", category: "Popular", description: "Edifício residencial multifamiliar 4 pav., padrão econômico", baseRefSpM2: "2210.50" },
  { code: "R8-N", label: "R8-N — Multifamiliar 8 Pavimentos Normal", category: "Residencial", description: "Edifício 8 pavimentos, garagem, padrão normal", baseRefSpM2: "2560.90" },
  { code: "R8-A", label: "R8-A — Multifamiliar 8 Pavimentos Alto", category: "Residencial", description: "Edifício 8 pavimentos, acabamento alto padrão", baseRefSpM2: "3128.40" },
  { code: "R16-N", label: "R16-N — Multifamiliar 16 Pavimentos Normal", category: "Residencial", description: "Torre residencial 16 pavimentos, padrão normal", baseRefSpM2: "2495.20" },
  { code: "PIS", label: "PIS — Projeto de Interesse Social", category: "Popular", description: "Habitação popular térrea (MCMV / interesse social)", baseRefSpM2: "1625.75" },
  { code: "CSL-8", label: "CSL-8 — Comercial Salas e Lojas (8 pav.)", category: "Comercial", description: "Edifício comercial de salas e lojas, 8 pavimentos", baseRefSpM2: "2640.30" },
  { code: "CAL-8", label: "CAL-8 — Comercial Andar Livre (8 pav.)", category: "Comercial", description: "Lajes corporativas andar livre, 8 pavimentos", baseRefSpM2: "2798.15" },
  { code: "GI", label: "GI — Galpão Industrial", category: "Industrial", description: "Galpão pré-moldado/metálico, piso industrial", baseRefSpM2: "1395.80" },
  { code: "RP1Q", label: "RP1Q — Residência Popular 1 Quarto", category: "Popular", description: "Unidade habitacional popular compacta", baseRefSpM2: "2120.00" },
];

export interface UfCubFactor {
  uf: string;
  name: string;
  sinduscon: string;
  /** Fator regional de referência relativo a SP (1.000) */
  factor: string;
}

export const UF_CUB_FACTORS: UfCubFactor[] = [
  { uf: "SP", name: "São Paulo", sinduscon: "SINDUSCON-SP", factor: "1.000" },
  { uf: "RJ", name: "Rio de Janeiro", sinduscon: "SINDUSCON-RIO", factor: "1.045" },
  { uf: "SC", name: "Santa Catarina", sinduscon: "SINDUSCON-Fpolis", factor: "1.085" },
  { uf: "RS", name: "Rio Grande do Sul", sinduscon: "SINDUSCON-RS", factor: "1.035" },
  { uf: "PR", name: "Paraná", sinduscon: "SINDUSCON-PR", factor: "1.015" },
  { uf: "DF", name: "Distrito Federal", sinduscon: "SINDUSCON-DF", factor: "1.020" },
  { uf: "MG", name: "Minas Gerais", sinduscon: "SINDUSCON-MG", factor: "0.965" },
  { uf: "ES", name: "Espírito Santo", sinduscon: "SINDUSCON-ES", factor: "0.975" },
  { uf: "GO", name: "Goiás", sinduscon: "SINDUSCON-GO", factor: "0.955" },
  { uf: "MT", name: "Mato Grosso", sinduscon: "SINDUSCON-MT", factor: "0.990" },
  { uf: "MS", name: "Mato Grosso do Sul", sinduscon: "SINDUSCON-MS", factor: "0.960" },
  { uf: "CE", name: "Ceará", sinduscon: "SINDUSCON-CE", factor: "0.925" },
  { uf: "BA", name: "Bahia", sinduscon: "SINDUSCON-BA", factor: "0.915" },
  { uf: "PE", name: "Pernambuco", sinduscon: "SINDUSCON-PE", factor: "0.930" },
  { uf: "PB", name: "Paraíba", sinduscon: "SINDUSCON-JP", factor: "0.905" },
  { uf: "RN", name: "Rio Grande do Norte", sinduscon: "SINDUSCON-RN", factor: "0.910" },
  { uf: "AL", name: "Alagoas", sinduscon: "SINDUSCON-AL", factor: "0.900" },
  { uf: "SE", name: "Sergipe", sinduscon: "SINDUSCON-SE", factor: "0.895" },
  { uf: "MA", name: "Maranhão", sinduscon: "SINDUSCON-MA", factor: "0.910" },
  { uf: "PI", name: "Piauí", sinduscon: "SINDUSCON-PI", factor: "0.890" },
  { uf: "AM", name: "Amazonas", sinduscon: "SINDUSCON-AM", factor: "0.970" },
  { uf: "PA", name: "Pará", sinduscon: "SINDUSCON-PA", factor: "0.940" },
  { uf: "TO", name: "Tocantins", sinduscon: "SINDUSCON-TO", factor: "0.935" },
  { uf: "RO", name: "Rondônia", sinduscon: "SINDUSCON-RO", factor: "0.945" },
];

export interface CubMacroStageConfig {
  id: string;
  name: string;
  percent: string; // soma = 100.00
  color: string;
}

export const DEFAULT_MACRO_STAGES: CubMacroStageConfig[] = [
  { id: "cub-st-1", name: "Serviços Preliminares e Canteiro", percent: "3.50", color: "#64748b" },
  { id: "cub-st-2", name: "Infraestrutura / Fundações", percent: "7.50", color: "#0ea5e9" },
  { id: "cub-st-3", name: "Supraestrutura", percent: "19.00", color: "#2563eb" },
  { id: "cub-st-4", name: "Alvenaria e Vedações", percent: "9.50", color: "#f97316" },
  { id: "cub-st-5", name: "Esquadrias", percent: "8.50", color: "#8b5cf6" },
  { id: "cub-st-6", name: "Cobertura e Impermeabilização", percent: "6.00", color: "#06b6d4" },
  { id: "cub-st-7", name: "Instalações Elétricas e Hidrossanitárias", percent: "14.00", color: "#eab308" },
  { id: "cub-st-8", name: "Revestimentos e Pisos", percent: "18.50", color: "#10b981" },
  { id: "cub-st-9", name: "Pintura", percent: "7.50", color: "#ec4899" },
  { id: "cub-st-10", name: "Serviços Complementares e Limpeza", percent: "6.00", color: "#6366f1" },
];

export interface ExtraCubItem {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  value: string; // R$
}

export const DEFAULT_EXTRA_CUB_ITEMS: ExtraCubItem[] = [
  { id: "ext-fund", name: "Fundações Especiais", description: "Estacas hélice contínua, tubulões ou contenções", enabled: false, value: "35000.00" },
  { id: "ext-elev", name: "Elevadores", description: "Fornecimento e montagem de elevadores (NBR 12.721)", enabled: false, value: "120000.00" },
  { id: "ext-proj", name: "Projetos, Licenças e ART/RRT", description: "Arquitetura, estrutural, instalações, aprovações e taxas", enabled: true, value: "18500.00" },
  { id: "ext-inst", name: "Instalações Especiais", description: "Climatização/VRF, combate a incêndio, SPDA, automação", enabled: false, value: "28000.00" },
  { id: "ext-muro", name: "Muros, Urbanização e Paisagismo", description: "Muros de divisa, calçadas, guarita, paisagismo externo", enabled: true, value: "22000.00" },
];

export interface CubParametricInput {
  obraName: string;
  client: string;
  areaM2: string;
  uf: string;
  typologyCode: string;
  referenceMonth: string; // e.g. "2026-12"
  cubValueOverride?: string | null; // R$/m²
  bdiPercent: string; // e.g. "22.12" or "0"
  stages: CubMacroStageConfig[];
  extraItems: ExtraCubItem[];
}

export interface CubStageBreakdown {
  id: string;
  name: string;
  color: string;
  percent: Decimal;
  directCost: Decimal;
  withBdi: Decimal;
  costPerM2: Decimal;
}

export interface CubParametricResult {
  typology: CubTypology;
  ufInfo: UfCubFactor;
  referenceCubM2: Decimal;
  effectiveCubM2: Decimal;
  areaM2: Decimal;
  directCost: Decimal;
  extraCubTotal: Decimal;
  subtotalBeforeBdi: Decimal;
  bdiPercent: Decimal;
  bdiValue: Decimal;
  totalEstimated: Decimal;
  finalCostPerM2: Decimal;
  stagePercentSum: Decimal;
  isStageSumValid: boolean;
  stageBreakdown: CubStageBreakdown[];
}

export function getSuggestedCubM2(typologyCode: string, uf: string): Decimal {
  const typ = CUB_TYPOLOGIES.find((t) => t.code === typologyCode) ?? CUB_TYPOLOGIES[1];
  const ufInfo = UF_CUB_FACTORS.find((u) => u.uf === uf) ?? UF_CUB_FACTORS[0];
  return d(typ.baseRefSpM2).times(d(ufInfo.factor)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
}

export function calculateCubParametric(input: CubParametricInput): CubParametricResult {
  const typology = CUB_TYPOLOGIES.find((t) => t.code === input.typologyCode) ?? CUB_TYPOLOGIES[1];
  const ufInfo = UF_CUB_FACTORS.find((u) => u.uf === input.uf) ?? UF_CUB_FACTORS[0];

  const referenceCubM2 = getSuggestedCubM2(typology.code, ufInfo.uf);
  const overrideRaw = input.cubValueOverride?.trim();
  const effectiveCubM2 = overrideRaw ? d(overrideRaw) : referenceCubM2;
  const areaM2 = Decimal.max(d(input.areaM2), new Decimal(0));
  const bdiPercent = Decimal.max(d(input.bdiPercent), new Decimal(0));
  const bdiFactor = new Decimal(1).plus(bdiPercent.div(100));

  const directCost = areaM2.times(effectiveCubM2).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  let extraCubTotal = new Decimal(0);
  for (const ext of input.extraItems) {
    if (ext.enabled) {
      extraCubTotal = extraCubTotal.plus(Decimal.max(d(ext.value), new Decimal(0)));
    }
  }
  extraCubTotal = extraCubTotal.toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const subtotalBeforeBdi = directCost.plus(extraCubTotal).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const bdiValue = subtotalBeforeBdi.times(bdiPercent.div(100)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const totalEstimated = subtotalBeforeBdi.plus(bdiValue).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const finalCostPerM2 = areaM2.gt(0)
    ? totalEstimated.div(areaM2).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
    : new Decimal(0);

  let stagePercentSum = new Decimal(0);
  const stageBreakdown: CubStageBreakdown[] = input.stages.map((st) => {
    const pct = Decimal.max(d(st.percent), new Decimal(0));
    stagePercentSum = stagePercentSum.plus(pct);
    const stDirect = directCost.times(pct.div(100)).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const stWithBdi = stDirect.times(bdiFactor).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    const stCostM2 = areaM2.gt(0)
      ? stWithBdi.div(areaM2).toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
      : new Decimal(0);
    return {
      id: st.id,
      name: st.name,
      color: st.color,
      percent: pct,
      directCost: stDirect,
      withBdi: stWithBdi,
      costPerM2: stCostM2,
    };
  });

  const isStageSumValid = stagePercentSum.minus(100).abs().lte(new Decimal("0.01"));

  return {
    typology,
    ufInfo,
    referenceCubM2,
    effectiveCubM2,
    areaM2,
    directCost,
    extraCubTotal,
    subtotalBeforeBdi,
    bdiPercent,
    bdiValue,
    totalEstimated,
    finalCostPerM2,
    stagePercentSum,
    isStageSumValid,
    stageBreakdown,
  };
}

export function normalizeStagePercents(stages: CubMacroStageConfig[]): CubMacroStageConfig[] {
  const sum = stages.reduce((acc, s) => acc.plus(Decimal.max(d(s.percent), 0)), new Decimal(0));
  if (sum.lte(0)) return DEFAULT_MACRO_STAGES.map((s) => ({ ...s }));
  let running = new Decimal(0);
  return stages.map((st, idx) => {
    if (idx === stages.length - 1) {
      const rest = new Decimal(100).minus(running).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
      return { ...st, percent: Decimal.max(rest, 0).toFixed(2) };
    }
    const normalized = Decimal.max(d(st.percent), 0).div(sum).times(100).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    running = running.plus(normalized);
    return { ...st, percent: normalized.toFixed(2) };
  });
}

export function generateAnalyticalBudgetFromCub(
  input: CubParametricInput,
  calc: CubParametricResult
): Budget {
  const now = new Date().toISOString();
  const id = `budget-cub-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const refKey = input.referenceMonth || "2026-12";
  const area = calc.areaM2.gt(0) ? calc.areaM2 : new Decimal(1);

  const stages: BudgetStage[] = calc.stageBreakdown.map((st, idx) => {
    const unitPricePerM2 = st.directCost.div(area).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
    return {
      id: `st-cub-${idx + 1}`,
      parentId: null,
      name: st.name,
      order: idx + 1,
      items: [
        {
          id: `it-cub-${idx + 1}`,
          kind: "COMPOSICAO",
          source_key: "CUB_SINDUSCON",
          reference_key: refKey,
          region: input.uf,
          regime: "DESONERADA",
          code: `CUB-${input.typologyCode}-${String(idx + 1).padStart(2, "0")}`,
          description: `${st.name} — Estimativa Paramétrica CUB ${input.typologyCode} (${st.percent.toFixed(2)}%)`,
          unit: "M2",
          quantity: area.toFixed(2),
          baseUnitPrice: unitPricePerM2.toFixed(2),
          priceStatus: "AVAILABLE",
          manualUnitPrice: null,
          useDifferentiatedBdi: false,
          category: "SERVICO",
          memorialDescritivo: `Gerado via Orçamento Paramétrico CUB-${calc.ufInfo.sinduscon} (${refKey}) — R$ ${calc.effectiveCubM2.toFixed(2)}/m².`,
        },
      ],
    };
  });

  const enabledExtras = input.extraItems.filter((e) => e.enabled && d(e.value).gt(0));
  if (enabledExtras.length > 0) {
    stages.push({
      id: `st-cub-extras`,
      parentId: null,
      name: "Itens Fora do CUB (NBR 12.721)",
      order: stages.length + 1,
      items: enabledExtras.map((ext, i) => ({
        id: `it-cub-ext-${i + 1}`,
        kind: "COMPOSICAO",
        source_key: "CUB_SINDUSCON",
        reference_key: refKey,
        region: input.uf,
        regime: "DESONERADA",
        code: `NBR12721-${String(i + 1).padStart(2, "0")}`,
        description: `${ext.name} — ${ext.description}`,
        unit: "VB",
        quantity: "1.00",
        baseUnitPrice: d(ext.value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toFixed(2),
        priceStatus: "AVAILABLE",
        manualUnitPrice: null,
        useDifferentiatedBdi: false,
        category: "SERVICO",
      })),
    });
  }

  const preset = TCU_BDI_PRESETS[0];
  const scheduleMonths = 6;
  const schedule: Record<string, string[]> = {};
  stages.forEach((st, idx) => {
    const arr = Array.from({ length: scheduleMonths }, () => "0.00");
    // Simple front-to-back distribution across 6 months
    const mStart = Math.min(Math.floor((idx / Math.max(stages.length, 1)) * scheduleMonths), scheduleMonths - 1);
    const mEnd = Math.min(mStart + 1, scheduleMonths - 1);
    if (mStart === mEnd) {
      arr[mStart] = "100.00";
    } else {
      arr[mStart] = "50.00";
      arr[mEnd] = "50.00";
    }
    schedule[st.id] = arr;
  });

  return {
    id,
    name: input.obraName.trim() || `Estimativa CUB ${input.typologyCode} (${area.toFixed(0)} m²)`,
    client: input.client.trim() || "Cliente a definir",
    city: calc.ufInfo.name,
    uf: input.uf,
    obraType: "EDIFICIOS",
    areaM2: area.toFixed(2),
    responsavelTecnico: "",
    creaCau: "",
    defaultSourceKey: "SINAPI",
    defaultReferenceKey: refKey,
    defaultRegion: input.uf,
    defaultRegime: "DESONERADA",
    bdiPadrao: calc.bdiPercent.toFixed(2),
    bdiDiferenciado: "14.02",
    bdiParams: { obraType: preset.obraType, ...preset.defaults },
    bdiDiffParams: { obraType: "FORNECIMENTO_MATERIAIS", ac: "3.45", sg: "0.48", r: "0.85", df: "0.85", l: "5.11", pis: "0.65", cofins: "3.00", iss: "0.00", cprb: "0.00" },
    encargos: createEncargosPreset("DESONERADA"),
    stages,
    scheduleMonths,
    schedule,
    measurements: [],
    bidProposals: [],
    winningProposalId: null,
    createdAt: now,
    updatedAt: now,
    notes: `Orçamento gerado a partir da Estimativa Paramétrica CUB-${calc.ufInfo.sinduscon} (${input.typologyCode}, ${refKey}) com CUB = R$ ${calc.effectiveCubM2.toFixed(2)}/m².`,
  };
}
