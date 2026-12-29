import { beforeEach, describe, expect, it, vi } from "vitest";
import { clearCloudBaseHydratorCache, hydrateBudgetBasesFromCloud } from "../cloudBaseHydrator";
import { runAutoAudit } from "../autoAudit";
import { calculateAbcInputs } from "../curvaAbc";
import { createDemoBudget } from "../../data/demoBudget";
import type { Budget, PriceBaseDataset } from "../../types";

describe("Grupo 2B — Hidratação SINAPI oficial da nuvem (U-006, U-016)", () => {
  beforeEach(() => {
    clearCloudBaseHydratorCache();
  });

  it("U-006 & U-016: hidrata composição SINAPI da nuvem e decompõe insumos na Curva ABC sem falso positivo na Auditoria", async () => {
    const budget: Budget = {
      ...createDemoBudget(),
      stages: [
        {
          id: "st-cloud",
          parentId: null,
          name: "Alvenaria",
          order: 1,
          items: [
            {
              id: "it-cloud-1",
              kind: "COMPOSICAO",
              source_key: "sinapi",
              reference_key: "2026-11|BR|ALL",
              region: "CE",
              regime: "SEM_DESONERACAO",
              code: "103328",
              description: "ALVENARIA DE VEDAÇÃO DE BLOCOS CERÂMICOS",
              unit: "M2",
              quantity: "10",
              baseUnitPrice: "85.00",
              priceStatus: "AVAILABLE",
              manualUnitPrice: null,
              useDifferentiatedBdi: false,
              category: "PAREDES",
            },
          ],
        },
      ],
    };

    const emptyLocalBases: PriceBaseDataset[] = [];

    const mockFetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/compositions/103328/items")) {
        return new Response(
          JSON.stringify({
            items: [
              {
                item_type: "INSUMO",
                item_code: "37395",
                description: "BLOCO CERÂMICO 9X19X19",
                unit: "UN",
                coefficient: "25",
                unit_price: "2.00",
                category: "MATERIAL",
              },
              {
                item_type: "INSUMO",
                item_code: "4750",
                description: "PEDREIRO COM ENCARGOS",
                unit: "H",
                coefficient: "1.0",
                unit_price: "35.00",
                category: "MAO_DE_OBRA",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/compositions?")) {
        return new Response(
          JSON.stringify({
            results: [
              {
                code: "103328",
                description: "ALVENARIA DE VEDAÇÃO DE BLOCOS CERÂMICOS",
                unit: "M2",
                category: "PAREDES",
                base_unit_cost: "85.00",
                price_status: "AVAILABLE",
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(JSON.stringify({ results: [] }), { status: 200 });
    }) as unknown as typeof fetch;

    const hydrated = await hydrateBudgetBasesFromCloud(budget, emptyLocalBases, {
      baseUrl: "https://api.example.test",
      token: "token-ok",
      fetcher: mockFetch,
    });

    expect(hydrated.usingCloudOfficial).toBe(true);
    expect(hydrated.cloudHydratedCount).toBeGreaterThanOrEqual(2);

    // U-006: Auditoria não acusa composição incompleta nem preço divergente quando bate com a SINAPI oficial
    const audit = runAutoAudit(budget, hydrated.bases, { thresholdPercent: 10 });
    expect(audit.findings.filter((f) => f.category === "COMPOSICAO_INCOMPLETA")).toHaveLength(0);
    expect(audit.findings.filter((f) => f.category === "PRECO_ACIMA" || f.category === "PRECO_ABAIXO")).toHaveLength(0);

    // U-016: Curva ABC de insumos decompõe a composição 103328 em seus 2 insumos reais (500 + 350 = 850)
    const abc = calculateAbcInputs(budget, hydrated.bases);
    expect(abc.rows.map((r) => r.code).sort()).toEqual(["37395", "4750"]);
    expect(abc.totalCost.toFixed(2)).toBe("850.00");
  });
});
