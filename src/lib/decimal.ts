import Decimal from "decimal.js";

Decimal.set({
  precision: 20,
  rounding: Decimal.ROUND_HALF_UP,
});

export { Decimal };

/** Parse an explicitly Brazilian form field. A dot is a thousands separator. */
export function parsePtBrDecimal(value: string): Decimal | null {
  const raw = value.trim().replace(/^R\$\s*/, "");
  if (!/^[+-]?(?:\d+|\d{1,3}(?:\.\d{3})+)(?:,\d+)?$/.test(raw)) return null;
  try {
    const parsed = new Decimal(raw.replace(/\./g, "").replace(",", "."));
    return parsed.isFinite() ? parsed : null;
  } catch {
    return null;
  }
}

export function d(value: Decimal.Value | null | undefined, fallback = "0"): Decimal {
  if (value === null || value === undefined || value === "") {
    return new Decimal(fallback);
  }
  if (value instanceof Decimal) {
    return value.isFinite() ? value : new Decimal(fallback);
  }
  const raw = String(value).trim();
  if (!raw || raw === "-" || raw === "—") {
    return new Decimal(fallback);
  }
  let normalized = raw.replace(/[R$\s]/g, "");
  if (normalized.includes(",") && normalized.includes(".")) {
    normalized = normalized.replace(/\./g, "").replace(",", ".");
  } else if (normalized.includes(",")) {
    normalized = normalized.replace(",", ".");
  }
  try {
    const parsed = new Decimal(normalized);
    return parsed.isFinite() ? parsed : new Decimal(fallback);
  } catch {
    return new Decimal(fallback);
  }
}

export function tryDecimal(value: string | number | null | undefined): Decimal | null {
  if (value === null || value === undefined || value === "") return null;
  const raw = String(value).trim();
  if (!raw || raw === "-" || raw === "—") return null;
  let normalized = raw.replace(/[R$\s]/g, "");
  if (normalized.includes(",") && normalized.includes(".")) {
    normalized = normalized.replace(/\./g, "").replace(",", ".");
  } else if (normalized.includes(",")) {
    normalized = normalized.replace(",", ".");
  }
  try {
    const parsed = new Decimal(normalized);
    return parsed.isFinite() ? parsed : null;
  } catch {
    return null;
  }
}

export function formatBRL(value: Decimal.Value | null | undefined): string {
  const num = d(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP).toNumber();
  return new Intl.NumberFormat("pt-BR", {
    style: "currency",
    currency: "BRL",
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(num);
}

export function formatNumber(value: Decimal.Value | null | undefined, decimals = 2): string {
  const num = d(value).toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP).toNumber();
  return new Intl.NumberFormat("pt-BR", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  }).format(num);
}

export function formatPercent(value: Decimal.Value | null | undefined, decimals = 2): string {
  return `${formatNumber(value, decimals)}%`;
}

export function formatCoeff(value: Decimal.Value | null | undefined): string {
  const dec = d(value);
  return formatNumber(dec, 6).replace(/,?0+$/, (m) => (m.startsWith(",") ? "" : m));
}

export function normSearch(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toUpperCase();
}

/**
 * Validação estrita de entrada numérica (A-CALC-008): rejeita texto inválido em vez de converter
 * silenciosamente para 0, usando tryDecimal().
 */
export function parseStrictDecimal(
  value: string | number | null | undefined,
  fieldLabel = "valor"
): { ok: true; value: Decimal } | { ok: false; error: string } {
  const parsed = tryDecimal(value);
  if (!parsed) {
    return { ok: false, error: `${fieldLabel} inválido: informe um número válido.` };
  }
  return { ok: true, value: parsed };
}
