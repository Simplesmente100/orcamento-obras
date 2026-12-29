"""Configurações de ambiente do backend SaaS OrçaObras Pro (Sprint B1)."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path

from .database import resolve_database_url

DEFAULT_JWT_SECRET = "dev-insecure-change-in-production-orcaobras-pro-secret-key"
DEFAULT_ASAAS_WEBHOOK_TOKEN = "dev-asaas-webhook-token"
DEFAULT_STRIPE_WEBHOOK_SECRET = "whsec_dev_orcaobras_test"


@dataclass(frozen=True)
class Settings:
    database_url: str
    bases_dir: Path
    bases_pg_url: str | None
    jwt_secret: str
    jwt_access_ttl_seconds: int
    jwt_refresh_ttl_seconds: int
    cors_origins: list[str]
    auth_rate_limit_per_min: int
    asaas_api_key: str | None
    asaas_api_url: str
    asaas_webhook_token: str
    stripe_secret_key: str | None
    stripe_webhook_secret: str
    app_base_url: str
    # Sprint 6C — Object Storage (S3 / Cloudflare R2 / local fallback)
    s3_bucket: str | None = None
    s3_endpoint_url: str | None = None
    s3_access_key_id: str | None = None
    s3_secret_access_key: str | None = None
    s3_region: str = "auto"
    s3_public_base_url: str | None = None
    media_local_dir: Path = Path("/tmp/orcaobras_media")
    # Sprint 6C — Transactional Email (resend | smtp | dev)
    email_provider: str = "dev"
    email_from: str = "OrçaObras Pro <noreply@orcaobras.pro>"
    resend_api_key: str | None = None
    smtp_host: str | None = None
    smtp_port: int = 587
    smtp_user: str | None = None
    smtp_password: str | None = None
    smtp_use_tls: bool = True
    # Sprint B1 — Ambiente, Segurança, Pool, Redis, Proxy & Observabilidade
    orcaobras_env: str = "dev"
    require_s3_in_production: bool = True
    redis_url: str | None = None
    trusted_proxies: tuple[str, ...] = ("127.0.0.1", "::1")
    stripe_webhook_tolerance_seconds: int = 300
    db_pool_size: int = 10
    db_max_overflow: int = 20
    db_pool_recycle: int = 1800
    db_pool_timeout: int = 30
    sentry_dsn: str | None = None
    metrics_token: str | None = None
    auto_create_tables: bool = False
    # Sprint B2 (#8) — Acesso autenticado às bases por padrão
    public_bases: bool = False
    # Sprint B3 (#22) — Carência de assinatura em atraso (dias)
    subscription_grace_days: int = 7
    # Seção 7.6 — Assistente via OpenRouter (modelos :free)
    openrouter_api_key: str | None = None
    openrouter_model: str = "meta-llama/llama-3.3-70b-instruct:free"
    openrouter_fallback_model: str = "google/gemma-3-27b-it:free"
    openrouter_api_url: str = "https://openrouter.ai/api/v1/chat/completions"
    openrouter_timeout_seconds: float = 30.0
    assistant_rate_limit_per_min: int = 10

    @property
    def is_production(self) -> bool:
        return self.orcaobras_env.strip().lower() in ("production", "prod")


def validate_production_settings(settings: Settings) -> None:
    """Valida configurações obrigatórias em produção e bloqueia segredos inseguros no boot."""
    if not settings.is_production:
        return

    errors: list[str] = []

    jwt_secret = (settings.jwt_secret or "").strip()
    if (
        not jwt_secret
        or jwt_secret == DEFAULT_JWT_SECRET
        or len(jwt_secret.encode("utf-8")) < 32
        or "dev-insecure" in jwt_secret.lower()
        or "troque" in jwt_secret.lower()
    ):
        errors.append("JWT_SECRET/ORCAOBRAS_JWT_SECRET deve ser definido com pelo menos 32 bytes e diferente do padrão dev")

    asaas_tok = (settings.asaas_webhook_token or "").strip()
    if not asaas_tok or asaas_tok == DEFAULT_ASAAS_WEBHOOK_TOKEN or "troque" in asaas_tok.lower():
        errors.append("ASAAS_WEBHOOK_TOKEN não pode usar o valor padrão de desenvolvimento em produção")

    stripe_sec = (settings.stripe_webhook_secret or "").strip()
    if not stripe_sec or stripe_sec == DEFAULT_STRIPE_WEBHOOK_SECRET or "troque" in stripe_sec.lower():
        errors.append("STRIPE_WEBHOOK_SECRET não pode usar o valor padrão de desenvolvimento em produção")

    cleaned_origins = [o.strip() for o in (settings.cors_origins or []) if o.strip()]
    if not cleaned_origins or "*" in cleaned_origins:
        errors.append("CORS_ORIGINS/ORCAOBRAS_CORS_ORIGINS deve listar origens explícitas (sem '*') em produção")

    if settings.require_s3_in_production and not (settings.s3_bucket or "").strip():
        errors.append("S3_BUCKET é obrigatório em produção quando ORCAOBRAS_REQUIRE_S3_IN_PROD=true")

    if errors:
        raise RuntimeError("Configuração insegura para produção: " + "; ".join(errors))


def _parse_access_ttl_seconds() -> int:
    if os.environ.get("ORCAOBRAS_JWT_ACCESS_TTL"):
        return int(os.environ["ORCAOBRAS_JWT_ACCESS_TTL"])
    minutes = int(os.environ.get("ORCAOBRAS_JWT_ACCESS_TTL_MINUTES", "15"))
    return minutes * 60


def load_settings() -> Settings:
    env_name = os.environ.get("ORCAOBRAS_ENV", "dev").strip().lower() or "dev"
    raw_origins = os.environ.get("ORCAOBRAS_CORS_ORIGINS") or os.environ.get("CORS_ORIGINS")
    if raw_origins is None:
        origins = [] if env_name in ("production", "prod") else ["*"]
    else:
        origins = [o.strip() for o in raw_origins.split(",") if o.strip()]

    jwt_secret = (
        os.environ.get("ORCAOBRAS_JWT_SECRET")
        or os.environ.get("JWT_SECRET")
        or DEFAULT_JWT_SECRET
    )

    raw_proxies = os.environ.get("TRUSTED_PROXIES", "127.0.0.1,::1")
    trusted_proxies = tuple(p.strip() for p in raw_proxies.split(",") if p.strip())

    asaas_api_url = (
        os.environ.get("ASAAS_API_BASE_URL")
        or os.environ.get("ASAAS_API_URL")
        or "https://api.asaas.com/v3"
    )

    return Settings(
        database_url=resolve_database_url(),
        bases_dir=Path(os.environ.get("ORCAOBRAS_BASES_DIR", "./output/bases")).resolve(),
        bases_pg_url=os.environ.get("ORCAOBRAS_BASES_PG_URL") or None,
        jwt_secret=jwt_secret,
        jwt_access_ttl_seconds=_parse_access_ttl_seconds(),
        jwt_refresh_ttl_seconds=int(os.environ.get("ORCAOBRAS_JWT_REFRESH_TTL", str(60 * 60 * 24 * 14))),
        cors_origins=origins,
        auth_rate_limit_per_min=int(os.environ.get("ORCAOBRAS_AUTH_RATE_LIMIT", "20")),
        asaas_api_key=os.environ.get("ASAAS_API_KEY") or None,
        asaas_api_url=asaas_api_url,
        asaas_webhook_token=os.environ.get("ASAAS_WEBHOOK_TOKEN", DEFAULT_ASAAS_WEBHOOK_TOKEN),
        stripe_secret_key=os.environ.get("STRIPE_SECRET_KEY") or None,
        stripe_webhook_secret=os.environ.get("STRIPE_WEBHOOK_SECRET", DEFAULT_STRIPE_WEBHOOK_SECRET),
        app_base_url=os.environ.get("ORCAOBRAS_APP_URL", "https://simplesmente100.github.io/orcamento-obras"),
        s3_bucket=os.environ.get("S3_BUCKET") or None,
        s3_endpoint_url=os.environ.get("S3_ENDPOINT_URL") or None,
        s3_access_key_id=os.environ.get("S3_ACCESS_KEY_ID") or None,
        s3_secret_access_key=os.environ.get("S3_SECRET_ACCESS_KEY") or None,
        s3_region=os.environ.get("S3_REGION", "auto"),
        s3_public_base_url=os.environ.get("S3_PUBLIC_BASE_URL") or None,
        media_local_dir=Path(os.environ.get("MEDIA_LOCAL_DIR", "/tmp/orcaobras_media")).resolve(),
        email_provider=os.environ.get("EMAIL_PROVIDER", "dev").strip().lower(),
        email_from=os.environ.get("EMAIL_FROM", "OrçaObras Pro <noreply@orcaobras.pro>"),
        resend_api_key=os.environ.get("RESEND_API_KEY") or None,
        smtp_host=os.environ.get("SMTP_HOST") or None,
        smtp_port=int(os.environ.get("SMTP_PORT", "587")),
        smtp_user=os.environ.get("SMTP_USER") or None,
        smtp_password=os.environ.get("SMTP_PASSWORD") or None,
        smtp_use_tls=os.environ.get("SMTP_USE_TLS", "true").lower() not in ("0", "false", "no"),
        orcaobras_env=env_name,
        require_s3_in_production=os.environ.get("ORCAOBRAS_REQUIRE_S3_IN_PROD", "true").lower()
        not in ("0", "false", "no"),
        redis_url=os.environ.get("REDIS_URL") or None,
        trusted_proxies=trusted_proxies,
        stripe_webhook_tolerance_seconds=int(os.environ.get("STRIPE_WEBHOOK_TOLERANCE_SECONDS", "300")),
        db_pool_size=int(os.environ.get("DB_POOL_SIZE", "10")),
        db_max_overflow=int(os.environ.get("DB_MAX_OVERFLOW", "20")),
        db_pool_recycle=int(os.environ.get("DB_POOL_RECYCLE", "1800")),
        db_pool_timeout=int(os.environ.get("DB_POOL_TIMEOUT", "30")),
        sentry_dsn=os.environ.get("SENTRY_DSN") or None,
        auto_create_tables=os.environ.get("ORCAOBRAS_AUTO_CREATE_TABLES", "0").lower() in ("1", "true", "yes"),
        public_bases=os.environ.get("ORCAOBRAS_PUBLIC_BASES", "0").lower() in ("1", "true", "yes"),
        subscription_grace_days=int(os.environ.get("SUBSCRIPTION_GRACE_DAYS", "7")),
        openrouter_api_key=(os.environ.get("OPENROUTER_API_KEY") or "").strip() or None,
        openrouter_model=(os.environ.get("OPENROUTER_MODEL") or "meta-llama/llama-3.3-70b-instruct:free").strip(),
        openrouter_fallback_model=(os.environ.get("OPENROUTER_FALLBACK_MODEL") or "google/gemma-3-27b-it:free").strip(),
        openrouter_api_url=(os.environ.get("OPENROUTER_API_URL") or "https://openrouter.ai/api/v1/chat/completions").strip(),
        openrouter_timeout_seconds=float(os.environ.get("OPENROUTER_TIMEOUT_SECONDS", "30")),
        assistant_rate_limit_per_min=int(os.environ.get("ASSISTANT_RATE_LIMIT_PER_MIN", "10")),
    )
