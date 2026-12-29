/**
 * Cliente HTTP Sprint 6C — Recuperação de senha, convites por e-mail,
 * upload de mídia do RDO (S3/R2 ou disco local) e status do catálogo de bases na nuvem.
 */
import type { UserRole } from "../types";

function cleanBaseUrl(url: string): string {
  return url.trim().replace(/\/+$/, "");
}

async function requestJson<T>(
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
    let code: string | undefined;
    try {
      const err = await resp.json();
      if (err?.detail) {
        if (typeof err.detail === "string") {
          detail = err.detail;
        } else if (typeof err.detail === "object") {
          detail = String(err.detail.message || err.detail.detail || detail);
          if (err.detail.code) code = String(err.detail.code);
        }
      }
    } catch {
      // ignore
    }
    if (resp.status === 402 && code === "TRIAL_EXPIRED_PREMIUM_REQUIRED" && typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent("orcaobras:trial-expired", { detail: { message: detail, code } }));
    }
    throw new Error(detail);
  }
  if (resp.status === 204) {
    return undefined as T;
  }
  return (await resp.json()) as T;
}

export interface SimpleOkResponse {
  ok: boolean;
  message: string;
}

export interface OrgInvitationResponse {
  id: string;
  org_id: string;
  email: string;
  display_name: string;
  role: UserRole;
  status: string;
  expires_at: string;
  created_at: string;
}

export interface UploadedMediaAsset {
  id: string;
  org_id: string;
  budget_id: string | null;
  rdo_id: string | null;
  filename: string;
  content_type: string;
  size_bytes: number;
  storage_mode: string;
  url: string;
  created_at: string;
}

export interface CloudBaseSourceStatus {
  source_key: string;
  display_name: string;
  region: string | null;
  reference_code: string | null;
  latest_reference_key: string | null;
  items_count: number;
  compositions_count: number;
  item_count?: number;
  composition_count?: number;
  is_demo?: boolean;
  origin_type?: "OFFICIAL" | "DEMO" | "USER_IMPORT";
  validation_status?: string;
  integrity_sha256?: string | null;
  updated_at: string | null;
}

export interface CloudBasesCatalogStatus {
  storage_mode: string;
  sources_count: number;
  total_items: number;
  total_compositions: number;
  latest_reference_key: string | null;
  last_sync_at: string | null;
  sources: CloudBaseSourceStatus[];
}

export function forgotPassword(baseUrl: string, email: string): Promise<SimpleOkResponse> {
  return requestJson<SimpleOkResponse>(baseUrl, "/api/v1/auth/forgot-password", {
    method: "POST",
    body: JSON.stringify({ email: email.trim().toLowerCase() }),
  });
}

export function resetPassword(
  baseUrl: string,
  token: string,
  newPassword: string
): Promise<SimpleOkResponse> {
  return requestJson<SimpleOkResponse>(baseUrl, "/api/v1/auth/reset-password", {
    method: "POST",
    body: JSON.stringify({ token: token.trim(), new_password: newPassword }),
  });
}

export function verifyEmailToken(
  baseUrl: string,
  token: string
): Promise<{ ok?: boolean; email_verified: boolean; activated_memberships?: number; message?: string }> {
  return requestJson(baseUrl, "/api/v1/auth/verify-email", {
    method: "POST",
    body: JSON.stringify({ token: token.trim() }),
  });
}

export interface AcceptOrgInviteResponse {
  access_token: string;
  refresh_token?: string;
  role: UserRole;
  user: { id: string; email: string; full_name: string };
  organization: {
    id: string;
    name: string;
    plan_key: string;
    subscription_status: string;
  };
}

export function acceptOrgInvite(
  baseUrl: string,
  input: { token: string; fullName?: string; password?: string; accessToken?: string }
): Promise<AcceptOrgInviteResponse> {
  const payload: Record<string, unknown> = { token: input.token.trim() };
  if (input.fullName && input.fullName.trim()) payload.full_name = input.fullName.trim();
  if (input.password) payload.password = input.password;
  return requestJson<AcceptOrgInviteResponse>(
    baseUrl,
    "/api/v1/org/accept-invite",
    {
      method: "POST",
      body: JSON.stringify(payload),
    },
    input.accessToken
  );
}

export function inviteMember(
  baseUrl: string,
  accessToken: string,
  input: { email: string; displayName?: string; role: UserRole }
): Promise<OrgInvitationResponse> {
  return requestJson<OrgInvitationResponse>(
    baseUrl,
    "/api/v1/org/invite",
    {
      method: "POST",
      body: JSON.stringify({
        email: input.email.trim().toLowerCase(),
        display_name: (input.displayName ?? "").trim(),
        role: input.role,
      }),
    },
    accessToken
  );
}

export function uploadMedia(
  baseUrl: string,
  accessToken: string,
  input: { dataUrl: string; filename: string; budgetId?: string; rdoId?: string }
): Promise<UploadedMediaAsset> {
  return requestJson<UploadedMediaAsset>(
    baseUrl,
    "/api/v1/media/upload",
    {
      method: "POST",
      body: JSON.stringify({
        data_url: input.dataUrl,
        filename: input.filename,
        budget_id: input.budgetId ?? null,
        rdo_id: input.rdoId ?? null,
      }),
    },
    accessToken
  );
}

export function deleteMedia(
  baseUrl: string,
  accessToken: string,
  assetId: string
): Promise<void> {
  return requestJson<void>(
    baseUrl,
    `/api/v1/media/${encodeURIComponent(assetId)}`,
    { method: "DELETE" },
    accessToken
  );
}

export function getCloudBasesStatus(
  baseUrl: string,
  accessToken?: string | null
): Promise<CloudBasesCatalogStatus> {
  return requestJson<CloudBasesCatalogStatus>(
    baseUrl,
    "/api/bases/catalog/status",
    {},
    accessToken
  );
}


export interface CardSetupIntentResponse {
  mode: "asaas_live" | "local_strict";
  provider?: string;
  setup_intent_id: string | null;
  client_secret: string | null;
  message?: string;
}

export function createCardSetupIntent(
  baseUrl: string,
  email?: string
): Promise<CardSetupIntentResponse> {
  return requestJson<CardSetupIntentResponse>(baseUrl, "/api/v1/auth/card-setup-intent", {
    method: "POST",
    body: JSON.stringify({ email: email ? email.trim().toLowerCase() : null }),
  });
}
