import { test, expect } from "@playwright/test";

test.describe("Responsividade 360px e PWA (A2-RESP-001 / A2-PWA-001)", () => {
  test("Landing sem overflow horizontal em 360px", async ({ page }) => {
    await page.setViewportSize({ width: 360, height: 800 });
    await page.goto("/");
    await page.waitForTimeout(400);

    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));

    expect(metrics.scrollWidth).toBeLessThanOrEqual(metrics.innerWidth);
  });

  test("Service Worker disponível com CACHE_VERSION versionada", async ({ request }) => {
    const res = await request.get("/orcamento-obras/sw.js");
    expect(res.ok()).toBeTruthy();
    const text = await res.text();
    expect(text).toMatch(/const CACHE_VERSION\s*=\s*"orcaobras-[^"]+";/);
  });
});
