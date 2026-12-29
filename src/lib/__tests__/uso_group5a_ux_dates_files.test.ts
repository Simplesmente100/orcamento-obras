import { describe, expect, it } from "vitest";
import { sanitizeExportFileName } from "../exportCommon";

describe("Grupo 5A — Nomes de arquivos e utilitários (U-031)", () => {
  it("U-031: normaliza acentos e m² corretamente sem cortar palavras", () => {
    expect(sanitizeExportFileName("Casa térrea 60 m² — Eusébio/CE")).toBe("Casa_terrea_60_m2_Eusebio_CE");
    expect(sanitizeExportFileName("Concreto 12 m³")).toBe("Concreto_12_m3");
    expect(sanitizeExportFileName("   ")).toBe("Orcamento");
  });
});
