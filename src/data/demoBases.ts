import type {
  BaseComposition,
  BaseItem,
  BaseReference,
  CompositionItem,
  CompositionPrice,
  ItemPrice,
  PriceBaseDataset,
} from "../types";
import { d, Decimal, normSearch } from "../lib/decimal";
import { resolveCompositionTree } from "../lib/compositions";
import { SINAPI_2026_11_EXCERPT, SINAPI_REF_2026_11 } from "./sinapi202611Excerpt";
export { SINAPI_REF_2026_11 };

export const SINAPI_REF_JAN = "2026-01|BR|ALL";
export const SINAPI_REF_FEV = "2026-02|BR|ALL";
const SEINFRA_REF = "028.1|CE|ALL";
const CUSTOM_REF = "PROPRIA|BR|ALL";

interface SeedInsumo {
  code: string;
  description: string;
  unit: string;
  category: "MATERIAL" | "MAO_DE_OBRA" | "EQUIPAMENTO" | "SERVICO";
  priceCeSemDes: string | null;
  priceStatus?: "AVAILABLE" | "PUBLISHED_ZERO" | "SEM_CUSTO";
}

interface SeedComp {
  code: string;
  description: string;
  unit: string;
  category: string;
  items: Array<{
    item_code: string;
    item_type?: "INSUMO" | "COMPOSICAO";
    coefficient: string;
  }>;
  overrideStatus?: "AVAILABLE" | "PUBLISHED_ZERO" | "SEM_CUSTO";
}

interface RefVariant {
  reference_key: string;
  reference_code: string;
  published_at: string;
  /** Optional per-code price multiplier for simulating real competence changes */
  priceFactors?: Record<string, string>;
  /** Default category factors */
  categoryFactors?: Record<string, string>;
}

