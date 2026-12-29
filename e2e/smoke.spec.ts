import { expect, test, type Page } from "@playwright/test";

function encodeBase64Url(jsonObj: unknown): string {
  const bytes = Buffer.from(JSON.stringify(jsonObj), "utf-8");
  return bytes.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function makeMockAuthResponse(overrides?: { fullName?: string; email?: string; orgName?: string }) {
  return {
    access_token: "e2e-mock-access-token",
    refresh_token: "e2e-mock-refresh-token",
    card_verification_mode: "MOCK_E2E",
    card_brand: "VISA",
    card_last4: "1111",
    user: {
      id: "user-e2e-1",
      email: overrides?.email ?? "lucas@orcaobras.pro",
      full_name: overrides?.fullName ?? "Eng. Lucas Moreira",
    },
    organization: {
      id: "org-e2e-1",
      name: overrides?.orgName ?? "Construtora Horizonte",
      plan_key: "PRO",
      subscription_status: "TRIALING",
      trial_ends_at: "2027-01-04T23:59:59Z",
      trial_days_remaining: 7,
      trial_expired: false,
    },
    role: "OWNER",
  };
}

async function mockBackendApi(page: Page) {
  await page.route("**/api/**", async (route) => {
    const req = route.request();
    const url = new URL(req.url());
    const path = url.pathname;
    const method = req.method().toUpperCase();

    if (path === "/api/health" || path.endsWith("/api/health")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          status: "ok",
          service: "orcaobras-api-mock",
          version: "e2e",
          database: { connected: true, dialect: "sqlite" },
          bases_catalog: { bases_count: 2, updated_at: "2026-12-28T00:00:00Z", storage_mode: "memory" },
        }),
      });
    }

    if (path.endsWith("/api/v1/auth/login") && method === "POST") {
      const body = req.postDataJSON?.() as { email?: string } | undefined;
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(makeMockAuthResponse({ email: body?.email })),
      });
    }

    if (path.endsWith("/api/v1/auth/register") && method === "POST") {
      const body = req.postDataJSON?.() as {
        email?: string;
        full_name?: string;
        organization_name?: string;
      } | undefined;
      return route.fulfill({
        status: 201,
        contentType: "application/json",
        body: JSON.stringify(
          makeMockAuthResponse({
            email: body?.email,
            fullName: body?.full_name,
            orgName: body?.organization_name,
          })
        ),
      });
    }

    if (path.endsWith("/api/v1/auth/me") || path.endsWith("/api/v1/auth/refresh")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify(makeMockAuthResponse()),
      });
    }

    if (path.endsWith("/api/v1/auth/logout")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
    }

    if (path.endsWith("/api/v1/budgets") && method === "GET") {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
    }

    if (path.includes("/api/v1/budgets") && (method === "POST" || method === "PUT" || method === "PATCH")) {
      return route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({ id: "budget-e2e-1", version: 1, updated_at: "2026-12-28T00:00:00Z" }),
      });
    }

    if (path.endsWith("/api/v1/team") || path.endsWith("/api/v1/audit-logs") || path.includes("/api/v1/bases")) {
      return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify([]) });
    }

    return route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ ok: true }) });
  });
}

