/**
 * Hidrata composições, itens e insumos analíticos da base SINAPI oficial na nuvem
 * para Auditoria Automática (U-006), Painel de Integridade (U-006) e Curva ABC de Insumos (U-016).
 */
import { useEffect, useState } from "react";
import type {
  Budget,
  CompositionItem,
  PriceBaseDataset,
  RegimeType,
} from "../types";

export interface HydrateCloudOptions {
  baseUrl?: string;
  token?: string;
  fetcher?: typeof fetch;
}

export interface HydrateCloudResult {
  bases: PriceBaseDataset[];
  cloudHydratedCount: number;
  usingCloudOfficial: boolean;
}

const cache = new Map<string, unknown>();

async function cachedJson<T>(
  url: string,
  token: string,
  fetcher: typeof fetch
): Promise<T | null> {
  if (cache.has(url)) return cache.get(url) as T;
  try {
    const res = await fetcher(url, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
      },
    });
    if (!res.ok) return null;
    const data = (await res.json()) as T;
    cache.set(url, data);
    return data;
  } catch {
    return null;
  }
}

export function clearCloudBaseHydratorCache(): void {
  cache.clear();
}

/**
 * Hidrata um conjunto de PriceBaseDataset com os registros oficiais da nuvem
 * correspondentes aos itens presentes no orçamento ativo.
 */
export async function hydrateBudgetBasesFromCloud(
  budget: Budget,
  localBases: PriceBaseDataset[],
  options: HydrateCloudOptions
): Promise<HydrateCloudResult> {
  const baseUrl = (options.baseUrl ?? "").replace(/\/+$/, "");
  const token = options.token ?? "";
  const fetcher = options.fetcher ?? (typeof fetch !== "undefined" ? fetch : undefined);

  if (!baseUrl || !token || !fetcher) {
    return { bases: localBases, cloudHydratedCount: 0, usingCloudOfficial: false };
  }

  const allItems = budget.stages.flatMap((s) => s.items);
  if (allItems.length === 0) {
    return { bases: localBases, cloudHydratedCount: 0, usingCloudOfficial: true };
  }

  // Clonar apenas as bases que precisarem de enriquecimento
  const cloned: PriceBaseDataset[] = localBases.map((b) => ({
    ...b,
    compositions: [...b.compositions],
    composition_prices: [...b.composition_prices],
    composition_items: [...b.composition_items],
    items: [...b.items],
    item_prices: [...b.item_prices],
  }));

  const findOrCreateBase = (sourceKey: string): PriceBaseDataset => {
    const found = cloned.find((b) => b.source_key === sourceKey);
    if (found) return found;
    const created: PriceBaseDataset = {
      source_key: sourceKey,
      label: sourceKey.toUpperCase() + " Oficial (Nuvem)",
      references: [],
      regions: [],
      regimes: [],
      items: [],
      item_prices: [],
      compositions: [],
      composition_prices: [],
      composition_items: [],
    };
    cloned.push(created);
    return created;
  };

  let cloudHydratedCount = 0;
  const seenKeys = new Set<string>();

  // Limitar concorrência para respeitar cota do Neon e rate-limit
  const tasks: Array<() => Promise<void>> = [];

  for (const line of allItems) {
    const sourceKey = (line.source_key || budget.defaultSourceKey || "sinapi").toLowerCase();
    if (sourceKey === "propria" || sourceKey === "custom") continue;
    const refKey = line.reference_key || budget.defaultReferenceKey || "";
    const region = line.region || budget.defaultRegion || budget.uf || "CE";
    const regime = (line.regime || budget.defaultRegime || "SEM_DESONERACAO") as RegimeType;
    const code = String(line.code || "").trim();
    if (!code || !refKey) continue;

    const dedupe = `${line.kind}::${sourceKey}::${refKey}::${region}::${regime}::${code}`;
    if (seenKeys.has(dedupe)) continue;
    seenKeys.add(dedupe);

    const ds = findOrCreateBase(sourceKey);

    if (line.kind === "COMPOSICAO") {
      const hasPrice = ds.composition_prices.some(
        (p) =>
          p.code === code &&
          p.reference_key === refKey &&
          p.region === region &&
          p.regime === regime
      );
      const hasBreakdown = ds.composition_items.some(
        (ci) => ci.composition_code === code && ci.reference_key === refKey
      );
      if (hasPrice && hasBreakdown) continue;

      tasks.push(async () => {
        const qs = new URLSearchParams({
          reference_key: refKey,
          region,
          regime,
          q: code,
          limit: "5",
        });
        if (!hasPrice) {
          const compRes = await cachedJson<{
            items?: Array<{
              code: string;
              description: string;
              unit: string;
              category?: string;
              base_unit_cost?: string | null;
              price_status?: string;
            }>;
            results?: Array<{
              code: string;
              description: string;
              unit: string;
              category?: string;
              base_unit_cost?: string | null;
              price_status?: string;
            }>;
          }>(`${baseUrl}/api/bases/${encodeURIComponent(sourceKey)}/compositions?${qs}`, token, fetcher);

          const match = (compRes?.items ?? compRes?.results)?.find((r) => String(r.code) === code);
          if (match) {
            if (!ds.compositions.some((c) => c.code === code && c.reference_key === refKey)) {
              ds.compositions.push({
                reference_key: refKey,
                code,
                description: match.description,
                description_norm: match.description.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(),
                unit: match.unit,
                category: match.category ?? "SERVICO",
              });
            }
            ds.composition_prices.push({
              reference_key: refKey,
              region,
              regime,
              code,
              base_unit_cost: match.base_unit_cost ?? null,
              price_status: (match.price_status as "AVAILABLE" | "PUBLISHED_ZERO" | "UNAVAILABLE") ?? "AVAILABLE",
              currency: "BRL",
            });
            cloudHydratedCount += 1;
          }
        }

        if (!hasBreakdown) {
          const itemQs = new URLSearchParams({
            reference_key: refKey,
            region,
            regime,
          });
          const bdRes = await cachedJson<{
            items?: Array<{
              item_type?: string;
              item_code: string;
              description: string;
              unit: string;
              coefficient: string | number;
              unit_price?: string | null;
              category?: string;
            }>;
          }>(
            `${baseUrl}/api/bases/${encodeURIComponent(sourceKey)}/compositions/${encodeURIComponent(code)}/items?${itemQs}`,
            token,
            fetcher
          );
          if (bdRes?.items && bdRes.items.length > 0) {
            bdRes.items.forEach((ch, idx) => {
              const entry: CompositionItem = {
                sequence_no: idx + 1,
                reference_key: refKey,
                composition_code: code,
                item_type: ch.item_type === "COMPOSICAO" ? "COMPOSICAO" : "INSUMO",
                item_code: String(ch.item_code),
                description: ch.description,
                unit: ch.unit,
                coefficient: String(ch.coefficient),
                unit_price: ch.unit_price ?? null,
                category: ch.category ?? (ch.item_type === "COMPOSICAO" ? "SERVICO" : "MATERIAL"),
              };
              ds.composition_items.push(entry);
            });
            cloudHydratedCount += 1;
          }
        }
      });
    } else {
      const hasPrice = ds.item_prices.some(
        (p) =>
          p.code === code &&
          p.reference_key === refKey &&
          p.region === region &&
          p.regime === regime
      );
      if (hasPrice) continue;

      tasks.push(async () => {
        const qs = new URLSearchParams({
          reference_key: refKey,
          region,
          regime,
          q: code,
          limit: "5",
        });
        const itemRes = await cachedJson<{
          items?: Array<{
            code: string;
            description: string;
            unit: string;
            category?: string;
            unit_price?: string | null;
            price_status?: string;
          }>;
          results?: Array<{
            code: string;
            description: string;
            unit: string;
            category?: string;
            unit_price?: string | null;
            price_status?: string;
          }>;
        }>(`${baseUrl}/api/bases/${encodeURIComponent(sourceKey)}/items?${qs}`, token, fetcher);

        const match = (itemRes?.items ?? itemRes?.results)?.find((r) => String(r.code) === code);
        if (match) {
          if (!ds.items.some((i) => i.code === code && i.reference_key === refKey)) {
            ds.items.push({
              reference_key: refKey,
              code,
              description: match.description,
              description_norm: match.description.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase(),
              unit: match.unit,
              category: (match.category as "MATERIAL" | "MAO_DE_OBRA" | "EQUIPAMENTO" | "SERVICO" | "OUTROS") ?? "MATERIAL",
            });
          }
          ds.item_prices.push({
            reference_key: refKey,
            region,
            regime,
            code,
            unit_price: match.unit_price ?? null,
            price_status: (match.price_status as "AVAILABLE" | "PUBLISHED_ZERO" | "UNAVAILABLE") ?? "AVAILABLE",
            currency: "BRL",
          });
          cloudHydratedCount += 1;
        }
      });
    }
  }

  // Executa em lotes de até 6 requisições simultâneas
  const BATCH = 6;
  for (let i = 0; i < tasks.length; i += BATCH) {
    await Promise.all(tasks.slice(i, i + BATCH).map((fn) => fn()));
  }

  return {
    bases: cloned,
    cloudHydratedCount,
    usingCloudOfficial: true,
  };
}

