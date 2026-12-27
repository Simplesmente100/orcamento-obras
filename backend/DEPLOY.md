# Guia de Deploy em Produção — OrçaObras Pro SaaS

O backend FastAPI (`backend/`) já inclui:
- **Migrações automáticas Alembic** (`alembic upgrade head`) via `entrypoint.sh` compatíveis com PostgreSQL 16 e SQLite.
- **Pré-carga automática das bases SINAPI e SEINFRA-CE** (`worker.seed_cloud_bases`) quando `catalog.json` ainda não existe.
- **Storage S3 / Cloudflare R2** para fotos comprimidas do RDO (`/api/v1/media/upload`), com fallback automático em disco local (`MEDIA_LOCAL_DIR`).
- **E-mail transacional** via Resend (`EMAIL_PROVIDER=resend`), SMTP (`EMAIL_PROVIDER=smtp`) ou captura local (`EMAIL_PROVIDER=dev`).

---

## 1. Deploy em 1 Clique no Render.com (`render.yaml`)

1. Acesse [Render Dashboard](https://dashboard.render.com/) -> **New +** -> **Blueprint**.
2. Selecione o repositório `Simplesmente100/orcamento-obras`.
3. O Render lerá automaticamente o arquivo `render.yaml` na raiz e criará:
   - Banco gerenciado **PostgreSQL** (`orcaobras-db`)
   - Serviço Web Docker **FastAPI** (`orcaobras-api`) com health check em `/api/health`
4. Configure os secrets opcionais no painel do serviço:
   - `RESEND_API_KEY` (para envio real de convites e recuperação de senha)
   - `S3_BUCKET`, `S3_ENDPOINT_URL`, `S3_ACCESS_KEY_ID`, `S3_SECRET_ACCESS_KEY` (Cloudflare R2 ou AWS S3)
   - `ASAAS_API_KEY` / `STRIPE_SECRET_KEY` (cobrança recorrente)
5. Após o deploy, informe a URL `https://orcaobras-api.onrender.com` na tela **Conta & Equipe** do app.

---

## 2. Deploy no Fly.io (`backend/fly.toml`)

```bash
cd backend
fly launch --copy-config --no-deploy
fly volumes create orcaobras_data --region gru --size 1
fly postgres create --name orcaobras-pg --region gru
fly postgres attach orcaobras-pg
fly secrets set \
  ORCAOBRAS_JWT_SECRET="$(openssl rand -hex 32)" \
  RESEND_API_KEY="re_..." \
  S3_BUCKET="orcaobras-media" \
  S3_ENDPOINT_URL="https://<account>.r2.cloudflarestorage.com" \
  S3_ACCESS_KEY_ID="..." \
  S3_SECRET_ACCESS_KEY="..."
fly deploy
```

---

## 3. Deploy em VPS Própria com Docker Compose

```bash
cp .env.example .env  # opcional: defina ORCAOBRAS_JWT_SECRET, RESEND_API_KEY, S3_*
docker compose up -d --build
# Verificar saúde, migrações e catálogo de bases:
curl http://localhost:8000/api/health
curl http://localhost:8000/api/bases/catalog/status
```

O container `api` executa `alembic upgrade head` e semeia `/data/bases` automaticamente no boot. Para ativar o worker mensal de atualização das bases oficiais:

```bash
docker compose --profile worker up -d
```
