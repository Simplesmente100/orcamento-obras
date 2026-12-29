import { test, expect } from "@playwright/test";
import axe from "axe-core";

const AXE_SOURCE = axe.source;

async function assertNoSeriousA11yViolations(
  page: import("@playwright/test").Page,
  screenName: string
) {
  await page.addScriptTag({ content: AXE_SOURCE });
  const results = await page.evaluate(async () => {
    // @ts-expect-error axe injected globally via addScriptTag
    return await window.axe.run(document, {
      runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21aa"] },
    });
  });

  const blocking = results.violations.filter(
    (v: { impact?: string }) => v.impact === "critical" || v.impact === "serious"
  );

  if (blocking.length > 0) {
    const summary = blocking
      .map(
        (v: { id: string; impact: string; nodes: { html: string }[] }) =>
          `[${v.impact}] ${v.id} (${v.nodes.length}): ${v.nodes[0]?.html?.slice(0, 120) ?? ""}`
      )
      .join("\n");
    throw new Error(`Violações axe-core critical/serious em ${screenName}:\n${summary}`);
  }
  expect(blocking).toEqual([]);
}

test.describe("Acessibilidade WCAG 2.1 AA (axe-core)", () => {
  test("Landing e AuthView sem violações critical/serious", async ({ page }) => {
    await page.goto("/");
    await page.waitForTimeout(400);
    await assertNoSeriousA11yViolations(page, "Landing");

    const loginBtn = page.getByRole("button", { name: /^Entrar$/i }).first();
    if (await loginBtn.isVisible()) {
      await loginBtn.click();
      await page.waitForTimeout(400);
      await assertNoSeriousA11yViolations(page, "AuthView");
    }
  });

  test("Telas principais do workspace sem violações critical/serious", async ({ page }) => {
    await page.addInitScript(() => {
      localStorage.setItem(
        "orcaobras_auth_session_v1",
        JSON.stringify({
          id: "usr-a11y",
          name: "Eng. Acessibilidade",
          email: "a11y@orcaobras.pro",
          company: "Construtora Teste",
          role: "admin",
          plan: "premium",
          token: "demo-token",
        })
      );
      localStorage.setItem("orcaobras_onboarding_done_v1", "true");
    });

    await page.goto("/");
    await page.waitForTimeout(600);

    const tabs: Array<[string, RegExp]> = [
      ["Planilha EAP", /Planilha EAP/i],
      ["BDI", /BDI/i],
      ["Curva ABC", /Curva ABC/i],
      ["Cronograma", /Cronograma/i],
      ["Medições", /Mediç/i],
      ["Auditoria", /Auditoria/i],
      ["Bases", /Bases/i],
    ];

    for (const [name, pattern] of tabs) {
      const btn = page.getByRole("button", { name: pattern }).first();
      if (await btn.isVisible()) {
        await btn.click();
        await page.waitForTimeout(450);
        await assertNoSeriousA11yViolations(page, name);
      }
    }
  });
});