function buildMultiRefDataset(
  source_key: string,
  label: string,
  variants: RefVariant[],
  regions: string[],
  insumos: SeedInsumo[],
  comps: SeedComp[],
  isDemo = true
): PriceBaseDataset {
  const regionFactors: Record<string, string> = {
    CE: "1.00",
    PI: "0.97",
    SP: "1.09",
    RJ: "1.07",
    MG: "1.03",
    BA: "0.99",
  };

  const references: BaseReference[] = [];
  const items: BaseItem[] = [];
  const item_prices: ItemPrice[] = [];
  const compositions: BaseComposition[] = [];
  const composition_items: CompositionItem[] = [];
  const composition_prices: CompositionPrice[] = [];

  const insumoMap = new Map(insumos.map((i) => [i.code, i]));
  const compMap = new Map(comps.map((c) => [c.code, c]));

  for (const variant of variants) {
    const { reference_key, reference_code, published_at, priceFactors, categoryFactors } = variant;

    references.push({
      reference_key,
      reference_code,
      region: regions[0] ?? "BR",
      regime: "ALL",
      published_at,
      imported_at: "2026-12-01T12:00:00Z",
      status: "DEMO",
    });

    for (const ins of insumos) {
      items.push({
        reference_key,
        code: ins.code,
        description: ins.description,
        description_norm: normSearch(ins.description),
        unit: ins.unit,
        category: ins.category,
        item_group: ins.category,
        price_origin: "DEMO_CANONICAL",
        status: "ATIVO",
      });

      for (const region of regions) {
        const rf = d(regionFactors[region] ?? "1.00");
        const codeFactor = d(priceFactors?.[ins.code] ?? categoryFactors?.[ins.category] ?? "1.00");

        for (const regime of ["SEM_DESONERACAO", "DESONERADA"] as const) {
          if (ins.priceStatus === "SEM_CUSTO" || ins.priceCeSemDes === null) {
            item_prices.push({
              reference_key,
              code: ins.code,
              region,
              regime,
              locality_key: "",
              locality: region,
              unit_price: null,
              currency: "BRL",
              price_status: "SEM_CUSTO",
              price_origin: "DEMO",
            });
            continue;
          }
          if (ins.priceStatus === "PUBLISHED_ZERO") {
            item_prices.push({
              reference_key,
              code: ins.code,
              region,
              regime,
              locality_key: "",
              locality: region,
              unit_price: "0.00",
              currency: "BRL",
              price_status: "PUBLISHED_ZERO",
              price_origin: "DEMO",
            });
            continue;
          }
          const desonFactor =
            regime === "DESONERADA" && ins.category === "MAO_DE_OBRA"
              ? d("0.88")
              : d("1.00");
          const val = d(ins.priceCeSemDes)
            .mul(rf)
            .mul(codeFactor)
            .mul(desonFactor)
            .toDecimalPlaces(2, Decimal.ROUND_HALF_UP)
            .toFixed(2);
          item_prices.push({
            reference_key,
            code: ins.code,
            region,
            regime,
            locality_key: "",
            locality: region,
            unit_price: val,
            currency: "BRL",
            price_status: "AVAILABLE",
            price_origin: "DEMO",
          });
        }
      }
    }

    for (const c of comps) {
      compositions.push({
        reference_key,
        code: c.code,
        description: c.description,
        description_norm: normSearch(c.description),
        unit: c.unit,
        category: c.category,
        status: "ATIVO",
      });

      c.items.forEach((ci, idx) => {
        const isComp = ci.item_type === "COMPOSICAO";
        const ins = insumoMap.get(ci.item_code);
        const subComp = compMap.get(ci.item_code);
        composition_items.push({
          reference_key,
          composition_code: c.code,
          sequence_no: idx + 1,
          item_type: isComp ? "COMPOSICAO" : "INSUMO",
          item_code: ci.item_code,
          description: isComp
            ? subComp?.description ?? `Composição ${ci.item_code}`
            : ins?.description ?? `Item ${ci.item_code}`,
          unit: isComp ? subComp?.unit ?? "UN" : ins?.unit ?? "UN",
          coefficient: ci.coefficient,
          situation: "ATIVO",
          category: isComp ? "SERVICO" : ins?.category ?? "MATERIAL",
        });
      });
    }
  }

  // Build provisional dataset so resolveCompositionTree can compute multi-level costs accurately
  const provisional: PriceBaseDataset = {
    source_key,
    label,
    isDemo,
    references,
    regions,
    regimes: ["SEM_DESONERACAO", "DESONERADA"],
    items,
    item_prices,
    compositions,
    composition_prices,
    composition_items,
  };

  for (const variant of variants) {
    const { reference_key } = variant;
    for (const c of comps) {
      for (const region of regions) {
        for (const regime of ["SEM_DESONERACAO", "DESONERADA"] as const) {
          if (c.overrideStatus === "SEM_CUSTO") {
            composition_prices.push({
              reference_key,
              code: c.code,
              region,
              regime,
              locality_key: "",
              locality: region,
              base_unit_cost: null,
              currency: "BRL",
              price_status: "SEM_CUSTO",
              as_percent: null,
            });
            continue;
          }
          if (c.overrideStatus === "PUBLISHED_ZERO") {
            composition_prices.push({
              reference_key,
              code: c.code,
              region,
              regime,
              locality_key: "",
              locality: region,
              base_unit_cost: "0.00",
              currency: "BRL",
              price_status: "PUBLISHED_ZERO",
              as_percent: null,
            });
            continue;
          }
          const tree = resolveCompositionTree(provisional, c.code, reference_key, region, regime);
          composition_prices.push({
            reference_key,
            code: c.code,
            region,
            regime,
            locality_key: "",
            locality: region,
            base_unit_cost: tree.calculatedUnitCost.toFixed(2),
            currency: "BRL",
            price_status: "AVAILABLE",
            as_percent: null,
          });
        }
      }
    }
  }

  return provisional;
}

