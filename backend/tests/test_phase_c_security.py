"""Testes de regressão Fase C — A-SEC-004 (CSRF logout), A-SEC-005 (LGPD phone) e A-SEC-006 (/metrics)."""
from __future__ import annotations

from dataclasses import replace

from fastapi.testclient import TestClient

from app.config import load_settings
from app.main import create_app
from app.models import User
from app.routers.auth import REFRESH_COOKIE_NAME, _mask_phone_e164
from tests.helpers import make_register_payload


def _make_prod_settings(tmp_path, **overrides):
    base = load_settings()
    return replace(
        base,
        orcaobras_env="production",
        database_url=f"sqlite:///{tmp_path / 'sec_c.db'}",
        s3_bucket="orcaobras-prod-media",
        jwt_secret="test-production-jwt-secret-with-more-than-32-bytes-ok",
        asaas_webhook_token="test-prod-asaas-webhook-token-ok",
        stripe_webhook_secret="whsec_test_prod_stripe_webhook_secret_ok",
        cors_origins=["https://simplesmente100.github.io"],
        **overrides,
    )


def test_a_sec_004_logout_via_cookie_blocks_cross_origin_csrf(tmp_path):
    settings = _make_prod_settings(tmp_path)
    app = create_app(settings)
    client = TestClient(app)

    reg = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email="csrf.logout@gmail.com", org_name="CSRF Org"),
    )
    assert reg.status_code == 201, reg.text
    refresh_cookie = reg.cookies.get(REFRESH_COOKIE_NAME)
    assert refresh_cookie

    # Cross-origin CSRF attempt via cookie must be rejected with 403
    evil = client.post(
        "/api/v1/auth/logout",
        headers={"Origin": "https://evil.example"},
        cookies={REFRESH_COOKIE_NAME: refresh_cookie},
    )
    assert evil.status_code == 403

    # Legitimate origin succeeds
    ok = client.post(
        "/api/v1/auth/logout",
        headers={"Origin": "https://simplesmente100.github.io"},
        cookies={REFRESH_COOKIE_NAME: refresh_cookie},
    )
    assert ok.status_code == 200


def test_a_sec_005_phone_is_masked_in_db_and_auth_me(tmp_path):
    assert _mask_phone_e164("+5585999112233") == "+55 (85) *****-2233"
    assert _mask_phone_e164("+55 (85) *****-2233") == "+55 (85) *****-2233"

    settings = replace(load_settings(), database_url=f"sqlite:///{tmp_path / 'phone.db'}")
    app = create_app(settings)
    client = TestClient(app)

    payload = make_register_payload(email="lgpd.phone@gmail.com", org_name="LGPD Org")
    payload["phone"] = "(85) 99911-2233"
    reg = client.post("/api/v1/auth/register", json=payload)
    assert reg.status_code == 201, reg.text
    data = reg.json()
    assert data["user"]["phone_e164"] == "+55 (85) *****-2233"
    assert "99911" not in reg.text

    me = client.get("/api/v1/auth/me", headers={"Authorization": f"Bearer {data['access_token']}"})
    assert me.status_code == 200
    assert me.json()["user"]["phone_e164"] == "+55 (85) *****-2233"
    assert "99911" not in me.text

    with app.state.session_factory() as db:
        u = db.get(User, data["user"]["id"])
        assert u is not None
        assert u.phone_e164 == "+55 (85) *****-2233"


def test_a_sec_006_metrics_disabled_in_production_without_token_and_protected_with_token(tmp_path):
    # Without METRICS_TOKEN in production -> 403
    app_no_tok = create_app(_make_prod_settings(tmp_path, metrics_token=None))
    c1 = TestClient(app_no_tok)
    assert c1.get("/metrics").status_code == 403

    # With METRICS_TOKEN -> requires Bearer token
    app_tok = create_app(_make_prod_settings(tmp_path, metrics_token="prom-secret-token-123"))
    c2 = TestClient(app_tok)
    assert c2.get("/metrics").status_code == 401
    assert c2.get("/metrics", headers={"Authorization": "Bearer wrong"}).status_code == 401
    ok = c2.get("/metrics", headers={"Authorization": "Bearer prom-secret-token-123"})
    assert ok.status_code == 200
    assert "http_requests_total" in ok.text
