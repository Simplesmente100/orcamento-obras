import type { MemoryLine } from "../types";
import { Decimal } from "./decimal";

export type FormulaResult =
  | { ok: true; value: Decimal }
  | { ok: false; error: string };

type Token =
  | { type: "NUMBER"; value: string }
  | { type: "OP"; value: "+" | "-" | "*" | "/" }
  | { type: "LPAREN" }
  | { type: "RPAREN" };

/**
 * Tokenizes a mathematical expression safely without eval or Function.
 * Accepts both '.' and ',' as decimal separators, plus 'x'/'×' as '*' and '÷' as '/'.
 */
function tokenize(raw: string): { ok: true; tokens: Token[] } | { ok: false; error: string } {
  const input = raw
    .trim()
    .replace(/×/g, "*")
    .replace(/÷/g, "/")
    .replace(/(\d)\s*[xX]\s*(?=\d|\()/g, "$1*");

  if (!input) {
    return { ok: false, error: "Fórmula vazia" };
  }

  const tokens: Token[] = [];
  let i = 0;

  while (i < input.length) {
    const ch = input[i];

    if (/\s/.test(ch)) {
      i++;
      continue;
    }

    if (ch === "+" || ch === "-" || ch === "*" || ch === "/") {
      tokens.push({ type: "OP", value: ch });
      i++;
      continue;
    }

    if (ch === "(") {
      // Implicit multiplication: "2(" or ")(" -> insert "*"
      const prev = tokens[tokens.length - 1];
      if (prev && (prev.type === "NUMBER" || prev.type === "RPAREN")) {
        tokens.push({ type: "OP", value: "*" });
      }
      tokens.push({ type: "LPAREN" });
      i++;
      continue;
    }

    if (ch === ")") {
      tokens.push({ type: "RPAREN" });
      i++;
      continue;
    }

    if (/[0-9.,]/.test(ch)) {
      const prev = tokens[tokens.length - 1];
      if (prev && prev.type === "RPAREN") {
        tokens.push({ type: "OP", value: "*" });
      }
      let numStr = "";
      while (i < input.length && /[0-9.,]/.test(input[i])) {
        numStr += input[i];
        i++;
      }
      // Normalize pt-BR / en-US decimal separators
      const normalized = normalizeNumberToken(numStr);
      if (normalized === null) {
        return { ok: false, error: `Número inválido: "${numStr}"` };
      }
      tokens.push({ type: "NUMBER", value: normalized });
      continue;
    }

    return { ok: false, error: `Caractere inválido: "${ch}"` };
  }

  return { ok: true, tokens };
}

function normalizeNumberToken(raw: string): string | null {
  const hasDot = raw.includes(".");
  const hasComma = raw.includes(",");

  let cleaned = raw;
  if (hasDot && hasComma) {
    // Whichever appears last is the decimal separator
    if (raw.lastIndexOf(",") > raw.lastIndexOf(".")) {
      cleaned = raw.replace(/\./g, "").replace(",", ".");
    } else {
      cleaned = raw.replace(/,/g, "");
    }
  } else if (hasComma) {
    const parts = raw.split(",");
    if (parts.length > 2) return null;
    cleaned = raw.replace(",", ".");
  } else if (hasDot) {
    const parts = raw.split(".");
    if (parts.length > 2) return null;
  }

  if (!/^\d*\.?\d+$/.test(cleaned)) return null;
  return cleaned;
}

/**
 * Recursive-descent parser & evaluator using Decimal.js exact arithmetic.
 * Grammar:
 *   Expr   -> Term (('+' | '-') Term)*
 *   Term   -> Unary (('*' | '/') Unary)*
 *   Unary  -> ('+' | '-') Unary | Primary
 *   Primary -> NUMBER | '(' Expr ')'
 */
export function evaluateFormula(expr: string): FormulaResult {
  const tok = tokenize(expr);
  if (!tok.ok) return tok;

  const tokens = tok.tokens;
  let pos = 0;

  function peek(): Token | undefined {
    return tokens[pos];
  }

  function consume(): Token {
    return tokens[pos++];
  }

  function parseExpr(): Decimal {
    let left = parseTerm();
    while (true) {
      const t = peek();
      if (t && t.type === "OP" && (t.value === "+" || t.value === "-")) {
        consume();
        const right = parseTerm();
        left = t.value === "+" ? left.plus(right) : left.minus(right);
      } else {
        break;
      }
    }
    return left;
  }

  function parseTerm(): Decimal {
    let left = parseUnary();
    while (true) {
      const t = peek();
      if (t && t.type === "OP" && (t.value === "*" || t.value === "/")) {
        consume();
        const right = parseUnary();
        if (t.value === "/") {
          if (right.isZero()) {
            throw new Error("Divisão por zero");
          }
          left = left.div(right);
        } else {
          left = left.mul(right);
        }
      } else {
        break;
      }
    }
    return left;
  }

  function parseUnary(): Decimal {
    const t = peek();
    if (t && t.type === "OP" && (t.value === "+" || t.value === "-")) {
      consume();
      const val = parseUnary();
      return t.value === "-" ? val.neg() : val;
    }
    return parsePrimary();
  }

  function parsePrimary(): Decimal {
    const t = peek();
    if (!t) {
      throw new Error("Expressão incompleta");
    }
    if (t.type === "NUMBER") {
      consume();
      return new Decimal(t.value);
    }
    if (t.type === "LPAREN") {
      consume();
      const val = parseExpr();
      const close = peek();
      if (!close || close.type !== "RPAREN") {
        throw new Error("Parêntese não fechado");
      }
      consume();
      return val;
    }
    throw new Error(`Token inesperado na expressão`);
  }

  try {
    const value = parseExpr();
    if (pos < tokens.length) {
      return { ok: false, error: "Símbolos excedentes após a expressão" };
    }
    if (!value.isFinite()) {
      return { ok: false, error: "Resultado não finito" };
    }
    return { ok: true, value };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : "Erro ao avaliar fórmula",
    };
  }
}

