import { afterEach, describe, expect, it, vi } from "vitest";
import {
  computeReductionPercent,
  computeScaledDimensions,
  estimateDataUrlBytes,
  formatFileSize,
} from "../imageCompression";
import {
  forgotPassword,
  getCloudBasesStatus,
  inviteMember,
  resetPassword,
  uploadMedia,
} from "../cloudApi";

describe("Sprint 6C — Compressão de imagens do RDO", () => {
  it("redimensiona mantendo proporção quando excede maxDimension", () => {
    expect(computeScaledDimensions(4000, 3000, 1280)).toEqual({ width: 1280, height: 960 });
    expect(computeScaledDimensions(2000, 4000, 1280)).toEqual({ width: 640, height: 1280 });
    expect(computeScaledDimensions(800, 600, 1280)).toEqual({ width: 800, height: 600 });
  });

  it("formata tamanhos de arquivo e calcula redução percentual", () => {
    expect(formatFileSize(512)).toBe("512 B");
    expect(formatFileSize(145408)).toBe("142 KB");
    expect(formatFileSize(2 * 1024 * 1024)).toBe("2,0 MB");
    expect(computeReductionPercent(1000000, 250000)).toBe(75);
    expect(computeReductionPercent(0, 100)).toBe(0);
  });

  it("estima bytes de uma data URL base64 corretamente", () => {
    // "Hello" em base64 = "SGVsbG8=" (5 bytes)
    expect(estimateDataUrlBytes("data:image/jpeg;base64,SGVsbG8=")).toBe(5);
  });
});

describe("Sprint 6C — Cliente Cloud API (Auth Recovery, Convites, Mídia e Bases)", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("chama forgotPassword e resetPassword nos endpoints corretos", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ok: true, message: "Instruções enviadas." }),
    });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const r1 = await forgotPassword("https://api.orcaobras.pro/", "Lucas@Obra.com ");
    expect(r1.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://api.orcaobras.pro/api/v1/auth/forgot-password",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ email: "lucas@obra.com" }),
      })
    );

    const r2 = await resetPassword("https://api.orcaobras.pro", "tok-123", "NovaSenha99!");
    expect(r2.ok).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith(
      "https://api.orcaobras.pro/api/v1/auth/reset-password",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ token: "tok-123", new_password: "NovaSenha99!" }),
      })
    );
  });

  it("envia inviteMember, uploadMedia e consulta getCloudBasesStatus com Bearer token", async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          id: "inv-1",
          org_id: "org-1",
          email: "ana@eng.com",
          display_name: "Ana",
          role: "ORCAMENTISTA",
          status: "PENDING",
          expires_at: "2027-01-03T00:00:00Z",
          created_at: "2026-12-27T00:00:00Z",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 201,
        json: async () => ({
          id: "asset-1",
          org_id: "org-1",
          budget_id: "b-1",
          rdo_id: "rdo-1",
          filename: "foto.jpg",
          content_type: "image/jpeg",
          size_bytes: 12345,
          storage_mode: "s3_r2",
          url: "/api/v1/media/asset-1",
          created_at: "2026-12-27T00:00:00Z",
        }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        json: async () => ({
          storage_mode: "sqlite_per_source",
          sources_count: 2,
          total_items: 16,
          total_compositions: 10,
          latest_reference_key: "sinapi:2026-10:CE:SEM_DESONERACAO",
          last_sync_at: "2026-12-27T18:00:00Z",
          sources: [],
        }),
      });
    globalThis.fetch = fetchMock as unknown as typeof fetch;

    const inv = await inviteMember("https://api.orcaobras.pro", "jwt-abc", {
      email: "ana@eng.com",
      displayName: "Ana",
      role: "ORCAMENTISTA",
    });
    expect(inv.id).toBe("inv-1");

    const media = await uploadMedia("https://api.orcaobras.pro", "jwt-abc", {
      dataUrl: "data:image/jpeg;base64,SGVsbG8=",
      filename: "foto.jpg",
      budgetId: "b-1",
      rdoId: "rdo-1",
    });
    expect(media.storage_mode).toBe("s3_r2");

    const status = await getCloudBasesStatus("https://api.orcaobras.pro");
    expect(status.sources_count).toBe(2);
    expect(status.latest_reference_key).toContain("sinapi");
  });
});
