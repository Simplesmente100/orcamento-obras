"""Testes automatizados do Sprint 6C — Alembic, Media S3/Local, Email/Auth Recovery/Invites e Seed SINAPI/SEINFRA."""
from __future__ import annotations

import base64
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from tests.helpers import make_register_payload
from worker.seed_cloud_bases import seed_cloud_bases


def _make_settings(tmp_path: Path, bases_dir: Path | None = None) -> Settings:
    db_file = tmp_path / "sprint6c.db"
    return Settings(
        database_url=f"sqlite:///{db_file}",
        bases_dir=bases_dir or (tmp_path / "bases"),
        bases_pg_url=None,
        jwt_secret="sprint-6c-test-secret-key",
        jwt_access_ttl_seconds=3600,
        jwt_refresh_ttl_seconds=86400,
        cors_origins=["*"],
        auth_rate_limit_per_min=200,
        asaas_api_key=None,
        asaas_api_url="https://sandbox.asaas.com/api/v3",
        asaas_webhook_token="tok",
        app_base_url="https://simplesmente100.github.io/orcamento-obras",
        media_local_dir=tmp_path / "media",
        email_provider="dev",
    )


def _register(client: TestClient, email: str, org_name: str, password: str = "Senha123!") -> dict:
    resp = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(
            email=email,
            org_name=org_name,
            password=password,
            full_name=f"Usuário {org_name}",
        ),
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def test_alembic_upgrade_head_on_fresh_sqlite(tmp_path: Path):
    backend_dir = Path(__file__).resolve().parent.parent
    db_path = tmp_path / "alembic_fresh.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite:///{db_path}"}
    alembic_bin = Path(sys.executable).parent / "alembic"
    cmd = [str(alembic_bin), "upgrade", "head"]
    result = subprocess.run(cmd, cwd=str(backend_dir), env=env, capture_output=True, text=True)
    assert result.returncode == 0, f"Alembic falhou: {result.stderr}"

    conn = sqlite3.connect(str(db_path))
    try:
        tables = {
            row[0]
            for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
        }
    finally:
        conn.close()

    expected = {
        "alembic_version",
        "users",
        "organizations",
        "organization_members",
        "cloud_budgets",
        "audit_logs",
        "base_sync_runs",
        "media_assets",
        "org_invitations",
        "password_reset_tokens",
    }
    assert expected.issubset(tables), f"Tabelas ausentes: {expected - tables}"


