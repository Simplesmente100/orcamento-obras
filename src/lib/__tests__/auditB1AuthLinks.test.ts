import { describe, expect, it } from "vitest";
import { extractAuthActionFromUrl, resolveAuthSurface } from "../authSession";

describe("B1 — Links de convite, verificação de e-mail e redefinição de senha", () => {
  it("reconhece #accept-invite=, ?invite=, #reset-password= e #verify-email=", () => {
    expect(extractAuthActionFromUrl("", "#accept-invite=tok_inv_123")).toEqual({
      action: "accept-invite",
      token: "tok_inv_123",
    });
    expect(extractAuthActionFromUrl("?invite=tok_q_456", "")).toEqual({
      action: "accept-invite",
      token: "tok_q_456",
    });
    expect(extractAuthActionFromUrl("", "#reset-password=tok_rst_789")).toEqual({
      action: "reset-password",
      token: "tok_rst_789",
    });
    expect(extractAuthActionFromUrl("", "#verify-email=tok_ver_000")).toEqual({
      action: "verify-email",
      token: "tok_ver_000",
    });
    expect(extractAuthActionFromUrl("", "")).toBeNull();
  });

  it("abre a superfície auth para todos os links de ação mesmo com sessão existente", () => {
    const fakeSession = {
      id: "u1",
      name: "User",
      email: "u@gmail.com",
      mode: "cloud" as const,
      createdAt: "2026-12-29T00:00:00Z",
    };
    expect(resolveAuthSurface("?invite=abc123", "", fakeSession).surface).toBe("auth");
    expect(resolveAuthSurface("", "#reset-password=abc123", null).surface).toBe("auth");
    expect(resolveAuthSurface("", "#verify-email=abc123", fakeSession).surface).toBe("auth");
    expect(resolveAuthSurface("", "#accept-invite=abc123", null).surface).toBe("auth");
  });
});
