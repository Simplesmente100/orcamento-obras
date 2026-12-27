# Guia de Implantação Comercial — OrçaObras Pro SaaS

Este guia descreve como colocar a plataforma **OrçaObras Pro** em produção comercial com domínio próprio, HTTPS, PostgreSQL 16 multi-schema, cobrança via **Asaas (Pix/Boleto/Cartão)** ou **Stripe** e atualização mensal das bases oficiais.

## 1. Arquitetura em Produção

- **Frontend estático (React + Vite)**: pode continuar gratuito no GitHub Pages (apontando para a URL da API em **Conta, Nuvem & Equipe**) ou ser servido pelo container `frontend` (Nginx) no seu domínio próprio.
- **API FastAPI (`/backend`)**: autenticação JWT multi-tenant, RBAC, sincronização otimista de orçamentos, trilha de auditoria, webhooks de cobrança e consulta às bases oficiais.
- **PostgreSQL 16**:
  - Schema `public`: contas, organizações, membros, orçamentos na nuvem, trilha de auditoria e histórico de sincronização.
  - Um schema isolado por fonte oficial (`base_sinapi`, `base_seinfra_ce`, `base_sicro`, `base_orse`), preservando a regra de não misturar fontes.
- **Worker mensal (`backend/worker/sync_bases.py`)**: executa o `extrator_multi_bases_v1_1` (`bases-extract`), replica para PostgreSQL multi-schema e atualiza `catalog.json`.

## 2. Deploy Rápido com Docker Compose (VPS / Ubuntu)

```bash
cp .env.example .env
# Edite .env definindo POSTGRES_PASSWORD, ORCAOBRAS_JWT_SECRET, ASAAS_API_KEY e ORCAOBRAS_CORS_ORIGINS

docker compose up -d --build
# Para ativar também o worker mensal das bases:
docker compose --profile worker up -d
```

Verifique a saúde da API:
```bash
curl http://localhost:8000/api/health
```

## 3. Deploy em Railway ou Render

### Railway
1. Crie um projeto no Railway com um serviço **PostgreSQL 16**.
2. Adicione um serviço a partir do repositório GitHub `Simplesmente100/orcamento-obras` com **Root Directory** = `backend`.
3. Configure as variáveis de ambiente (`DATABASE_URL`, `ORCAOBRAS_JWT_SECRET`, `ORCAOBRAS_CORS_ORIGINS`, `ASAAS_API_KEY`, `ASAAS_WEBHOOK_TOKEN`).
4. O Railway detecta automaticamente `backend/Dockerfile` e publica com HTTPS automático.

### Render
1. Crie um **PostgreSQL** gerenciado e um **Web Service (Docker)** apontando para `backend/Dockerfile`.
2. Defina o Health Check Path como `/api/health`.
3. Configure seu domínio próprio (ex.: `api.seudominio.com.br`) com certificado TLS automático.

## 4. Domínio Próprio e HTTPS (Caddy ou Nginx + Certbot)

Em VPS própria com Caddy:
```caddyfile
app.seudominio.com.br {
    reverse_proxy localhost:8080
}
api.seudominio.com.br {
    reverse_proxy localhost:8000
}
```

## 5. Configuração de Webhooks de Cobrança

- **Asaas**: cadastre o webhook `https://api.seudominio.com.br/api/v1/billing/webhooks/asaas` enviando o cabeçalho `asaas-access-token` igual a `ASAAS_WEBHOOK_TOKEN`.
- **Stripe**: cadastre o webhook `https://api.seudominio.com.br/api/v1/billing/webhooks/stripe` para os eventos `checkout.session.completed`, `invoice.paid`, `invoice.payment_failed` e `customer.subscription.deleted`.

## 6. Atualização Mensal das Bases Oficiais

Para rodar manualmente uma atualização de competência:
```bash
cd backend
python -m worker.sync_bases --source sinapi --reference 2026-03 --input /pacotes/SINAPI_2026_03.zip --sync-sqlite-to-pg
```
