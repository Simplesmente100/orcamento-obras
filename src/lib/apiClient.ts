import type { BaseReference, CompositionItem } from "../types";

export interface ApiBaseInfo {
  source_key: string;
  label: string;
  driver: string;
  updated_at?: string;
  references: Array<{ reference_key: string; reference_code?: string; region: string; regime: string }>;
}

export interface ApiSearchItemRow {
  code: string;
  description: string;
  unit: string;
  region: string | null;
  regime: string | null;
  locality: string | null;
  unit_price: string | null;
  price_status: string | null;
}

export interface ApiSearchCompositionRow {
  code: string;
  description: string;
  unit: string;
  region: string | null;
  regime: string | null;
  base_unit_cost: string | null;
  price_status: string | null;
  as_percent: string | null;
}

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

export async function apiListBases(baseUrl: string): Promise<ApiBaseInfo[]> {
  const res = await fetch(`${cleanBaseUrl(baseUrl)}/api/bases`);
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao consultar /api/bases`);
  const data = await res.json();
  return Array.isArray(data) ? data : data.bases ?? [];
}

export async function apiListReferences(
  baseUrl: string,
  sourceKey: string
): Promise<BaseReference[]> {
  const res = await fetch(
    `${cleanBaseUrl(baseUrl)}/api/bases/${encodeURIComponent(sourceKey)}/references`
  );
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao listar referências`);
  return res.json();
}

export async function apiSearchItems(
  baseUrl: string,
  sourceKey: string,
  params: { reference_key: string; region: string; regime: string; q: string; limit?: number }
): Promise<ApiSearchItemRow[]> {
  const qs = new URLSearchParams({
    reference_key: params.reference_key,
    region: params.region,
    regime: params.regime,
    q: params.q,
    limit: String(params.limit ?? 50),
  });
  const res = await fetch(
    `${cleanBaseUrl(baseUrl)}/api/bases/${encodeURIComponent(sourceKey)}/items?${qs.toString()}`
  );
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao buscar insumos`);
  return res.json();
}

export async function apiSearchCompositions(
  baseUrl: string,
  sourceKey: string,
  params: { reference_key: string; region: string; regime: string; q: string; limit?: number }
): Promise<ApiSearchCompositionRow[]> {
  const qs = new URLSearchParams({
    reference_key: params.reference_key,
    region: params.region,
    regime: params.regime,
    q: params.q,
    limit: String(params.limit ?? 50),
  });
  const res = await fetch(
    `${cleanBaseUrl(baseUrl)}/api/bases/${encodeURIComponent(sourceKey)}/compositions?${qs.toString()}`
  );
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao buscar composições`);
  return res.json();
}

export async function apiGetCompositionItems(
  baseUrl: string,
  sourceKey: string,
  code: string,
  referenceKey: string
): Promise<CompositionItem[]> {
  const qs = new URLSearchParams({ reference_key: referenceKey });
  const res = await fetch(
    `${cleanBaseUrl(baseUrl)}/api/bases/${encodeURIComponent(sourceKey)}/compositions/${encodeURIComponent(code)}/items?${qs.toString()}`
  );
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao buscar itens da composição`);
  return res.json();
}