const SINAPI_INSUMOS: SeedInsumo[] = [
  { code: "00001379", description: "CIMENTO PORTLAND COMPOSTO CP II-32 (SACO 50 KG)", unit: "KG", category: "MATERIAL", priceCeSemDes: "0.86" },
  { code: "00000370", description: "AREIA MEDIA - POSTO JAZIDA/FORNECEDOR (RETIRADO NA JAZIDA, SEM TRANSPORTE)", unit: "M3", category: "MATERIAL", priceCeSemDes: "118.50" },
  { code: "00004721", description: "PEDRA BRITADA N. 1 (9,5 A 19 MM) POSTO PEDREIRA/FORNECEDOR", unit: "M3", category: "MATERIAL", priceCeSemDes: "136.00" },
  { code: "00000034", description: "ACO CA-50, 10,0 MM, VERGALHAO", unit: "KG", category: "MATERIAL", priceCeSemDes: "7.85" },
  { code: "00007270", description: "BLOCO CERAMICO VEDACAO 9X19X19 CM (8 FUROS)", unit: "UN", category: "MATERIAL", priceCeSemDes: "1.12" },
  { code: "00001106", description: "CAL HIDRATADA CH-I PARA ARGAMASSAS", unit: "KG", category: "MATERIAL", priceCeSemDes: "1.18" },
  { code: "00004417", description: "CHAPA DE MADEIRA COMPENSADA RESINADA PARA FORMA DE CONCRETO, E = 12 MM", unit: "M2", category: "MATERIAL", priceCeSemDes: "48.90" },
  { code: "00001527", description: "CONCRETO USINADO BOMBEAVEL, CLASSE DE RESISTENCIA C25, BRITA 0 E 1, SLUMP = 100 +/- 20 MM", unit: "M3", category: "MATERIAL", priceCeSemDes: "468.00" },
  { code: "00007348", description: "TINTA LATEX ACRILICA PREMIUM, COR BRANCO FOSCO", unit: "L", category: "MATERIAL", priceCeSemDes: "32.40" },
  { code: "00006081", description: "SELADOR ACRILICO PAREDES INTERNAS/EXTERNAS", unit: "L", category: "MATERIAL", priceCeSemDes: "16.80" },
  { code: "00000536", description: "PORCELANATO ESMALTADO RETIFICADO 60X60 CM, PEI-4", unit: "M2", category: "MATERIAL", priceCeSemDes: "74.50" },
  { code: "00001381", description: "ARGAMASSA COLANTE AC-II PARA PORCELANATO", unit: "KG", category: "MATERIAL", priceCeSemDes: "1.65" },
  { code: "00009868", description: "TUBO PVC SOLDAVEL MARROM, DN 25 MM (AGUA FRIA)", unit: "M", category: "MATERIAL", priceCeSemDes: "6.40" },
  { code: "00001014", description: "CABO DE COBRE FLEXIVEL ISOLADO, 2,5 MM², ANTI-CHAMA 450/750 V", unit: "M", category: "MATERIAL", priceCeSemDes: "3.15" },
  { code: "00007185", description: "TELHA CERAMICA TIPO COLONIAL / PLAN", unit: "UN", category: "MATERIAL", priceCeSemDes: "2.45" },
  { code: "00004491", description: "MADEIRAMENTO DE LEI APARELHADO PARA TELHADO (CAIBRO/RIPA/TERCA)", unit: "M", category: "MATERIAL", priceCeSemDes: "18.50" },
  { code: "00004750", description: "PEDREIRO COM ENCARGOS COMPLEMENTARES", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "29.85" },
  { code: "00006111", description: "SERVENTE COM ENCARGOS COMPLEMENTARES", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "21.90" },
  { code: "00001213", description: "CARPINTEIRO DE FORMAS COM ENCARGOS COMPLEMENTARES", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "30.40" },
  { code: "00000378", description: "ARMADOR COM ENCARGOS COMPLEMENTARES", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "30.10" },
  { code: "00004783", description: "PINTOR COM ENCARGOS COMPLEMENTARES", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "29.60" },
  { code: "00002436", description: "ELETRICISTA COM ENCARGOS COMPLEMENTARES", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "32.10" },
  { code: "00002696", description: "ENCANADOR OU BOMBEIRO HIDRAULICO COM ENCARGOS COMPLEMENTARES", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "31.40" },
  { code: "00010549", description: "BETONEIRA CAPACIDADE NOMINAL DE 400 L, MOTOR ELETRICO - CHP", unit: "CHP", category: "EQUIPAMENTO", priceCeSemDes: "14.20" },
  { code: "00037370", description: "VIBRADOR DE IMERSAO, DIAMETRO DE PONTEIRA 45 MM - CHP", unit: "CHP", category: "EQUIPAMENTO", priceCeSemDes: "9.80" },
  { code: "00099901", description: "ITEM DEMONSTRATIVO COM ZERO PUBLICADO NA BASE OFICIAL", unit: "UN", category: "MATERIAL", priceCeSemDes: "0.00", priceStatus: "PUBLISHED_ZERO" },
  { code: "00099902", description: "ITEM DEMONSTRATIVO SEM CUSTO PUBLICADO PARA A UF", unit: "UN", category: "MATERIAL", priceCeSemDes: null, priceStatus: "SEM_CUSTO" },
];

