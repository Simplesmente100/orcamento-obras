"""Testes de referência da Auditoria Técnica — Seção 1 (1.1, 1.2, 1.8, 1.9, 1.10, 1.12)."""
from __future__ import annotations

import hashlib
import secrets
import socket
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings
from app.main import create_app
from app.models import BudgetItem, BudgetStage, User
from app.security import hash_password, needs_password_rehash, verify_password
from app.webhooks_service import WebhookSSRFError, _send_http_post, validate_webhook_url
from tests.helpers import make_register_payload
from worker.seed_cloud_bases import seed_cloud_bases


def _make_settings(tmp_path: Path, *, env: str = "dev") -> Settings:
    bases_dir = tmp_path / "bases"
    seed_cloud_bases(bases_dir)
    return Settings(
        database_url=f"sqlite:///{tmp_path / 'audit_s1.db'}",
        bases_dir=bases_dir,
        bases_pg_url=None,
        public_bases=False,
        jwt_secret="audit-section1-super-secret-key-32bytes!",
        jwt_access_ttl_seconds=900,
        jwt_refresh_ttl_seconds=86400 * 7,
        cors_origins=["https://simplesmente100.github.io", "http://localhost:5173"],
        auth_rate_limit_per_min=100,
        asaas_api_key=None,
        asaas_api_url="https://api.asaas.com/v3",
        asaas_webhook_token="test-asaas",
        stripe_secret_key=None,
        stripe_webhook_secret="whsec_test",
        app_base_url="https://simplesmente100.github.io/orcamento-obras",
        media_local_dir=tmp_path / "media",
        email_provider="dev",
        orcaobras_env=env,
        auto_create_tables=True,
        subscription_grace_days=7,
    )


def _register(client: TestClient, email: str) -> dict:
    r = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email=email, org_name="Audit Org", password="StrongPassword#2026"),
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_1_1_budget_sync_round_trip_manual_price_and_bdi_contract(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    sess = _register(client, "sync@auditoria.com.br")
    headers = {"Authorization": f"Bearer {sess['access_token']}"}

    payload = {
        "id": "b-roundtrip-1",
        "name": "Obra Referência Round-Trip",
        "uf": "CE",
        "defaultSourceKey": "sinapi",
        "defaultRegime": "SEM_DESONERACAO",
        "bdiPadrao": "25.00",
        "bdiDiferenciado": "10.00",
        "msProjectSchedule": {"startDate": "2026-07-01", "tasks": [{"id": "t1", "name": "Fundação"}]},
        "stages": [
            {
                "id": "st-1",
                "name": "Fundação",
                "order": 1,
                "items": [
                    {
                        "id": "it-1",
                        "code": "1379",
                        "source_key": "sinapi",
                        "reference_key": "2026-11|BR|ALL",
                        "description": "Cimento com preço manual",
                        "unit": "KG",
                        "quantity": "100",
                        "baseUnitPrice": "0.87",
                        "manualUnitPrice": "1.50",
                        "priceStatus": "AVAILABLE",
                        "useDifferentiatedBdi": False,
                    },
                    {
                        "id": "it-2",
                        "code": "9999",
                        "source_key": "sinapi",
                        "reference_key": "2026-11|BR|ALL",
                        "description": "Equipamento BDI Diferenciado",
                        "unit": "UN",
                        "quantity": "2",
                        "baseUnitPrice": "500.00",
                        "manualUnitPrice": None,
                        "priceStatus": "AVAILABLE",
                        "useDifferentiatedBdi": True,
                    },
                ],
            }
        ],
    }

    sync_resp = client.post(
        "/api/v1/budgets/sync",
        headers=headers,
        json={
            "budgets": [
                {
                    "id": "b-roundtrip-1",
                    "name": "Obra Referência Round-Trip",
                    "uf": "CE",
                    "default_source_key": "sinapi",
                    "default_regime": "SEM_DESONERACAO",
                    "version": 0,
                    "payload": payload,
                }
            ]
        },
    )
    assert sync_resp.status_code == 200, sync_resp.text
    synced = sync_resp.json()["budgets"][0]
    assert synced["payload"]["bdiPadrao"] == "25.00"
    assert synced["payload"]["msProjectSchedule"]["startDate"] == "2026-07-01"
    assert synced["payload"]["stages"][0]["items"][0]["manualUnitPrice"] == "1.50"

    with app.state.session_factory() as db:
        st = db.execute(select(BudgetStage).where(BudgetStage.budget_id == "b-roundtrip-1")).scalar_one()
        assert float(st.total_direct) == pytest.approx(1150.00, abs=0.01)
        assert float(st.total_with_bdi) == pytest.approx(1288.00, abs=0.01)  # TCU HALF_UP: 1.50*1.25=1.88*100+1100
        items = db.execute(select(BudgetItem).where(BudgetItem.budget_id == "b-roundtrip-1")).scalars().all()
        by_code = {i.item_code: i for i in items}
        assert float(by_code["1379"].unit_price) == pytest.approx(1.50, abs=0.001)
        assert float(by_code["9999"].unit_price) == pytest.approx(500.00, abs=0.001)


def test_1_2_official_vs_demo_bases_metadata(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    sess = _register(client, "bases@auditoria.com.br")
    headers = {"Authorization": f"Bearer {sess['access_token']}"}

    r = client.get("/api/bases", headers=headers)
    assert r.status_code == 200
    bases = r.json()["bases"]
    assert len(bases) >= 2
    for b in bases:
        assert b["is_demo"] is True
        assert b["origin_type"] == "DEMO"
        assert b["validation_status"] == "DEMO_ONLY"
        assert b["integrity_sha256"] and len(b["integrity_sha256"]) == 64

    st = client.get("/api/bases/catalog/status", headers=headers)
    assert st.status_code == 200
    for s in st.json()["sources"]:
        assert s["is_demo"] is True
        assert s["origin_type"] == "DEMO"


@pytest.mark.parametrize(
    "bad_url",
    [
        "http://127.0.0.1/hook",
        "http://localhost/hook",
        "http://169.254.169.254/latest/meta-data/",
        "https://169.254.169.254/latest/meta-data/",
        "http://10.0.0.1/internal",
        "https://10.0.0.1/internal",
        "http://[::1]/hook",
        "https://[::1]/hook",
        "https://service.internal/hook",
        "https://printer.local/hook",
        "https://user:pass@example.com/hook",
    ],
)
def test_1_8_webhook_ssrf_blocks_private_loopback_and_metadata_urls(tmp_path: Path, bad_url: str):
    with pytest.raises(WebhookSSRFError):
        validate_webhook_url(bad_url)

    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    sess = _register(client, "ssrf@auditoria.com.br")
    headers = {"Authorization": f"Bearer {sess['access_token']}"}

    resp = client.post("/api/v1/webhooks", headers=headers, json={"url": bad_url, "events": ["*"]})
    assert resp.status_code == 400


def test_1_8_webhook_ssrf_blocks_dns_rebinding_and_redirects(monkeypatch):
    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, *a, **kw: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("10.0.0.42", int(port or 443)))],
    )
    with pytest.raises(WebhookSSRFError):
        validate_webhook_url("https://rebind.evil.example/hook")

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, *a, **kw: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", int(port or 443)))],
    )
    captured: dict = {}

    class FakeResp:
        status_code = 302
        headers = {"location": "http://127.0.0.1/admin"}

    class FakeClient:
        def __init__(self, *args, **kwargs):
            captured["follow_redirects"] = kwargs.get("follow_redirects")

        def __enter__(self):
            return self

        def __exit__(self, *args):
            return False

        def post(self, url, content=None, headers=None):
            captured["posted_url"] = url
            return FakeResp()

    import app.webhooks_service as wh_mod

    monkeypatch.setattr(wh_mod.httpx, "Client", FakeClient)
    _send_http_post("https://hooks.public.example/cb", {"Content-Type": "application/json"}, b"{}")
    assert captured["follow_redirects"] is False
    assert captured["posted_url"] == "https://hooks.public.example/cb"


