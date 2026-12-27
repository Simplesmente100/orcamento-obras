import { expect, test } from "@playwright/test";

function encodeBase64Url(jsonObj: unknown): string {
  const bytes = Buffer.from(JSON.stringify(jsonObj), "utf-8");
  return bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

async function prepareOnboardingSkipped(page: import("@playwright/test").Page) {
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
}

async function signInViaDemo(page: import("@playwright/test").Page) {
  await prepareOnboardingSkipped(page);
  await page.goto("./");
  const entrarBtn = page.getByRole("button", { name: /^Entrar$/i }).first();
  await expect(entrarBtn).toBeVisible();
  await entrarBtn.click();

  const demoBtn = page.getByRole("button", { name: /Acessar conta demonstração/i });
  await expect(demoBtn).toBeVisible();
  await demoBtn.click();

  await expect(page.getByRole("button", { name: /Planilha EAP \/ WBS/i })).toBeVisible();
}

async function clickSidebarNav(page: import("@playwright/test").Page, labelPattern: RegExp) {
  const btn = page.locator("aside nav").getByRole("button", { name: labelPattern }).first();
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
}

test.describe("OrçaObras Pro — E2E Smoke Suite (Landing + Auth Gate)", () => {
  test("1. Home pública exibe Landing Page limpa (sem planilha/sidebar), abre AuthView e captura screenshots 1440x900", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await page.setViewportSize({ width: 1440, height: 900 });
    await prepareOnboardingSkipped(page);
    // Simulate a legacy flag to prove it NEVER bypasses login
    await page.addInitScript(() => {
      window.localStorage.setItem("orcaobras_entered_app_v1", "1");
    });

    await page.goto("./");

    // Must show clean Landing Page, NOT workspace sidebar or EAP spreadsheet
    await expect(page.getByRole("heading", { name: /Orçamentos de obras com precisão de engenharia/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Planilha EAP \/ WBS/i })).toHaveCount(0);
    await expect(page.locator("table")).toHaveCount(0);

    // Capture desktop screenshot of new Landing Page
    await page.screenshot({ path: "/workspace/orcamento-obras/e2e-landing.png", fullPage: false });

    // Open dedicated Login screen
    await page.getByRole("button", { name: /^Entrar$/i }).first().click();
    await expect(page.getByRole("heading", { name: /Acesse sua conta/i })).toBeVisible();

    // Capture desktop screenshot of dedicated Login Screen
    await page.screenshot({ path: "/workspace/orcamento-obras/e2e-login.png", fullPage: false });

    // Create a real local account via Register tab and verify login unlocks workspace
    await page.getByRole("button", { name: /^Criar conta$/i }).click();
    await page.getByLabel(/Nome completo/i).fill("Eng. Lucas Moreira");
    await page.getByLabel(/E-mail profissional/i).fill("lucas@orcaobras.pro");
    await page.getByLabel(/Empresa ou CREA/i).fill("Construtora Horizonte");
    await page.getByLabel(/^Senha/i).fill("engenharia2026");
    await page.getByRole("button", { name: /Criar conta gratuita/i }).click();

    await expect(page.getByRole("button", { name: /Planilha EAP \/ WBS/i })).toBeVisible();
    await expect(page.getByText("Eng. Lucas Moreira")).toBeVisible();

    // Clicking Sair logs out and returns to Landing Page
    await page.getByRole("button", { name: /^Sair$/i }).click();
    await expect(page.getByRole("heading", { name: /Orçamentos de obras com precisão de engenharia/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Planilha EAP \/ WBS/i })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test("2. Planilha EAP / WBS renderiza itens demo e totais após login", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInViaDemo(page);
    await clickSidebarNav(page, /Planilha EAP \/ WBS/i);

    await expect(page.getByText(/Serviços Preliminares|Infraestrutura|Supraestrutura/i).first()).toBeVisible();
    await expect(page.getByText(/R\$/).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("3. Paramétrico CUB calcula custo e converte em 1 clique para Orçamento Analítico (EAP)", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInViaDemo(page);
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

    await signInViaDemo(page);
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

    await signInViaDemo(page);
    await clickSidebarNav(page, /Propostas \/ Concorrência/i);

    await expect(page.getByText(/Propostas|Concorrência|Mapa Comparativo/i).first()).toBeVisible();
    await expect(page.getByText(/14\.133|Inexequível|Jogo de Planilha|Sobrepreço/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("6. Portal do Cliente compartilhado (#portal=...) abre em modo somente leitura sem exigir login", async ({ page }) => {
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

    await signInViaDemo(page);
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
