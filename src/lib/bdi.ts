import type { BdiParams } from "../types";
import { Decimal, tryDecimal } from "./decimal";

export interface TcuBdiRange {
  obraType: string;
  label: string;
  q1: number;     // 1º Quartil (%)
  medio: number;  // Médio (%)
  q3: number;     // 3º Quartil (%)
  defaults: Omit<BdiParams, "obraType">;
}

export interface BdiValidationError {
  field: keyof BdiParams | "tributos" | "denominator";
  message: string;
}

/**
 * Faixas referenciais do Acórdão TCU nº 2.622/2013 - Plenário
 */
export const TCU_BDI_PRESETS: TcuBdiRange[] = [
  {
    obraType: "EDIFICIOS",
    label: "Construção de Edifícios",
    q1: 20.34,
    medio: 22.12,
    q3: 25.00,
    defaults: {
      ac: "4.00",
      sg: "0.80",
      r: "1.27",
      df: "1.23",
      l: "7.40",
      pis: "0.65",
      cofins: "3.00",
      iss: "3.00",
      cprb: "0.00",
    },
  },
  {
    obraType: "RODOVIAS_FERROVIAS",
    label: "Construção de Rodovias e Ferrovias",
    q1: 19.60,
    medio: 20.97,
    q3: 24.23,
    defaults: {
      ac: "4.01",
      sg: "0.40",
      r: "0.56",
      df: "1.11",
      l: "7.30",
      pis: "0.65",
      cofins: "3.00",
      iss: "2.50",
      cprb: "0.00",
    },
  },
  {
    obraType: "REDES_AGUA_ESGOTO",
    label: "Construção de Redes de Água e Esgoto",
    q1: 20.76,
    medio: 24.18,
    q3: 26.44,
    defaults: {
      ac: "4.93",
      sg: "0.49",
      r: "1.39",
      df: "0.99",
      l: "8.04",
      pis: "0.65",
      cofins: "3.00",
      iss: "3.00",
      cprb: "0.00",
    },
  },
  {
    obraType: "OBRAS_PORTUARIAS",
    label: "Obras Portuárias, Marítimas e Fluviais",
    q1: 22.80,
    medio: 27.48,
    q3: 30.95,
    defaults: {
      ac: "5.52",
      sg: "1.22",
      r: "2.32",
      df: "1.02",
      l: "8.40",
      pis: "0.65",
      cofins: "3.00",
      iss: "3.00",
      cprb: "0.00",
    },
  },
  {
    obraType: "FORNECIMENTO_MATERIAIS",
    label: "Fornecimento de Materiais e Equipamentos (BDI Diferenciado)",
    q1: 11.10,
    medio: 14.02,
    q3: 16.80,
    defaults: {
      ac: "3.45",
      sg: "0.48",
      r: "0.85",
      df: "0.85",
      l: "5.11",
      pis: "0.65",
      cofins: "3.00",
      iss: "0.00",
      cprb: "0.00",
    },
  },
];

export interface BdiBreakdown {
  ac: Decimal;
  sg: Decimal;
  r: Decimal;
  df: Decimal;
  l: Decimal;
  pis: Decimal;
  cofins: Decimal;
  iss: Decimal;
  cprb: Decimal;
  totalTributosPercent: Decimal;
  numerator: Decimal;
  denominator: Decimal;
}

export interface BdiCalculationResult {
  valid: boolean;
  errors: BdiValidationError[];
  /** Null quando matematicamente inválido; nunca mascara denominador <= 0 */
  bdiPercentOrNull: Decimal | null;
  /** Compatibilidade: quando válido retorna o BDI calculado; quando inválido retorna NaN Decimal ou 0 somente via bdiPercentOrNull */
  bdiPercent: Decimal;
  totalTributosPercent: Decimal;
  numerator: Decimal;
  denominator: Decimal;
  breakdown: BdiBreakdown;
  compliance: "ABAIXO_Q1" | "DENTRO_FAIXA" | "ACIMA_Q3" | "INVALIDO";
  range: TcuBdiRange;
}

export interface BdiValidatedOutput {
  valid: boolean;
  errors: BdiValidationError[];
  bdiPercent: number | null;
  breakdown: BdiBreakdown;
  compliance: BdiCalculationResult["compliance"];
  range: TcuBdiRange;
}

const PARAM_LABELS: Record<Exclude<keyof BdiParams, "obraType">, string> = {
  ac: "Administração Central (AC)",
  sg: "Seguros e Garantias (S+G)",
  r: "Riscos (R)",
  df: "Despesas Financeiras (DF)",
  l: "Lucro (L)",
  pis: "PIS",
  cofins: "COFINS",
  iss: "ISS",
  cprb: "CPRB",
};

/**
 * Valida todos os parâmetros do BDI TCU antes do cálculo.
 * Nunca substitui silenciosamente denominador nulo ou negativo.
 */
