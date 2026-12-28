"""Valida o entrypoint ASGI da Vercel com auto-migrate e bases SINAPI/SEINFRA embarcadas."""
from __future__ import annotations

import os
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import load_settings
from app.database import normalize_database_url, run_alembic_upgrade_head
from app.main import create_app


def test_normalize_database_url_postgres():
    assert normalize_database_url("postgres://u:p@h/db") == "postgresql+psycopg://u:p@h/db"
    assert normalize_database_url("postgresql://u:p@h/db") == "postgresql+psycopg://u:p@h/db"
    assert normalize_database_url("postgresql+psycopg://u:p@h/db") == "postgresql+psycopg://u:p@h/db"
    assert normalize_database_url("sqlite:////tmp/test.db") == "sqlite:////tmp/test.db"


def test_vercel_production_cold_start_with_bundled_bases(tmp_path: Path, monkeypatch):
    db_file = tmp_path / "vercel_test.db"
    db_url = f"sqlite:///{db_file}"
    bundled_bases = Path(__file__).resolve().parent.parent / "data" / "bases"
    assert (bundled_bases / "catalog.json").exists()
    assert (bundled_bases / "sinapi.sqlite").exists()
    assert (bundled_bases / "seinfra_ce.sqlite").exists()

    monkeypatch.setenv("ORCAOBRAS_ENV", "production")
    monkeypatch.setenv("DATABASE_URL", db_url)
    monkeypatch.setenv("ORCAOBRAS_BASES_DIR", str(bundled_bases))
    monkeypatch.setenv("ORCAOBRAS_REQUIRE_S3_IN_PROD", "false")
    monkeypatch.setenv("JWT_SECRET", "a" * 64)
    monkeypatch.setenv("ASAAS_WEBHOOK_TOKEN", "b" * 48)
    monkeypatch.setenv("STRIPE_WEBHOOK_SECRET", "whsec_" + "c" * 48)
    monkeypatch.setenv("CORS_ORIGINS", "https://simplesmente100.github.io")
    monkeypatch.setenv("MEDIA_LOCAL_DIR", str(tmp_path / "media"))

    run_alembic_upgrade_head(db_url)
    app = create_app(load_settings())

    with TestClient(app) as client:
        r_healthz = client.get("/healthz")
        assert r_healthz.status_code == 200
        assert r_healthz.json() == {"status": "ok"}

        r_readyz = client.get("/readyz")
        assert r_readyz.status_code == 200
        assert r_readyz.json()["status"] == "ready"
        assert r_readyz.json()["checks"]["alembic"]["up_to_date"] is True

        r_health = client.get("/api/health")
        assert r_health.status_code == 200
        assert r_health.json()["bases_catalog"]["bases_count"] == 2

        r_cors = client.options(
            "/api/health",
            headers={
                "Origin": "https://simplesmente100.github.io",
                "Access-Control-Request-Method": "GET",
            },
        )
        assert r_cors.headers.get("access-control-allow-origin") == "https://simplesmente100.github.io"
