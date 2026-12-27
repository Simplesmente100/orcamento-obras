import type {
  AuditLogEntry,
  BillingCycle,
  BillingProvider,
  Budget,
  CloudSession,
  PaymentMethod,
  PlanKey,
  TeamMember,
  UserRole,
} from "../types";
import type { CloudBudgetRecord } from "./saasEngine";

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function apiFetch<T>(
  baseUrl: string,
  path: string,
  options: RequestInit = {},
  token?: string | null
): Promise<T> {
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    ...(options.headers as Record<string, string> | undefined),
  };
  if (token) {
    headers["Authorization"] = `Bearer ${token}`;
  }
  const resp = await fetch(`${cleanBaseUrl(baseUrl)}${path}`, {
    ...options,
    headers,
  });
  if (!resp.ok) {
    let detail = `Erro HTTP ${resp.status}`;
    try {
      const err = await resp.json();
      if (err?.detail) detail = String(err.detail);
    } catch {
      // ignore non-json error body
    }
    throw new Error(detail);
  }
  if (resp.status === 204) {
    return undefined as T;
  }
  return (await resp.json()) as T;
}

export interface HealthResponse {
  status: string;
  service: string;
  version: string;
  database: { connected: boolean; dialect: string };
  bases_catalog: {
    bases_count: number;
    updated_at: string | null;
    storage_mode: string;
  };
}

export function checkBackendHealth(baseUrl: string): Promise<HealthResponse> {
  return apiFetch<HealthResponse>(baseUrl, "/api/health");
}

interface RawAuthResponse {
  access_token: string;
  refresh_token: string;
  user: { id: string; email: string; full_name: string };
  organization: {
    id: string;
    name: string;
    plan_key: PlanKey;
    subscription_status: "ACTIVE" | "TRIALING" | "PAST_DUE" | "CANCELED";
  };
  role: UserRole;
}

function mapSession(raw: RawAuthResponse): CloudSession {
  return {
    accessToken: raw.access_token,
    refreshToken: raw.refresh_token,
    userId: raw.user.id,
    email: raw.user.email,
    fullName: raw.user.full_name,
    organizationId: raw.organization.id,
    organizationName: raw.organization.name,
    role: raw.role,
    planKey: raw.organization.plan_key,
    subscriptionStatus: raw.organization.subscription_status,
  };
}

export async function registerCloudAccount(
  baseUrl: string,
  input: { email: string; password: string; fullName: string; organizationName: string; cnpj?: string }
): Promise<CloudSession> {
  const raw = await apiFetch<RawAuthResponse>(baseUrl, "/api/v1/auth/register", {
    method: "POST",
    body: JSON.stringify({
      email: input.email,
      password: input.password,
      full_name: input.fullName,
      organization_name: input.organizationName,
      cnpj: input.cnpj || null,
    }),
  });
  return mapSession(raw);
}

export async function loginCloudAccount(
  baseUrl: string,
  input: { email: string; password: string }
): Promise<CloudSession> {
  const raw = await apiFetch<RawAuthResponse>(baseUrl, "/api/v1/auth/login", {
    method: "POST",
    body: JSON.stringify(input),
  });
  return mapSession(raw);
}

export async function fetchCloudMembers(baseUrl: string, token: string): Promise<TeamMember[]> {
  const rows = await apiFetch<
    Array<{
      id: string;
      email: string;
      display_name: string;
      role: UserRole;
      status: "ACTIVE" | "INVITED";
      created_at: string;
    }>
  >(baseUrl, "/api/v1/members", {}, token);
  return rows.map((r) => ({
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    role: r.role,
    status: r.status,
    createdAt: r.created_at,
  }));
}

export async function inviteCloudMember(
  baseUrl: string,
  token: string,
  input: { email: string; displayName: string; role: UserRole; password?: string }
): Promise<TeamMember> {
  const r = await apiFetch<{
    id: string;
    email: string;
    display_name: string;
    role: UserRole;
    status: "ACTIVE" | "INVITED";
    created_at: string;
  }>(
    baseUrl,
    "/api/v1/members",
    {
      method: "POST",
      body: JSON.stringify({
        email: input.email,
        display_name: input.displayName,
        role: input.role,
        password: input.password || undefined,
      }),
    },
    token
  );
  return {
    id: r.id,
    email: r.email,
    displayName: r.display_name,
    role: r.role,
    status: r.status,
    createdAt: r.created_at,
  };
}

export function updateCloudMemberRole(
  baseUrl: string,
  token: string,
  memberId: string,
  role: UserRole
): Promise<{ id: string; role: UserRole }> {
  return apiFetch(
    baseUrl,
    `/api/v1/members/${memberId}`,
    { method: "PATCH", body: JSON.stringify({ role }) },
    token
  );
}

export function removeCloudMember(baseUrl: string, token: string, memberId: string): Promise<void> {
  return apiFetch(baseUrl, `/api/v1/members/${memberId}`, { method: "DELETE" }, token);
}

export interface CloudSyncApiResponse {
  pushed_ids: string[];
  conflicts: Array<{
    budget_id: string;
    name: string;
    client_version: number;
    server_version: number;
  }>;
  synced_at: string;
  budgets: CloudBudgetRecord[];
}

export function syncCloudBudgets(
  baseUrl: string,
  token: string,
  budgets: Budget[]
): Promise<CloudSyncApiResponse> {
  return apiFetch<CloudSyncApiResponse>(
    baseUrl,
    "/api/v1/budgets/sync",
    {
      method: "POST",
      body: JSON.stringify({
        budgets: budgets.map((b) => ({
          id: b.id,
          name: b.name,
          uf: b.uf,
          default_source_key: b.defaultSourceKey,
          default_regime: b.defaultRegime,
          version: b.cloudVersion ?? 0,
          payload: b,
        })),
      }),
    },
    token
  );
}

export interface CheckoutApiResponse {
  mode: "immediate" | "sandbox" | "live";
  provider: BillingProvider;
  plan_key: PlanKey;
  amount_brl: string;
  status: string;
  checkout_url: string | null;
  message?: string;
}

export function createCloudCheckout(
  baseUrl: string,
  token: string,
  input: {
    planKey: PlanKey;
    billingCycle: BillingCycle;
    provider: BillingProvider;
    paymentMethod: PaymentMethod;
  }
): Promise<CheckoutApiResponse> {
  return apiFetch<CheckoutApiResponse>(
    baseUrl,
    "/api/v1/billing/checkout",
    {
      method: "POST",
      body: JSON.stringify({
        plan_key: input.planKey,
        billing_cycle: input.billingCycle,
        provider: input.provider,
        payment_method: input.paymentMethod,
      }),
    },
    token
  );
}

export async function fetchCloudAuditLogs(
  baseUrl: string,
  token: string,
  limit = 150
): Promise<AuditLogEntry[]> {
  const res = await apiFetch<{
    items: Array<{
      id: string;
      user_email: string;
      action: string;
      resource_type: string;
      resource_id: string | null;
      details: Record<string, unknown>;
      created_at: string;
    }>;
  }>(baseUrl, `/api/v1/audit-logs?limit=${limit}`, {}, token);

  return res.items.map((item) => ({
    id: item.id,
    timestamp: item.created_at,
    userEmail: item.user_email,
    userRole: "ADMIN",
    action: item.action,
    resourceType: item.resource_type,
    resourceId: item.resource_id,
    details: JSON.stringify(item.details),
    origin: "CLOUD",
  }));
}