export function useHydratedBases(
  budget: Budget,
  localBases: PriceBaseDataset[],
  baseUrl?: string,
  token?: string
): {
  hydratedBases: PriceBaseDataset[];
  isHydrating: boolean;
  cloudHydratedCount: number;
  usingCloudOfficial: boolean;
} {
  const [state, setState] = useState<{
    hydratedBases: PriceBaseDataset[];
    isHydrating: boolean;
    cloudHydratedCount: number;
    usingCloudOfficial: boolean;
  }>({
    hydratedBases: localBases,
    isHydrating: false,
    cloudHydratedCount: 0,
    usingCloudOfficial: false,
  });

  useEffect(() => {
    let cancelled = false;
    if (!baseUrl || !token) {
      setState({
        hydratedBases: localBases,
        isHydrating: false,
        cloudHydratedCount: 0,
        usingCloudOfficial: false,
      });
      return;
    }
    setState((prev) => ({ ...prev, isHydrating: true }));
    void hydrateBudgetBasesFromCloud(budget, localBases, { baseUrl, token }).then((res) => {
      if (cancelled) return;
      setState({
        hydratedBases: res.bases,
        isHydrating: false,
        cloudHydratedCount: res.cloudHydratedCount,
        usingCloudOfficial: res.usingCloudOfficial,
      });
    });
    return () => {
      cancelled = true;
    };
  }, [budget, localBases, baseUrl, token]);

  return state;
}
