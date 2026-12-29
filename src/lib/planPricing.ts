import { useEffect, useState } from "react";
import type { BillingCycle, PaymentMethod } from "../types";
import { DEFAULT_CLOUD_API_URL } from "./storage";
import { DEFAULT_PRICES_BY_METHOD, type PricesByMethod } from "./saasEngine";

const METHODS: PaymentMethod[] = ["PIX", "CREDIT_CARD", "BOLETO"];
const CYCLES: BillingCycle[] = ["MONTHLY", "ANNUAL"];

function parsePrices(raw: unknown): PricesByMethod | null {
  if (!raw || typeof raw !== "object") return null;
  const out = {} as PricesByMethod;
  for (const cycle of CYCLES) {
    const row = (raw as Record<string, unknown>)[cycle];
    if (!row || typeof row !== "object") return null;
    out[cycle] = {} as Record<PaymentMethod, number>;
    for (const method of METHODS) {
      const value = Number((row as Record<string, unknown>)[method]);
      if (!Number.isFinite(value) || value <= 0) return null;
      out[cycle][method] = value;
    }
  }
  return out;
}

/** Lê a tabela de preços publicada pela API; mantém os valores locais se a API não responder. */
export async function fetchPlanPrices(baseUrl: string = DEFAULT_CLOUD_API_URL): Promise<PricesByMethod | null> {
  try {
    const resp = await fetch(`${baseUrl.replace(/\/+$/, "")}/api/v1/billing/plans`, {
      headers: { Accept: "application/json" },
    });
    if (!resp.ok) return null;
    const data = (await resp.json()) as { plans?: Array<{ key?: string; prices_by_method?: unknown }> };
    const plan = data.plans?.find((p) => p.key === "PREMIUM") ?? data.plans?.[0];
    return parsePrices(plan?.prices_by_method);
  } catch {
    return null;
  }
}

export function usePlanPrices(baseUrl?: string): PricesByMethod {
  const [prices, setPrices] = useState<PricesByMethod>(DEFAULT_PRICES_BY_METHOD);
  useEffect(() => {
    let active = true;
    void fetchPlanPrices(baseUrl || DEFAULT_CLOUD_API_URL).then((remote) => {
      if (active && remote) setPrices(remote);
    });
    return () => {
      active = false;
    };
  }, [baseUrl]);
  return prices;
}