def test_1_9_1_10_argon2id_upgrade_and_httponly_cookie_csrf(tmp_path: Path):
    h = hash_password("SenhaForte#2026")
    assert h.startswith("$argon2id$")
    assert verify_password("SenhaForte#2026", h) is True
    assert needs_password_rehash(h) is False

    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    reg_payload = make_register_payload(email="argon@auditoria.com.br", org_name="Argon Org", password="StrongPassword#2026")
    r_reg = client.post("/api/v1/auth/register", json=reg_payload)
    assert r_reg.status_code == 201
    set_cookie = r_reg.headers.get("set-cookie", "")
    assert "orcaobras_refresh_token=" in set_cookie
    assert "httponly" in set_cookie.lower()

    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", reg_payload["password"].encode(), salt.encode(), 200_000)
    legacy_hash = "pbkdf2_sha256$200000$" + salt + "$" + dk.hex()
    assert needs_password_rehash(legacy_hash) is True

    with app.state.session_factory() as db:
        u = db.execute(select(User).where(User.email == "argon@auditoria.com.br")).scalar_one()
        u.password_hash = legacy_hash
        db.commit()

    r_login = client.post(
        "/api/v1/auth/login",
        json={"email": "argon@auditoria.com.br", "password": reg_payload["password"]},
    )
    assert r_login.status_code == 200
    assert "orcaobras_refresh_token=" in r_login.headers.get("set-cookie", "")

    with app.state.session_factory() as db:
        u = db.execute(select(User).where(User.email == "argon@auditoria.com.br")).scalar_one()
        assert u.password_hash.startswith("$argon2id$")

    r_csrf_bad = client.post("/api/v1/auth/refresh", headers={"Origin": "https://evil.attacker.com"})
    assert r_csrf_bad.status_code == 403

    r_csrf_ok = client.post("/api/v1/auth/refresh", headers={"Origin": "https://simplesmente100.github.io"})
    assert r_csrf_ok.status_code == 200
    assert r_csrf_ok.json()["access_token"]

    r_logout = client.post("/api/v1/auth/logout", json={})
    assert r_logout.status_code == 200
    sc_out = r_logout.headers.get("set-cookie", "").lower()
    assert "max-age=0" in sc_out or 'orcaobras_refresh_token=""' in sc_out