const SINAPI_COMPS: SeedComp[] = [
  // Composição auxiliar (usada recursivamente dentro de Alvenaria e Massa Única)
  {
    code: "88629",
    description: "ARGAMASSA TRACO 1:2:8 (EM VOLUME DE CIMENTO, CAL E AREIA MEDIA) PARA EMBOÇO/MASSA UNICA/ASSENTAMENTO, PREPARO MECANICO COM BETONEIRA 400 L",
    unit: "M3",
    category: "SERVICO",
    items: [
      { item_code: "00001379", coefficient: "189.00" },
      { item_code: "00001106", coefficient: "118.00" },
      { item_code: "00000370", coefficient: "1.08" },
      { item_code: "00006111", coefficient: "3.20" },
      { item_code: "00010549", coefficient: "0.95" },
    ],
  },
  {
    code: "99059",
    description: "LOCACAO CONVENCIONAL DE OBRA, UTILIZANDO GABARITO DE TABUAS CORRIDAS PONTALETADAS A CADA 2,00M",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "00004417", coefficient: "0.18" },
      { item_code: "00001213", coefficient: "0.35" },
      { item_code: "00006111", coefficient: "0.35" },
    ],
  },
  {
    code: "93358",
    description: "ESCAVACAO MANUAL DE VALA COM PROFUNDIDADE MENOR OU IGUAL A 1,30 M",
    unit: "M3",
    category: "SERVICO",
    items: [
      { item_code: "00006111", coefficient: "3.10" },
    ],
  },
  {
    code: "96557",
    description: "CONCRETAGEM DE SAPATAS, FCK 25 MPA, COM USO DE BOMBA - LANCAMENTO, ADENSAMENTO E ACABAMENTO",
    unit: "M3",
    category: "SERVICO",
    items: [
      { item_code: "00001527", coefficient: "1.05" },
      { item_code: "00004750", coefficient: "1.20" },
      { item_code: "00006111", coefficient: "1.80" },
      { item_code: "00037370", coefficient: "0.45" },
    ],
  },
  {
    code: "92762",
    description: "ARMACAO DE PILAR OU VIGA DE ESTRUTURA CONVENCIONAL DE CONCRETO ARMADO UTILIZANDO ACO CA-50 DE 10,0 MM - MONTAGEM",
    unit: "KG",
    category: "SERVICO",
    items: [
      { item_code: "00000034", coefficient: "1.10" },
      { item_code: "00000378", coefficient: "0.12" },
      { item_code: "00006111", coefficient: "0.06" },
    ],
  },
  {
    code: "92422",
    description: "MONTAGEM E DESMONTAGEM DE FORMA DE PILARES RETANGULARES E ESTRUTURAS SIMILARES, PE-DIREITO SIMPLES, EM CHAPA DE MADEIRA COMPENSADA RESINADA, 4 UTILIZACOES",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "00004417", coefficient: "0.35" },
      { item_code: "00001213", coefficient: "1.45" },
      { item_code: "00006111", coefficient: "0.75" },
    ],
  },
  {
    code: "92720",
    description: "CONCRETAGEM DE PILARES, VIGAS E LAJES, FCK = 25 MPA, COM USO DE BOMBA - LANCAMENTO, ADENSAMENTO E ACABAMENTO",
    unit: "M3",
    category: "SERVICO",
    items: [
      { item_code: "00001527", coefficient: "1.06" },
      { item_code: "00004750", coefficient: "1.40" },
      { item_code: "00006111", coefficient: "2.10" },
      { item_code: "00037370", coefficient: "0.55" },
    ],
  },
  {
    code: "103324",
    description: "ALVENARIA DE VEDACAO DE BLOCOS CERAMICOS FURADOS NA HORIZONTAL DE 9X19X19 CM (ESPESSURA 9 CM) E ARGAMASSA DE ASSENTAMENTO COM PREPARO EM BETONEIRA",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "00007270", coefficient: "26.50" },
      { item_code: "88629", item_type: "COMPOSICAO", coefficient: "0.017" },
      { item_code: "00004750", coefficient: "0.82" },
      { item_code: "00006111", coefficient: "0.45" },
    ],
  },
  {
    code: "87879",
    description: "CHAPISCO APLICADO EM ALVENARIAS E ESTRUTURAS DE CONCRETO INTERNAS, COM COLHER DE PEDREIRO, ARGAMASSA TRACO 1:3 COM PREPARO EM BETONEIRA",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "00001379", coefficient: "2.25" },
      { item_code: "00000370", coefficient: "0.006" },
      { item_code: "00004750", coefficient: "0.14" },
      { item_code: "00006111", coefficient: "0.09" },
      { item_code: "00010549", coefficient: "0.02" },
    ],
  },
  {
    code: "87529",
    description: "MASSA UNICA, PARA RECEBIMENTO DE PINTURA, EM ARGAMASSA TRACO 1:2:8, PREPARO MECANICO COM BETONEIRA 400L, APLICADA MANUALMENTE EM FACES INTERNAS DE PAREDES, ESPESSURA DE 20MM",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "88629", item_type: "COMPOSICAO", coefficient: "0.024" },
      { item_code: "00004750", coefficient: "0.58" },
      { item_code: "00006111", coefficient: "0.35" },
    ],
  },
  {
    code: "87263",
    description: "REVESTIMENTO CERAMICO PARA PISO COM PLACAS TIPO PORCELANATO DE DIMENSOES 60X60 CM APLICADA EM AMBIENTES DE AREA MAIOR QUE 10 M²",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "00000536", coefficient: "1.10" },
      { item_code: "00001381", coefficient: "6.50" },
      { item_code: "00004750", coefficient: "0.75" },
      { item_code: "00006111", coefficient: "0.38" },
    ],
  },
  {
    code: "94201",
    description: "TELHAMENTO COM TELHA CERAMICA CAPA-CANAL, TIPO COLONIAL, COM ATE 2 AGUAS, INCLUSO MADEIRAMENTO E TRANSPORTE VERTICAL",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "00007185", coefficient: "26.00" },
      { item_code: "00004491", coefficient: "3.40" },
      { item_code: "00001213", coefficient: "0.95" },
      { item_code: "00006111", coefficient: "0.80" },
    ],
  },
  {
    code: "91926",
    description: "CABO DE COBRE FLEXIVEL ISOLADO, 2,5 MM², ANTI-CHAMA 450/750 V, PARA CIRCUITOS TERMINAIS - FORNECIMENTO E INSTALACAO",
    unit: "M",
    category: "SERVICO",
    items: [
      { item_code: "00001014", coefficient: "1.08" },
      { item_code: "00002436", coefficient: "0.09" },
      { item_code: "00006111", coefficient: "0.04" },
    ],
  },
  {
    code: "89356",
    description: "TUBO, PVC, SOLDAVEL, DN 25MM, INSTALADO EM RAMAL OU SUB-RAMAL DE AGUA - FORNECIMENTO E INSTALACAO",
    unit: "M",
    category: "SERVICO",
    items: [
      { item_code: "00009868", coefficient: "1.05" },
      { item_code: "00002696", coefficient: "0.24" },
      { item_code: "00006111", coefficient: "0.12" },
    ],
  },
  {
    code: "88489",
    description: "APLICACAO MANUAL DE PINTURA COM TINTA LATEX ACRILICA EM PAREDES, DUAS DEMAOS (INCLUSO FUNDO SELADOR ACRILICO)",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "00007348", coefficient: "0.26" },
      { item_code: "00006081", coefficient: "0.14" },
      { item_code: "00004783", coefficient: "0.34" },
      { item_code: "00006111", coefficient: "0.12" },
    ],
  },
  {
    code: "99990",
    description: "SERVICO DEMONSTRATIVO SEM CUSTO NA BASE (TESTE DE PRICE_STATUS)",
    unit: "UN",
    category: "SERVICO",
    items: [{ item_code: "00099902", coefficient: "1.00" }],
    overrideStatus: "SEM_CUSTO",
  },
];

