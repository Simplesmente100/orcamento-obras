# OrçaObras Pro — Orçamentação de Obras e Engenharia de Custos

Aplicação web comercial de orçamentação de obras em Português (pt-BR), inspirada no **OrçaFácil / OrçaFascio** e **Seobras2**, integrada ao esquema canônico do [`extrator-multi-bases`](https://github.com/Simplesmente100/extrator-multi-bases) (`extrator_multi_bases_v1_1`).

## Funcionalidades Principais

- **Dashboard Executivo**: KPIs de obras, valor global orçado, média R$/m², bases carregadas e resumo por etapas.
- **Gestão de Obras / Orçamentos**: Criação, edição, duplicação, exclusão, busca e backup/restauração em JSON.
- **Planilha Orçamentária (EAP / WBS)**: Etapas e subetapas hierárquicas (`1`, `1.1`, `1.1.1`), busca por fonte/referência/UF/regime, preço manual, BDI padrão vs diferenciado por item e cálculos exatos com `Decimal.js`.
- **Composições Analíticas (CPU) & Base Própria**: Exploração analítica de `composition_items`, clonagem de composições oficiais para a Base Própria e criação de insumos/composições próprias.
- **Calculadora de BDI (Acórdão TCU nº 2.622/2013)**: Fórmula oficial do TCU, presets por tipologia de obra, indicador visual de conformidade com os quartis (Q1, Médio, Q3), BDI padrão e diferenciado.
- **Encargos Sociais**: Grupos A, B, C e D (Horista e Mensalista) com presets Desonerado e Não Desonerado.
- **Curva ABC (Insumos e Serviços)**: Explosão analítica real dos insumos das composições + gráfico de Pareto interativo (Recharts) e exportação Excel.
- **Cronograma Físico-Financeiro**: Grade etapas × meses com validação de 100%, preenchimento automático (Linear e Curva S) e gráfico Curva S.
- **Medições de Obra (Boletim de Medição)**: Lançamento sequencial de medições, saldo a medir e comparativo Previsto × Realizado.
- **Relatórios e Exportação**: Exportação Excel (`.xlsx`) com 8 abas (Resumo, Sintético, Analítico, Curva ABC Insumos, Curva ABC Serviços, Cronograma, BDI, Medições) e impressão/PDF pronta com cabeçalho e logo da empresa.

## Como importar bancos `.sqlite` do `extrator_multi_bases_v1_1`

1. Execute o extrator no repositório `extrator-multi-bases` para gerar os arquivos `.sqlite` (ex.: `output/bases/sinapi.sqlite`, `output/bases/seinfra_ce.sqlite`) e `output/bases/catalog.json`.
2. No site, abra o menu **Bases de Dados**.
3. Clique em **Selecionar arquivo .sqlite** e escolha o banco gerado.
4. O arquivo é lido localmente no navegador via **SQLite WebAssembly (`sql.js`)** e salvo em **IndexedDB**, mantendo os dados disponíveis mesmo após recarregar a página.

> **Integridade dos dados**: `code` e `item_code` são sempre strings; valores monetários e coeficientes usam `Decimal.js`; `price_status` (`AVAILABLE`, `PUBLISHED_ZERO`, `SEM_CUSTO`, `MISSING`) é sempre exibido de forma distinta; cada `source_key` permanece isolado sem mesclagem automática.

## Desenvolvimento Local

```bash
npm install
npm test
npm run dev
```

## Modo Servidor (Backend FastAPI Opcional)

Para bancos completos muito grandes, consulte [`backend/README.md`](./backend/README.md) para subir o servidor FastAPI com as rotas `/api/bases`.

## Segurança de Pagamentos e PCI-DSS (A-SEC-002)

### Mitigações ativas (sem chaves de gateway configuradas)
- **Zero persistência de PAN/CVV:** o número do cartão e o CVV existem apenas em memória durante a requisição de cadastro, sendo descartados imediatamente em bloco `finally` no backend (`backend/app/routers/auth.py`) e limpos do estado React após o envio (`src/components/AuthView.tsx`). Apenas um fingerprint HMAC-SHA256, bandeira e últimos 4 dígitos são armazenados.
- **Sanitização de erros, logs e Sentry (A-SEC-001):** handlers globais de `RequestValidationError` (422) e exceções (500), além do `before_send` do Sentry, removem `input` e mascaram campos sensíveis (`card_*`, `password`, `cpf`, `phone`, `token`).
- **HTTPS obrigatório e cabeçalhos de segurança:** envio de dados de cartão é bloqueado fora de HTTPS em produção (frontend e backend), com `Strict-Transport-Security` e `Cache-Control: no-store` nas rotas de autenticação.
- **Campos de formulário:** atributos `autoComplete` padronizados (`cc-name`, `cc-number`, `cc-exp`, `cc-csc`).

### Passo a passo para fechar definitivamente A-SEC-002 (tokenização no navegador — PCI SAQ-A)
Assim que a chave do gateway (**Asaas**) estiver provisionada:
1. Configure na Vercel (`orcaobras-api`): `ASAAS_API_KEY` e `ASAAS_WEBHOOK_TOKEN`. O Asaas processa cartão, Pix (qualquer valor) e boleto.
2. Para eliminar o trânsito de PAN/CVV pela API própria, a tokenização do cartão deve ocorrer no navegador ou em uma página de pagamento hospedada pelo Asaas, enviando ao backend apenas o token do cartão.
3. No backend (`backend/app/routers/auth.py`), torne o token do cartão do Asaas obrigatório em produção e remova os campos `card_number` e `card_cvv` de `RegisterInput`, eliminando totalmente o trânsito de PAN/CVV pela API própria.

## E-mail Transacional — Resend / SMTP (A2-INFRA-001)

A API já possui suporte pronto a **Resend** (HTTP API) e **SMTP** em `backend/app/email_service.py`. Sem credenciais configuradas, o servidor opera em modo `dev` (fila/log local) e a tela de recuperação de senha exibe um aviso claro ao usuário.

Para ativar o envio real de e-mails (recuperação de senha, verificação e convites de equipe) na Vercel (`orcaobras-api`):
1. Crie uma chave em [resend.com](https://resend.com) e valide o domínio remetente.
2. Configure na Vercel (`Environment Variables` — Production):
   - `RESEND_API_KEY=re_...`
   - `EMAIL_FROM="OrçaObras Pro <no-reply@seu-dominio.com.br>"`
   *(Alternativa SMTP: `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `EMAIL_FROM`.)*
3. Faça redeploy e confirme em `GET /api/health` que `"email_provider": "resend"` (ou `"smtp"`).

## Probes de Saúde e Testes Cross-Browser (A2-INFRA-002 / A2-COMPAT-001)

- `/healthz` é mantido propositalmente leve (sem I/O de banco/disco) como *liveness probe*; use `/readyz` para *readiness* (banco, revisão Alembic e storage) e `/api/health` para diagnóstico completo (incluindo hidratação da base SINAPI).
- Para rodar a suíte E2E também em Firefox e WebKit após instalar os binários (`npx playwright install firefox webkit`), execute:
  ```bash
  PLAYWRIGHT_CROSS_BROWSER=1 npx playwright test
  ```

## Plano e assinatura

- Plano pago único **Premium**, com teste grátis de 7 dias. O plano Empresa foi descontinuado.
- Preço-base: R$ 60,00/mês ou R$ 600,00/ano. O valor cobrado em cada forma de pagamento (Pix, cartão de crédito à vista ou boleto) é calculado pelo backend em `backend/app/pricing.py` e publicado em `GET /api/v1/billing/plans` (`prices_by_method`). Todos os pagamentos passam pelo Asaas.
- Variáveis opcionais para ajustar a tabela: `PLAN_BASE_PRICE_MONTHLY`, `PLAN_BASE_PRICE_ANNUAL`, `ASAAS_COST_PIX_FIXED`, `ASAAS_COST_PIX_PERCENT`, `ASAAS_COST_BOLETO_FIXED`, `ASAAS_COST_BOLETO_PERCENT`, `ASAAS_COST_CARD_FIXED`, `ASAAS_COST_CARD_PERCENT`.
