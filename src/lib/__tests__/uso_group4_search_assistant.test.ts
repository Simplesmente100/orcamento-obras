import { describe, expect, it } from "vitest";
import { getPriceStatusMeta } from "../priceStatus";
import { buildRagContextForQuestions } from "../localAssistant";
import { createDemoBudget } from "../../data/demoBudget";
import { DEMO_BASES } from "../../data/demoBases";

describe("Grupo 4 — Busca, preço zero e assistente (U-018, U-032)", () => {
  it("U-018: PUBLISHED_ZERO exibe 'Sem preço nesta UF' em vez de 'Zero publicado'", () => {
    const meta = getPriceStatusMeta("PUBLISHED_ZERO", "0.00");
    expect(meta.label).toBe("Sem preço nesta UF");
    expect(meta.shortLabel).toBe("Sem preço UF");
  });

  it("U-032: buildRagContextForQuestions deduplica fontes repetidas", () => {
    const budget = createDemoBudget();
    const duplicatedBases = [DEMO_BASES[0], DEMO_BASES[0]];
    const { snippets } = buildRagContextForQuestions(
      ["Qual o custo da locacao de obra 99059?"],
      "search",
      budget,
      duplicatedBases,
      []
    );
    const keys = snippets.map((s) => `${s.source}::${s.code ?? ""}::${s.title ?? ""}`);
    expect(new Set(keys).size).toBe(keys.length);
  });
});
