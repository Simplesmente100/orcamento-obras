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


def load_settings() -> Settings:
    raw_origins = os.environ.get("ORCAOBRAS_CORS_ORIGINS", "*")
    origins = [o.strip() for o in raw_origins.split(",") if o.strip()] or ["*"]
    return Settings(
        database_url=os.environ.get("DATABASE_URL", "sqlite:///./orcaobras_saas.db"),
        bases_dir=Path(os.environ.get("ORCAOBRAS_BASES_DIR", "./output/bases")).resolve(),
        bases_pg_url=os.environ.get("ORCAOBRAS_BASES_PG_URL") or None,
        jwt_secret=os.environ.get(
            "ORCAOBRAS_JWT_SECRET",
            "dev-insecure-change-in-production-orcaobras-pro-secret-key",
        ),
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
    )
