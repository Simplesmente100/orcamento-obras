"""Testes de regressão Fase C — A-SEC-003 (Rate limiter persistente no DB) e A-SYNC-002 (Teto 2MB + gzip)."""
from __future__ import annotations

from dataclasses import replace

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.config import load_settings
from app.main import create_app
from app.models import BudgetBackup, BudgetRevision
from app.routers.budgets import (
    MAX_BUDGET_PAYLOAD_BYTES,
    _compress_json_text,
    _decompress_json_text,
)
from app.security import AuthRateLimiter
from tests.helpers import make_register_payload


def test_a_sec_003_database_rate_limiter_shared_across_instances(tmp_path):
    settings = replace(load_settings(), database_url=f"sqlite:///{tmp_path / 'rl.db'}")
    app = create_app(settings)
    client = TestClient(app)

    # /readyz deve reportar backend persistente (database/postgres), não memory
    rz = client.get("/readyz")
    assert rz.status_code == 200
    assert rz.json()["checks"]["rate_limiter"] in ("database", "postgres")

    # Duas instâncias independentes (simulando 2 lambdas Vercel) compartilham o mesmo limite via banco
    rl_a = AuthRateLimiter(max_requests_per_minute=3, session_factory=app.state.session_factory)
    rl_b = AuthRateLimiter(max_requests_per_minute=3, session_factory=app.state.session_factory)
    rl_a.check("shared:ip:1.2.3.4")
    rl_b.check("shared:ip:1.2.3.4")
    rl_a.check("shared:ip:1.2.3.4")
    with pytest.raises(HTTPException) as exc:
        rl_b.check("shared:ip:1.2.3.4")
    assert exc.value.status_code == 429


def test_a_sync_002_payload_size_limit_413_and_gzip_revisions_backups(tmp_path):
    # Round-trip de compressão e compatibilidade com JSON antigo não comprimido
    sample = '{"name":"Obra Grande","items":[' + ",".join(['{"d":"Concreto FCK 25"}'] * 200) + "]}"
    gz = _compress_json_text(sample)
    assert gz.startswith("gz:")
    assert len(gz) < len(sample)
    assert _decompress_json_text(gz) == sample
    assert _decompress_json_text(sample) == sample

    settings = replace(load_settings(), database_url=f"sqlite:///{tmp_path / 'sync2.db'}")
    app = create_app(settings)
    client = TestClient(app)

    reg = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email="sync.limit@gmail.com", org_name="Sync Org"),
    )
    assert reg.status_code == 201, reg.text
    headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}

    # Payload > 2 MB deve ser rejeitado com HTTP 413
    oversized = {
        "id": "bud-huge",
        "name": "Obra Gigante",
        "payload": {"id": "bud-huge", "name": "Obra Gigante", "blob": "X" * (MAX_BUDGET_PAYLOAD_BYTES + 1024)},
    }
    resp_413 = client.post("/api/v1/budgets", headers=headers, json=oversized)
    assert resp_413.status_code == 413

    # Payload normal salva revisão e backup comprimidos com gzip e restaura perfeitamente
    normal_payload = {
        "id": "bud-ok",
        "name": "Obra Residencial",
        "stages": [{"id": "s1", "code": "1", "name": "Estrutura", "items": []}],
    }
    r_create = client.post(
        "/api/v1/budgets",
        headers=headers,
        json={"id": "bud-ok", "name": "Obra Residencial", "payload": normal_payload},
    )
    assert r_create.status_code in (200, 201), r_create.text

    r_rev = client.post("/api/v1/budgets/bud-ok/revisions", headers=headers, json={"label": "Snap 1"})
    assert r_rev.status_code in (200, 201), r_rev.text

    r_bkp = client.post("/api/v1/budgets/backups", headers=headers, json={"label": "Manual"})
    assert r_bkp.status_code in (200, 201), r_bkp.text
    bkp_id = r_bkp.json()["id"]

    with app.state.session_factory() as db:
        revs = db.query(BudgetRevision).all()
        bkps = db.query(BudgetBackup).all()
        assert len(revs) >= 1 and revs[0].payload_json.startswith("gz:")
        assert len(bkps) >= 1 and bkps[0].payload_json.startswith("gz:")

    r_dl = client.get(f"/api/v1/budgets/backups/{bkp_id}/download", headers=headers)
    assert r_dl.status_code == 200
    assert r_dl.json().get("format") == "orcaobras-backup"
    assert "Obra Residencial" in r_dl.text