const SEINFRA_INSUMOS: SeedInsumo[] = [
  { code: "I1042", description: "CIMENTO PORTLAND CP II-Z-32 (SEINFRA/CE)", unit: "KG", category: "MATERIAL", priceCeSemDes: "0.84" },
  { code: "I1015", description: "AREIA MEDIA LAVADA (SEINFRA/CE)", unit: "M3", category: "MATERIAL", priceCeSemDes: "112.00" },
  { code: "I1099", description: "BRITA 19MM (SEINFRA/CE)", unit: "M3", category: "MATERIAL", priceCeSemDes: "129.50" },
  { code: "I1508", description: "TIJOLO CERAMICO FURADO 9X19X19CM (SEINFRA/CE)", unit: "UN", category: "MATERIAL", priceCeSemDes: "1.08" },
  { code: "I2104", description: "PEDREIRO C/ ENCARGOS (SEINFRA/CE)", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "28.90" },
  { code: "I2105", description: "SERVENTE C/ ENCARGOS (SEINFRA/CE)", unit: "H", category: "MAO_DE_OBRA", priceCeSemDes: "20.80" },
];

const SEINFRA_COMPS: SeedComp[] = [
  {
    code: "C0839",
    description: "ALVENARIA DE TIJOLO CERAMICO FURADO 9X19X19CM C/ ARGAMASSA MISTA (SEINFRA/CE)",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "I1508", coefficient: "25.80" },
      { item_code: "I1042", coefficient: "3.20" },
      { item_code: "I1015", coefficient: "0.017" },
      { item_code: "I2104", coefficient: "0.80" },
      { item_code: "I2105", coefficient: "0.42" },
    ],
  },
  {
    code: "C2784",
    description: "CONCRETO SIMPLES FCK 25 MPA PREPARADO EM OBRA C/ BETONEIRA (SEINFRA/CE)",
    unit: "M3",
    category: "SERVICO",
    items: [
      { item_code: "I1042", coefficient: "350.00" },
      { item_code: "I1015", coefficient: "0.56" },
      { item_code: "I1099", coefficient: "0.78" },
      { item_code: "I2104", coefficient: "1.10" },
      { item_code: "I2105", coefficient: "2.40" },
    ],
  },
  {
    code: "C1214",
    description: "CONTRAPISO EM ARGAMASSA DE CIMENTO E AREIA TRACO 1:4, E=3CM (SEINFRA/CE)",
    unit: "M2",
    category: "SERVICO",
    items: [
      { item_code: "I1042", coefficient: "10.50" },
      { item_code: "I1015", coefficient: "0.035" },
      { item_code: "I2104", coefficient: "0.42" },
      { item_code: "I2105", coefficient: "0.42" },
    ],
  },
];

