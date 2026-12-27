"""Configurações de ambiente do backend SaaS OrçaObras Pro."""
from __future__ import annotations

import os
from dataclasses import dataclass
from pathlib import Path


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


def load_settings() -> Settings:
    raw_origins = os.environ.get("ORCAOBRAS_CORS_ORIGINS") or os.environ.get("CORS_ORIGINS") or "*"
    origins = [o.strip() for o in raw_origins.split(",") if o.strip()] or ["*"]
    jwt_secret = (
        os.environ.get("ORCAOBRAS_JWT_SECRET")
        or os.environ.get("JWT_SECRET")
        or "dev-insecure-change-in-production-orcaobras-pro-secret-key"
    )
    return Settings(
        database_url=os.environ.get("DATABASE_URL", "sqlite:///./orcaobras_saas.db"),
        bases_dir=Path(os.environ.get("ORCAOBRAS_BASES_DIR", "./output/bases")).resolve(),
        bases_pg_url=os.environ.get("ORCAOBRAS_BASES_PG_URL") or None,
        jwt_secret=jwt_secret,
        jwt_access_ttl_seconds=int(os.environ.get("ORCAOBRAS_JWT_ACCESS_TTL", "3600")),
        jwt_refresh_ttl_seconds=int(os.environ.get("ORCAOBRAS_JWT_REFRESH_TTL", str(60 * 60 * 24 * 14))),
        cors_origins=origins,
        auth_rate_limit_per_min=int(os.environ.get("ORCAOBRAS_AUTH_RATE_LIMIT", "60")),
        asaas_api_key=os.environ.get("ASAAS_API_KEY") or None,
        asaas_api_url=os.environ.get("ASAAS_API_URL", "https://sandbox.asaas.com/api/v3"),
        asaas_webhook_token=os.environ.get("ASAAS_WEBHOOK_TOKEN", "dev-asaas-webhook-token"),
        stripe_secret_key=os.environ.get("STRIPE_SECRET_KEY") or None,
        stripe_webhook_secret=os.environ.get("STRIPE_WEBHOOK_SECRET", "whsec_dev_orcaobras_test"),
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
    )
