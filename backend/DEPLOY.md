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
   - `ASAAS_API_KEY` (cobrança recorrente: cartão, Pix e boleto)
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


---

## Operações de Produção — Sprint B3 (Worker, Backups, Restore e Carga)

### 1. Worker Assíncrono de Jobs (Redis)
Para processar exportações Excel/CSV/JSON (`POST /api/v1/jobs/export`) e importações server-side (`POST /api/v1/jobs/import`) fora do ciclo HTTP:
```bash
python -m worker.queue
```
- No `docker-compose.yml`, o serviço `worker` sobe automaticamente junto com `api`, `postgres` e `redis`.
- No `render.yaml`, o serviço `orcaobras-worker` roda continuamente consumindo `BRPOP orcaobras:jobs`, e o cron `orcaobras-monthly-sync-maintenance` executa mensalmente o sync das bases e o expurgo de `audit_logs` (`python -m worker.maintenance --purge-audit-logs`).

### 2. Backups Automatizados e PITR (Point-in-Time Recovery)
- **PITR**: habilite Point-in-Time Recovery no provedor gerenciado de PostgreSQL (Render Pro / Supabase / RDS / Neon) com janela mínima de 7 dias.
- **Backup diário lógico (`pg_dump`)**: agende via cron (ex.: `0 2 * * *`) o script `backend/scripts/backup_postgres.sh`:
```bash
DATABASE_URL="postgresql://orcaobras:SENHA@host:5432/orcaobras" \
S3_BACKUP_BUCKET="orcaobras-backups" \
BACKUP_RETENTION_DAYS=14 \
./backend/scripts/backup_postgres.sh
```
O script gera arquivo `.dump` em formato custom, grava checksum `.sha256`, envia para S3/R2 (quando `S3_BACKUP_BUCKET` está definido) e remove backups locais mais antigos que `BACKUP_RETENTION_DAYS`.

### 3. Simulado Mensal de Restauração (Restore Drill)
Uma vez por mês, valide o último backup restaurando em um banco temporário descartável:
```bash
PGHOST=127.0.0.1 PGPORT=5432 PGUSER=orcaobras PGPASSWORD=SENHA \
./backend/scripts/test_restore.sh /var/backups/orcaobras/orcaobras_YYYYMMDDTHHMMSSZ.dump
```
O script valida o SHA-256, cria um banco temporário, executa `pg_restore`, confere `alembic current` e a contagem de `organizations`, `users` e `cloud_budgets`, e apaga o banco temporário ao final.

### 4. Testes de Carga (k6 e Locust)
- **k6** (meta p95 < 250ms, taxa de erro < 1%):
```bash
BASE_URL=http://127.0.0.1:8000 k6 run backend/loadtests/k6_smoke.js
```
- **Locust**:
```bash
locust -f backend/loadtests/locustfile.py --host=http://127.0.0.1:8000
```

## Plano único e tabela de preços

O produto tem um plano pago único (Premium): preço-base de R$ 60,00/mês ou R$ 600,00/ano, com teste grátis de 7 dias. O backend calcula o valor de cada forma de pagamento em `app/pricing.py`. Para ajustar sem alterar código, defina na Vercel (opcional): `PLAN_BASE_PRICE_MONTHLY`, `PLAN_BASE_PRICE_ANNUAL`, `ASAAS_COST_PIX_FIXED`, `ASAAS_COST_PIX_PERCENT`, `ASAAS_COST_BOLETO_FIXED`, `ASAAS_COST_BOLETO_PERCENT`, `ASAAS_COST_CARD_FIXED`, `ASAAS_COST_CARD_PERCENT`.