export function validateBdiParams(params: BdiParams): {
  valid: boolean;
  errors: BdiValidationError[];
  parsed: Record<Exclude<keyof BdiParams, "obraType">, Decimal>;
} {
  const errors: BdiValidationError[] = [];
  const fields: Array<Exclude<keyof BdiParams, "obraType">> = [
    "ac",
    "sg",
    "r",
    "df",
    "l",
    "pis",
    "cofins",
    "iss",
    "cprb",
  ];
  const parsed = {} as Record<Exclude<keyof BdiParams, "obraType">, Decimal>;

  for (const field of fields) {
    const raw = params[field];
    const dec = tryDecimal(raw);
    if (dec === null || !dec.isFinite()) {
      errors.push({
        field,
        message: `${PARAM_LABELS[field]} deve ser um número válido.`,
      });
      parsed[field] = new Decimal(0);
      continue;
    }
    if (dec.lt(0)) {
      errors.push({
        field,
        message: `${PARAM_LABELS[field]} não pode ser negativo (${dec.toFixed(2)}%).`,
      });
    }
    if (dec.gte(100)) {
      errors.push({
        field,
        message: `${PARAM_LABELS[field]} deve ser menor que 100% (${dec.toFixed(2)}%).`,
      });
    }
    parsed[field] = dec;
  }

  const totalTributos = parsed.pis.plus(parsed.cofins).plus(parsed.iss).plus(parsed.cprb);
  const denominator = new Decimal(1).minus(totalTributos.div(100));
  if (denominator.lte(0)) {
    errors.push({
      field: "denominator",
      message: `Soma dos tributos (PIS + COFINS + ISS + CPRB = ${totalTributos.toFixed(2)}%) torna o denominador (1 - T = ${denominator.toFixed(4)}) menor ou igual a zero. Reduza os tributos para menos de 100%.`,
    });
  }

  return { valid: errors.length === 0, errors, parsed };
}

/**
 * Fórmula oficial do Acórdão TCU nº 2.622/2013:
 * BDI = [ ((1 + AC + S + R + G) * (1 + DF) * (1 + L)) / (1 - I) ] - 1
 * Onde todos os parâmetros são convertidos de % para fração decimal.
 */
export function calculateTcuBdi(params: BdiParams): BdiCalculationResult {
  const { valid, errors, parsed } = validateBdiParams(params);
  const hundred = new Decimal(100);
  const ac = parsed.ac.div(hundred);
  const sg = parsed.sg.div(hundred);
  const r = parsed.r.div(hundred);
  const df = parsed.df.div(hundred);
  const l = parsed.l.div(hundred);

  const totalTributosPercent = parsed.pis
    .plus(parsed.cofins)
    .plus(parsed.iss)
    .plus(parsed.cprb);
  const i = totalTributosPercent.div(hundred);

  const numerator = new Decimal(1)
    .plus(ac)
    .plus(sg)
    .plus(r)
    .mul(new Decimal(1).plus(df))
    .mul(new Decimal(1).plus(l));

  const denominator = new Decimal(1).minus(i);
  const range =
    TCU_BDI_PRESETS.find((p) => p.obraType === params.obraType) ?? TCU_BDI_PRESETS[0];

  const breakdown: BdiBreakdown = {
    ac: parsed.ac,
    sg: parsed.sg,
    r: parsed.r,
    df: parsed.df,
    l: parsed.l,
    pis: parsed.pis,
    cofins: parsed.cofins,
    iss: parsed.iss,
    cprb: parsed.cprb,
    totalTributosPercent,
    numerator,
    denominator,
  };

  if (!valid || denominator.lte(0)) {
    return {
      valid: false,
      errors,
      bdiPercentOrNull: null,
      bdiPercent: new Decimal(0),
      totalTributosPercent,
      numerator,
      denominator,
      breakdown,
      compliance: "INVALIDO",
      range,
    };
  }

  const bdiPercent = numerator
    .div(denominator)
    .minus(1)
    .mul(hundred)
    .toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  let compliance: "ABAIXO_Q1" | "DENTRO_FAIXA" | "ACIMA_Q3" = "DENTRO_FAIXA";
  if (bdiPercent.lt(range.q1)) {
    compliance = "ABAIXO_Q1";
  } else if (bdiPercent.gt(range.q3)) {
    compliance = "ACIMA_Q3";
  }

  return {
    valid: true,
    errors: [],
    bdiPercentOrNull: bdiPercent,
    bdiPercent,
    totalTributosPercent,
    numerator,
    denominator,
    breakdown,
    compliance,
    range,
  };
}

export function calculateTcuBdiValidated(params: BdiParams): BdiValidatedOutput {
  const res = calculateTcuBdi(params);
  return {
    valid: res.valid,
    errors: res.errors,
    bdiPercent: res.bdiPercentOrNull !== null ? res.bdiPercentOrNull.toNumber() : null,
    breakdown: res.breakdown,
    compliance: res.compliance,
    range: res.range,
  };
}

export function createDefaultBdiParams(obraType = "EDIFICIOS"): BdiParams {
  const preset =
    TCU_BDI_PRESETS.find((p) => p.obraType === obraType) ?? TCU_BDI_PRESETS[0];
  return {
    obraType: preset.obraType,
    ...preset.defaults,
  };
}