def test_media_upload_get_delete_and_org_isolation(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    sess_a = _register(client, "eng.a@obra.com.br", "Construtora A")
    sess_b = _register(client, "eng.b@obra.com.br", "Construtora B")
    headers_a = {"Authorization": f"Bearer {sess_a['access_token']}"}
    headers_b = {"Authorization": f"Bearer {sess_b['access_token']}"}

    # Sprint B2 (#9): budget_id precisa pertencer à organização autenticada
    bud_resp = client.post(
        "/api/v1/budgets",
        headers=headers_a,
        json={"id": "bud-1", "name": "Obra RDO A", "uf": "CE", "payload": {}},
    )
    assert bud_resp.status_code == 201, bud_resp.text

    # Tiny 1x1 JPEG-like payload via data_url
    sample_bytes = b"\xff\xd8\xff\xe0\x00\x10JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00\xff\xd9"
    data_url = "data:image/jpeg;base64," + base64.b64encode(sample_bytes).decode("ascii")

    up_resp = client.post(
        "/api/v1/media/upload",
        headers=headers_a,
        json={
            "data_url": data_url,
            "filename": "foto-fundacao.jpg",
            "budget_id": "bud-1",
            "rdo_id": "rdo-001",
        },
    )
    assert up_resp.status_code == 201, up_resp.text
    asset = up_resp.json()
    asset_id = asset["id"]
    assert asset["content_type"] == "image/jpeg"
    assert asset["size_bytes"] == len(sample_bytes)
    assert asset["storage_mode"] == "local_disk"

    # Owner org can fetch
    get_a = client.get(f"/api/v1/media/{asset_id}", headers=headers_a)
    assert get_a.status_code == 200
    assert get_a.content == sample_bytes

    # Another org is isolated (404)
    get_b = client.get(f"/api/v1/media/{asset_id}", headers=headers_b)
    assert get_b.status_code == 404

    del_b = client.delete(f"/api/v1/media/{asset_id}", headers=headers_b)
    assert del_b.status_code == 404

    # Invalid MIME rejected
    bad_resp = client.post(
        "/api/v1/media/upload",
        headers=headers_a,
        json={"data_url": "data:text/plain;base64,SGVsbG8=", "filename": "x.txt"},
    )
    assert bad_resp.status_code == 415

    # Owner org deletes
    del_a = client.delete(f"/api/v1/media/{asset_id}", headers=headers_a)
    assert del_a.status_code == 204
    assert client.get(f"/api/v1/media/{asset_id}", headers=headers_a).status_code == 404


def test_forgot_and_reset_password_flow(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    _register(client, "lucas@construtora.com.br", "Construtora Fortaleza", password="OldPassword123")

    # Non-existent email still returns 200 without leaking (only verification email from register in outbox)
    before_count = len(app.state.email_service.outbox)
    resp_unknown = client.post("/api/v1/auth/forgot-password", json={"email": "naoexiste@x.com"})
    assert resp_unknown.status_code == 200
    assert len(app.state.email_service.outbox) == before_count

    # Real email enqueues dev outbox email with reset token in body (never in metadata — B1 #16)
    resp_forgot = client.post("/api/v1/auth/forgot-password", json={"email": "lucas@construtora.com.br"})
    assert resp_forgot.status_code == 200
    reset_emails = [m for m in app.state.email_service.outbox if m.metadata.get("type") == "password_reset"]
    assert len(reset_emails) == 1
    sent = reset_emails[0]
    assert sent.to == "lucas@construtora.com.br"
    assert "token" not in sent.metadata
    token = sent.text.split("Token: ")[-1].strip()
    assert token

    # Reset password
    resp_reset = client.post(
        "/api/v1/auth/reset-password",
        json={"token": token, "new_password": "NewPassword456!"},
    )
    assert resp_reset.status_code == 200

    # Token cannot be reused
    resp_reuse = client.post(
        "/api/v1/auth/reset-password",
        json={"token": token, "new_password": "AnotherPassword789!"},
    )
    assert resp_reuse.status_code == 400

    # Old password fails, new password succeeds
    fail_login = client.post(
        "/api/v1/auth/login",
        json={"email": "lucas@construtora.com.br", "password": "OldPassword123"},
    )
    assert fail_login.status_code == 401

    ok_login = client.post(
        "/api/v1/auth/login",
        json={"email": "lucas@construtora.com.br", "password": "NewPassword456!"},
    )
    assert ok_login.status_code == 200
    assert ok_login.json()["access_token"]


def test_org_invite_and_accept_invite_flow(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    owner = _register(client, "owner@eng.com.br", "Engenharia Ceará")
    headers_owner = {"Authorization": f"Bearer {owner['access_token']}"}

    # Upgrade to PRO so member quota allows inviting (FREE allows 1 member)
    from app.models import Organization
    with app.state.session_factory() as db:
        org = db.get(Organization, owner["organization"]["id"])
        org.plan_key = "PRO"
        db.commit()

    inv_resp = client.post(
        "/api/v1/org/invite",
        headers=headers_owner,
        json={
            "email": "orcamentista@eng.com.br",
            "display_name": "Ana Orçamentista",
            "role": "ORCAMENTISTA",
        },
    )
    assert inv_resp.status_code == 201, inv_resp.text
    invite_emails = [m for m in app.state.email_service.outbox if m.metadata.get("type") == "org_invite"]
    assert len(invite_emails) == 1
    assert "token" not in invite_emails[0].metadata
    invite_token = invite_emails[0].text.split("Token: ")[-1].strip()

    from tests.helpers import make_register_payload
    reg_ana = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email="orcamentista@eng.com.br", org_name="Org Ana", password="AnaPassword123!"),
    )
    assert reg_ana.status_code == 201, reg_ana.text
    accept_resp = client.post(
        "/api/v1/org/accept-invite",
        headers={"Authorization": f"Bearer {reg_ana.json()['access_token']}"},
        json={"token": invite_token},
    )
    assert accept_resp.status_code == 200, accept_resp.text
    session = accept_resp.json()
    assert session["role"] == "ORCAMENTISTA"
    assert session["organization"]["id"] == owner["organization"]["id"]

    # Non-admin/non-owner cannot send invites
    forbidden = client.post(
        "/api/v1/org/invite",
        headers={"Authorization": f"Bearer {session['access_token']}"},
        json={"email": "outro@eng.com.br", "role": "VIEWER"},
    )
    assert forbidden.status_code == 403


def test_seed_cloud_bases_and_catalog_status(tmp_path: Path):
    bases_dir = tmp_path / "cloud_bases"
    catalog = seed_cloud_bases(bases_dir)
    assert len(catalog["bases"]) == 2
    assert (bases_dir / "sinapi.sqlite").exists()
    assert (bases_dir / "seinfra_ce.sqlite").exists()

    app = create_app(_make_settings(tmp_path, bases_dir=bases_dir))
    client = TestClient(app)

    sess = _register(client, "bases.cloud@obra.com.br", "Construtora Bases Cloud")
    headers = {"Authorization": f"Bearer {sess['access_token']}"}
    status_resp = client.get("/api/bases/catalog/status", headers=headers)
    assert status_resp.status_code == 200, status_resp.text
    st = status_resp.json()
    assert st["sources_count"] == 2
    assert st["total_items"] >= 16
    assert st["total_compositions"] >= 10
    assert st["latest_reference_key"] is not None
    assert st["last_sync_at"] is not None

    # Query SINAPI compositions (both AVAILABLE and SEM_CUSTO)
    comp_resp = client.get(
        "/api/bases/sinapi/compositions",
        headers=headers,
        params={
            "reference_key": "sinapi:2026-10:CE:SEM_DESONERACAO",
            "region": "CE",
            "regime": "SEM_DESONERACAO",
        },
    )
    assert comp_resp.status_code == 200, comp_resp.text
    comps = comp_resp.json()["items"]
    assert len(comps) >= 6
    statuses = {c["price_status"] for c in comps}
    assert "AVAILABLE" in statuses
    assert "SEM_CUSTO" in statuses