export function buildDimensionsFormula(
  length?: string,
  width?: string,
  height?: string,
  repetitions?: string
): string {
  const parts = [length, width, height, repetitions]
    .map((p) => (p ?? "").trim())
    .filter((p) => p.length > 0);
  return parts.join(" * ");
}

export interface MemoryLineEval {
  id: string;
  ok: boolean;
  value: Decimal;
  signedValue: Decimal;
  error?: string;
}

export function evaluateMemoryLine(line: MemoryLine): MemoryLineEval {
  const expr = line.formula.trim()
    ? line.formula
    : buildDimensionsFormula(line.length, line.width, line.height, line.repetitions);

  if (!expr.trim()) {
    return {
      id: line.id,
      ok: true,
      value: new Decimal(0),
      signedValue: new Decimal(0),
    };
  }

  const res = evaluateFormula(expr);
  if (!res.ok) {
    return {
      id: line.id,
      ok: false,
      value: new Decimal(0),
      signedValue: new Decimal(0),
      error: res.error,
    };
  }

  const signed = line.operation === "-" ? res.value.neg() : res.value;
  return {
    id: line.id,
    ok: true,
    value: res.value,
    signedValue: signed,
  };
}

export function calculateMemoryTotal(
  lines: MemoryLine[],
  decimals = 4
): {
  total: Decimal;
  lineResults: MemoryLineEval[];
  hasErrors: boolean;
} {
  let total = new Decimal(0);
  let hasErrors = false;
  const lineResults: MemoryLineEval[] = [];

  for (const line of lines) {
    const ev = evaluateMemoryLine(line);
    lineResults.push(ev);
    if (!ev.ok) {
      hasErrors = true;
    } else {
      total = total.plus(ev.signedValue);
    }
  }

  return {
    total: total.toDecimalPlaces(decimals, Decimal.ROUND_HALF_UP),
    lineResults,
    hasErrors,
  };
}