async function prepareOnboardingSkipped(page: Page) {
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

async function signInWithMockBackend(page: Page) {
  await mockBackendApi(page);
  await prepareOnboardingSkipped(page);
  await page.goto("./");

  const entrarBtn = page.getByRole("button", { name: /^Entrar$/i }).first();
  await expect(entrarBtn).toBeVisible();
  await entrarBtn.click();

  await page.locator("#auth-login-email").fill("lucas@orcaobras.pro");
  await page.locator("#auth-login-pass").fill("engenharia2026");
  await page.getByRole("button", { name: /Entrar na minha conta/i }).click();

  await expect(page.getByRole("button", { name: /Planilha Orçamentária/i })).toBeVisible();
}

async function clickSidebarNav(page: Page, labelPattern: RegExp) {
  const btn = page.locator("aside nav").getByRole("button", { name: labelPattern }).first();
  await btn.scrollIntoViewIfNeeded();
  await btn.click();
}

test.describe("OrçaObras Pro — E2E Suite (Auth Mock + Fluxos Críticos)", () => {
  test("1. Home pública exibe Landing Page limpa (sem planilha/sidebar), abre AuthView, faz login/logout com mock local", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await mockBackendApi(page);
    await page.setViewportSize({ width: 1440, height: 900 });
    await prepareOnboardingSkipped(page);
    await page.addInitScript(() => {
      window.localStorage.setItem("orcaobras_entered_app_v1", "1");
    });

    await page.goto("./");

    await expect(page.getByRole("heading", { name: /Orçamentos de obras com precisão de engenharia/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Planilha Orçamentária/i })).toHaveCount(0);
    await expect(page.locator("table")).toHaveCount(0);

    await page.getByRole("button", { name: /^Entrar$/i }).first().click();
    await expect(page.locator("#auth-login-email")).toBeVisible();

    await page.locator("#auth-login-email").fill("lucas@orcaobras.pro");
    await page.locator("#auth-login-pass").fill("engenharia2026");
    await page.getByRole("button", { name: /Entrar na minha conta/i }).click();

    await expect(page.getByRole("button", { name: /Planilha Orçamentária/i })).toBeVisible();
    await expect(page.getByText("Eng. Lucas Moreira")).toBeVisible();

    await page.getByRole("button", { name: /^Sair$/i }).click();
    await expect(page.getByRole("heading", { name: /Orçamentos de obras com precisão de engenharia/i })).toBeVisible();
    await expect(page.getByRole("button", { name: /Planilha Orçamentária/i })).toHaveCount(0);
    expect(pageErrors).toEqual([]);
  });

  test("2. Planilha EAP / WBS renderiza itens demo e totais após login", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Planilha Orçamentária/i);

    await expect(page.getByText(/Serviços Preliminares|Infraestrutura|Supraestrutura/i).first()).toBeVisible();
    await expect(page.getByText(/R\$/).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("3. Paramétrico CUB calcula custo e converte em 1 clique para Orçamento Analítico (EAP)", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Paramétrico CUB/i);

    await expect(page.getByRole("heading", { name: /Paramétrico.*CUB/i })).toBeVisible();
    await expect(page.getByText(/R\$/).first()).toBeVisible();

    await page.getByRole("button", { name: /Gerar Orçamento Analítico \(EAP\)/i }).click();
    await expect(page.getByText(/CUB|Planilha|Serviços Preliminares/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("4. Valor Agregado renderiza KPIs CPI/SPI e Curva S", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Valor Agregado/i);

    await expect(page.getByText(/Análise de Valor Agregado/i)).toBeVisible();
    await expect(page.getByText(/IDC \(CPI\)|CPI/i).first()).toBeVisible();
    await expect(page.getByText(/IDP \(SPI\)|SPI/i).first()).toBeVisible();
    await expect(page.getByText(/Curva S|Projeção/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("5. Propostas / Concorrência renderiza propostas demo e alertas da Lei 14.133/2021", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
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

    await signInWithMockBackend(page);
    const themeBtn = page.getByRole("button", { name: /Alternar tema claro ou escuro/i });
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

  test("8. BDI & Encargos exibe fórmula TCU (Acórdão 2622/2013) e componentes", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /BDI/i);

    await expect(page.getByText(/2622\/2013|BDI/i).first()).toBeVisible();
    await expect(page.getByText(/Administração Central|Lucro|Tributos/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("9. Curva ABC exibe classificação de itens/insumos (Classes A, B, C)", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Curva ABC/i);

    await expect(page.getByText(/Curva ABC/i).first()).toBeVisible();
    await expect(page.getByText(/Classe A|Faixa A|Acumulado/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("10. Cronograma Físico-Financeiro renderiza distribuição mensal e totais", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Cronograma/i);

    await expect(page.getByText(/Cronograma/i).first()).toBeVisible();
    await expect(page.getByText(/Mês 1|Mês|Total/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("11. Medições (Boletins) renderiza controle de medição de obra", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Medições/i);

    await expect(page.getByText(/Medição|Boletim/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("12. Auditoria Automática renderiza verificações de integridade do orçamento", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Auditoria/i);

    await expect(page.getByText(/Auditoria/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("13. Bases de Dados renderiza catálogo sem erros de página", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Bases de Dados/i);

    await expect(page.getByText(/Bases|SINAPI|Catálogo/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("14. Composições renderiza lista analítica de composições", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Composições/i);

    await expect(page.getByText(/Composições|CPU|Analític/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("15. Integridade & Rastreabilidade renderiza verificações de preços e fontes", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Integridade/i);

    await expect(page.getByText(/Integridade|Rastreabilidade|Confiabilidade/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("16. Diário de Obra renderiza registros e controles de campo", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Diário de Obra|RDO/i);

    await expect(page.getByText(/Diário de Obra|RDO/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("17. Compras / Suprimentos renderiza requisições e cotações", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Compras/i);

    await expect(page.getByText(/Compras|Suprimentos|Cotação/i).first()).toBeVisible();
    expect(pageErrors).toEqual([]);
  });

  test("18. Assistente Técnico renderiza sem erros e página respeita Content-Security-Policy (0 violações)", async ({ page }) => {
    const pageErrors: string[] = [];
    const cspViolations: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(err.message));
    await page.addInitScript(() => {
      (window as unknown as { __cspViolations?: string[] }).__cspViolations = [];
      document.addEventListener("securitypolicyviolation", (ev) => {
        (window as unknown as { __cspViolations?: string[] }).__cspViolations?.push(
          ev.violatedDirective + ": " + ev.blockedURI
        );
      });
    });

    await signInWithMockBackend(page);
    await clickSidebarNav(page, /Assistente/i);

    await expect(page.getByText(/Assistente/i).first()).toBeVisible();
    const collected = await page.evaluate(
      () => (window as unknown as { __cspViolations?: string[] }).__cspViolations ?? []
    );
    cspViolations.push(...collected);
    expect(cspViolations).toEqual([]);
    expect(pageErrors).toEqual([]);
  });

  test("19. Celular (390px): Relatórios e Diário de Obra não estouram largura horizontal (U-021, U-041)", async ({ page }) => {
    await signInWithMockBackend(page);
    await page.setViewportSize({ width: 390, height: 844 });

    await page.getByRole("button", { name: /Abrir menu/i }).click();
    await page.getByRole("button", { name: /Relatórios/i }).first().click();
    await expect(page.getByText(/Identificação da Obra/i).first()).toBeVisible();
    const relScrollW = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(relScrollW).toBeLessThanOrEqual(392);

    await page.getByRole("button", { name: /Abrir menu/i }).click();
    await page.getByRole("button", { name: /Diário de Obra/i }).first().click();
    await expect(page.getByText(/Diário de Obras Digital/i)).toBeVisible();
    const rdoScrollW = await page.evaluate(() => document.documentElement.scrollWidth);
    expect(rdoScrollW).toBeLessThanOrEqual(392);
  });
});
