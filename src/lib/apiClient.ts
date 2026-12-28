import type { BaseReference, CompositionItem } from "../types";

export const BR_UFS = [
  "AC", "AL", "AM", "AP", "BA", "CE", "DF", "ES", "GO",
  "MA", "MG", "MS", "MT", "PA", "PB", "PE", "PI", "PR",
  "RJ", "RN", "RO", "RR", "RS", "SC", "SE", "SP", "TO",
] as const;

export interface ApiBaseInfo {
  source_key: string;
  label?: string;
  display_name?: string;
  driver?: string;
  region?: string;
  regions?: string[];
  regimes?: string[];
  reference_code?: string;
  latest_reference_key?: string;
  items_count?: number;
  compositions_count?: number;
  item_count?: number;
  composition_count?: number;
  is_demo?: boolean;
  origin_type?: "OFFICIAL" | "DEMO" | "USER_IMPORT";
  validation_status?: string;
  integrity_sha256?: string | null;
  uf?: string;
  regime?: string;
  updated_at?: string;
  references?: Array<{ reference_key: string; reference_code?: string; region: string; regime: string }>;
}

export interface ApiSearchItemRow {
  code: string;
  description: string;
  unit: string;
  category?: string | null;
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
  category?: string | null;
  region: string | null;
  regime: string | null;
  locality?: string | null;
  base_unit_cost: string | null;
  price_status: string | null;
  as_percent: string | null;
}

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

function authHeaders(accessToken?: string | null): Record<string, string> {
  const headers: Record<string, string> = { Accept: "application/json" };
  if (accessToken) {
    headers["Authorization"] = `Bearer ${accessToken}`;
  }
  return headers;
}

export async function apiListBases(
  baseUrl: string,
  accessToken?: string | null
): Promise<ApiBaseInfo[]> {
  const res = await fetch(`${cleanBaseUrl(baseUrl)}/api/bases`, {
    headers: authHeaders(accessToken),
  });
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao consultar /api/bases`);
  const data = await res.json();
  return Array.isArray(data) ? data : data.bases ?? [];
}

export async function apiListReferences(
  baseUrl: string,
  sourceKey: string,
  accessToken?: string | null
): Promise<BaseReference[]> {
  const res = await fetch(
    `${cleanBaseUrl(baseUrl)}/api/bases/${encodeURIComponent(sourceKey)}/references`,
    { headers: authHeaders(accessToken) }
  );
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao listar referências`);
  return res.json();
}

export async function apiSearchItems(
  baseUrl: string,
  sourceKey: string,
  params: { reference_key: string; region: string; regime: string; q: string; limit?: number; offset?: number },
  accessToken?: string | null
): Promise<ApiSearchItemRow[]> {
  const qs = new URLSearchParams({
    reference_key: params.reference_key,
    region: params.region,
    regime: params.regime,
    q: params.q,
    limit: String(params.limit ?? 50),
  });
  if (params.offset) qs.set("offset", String(params.offset));
  const res = await fetch(
    `${cleanBaseUrl(baseUrl)}/api/bases/${encodeURIComponent(sourceKey)}/items?${qs.toString()}`,
    { headers: authHeaders(accessToken) }
  );
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao buscar insumos`);
  const data = await res.json();
  return Array.isArray(data) ? data : data.items ?? [];
}

export async function apiSearchCompositions(
  baseUrl: string,
  sourceKey: string,
  params: { reference_key: string; region: string; regime: string; q: string; limit?: number; offset?: number },
  accessToken?: string | null
): Promise<ApiSearchCompositionRow[]> {
  const qs = new URLSearchParams({
    reference_key: params.reference_key,
    region: params.region,
    regime: params.regime,
    q: params.q,
    limit: String(params.limit ?? 50),
  });
  if (params.offset) qs.set("offset", String(params.offset));
  const res = await fetch(
    `${cleanBaseUrl(baseUrl)}/api/bases/${encodeURIComponent(sourceKey)}/compositions?${qs.toString()}`,
    { headers: authHeaders(accessToken) }
  );
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao buscar composições`);
  const data = await res.json();
  return Array.isArray(data) ? data : data.items ?? [];
}

export async function apiGetCompositionItems(
  baseUrl: string,
  sourceKey: string,
  code: string,
  referenceKey: string,
  accessToken?: string | null
): Promise<CompositionItem[]> {
  const qs = new URLSearchParams({ reference_key: referenceKey });
  const res = await fetch(
    `${cleanBaseUrl(baseUrl)}/api/bases/${encodeURIComponent(sourceKey)}/compositions/${encodeURIComponent(code)}/items?${qs.toString()}`,
    { headers: authHeaders(accessToken) }
  );
  if (!res.ok) throw new Error(`Erro HTTP ${res.status} ao buscar itens da composição`);
  return res.json();
}
