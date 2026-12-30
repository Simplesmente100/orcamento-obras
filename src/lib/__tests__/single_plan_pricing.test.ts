import { describe, expect, it } from "vitest";
import { COMMERCIAL_PLANS, DEFAULT_PRICES_BY_METHOD, SAAS_PLANS, checkPlanQuotas } from "../saasEngine";
import { fetchPlanPrices } from "../planPricing";

describe("Plano único Premium", () => {
  it("expõe apenas o plano Premium com os limites mais amplos", () => {
    expect(COMMERCIAL_PLANS.map((p) => p.key)).toEqual(["PREMIUM"]);
    expect(SAAS_PLANS.PREMIUM.priceMonthlyBrl).toBe(60);
    expect(SAAS_PLANS.PREMIUM.priceAnnualBrl).toBe(600);
    for (const key of ["PREMIUM", "PRO", "EMPRESA"] as const) {
      expect(SAAS_PLANS[key].maxBudgets).toBe(500);
      expect(SAAS_PLANS[key].maxMembers).toBe(100);
    }
    const usage = checkPlanQuotas("PREMIUM", { budgetsCount: 60, membersCount: 20, importedBasesCount: 30 });
    expect(usage.canCreateBudget).toBe(true);
    expect(usage.canInviteMember).toBe(true);
  });

  it("tem preço de referência por forma de pagamento", () => {
    expect(DEFAULT_PRICES_BY_METHOD.MONTHLY).toEqual({ PIX: 60, CREDIT_CARD: 62.36, BOLETO: 61.99 });
    expect(DEFAULT_PRICES_BY_METHOD.ANNUAL).toEqual({ PIX: 600, CREDIT_CARD: 619, BOLETO: 601.99 });
  });

  it("usa a tabela da API quando disponível e ignora respostas sem ela", async () => {
    const original = globalThis.fetch;
    try {
      globalThis.fetch = (async () =>
        new Response(
          JSON.stringify({
            plans: [
              {
                key: "PREMIUM",
                prices_by_method: {
                  MONTHLY: { PIX: "60.00", CREDIT_CARD: "62.36", BOLETO: "61.99" },
                  ANNUAL: { PIX: "600.00", CREDIT_CARD: "619.00", BOLETO: "601.99" },
                },
              },
            ],
          }),
          { status: 200 }
        )) as typeof fetch;
      expect((await fetchPlanPrices("https://api.example"))?.ANNUAL.CREDIT_CARD).toBe(619);

      globalThis.fetch = (async () =>
        new Response(JSON.stringify({ plans: [{ key: "PREMIUM" }] }), { status: 200 })) as typeof fetch;
      expect(await fetchPlanPrices("https://api.example")).toBeNull();
    } finally {
      globalThis.fetch = original;
    }
  });
});
