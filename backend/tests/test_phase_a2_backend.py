"""Testes de regressão da Fase A2 — A2-SINAPI-001 (hidratação) e A2-API-001 (paginação)."""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.bases_service import load_catalog
from app.config import load_settings
from app.main import create_app


@pytest.fixture()
def client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    db_file = tmp_path / "a2_test.db"
    bases_dir = tmp_path / "bases"
    bases_dir.mkdir(parents=True, exist_ok=True)
    (bases_dir / "catalog.json").write_text(
        json.dumps({"schema_version": "1.0", "updated_at": "2026-12-29", "bases": []}),
        encoding="utf-8",
    )
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_file}")
    monkeypatch.setenv("JWT_SECRET", "test-secret-a2-very-long-key-1234567890")
    monkeypatch.setenv("BASES_DIR", str(bases_dir))
    return TestClient(create_app(load_settings()))


def _register_and_headers(client: TestClient, email: str) -> dict[str, str]:
    r = client.post(
        "/api/v1/auth/register",
        json={
            "email": email,
            "password": "StrongPassword!2026",
            "full_name": "Eng. Teste A2",
            "organization_name": "Construtora A2 Ltda",
            "cpf": "52998224725",
            "phone": "85999990001",
            "card_holder_name": "Eng Teste A2",
            "card_number": "4532015112830366",
            "card_exp_month": 12,
            "card_exp_year": 2030,
            "card_cvv": "123",
        },
    )
    assert r.status_code == 201, r.text
    token = r.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def test_a2_sinapi_001_catalog_exposes_hydration_status(tmp_path: Path):
    """A2-SINAPI-001: load_catalog deve sinalizar hydrated=False quando SQLite tem tamanho menor que o esperado."""
    stub = tmp_path / "sinapi.sqlite"
    stub.write_bytes(b"stub-60kb")
    (tmp_path / "catalog.json").write_text(
        json.dumps(
            {
                "schema_version": "1.0",
                "updated_at": "2026-12-29",
                "bases": [
                    {
                        "source_key": "sinapi",
                        "origin_type": "OFFICIAL",
                        "database": "sinapi.sqlite",
                        "database_size_bytes": 100_000_000,
                        "download_url": "https://example.com/sinapi.sqlite.gz",
                    }
                ],
            }
        ),
        encoding="utf-8",
    )

    cat = load_catalog(tmp_path, use_cache=False)
    entry = cat["bases"][0]
    assert entry["hydrated"] is False
    assert entry["hydration_status"] == "pending_remote_hydration"
    assert entry["actual_size_bytes"] == len(b"stub-60kb")
    assert "hydration_warning" in entry


def test_a2_sinapi_001_health_exposes_hydration_summary(client: TestClient):
    """A2-SINAPI-001: /api/health deve expor hydrated_bases_count e pending_hydration."""
    r = client.get("/api/health")
    assert r.status_code == 200
    bc = r.json()["bases_catalog"]
    assert "hydrated_bases_count" in bc
    assert "pending_hydration" in bc
    assert isinstance(bc["pending_hydration"], list)


def test_a2_api_001_pagination_on_members_webhooks_and_portal(client: TestClient):
    """A2-API-001: listagens de members, webhooks e portal-links devem respeitar limit/offset."""
    headers = _register_and_headers(client, "paginacao-a2@orcaobras.pro")

    # 1. Members pagination (compatible list return)
    r_m = client.get("/api/v1/members?limit=1&offset=0", headers=headers)
    assert r_m.status_code == 200, r_m.text
    assert isinstance(r_m.json(), list)
    assert len(r_m.json()) <= 1

    r_m_bad = client.get("/api/v1/members?limit=9999", headers=headers)
    assert r_m_bad.status_code == 422

    # 2. Webhooks pagination
    r_w = client.get("/api/v1/webhooks?limit=10&offset=0", headers=headers)
    assert r_w.status_code == 200, r_w.text
    body_w = r_w.json()
    assert body_w["limit"] == 10
    assert body_w["offset"] == 0
    assert "total" in body_w and "webhooks" in body_w

    # 3. Portal links pagination
    r_p = client.get("/api/v1/portal-links?limit=5&offset=0", headers=headers)
    assert r_p.status_code == 200, r_p.text
    body_p = r_p.json()
    assert body_p["limit"] == 5
    assert body_p["offset"] == 0
    assert "total" in body_p and "links" in body_p
