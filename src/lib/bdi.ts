import type { BdiParams } from "../types";
import { d, Decimal } from "./decimal";

export interface TcuBdiRange {
  obraType: string;
  label: string;
  q1: number;     // 1º Quartil (%)
  medio: number;  // Médio (%)
  q3: number;     // 3º Quartil (%)
  defaults: Omit<BdiParams, "obraType">;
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

export interface BdiCalculationResult {
  bdiPercent: Decimal;
  totalTributosPercent: Decimal;
  numerator: Decimal;
  denominator: Decimal;
  compliance: "ABAIXO_Q1" | "DENTRO_FAIXA" | "ACIMA_Q3";
  range: TcuBdiRange;
}

/**
 * Fórmula oficial do Acórdão TCU nº 2.622/2013:
 * BDI = [ ((1 + AC + S + R + G) * (1 + DF) * (1 + L)) / (1 - I) ] - 1
 * Onde todos os parâmetros são convertidos de % para fração decimal.
 */
export function calculateTcuBdi(params: BdiParams): BdiCalculationResult {
  const hundred = new Decimal(100);
  const ac = d(params.ac).div(hundred);
  const sg = d(params.sg).div(hundred);
  const r = d(params.r).div(hundred);
  const df = d(params.df).div(hundred);
  const l = d(params.l).div(hundred);

  const totalTributosPercent = d(params.pis)
    .plus(d(params.cofins))
    .plus(d(params.iss))
    .plus(d(params.cprb));
  const i = totalTributosPercent.div(hundred);

  const numerator = new Decimal(1)
    .plus(ac)
    .plus(sg)
    .plus(r)
    .mul(new Decimal(1).plus(df))
    .mul(new Decimal(1).plus(l));

  const denominator = new Decimal(1).minus(i);
  const safeDenom = denominator.lte(new Decimal("0.01")) ? new Decimal("0.01") : denominator;
  const bdiPercent = numerator.div(safeDenom).minus(1).mul(hundred).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);

  const range =
    TCU_BDI_PRESETS.find((p) => p.obraType === params.obraType) ?? TCU_BDI_PRESETS[0];

  let compliance: "ABAIXO_Q1" | "DENTRO_FAIXA" | "ACIMA_Q3" = "DENTRO_FAIXA";
  if (bdiPercent.lt(range.q1)) {
    compliance = "ABAIXO_Q1";
  } else if (bdiPercent.gt(range.q3)) {
    compliance = "ACIMA_Q3";
  }

  return {
    bdiPercent,
    totalTributosPercent,
    numerator,
    denominator: safeDenom,
    compliance,
    range,
  };
}

export function createDefaultBdiParams(obraType = "EDIFICIOS"): BdiParams {
  const preset = TCU_BDI_PRESETS.find((p) => p.obraType === obraType) ?? TCU_BDI_PRESETS[0];
  return {
    obraType: preset.obraType,
    ...preset.defaults,
  };
}