function buildSinapiBaseWithReal202611(): PriceBaseDataset {
  const base = buildMultiRefDataset(
    "sinapi",
    "SINAPI (CAIXA/IBGE) — 2026-11 (Recorte Local)",
    [
      {
        reference_key: SINAPI_REF_JAN,
        reference_code: "2026-01",
        published_at: "2026-01-15",
      },
      {
        reference_key: SINAPI_REF_FEV,
        reference_code: "2026-02",
        published_at: "2026-02-15",
        categoryFactors: {
          MATERIAL: "1.028",
          MAO_DE_OBRA: "1.045",
          EQUIPAMENTO: "1.015",
        },
        priceFactors: {
          "00001379": "1.058", // Cimento +5,8%
          "00000034": "0.968", // Aço CA-50 -3,2%
          "00000536": "0.980", // Porcelanato -2,0%
          "00001527": "1.042", // Concreto usinado +4,2%
          "00007348": "1.000", // Tinta sem variação
        },
      },
    ],
    ["CE", "PI", "SP", "RJ", "MG", "BA"],
    SINAPI_INSUMOS,
    SINAPI_COMPS,
    true
  );
  return {
    ...base,
    references: [SINAPI_2026_11_EXCERPT.reference, ...base.references],
    items: [...SINAPI_2026_11_EXCERPT.items, ...base.items],
    item_prices: [...SINAPI_2026_11_EXCERPT.item_prices, ...base.item_prices],
    compositions: [...SINAPI_2026_11_EXCERPT.compositions, ...base.compositions],
    composition_items: [...SINAPI_2026_11_EXCERPT.composition_items, ...base.composition_items],
    composition_prices: [...SINAPI_2026_11_EXCERPT.composition_prices, ...base.composition_prices],
  };
}

