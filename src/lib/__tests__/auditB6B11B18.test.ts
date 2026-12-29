import { describe, expect, it, vi } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import {
  extractCloudPortalTokenFromHash,
  fetchCloudPortalSnapshot,
  mapApiPortalToSnapshot,
} from "../clientPortal";
import { parseDecimalValue } from "../excelImporter";

describe("Audit B6, B11, B18", () => {
  it("B6: extrai #portal-token= e mapeia resposta da API enviando senha via header X-Portal-Password", async () => {
    expect(extractCloudPortalTokenFromHash("#portal-token=abc_123-XYZ")).toBe("abc_123-XYZ");
    expect(extractCloudPortalTokenFromHash("#portal=abc123")).toBeNull();

    const snap = mapApiPortalToSnapshot({
      portal: { title: "Obra Escola", hide_internal_costs: true },
      budget: { id: "b1", name: "Reforma Escola", uf: "CE", updated_at: "2026-12-29T10:00:00Z" },
      summary: { total_price: "150000.50" },
      stages: [{ stage_code: "1", name: "Fundacao", total_price: "150000.50" }],
    });
    expect(snap.project.name).toBe("Reforma Escola");
    expect(snap.kpis.contracted).toBeCloseTo(150000.5, 2);
    expect(snap.hideInternalCosts).toBe(true);
    expect(snap.project.bdiPadrao).toBeUndefined();

    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({
        portal: { title: "Obra Escola", hide_internal_costs: false },
        budget: { id: "b1", name: "Reforma Escola", uf: "CE" },
        summary: { total_price: "5000.00", bdi_percent: "25.00" },
        stages: [],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const res = await fetchCloudPortalSnapshot("tok_xyz", "MinhaSenha#2026", "https://api.example.com");
      expect(res.status).toBe("ok");
      expect(fetchMock).toHaveBeenCalledWith(
        "https://api.example.com/api/v1/portal/tok_xyz",
        expect.objectContaining({
          headers: expect.objectContaining({ "X-Portal-Password": "MinhaSenha#2026" }),
        })
      );
      // Nunca envia senha na URL
      expect(String(fetchMock.mock.calls[0][0])).not.toContain("MinhaSenha");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("B11: CSP em index.html permite conectores Vercel/Render configurados", () => {
    const html = readFileSync(resolve(process.cwd(), "index.html"), "utf-8");
    expect(html).toContain("https://*.vercel.app");
    expect(html).toContain("https://*.onrender.com");
  });

  it("B18: parseDecimalValue reconhece separador de milhar brasileiro sem virgula sem quebrar decimais", () => {
    expect(parseDecimalValue("1.500")).toBe("1500");
    expect(parseDecimalValue("R$ 2.000")).toBe("2000");
    expect(parseDecimalValue("12.345.678")).toBe("12345678");
    expect(parseDecimalValue("1.234,56")).toBe("1234.56");
    expect(parseDecimalValue("0.500")).toBe("0.5");
    expect(parseDecimalValue("12.34")).toBe("12.34");
    expect(parseDecimalValue("1,5")).toBe("1.5");
  });
});
