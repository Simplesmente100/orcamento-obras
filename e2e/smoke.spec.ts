import { expect, test } from "@playwright/test";

function encodeBase64Url(jsonObj: unknown): string {
  const bytes = Buffer.from(JSON.stringify(jsonObj), "utf-8");
  return bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function enterAppFromLanding(page: import("@playwright/test").Page) {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      "orcaobras_onboarding_v1",
      JSON.stringify({
        wizardCompleted: true,
        wizardSkipped: true,
        checklistDismissed: true,
        checklistCollapsed: true,
        completedActions: {},
      })
    );
  });
  await page.goto("./");
  const enterBtn = page.getByRole("button", { name: /Abrir App Grátis|Testar Plataforma Agora/i }).first();
  await expect(enterBtn).toBeVisible();
  await enterBtn.click();
  await expect(page.getByRole("button", { name: /Planilha EAP \/ WBS/i })).toBeVisible();
}

async function clickSidebarNav(page: import("@playwright/test").Page, labelPattern: RegExp) {
  const btn = page.locator("aside nav").getByRole("button", { name: labelPattern }).first();
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
}

test.describe("OrçaObras Pro — E2E Smoke Suite (Sprint 6C)", () => {
  test("1. Landing Page comercial renderiza e entra no app com 0 erros não capturados", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await enterAppFromLanding(page);
    await expect(page.getByText(/Resumo por Etapa|Dashboard/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("2. Planilha EAP / WBS renderiza itens demo e totais", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await enterAppFromLanding(page);
    await clickSidebarNav(page, /Planilha EAP \/ WBS/i);

    await expect(page.getByText(/Serviços Preliminares|Infraestrutura|Supraestrutura/i).first()).toBeVisible();
    await expect(page.getByText(/R\$/).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("3. Paramétrico CUB calcula custo e converte em 1 clique para Orçamento Analítico (EAP)", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await enterAppFromLanding(page);
    await clickSidebarNav(page, /Paramétrico CUB/i);

    await expect(page.getByRole("heading", { name: /Paramétrico.*CUB/i })).toBeVisible();
    await expect(page.getByText(/R\$/).first()).toBeVisible();

    await page.getByRole("button", { name: /Gerar Orçamento Analítico \(EAP\)/i }).click();
    await expect(page.getByText(/CUB|Planilha|Serviços Preliminares/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("4. Valor Agregado (EVM) renderiza KPIs CPI/SPI e Curva S", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await enterAppFromLanding(page);
    await clickSidebarNav(page, /Valor Agregado \(EVM\)/i);

    await expect(page.getByText(/Análise de Valor Agregado \(EVM\)/i)).toBeVisible();
    await expect(page.getByText(/IDC \(CPI\)|CPI/i).first()).toBeVisible();
    await expect(page.getByText(/IDP \(SPI\)|SPI/i).first()).toBeVisible();
    await expect(page.getByText(/Curva S|Projeção/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("5. Propostas / Concorrência renderiza propostas demo e alertas da Lei 14.133/2021", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await enterAppFromLanding(page);
    await clickSidebarNav(page, /Propostas \/ Concorrência/i);

    await expect(page.getByText(/Propostas|Concorrência|Mapa Comparativo/i).first()).toBeVisible();
    await expect(page.getByText(/14\.133|Inexequível|Jogo de Planilha|Sobrepreço/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("6. Portal do Cliente compartilhado (#portal=...) abre em modo somente leitura sem vazar BDI interno", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    const snapshot = {
      v: 1,
      generatedAt: "2026-12-27T18:00:00.000Z",
      hideInternalCosts: true,
      companyName: "Construtora Horizonte Ltda",
      companyCity: "Fortaleza/CE",
      project: {
        name: "Residencial Beira Mar — Torre A",
        client: "Incorporadora Atlântico",
        cityUf: "Fortaleza / CE",
        areaM2: "1.200,00",
        responsavelTecnico: "Eng. Lucas Moreira",
        creaCau: "CREA-CE 123456-D",
        dataBase: "SINAPI 2026-10 (CE)",
      },
      kpis: {
        contracted: 1250000,
        measured: 531250,
        remaining: 718750,
        progressPct: 42.5,
        costPerM2: 1041.67,
      },
      curve: [
        { m: 1, p: 250000, a: 230000 },
        { m: 2, p: 550000, a: 531250 },
      ],
      stages: [
        { c: "1", n: "Serviços Preliminares", t: 150000, m: 150000, p: 100 },
        { c: "2", n: "Estrutura", t: 600000, m: 360000, p: 60 },
        { c: "3", n: "Acabamentos", t: 500000, m: 21250, p: 4.25 },
      ],
      bulletins: [
        { num: 1, title: "1ª Medição", date: "2026-11-30", val: 531250, pct: 42.5 },
      ],
      rdos: [],
    };

    const token = encodeBase64Url(snapshot);
    await page.goto("./#portal=" + token);

    await expect(page.getByText("Residencial Beira Mar — Torre A")).toBeVisible();
    await expect(page.getByText(/Portal Executivo do Cliente/i)).toBeVisible();
    await expect(page.getByText("R$ 1.250.000,00")).toBeVisible();
    await expect(page.getByText(/BDI Padrão:/i)).toHaveCount(0);
    await expect(page.getByText(/Custo Direto \(s\/ BDI\)/i)).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test("7. Alternador de tema (Dark Mode) alterna a classe dark no documento", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await enterAppFromLanding(page);
    const themeBtn = page.getByRole("button", { name: "Alternar tema", exact: true });
    await expect(themeBtn).toBeVisible();

    const initialDark = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    await themeBtn.click();
    let afterClick = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    if (afterClick === initialDark) {
      await themeBtn.click();
      afterClick = await page.evaluate(() => document.documentElement.classList.contains("dark"));
    }
    expect(afterClick).not.toBe(initialDark);
    expect(pageErrors).toEqual([]);
  });
});