export const DEMO_BASES: PriceBaseDataset[] = [
  buildSinapiBaseWithReal202611(),
  buildMultiRefDataset(
    "seinfra_ce",
    "SEINFRA/CE — Base de Demonstração (Tab. 028.1)",
    [
      {
        reference_key: SEINFRA_REF,
        reference_code: "028.1",
        published_at: "2026-01-01",
      },
    ],
    ["CE"],
    SEINFRA_INSUMOS,
    SEINFRA_COMPS,
    true
  ),
];

export function createDefaultCustomBase(): PriceBaseDataset {
  return {
    source_key: "base_propria",
    label: "Base Própria da Empresa",
    isCustom: true,
    isDemo: false,
    references: [
      {
        reference_key: CUSTOM_REF,
        reference_code: "PROPRIA",
        region: "BR",
        regime: "ALL",
        published_at: "2026-12-01",
        imported_at: "2026-12-01T12:00:00Z",
        status: "CUSTOM",
      },
    ],
    regions: ["CE", "SP", "PI", "BR"],
    regimes: ["SEM_DESONERACAO", "DESONERADA"],
    items: [
      {
        reference_key: CUSTOM_REF,
        code: "PROP-I001",
        description: "PORTA DE MADEIRA MACICA 80X210 CM COMPLETA COM BATENTE E FECHADURA",
        description_norm: normSearch("PORTA DE MADEIRA MACICA 80X210 CM COMPLETA COM BATENTE E FECHADURA"),
        unit: "UN",
        category: "MATERIAL",
        item_group: "ESQUADRIAS",
        price_origin: "PROPRIA",
        status: "ATIVO",
      },
      {
        reference_key: CUSTOM_REF,
        code: "PROP-MO01",
        description: "EQUIPE DE LIMPEZA POS-OBRA (SERVENTE + ENCARREGADO)",
        description_norm: normSearch("EQUIPE DE LIMPEZA POS OBRA SERVENTE ENCARREGADO"),
        unit: "H",
        category: "MAO_DE_OBRA",
        item_group: "MAO_DE_OBRA",
        price_origin: "PROPRIA",
        status: "ATIVO",
      },
      {
        reference_key: CUSTOM_REF,
        code: "PROP-MAT02",
        description: "KIT PRODUTOS DE LIMPEZA PESADA POS-OBRA",
        description_norm: normSearch("KIT PRODUTOS DE LIMPEZA PESADA POS OBRA"),
        unit: "UN",
        category: "MATERIAL",
        item_group: "LIMPEZA",
        price_origin: "PROPRIA",
        status: "ATIVO",
      },
    ],
    item_prices: [
      {
        reference_key: CUSTOM_REF,
        code: "PROP-I001",
        region: "CE",
        regime: "SEM_DESONERACAO",
        locality_key: "",
        locality: "CE",
        unit_price: "890.00",
        currency: "BRL",
        price_status: "AVAILABLE",
        price_origin: "PROPRIA",
      },
      {
        reference_key: CUSTOM_REF,
        code: "PROP-MO01",
        region: "CE",
        regime: "SEM_DESONERACAO",
        locality_key: "",
        locality: "CE",
        unit_price: "37.00",
        currency: "BRL",
        price_status: "AVAILABLE",
        price_origin: "PROPRIA",
      },
      {
        reference_key: CUSTOM_REF,
        code: "PROP-MAT02",
        region: "CE",
        regime: "SEM_DESONERACAO",
        locality_key: "",
        locality: "CE",
        unit_price: "14.50",
        currency: "BRL",
        price_status: "AVAILABLE",
        price_origin: "PROPRIA",
      },
    ],
    compositions: [
      {
        reference_key: CUSTOM_REF,
        code: "PROP-AUX01",
        description: "AUXILIAR: PREPARO E MOBILIZACAO DE LIMPEZA FINA",
        description_norm: normSearch("AUXILIAR PREPARO E MOBILIZACAO DE LIMPEZA FINA"),
        unit: "M2",
        category: "SERVICO",
        status: "ATIVO",
      },
      {
        reference_key: CUSTOM_REF,
        code: "PROP-C001",
        description: "LIMPEZA FINAL DE OBRA COM REMOÇÃO DE ENTULHO (COMPOSIÇÃO PRÓPRIA)",
        description_norm: normSearch("LIMPEZA FINAL DE OBRA COM REMOCAO DE ENTULHO COMPOSICAO PROPRIA"),
        unit: "M2",
        category: "SERVICO",
        status: "ATIVO",
      },
    ],
    composition_prices: [
      {
        reference_key: CUSTOM_REF,
        code: "PROP-AUX01",
        region: "CE",
        regime: "SEM_DESONERACAO",
        locality_key: "",
        locality: "CE",
        base_unit_cost: "5.15",
        currency: "BRL",
        price_status: "AVAILABLE",
        as_percent: null,
      },
      {
        reference_key: CUSTOM_REF,
        code: "PROP-C001",
        region: "CE",
        regime: "SEM_DESONERACAO",
        locality_key: "",
        locality: "CE",
        base_unit_cost: "23.65",
        currency: "BRL",
        price_status: "AVAILABLE",
        as_percent: null,
      },
    ],
    composition_items: [
      {
        reference_key: CUSTOM_REF,
        composition_code: "PROP-AUX01",
        sequence_no: 1,
        item_type: "INSUMO",
        item_code: "PROP-MO01",
        description: "EQUIPE DE LIMPEZA POS-OBRA (SERVENTE + ENCARREGADO)",
        unit: "H",
        coefficient: "0.10",
        unit_price: "37.00",
        category: "MAO_DE_OBRA",
      },
      {
        reference_key: CUSTOM_REF,
        composition_code: "PROP-AUX01",
        sequence_no: 2,
        item_type: "INSUMO",
        item_code: "PROP-MAT02",
        description: "KIT PRODUTOS DE LIMPEZA PESADA POS-OBRA",
        unit: "UN",
        coefficient: "0.10",
        unit_price: "14.50",
        category: "MATERIAL",
      },
      {
        reference_key: CUSTOM_REF,
        composition_code: "PROP-C001",
        sequence_no: 1,
        item_type: "INSUMO",
        item_code: "PROP-MO01",
        description: "EQUIPE DE LIMPEZA POS-OBRA (SERVENTE + ENCARREGADO)",
        unit: "H",
        coefficient: "0.50",
        unit_price: "37.00",
        category: "MAO_DE_OBRA",
      },
      {
        reference_key: CUSTOM_REF,
        composition_code: "PROP-C001",
        sequence_no: 2,
        item_type: "COMPOSICAO",
        item_code: "PROP-AUX01",
        description: "AUXILIAR: PREPARO E MOBILIZACAO DE LIMPEZA FINA",
        unit: "M2",
        coefficient: "1.00",
        category: "SERVICO",
      },
    ],
  };
}
