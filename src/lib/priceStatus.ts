import type { PriceStatus } from "../types";
import { tryDecimal } from "./decimal";

export interface PriceStatusMeta {
  status: PriceStatus;
  label: string;
  shortLabel: string;
  isUsable: boolean;
  tone: "ok" | "zero" | "missing";
  description: string;
}

export function normalizePriceStatus(
  rawStatus: string | null | undefined,
  rawPrice: string | null | undefined
): PriceStatus {
  const upper = (rawStatus ?? "").trim().toUpperCase();
  const dec = tryDecimal(rawPrice);

  if (upper === "PUBLISHED_ZERO" || upper === "ZERO") {
    return "PUBLISHED_ZERO";
  }
  if (upper === "SEM_CUSTO") {
    return "SEM_CUSTO";
  }
  if (upper === "MISSING" || upper === "UNAVAILABLE" || upper === "SEM_PRECO") {
    return upper === "UNAVAILABLE" ? "UNAVAILABLE" : "MISSING";
  }
  if (upper === "AVAILABLE") {
    if (dec === null) return "MISSING";
    return "AVAILABLE";
  }
  if (dec === null) return "MISSING";
  if (dec.isZero()) return "PUBLISHED_ZERO";
  return "AVAILABLE";
}

export function getPriceStatusMeta(
  rawStatus: string | null | undefined,
  rawPrice: string | null | undefined
): PriceStatusMeta {
  const status = normalizePriceStatus(rawStatus, rawPrice);
  switch (status) {
    case "AVAILABLE":
      return {
        status,
        label: "Preço disponível",
        shortLabel: "OK",
        isUsable: true,
        tone: "ok",
        description: "Preço oficial publicado e disponível para a competência/UF/regime.",
      };
    case "PUBLISHED_ZERO":
      return {
        status,
        label: "Sem preço nesta UF",
        shortLabel: "Sem preço UF",
        isUsable: true,
        tone: "zero",
        description: "A base oficial não possui preço positivo publicado para esta UF/regime.",
      };
    case "SEM_CUSTO":
      return {
        status,
        label: "Sem custo na base",
        shortLabel: "Sem custo",
        isUsable: false,
        tone: "missing",
        description: "A base oficial sinaliza SEM CUSTO para esta UF/regime. Informe preço manual ou revise a competência.",
      };
    case "UNAVAILABLE":
    case "MISSING":
    default:
      return {
        status: status === "UNAVAILABLE" ? "UNAVAILABLE" : "MISSING",
        label: "Preço indisponível",
        shortLabel: "Indisponível",
        isUsable: false,
        tone: "missing",
        description: "Não há preço publicado para a UF/regime selecionados. Não é tratado como R$ 0,00.",
      };
  }
}
