"""Testes de regressão Fase C — A-SYNC-003 (sinalização de storage efêmero) e origem OFFICIAL vs DEMO das bases."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient

from app.bases_service import load_catalog
from app.config import load_settings
from app.main import create_app


def test_bases_catalog_explicitly_labels_official_vs_demo_and_sinapi_is_official():
    bundled = Path(__file__).resolve().parent.parent / "data" / "bases"
    catalog = load_catalog(bundled, use_cache=False)
    bases = catalog.get("bases", [])
    assert len(bases) >= 1
    for b in bases:
        assert b["origin_type"] in ("OFFICIAL", "DEMO")
        assert isinstance(b["is_demo"], bool)
        assert b["is_demo"] == (b["origin_type"] == "DEMO")

    sinapi = next((b for b in bases if b.get("source_key") == "sinapi"), None)
    if sinapi is not None:
        assert sinapi["origin_type"] == "OFFICIAL"
        assert sinapi["is_demo"] is False


def test_a_sync_003_readyz_flags_ephemeral_local_disk_in_production(tmp_path):
    base = load_settings()
    prod_ephemeral = replace(
        base,
        orcaobras_env="production",
        database_url=f"sqlite:///{tmp_path / 'ephem.db'}",
        require_s3_in_production=False,
        s3_bucket=None,
        jwt_secret="test-production-jwt-secret-with-more-than-32-bytes-ok",
        asaas_webhook_token="test-prod-asaas-webhook-token-ok",
        stripe_webhook_secret="whsec_test_prod_stripe_webhook_secret_ok",
        cors_origins=["https://simplesmente100.github.io"],
    )
    app = create_app(prod_ephemeral)
    client = TestClient(app)

    rz = client.get("/readyz")
    assert rz.status_code == 200
    st = rz.json()["checks"]["storage"]
    assert st["mode"] == "local_disk"
    assert st["ephemeral"] is True
    assert "warning" in st

    hl = client.get("/api/health")
    assert hl.status_code == 200
    bc = hl.json()["bases_catalog"]
    assert "official_bases_count" in bc
    assert "demo_bases_count" in bc
