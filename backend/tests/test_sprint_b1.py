"""Suíte abrangente do Sprint B1 — Segurança, Refresh Token Rotation, Redis Rate Limit, Billing Real/Idempotente, Email Verification, Observabilidade e Alembic."""
from __future__ import annotations

import hashlib
import hmac
import json
import os
import sqlite3
import subprocess
import sys
import time
from pathlib import Path
from unittest.mock import MagicMock, patch

import pytest
from fastapi.testclient import TestClient

from app.config import (
    DEFAULT_ASAAS_WEBHOOK_TOKEN,
    DEFAULT_JWT_SECRET,
    DEFAULT_STRIPE_WEBHOOK_SECRET,
    Settings,
    validate_production_settings,
)
from app.main import create_app
from app.models import Organization, OrganizationMember
from app.security import AuthRateLimiter, hash_password, verify_password
from tests.helpers import make_register_payload


def _make_settings(tmp_path: Path, **overrides) -> Settings:
    db_file = tmp_path / "b1.db"
    base = {
        "database_url": f"sqlite:///{db_file}",
        "bases_dir": tmp_path / "bases",
        "bases_pg_url": None,
        "jwt_secret": "b1-test-super-secret-key-with-more-than-32-bytes!",
        "jwt_access_ttl_seconds": 900,
        "jwt_refresh_ttl_seconds": 86400,
        "cors_origins": ["https://simplesmente100.github.io"],
        "auth_rate_limit_per_min": 50,
        "asaas_api_key": None,
        "asaas_api_url": "https://api.asaas.com/v3",
        "asaas_webhook_token": "prod-asaas-webhook-secret-xyz",
        "stripe_secret_key": None,
        "stripe_webhook_secret": "whsec_prod_stripe_secret_xyz",
        "app_base_url": "https://simplesmente100.github.io/orcamento-obras",
        "media_local_dir": tmp_path / "media",
        "email_provider": "dev",
        "orcaobras_env": "dev",
        "require_s3_in_production": True,
    }
    base.update(overrides)
    return Settings(**base)


def _register(client: TestClient, email: str, org_name: str, password: str = "SenhaForte123!") -> dict:
    resp = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(
            email=email,
            org_name=org_name,
            password=password,
            full_name=f"Eng. {org_name}",
        ),
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


# ---------------------------------------------------------------------------
# #1 — Block default secrets in production
# ---------------------------------------------------------------------------
def test_b1_production_rejects_default_secrets_wildcard_cors_and_missing_s3(tmp_path: Path):
    # Default JWT secret rejected
    with pytest.raises(RuntimeError, match="JWT_SECRET"):
        create_app(_make_settings(tmp_path, orcaobras_env="production", jwt_secret=DEFAULT_JWT_SECRET, s3_bucket="my-bucket"))

    # Short JWT secret (< 32 bytes) rejected
    with pytest.raises(RuntimeError, match="32 bytes"):
        create_app(_make_settings(tmp_path, orcaobras_env="production", jwt_secret="short-secret", s3_bucket="my-bucket"))

    # Default Asaas webhook token rejected
    with pytest.raises(RuntimeError, match="ASAAS_WEBHOOK_TOKEN"):
        create_app(_make_settings(tmp_path, orcaobras_env="production", asaas_webhook_token=DEFAULT_ASAAS_WEBHOOK_TOKEN, s3_bucket="my-bucket"))

    # Default Stripe webhook secret rejected
    with pytest.raises(RuntimeError, match="STRIPE_WEBHOOK_SECRET"):
        create_app(_make_settings(tmp_path, orcaobras_env="production", stripe_webhook_secret=DEFAULT_STRIPE_WEBHOOK_SECRET, s3_bucket="my-bucket"))

    # Wildcard CORS rejected
    with pytest.raises(RuntimeError, match="CORS_ORIGINS"):
        create_app(_make_settings(tmp_path, orcaobras_env="production", cors_origins=["*"], s3_bucket="my-bucket"))

    # Missing S3 bucket rejected when require_s3_in_production=True
    with pytest.raises(RuntimeError, match="S3_BUCKET"):
        create_app(_make_settings(tmp_path, orcaobras_env="production", s3_bucket=None))

    # Valid production settings pass validation cleanly
    valid_cfg = _make_settings(tmp_path, orcaobras_env="production", s3_bucket="orcaobras-prod-media")
    validate_production_settings(valid_cfg)


# ---------------------------------------------------------------------------
# #2 — Refresh token rotation, reuse detection, /logout, reset-password revocation
# ---------------------------------------------------------------------------
def test_b1_refresh_token_rotation_reuse_detection_and_logout(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    sess1 = _register(client, "rotacao@obra.com.br", "Construtora Rotação")
    rt1 = sess1["refresh_token"]

    # Rotate rt1 -> rt2
    r2 = client.post("/api/v1/auth/refresh", json={"refresh_token": rt1})
    assert r2.status_code == 200, r2.text
    rt2 = r2.json()["refresh_token"]
    assert rt2 != rt1

    # Reusing already-rotated rt1 triggers reuse detection and revokes the ENTIRE family (including rt2!)
    reuse = client.post("/api/v1/auth/refresh", json={"refresh_token": rt1})
    assert reuse.status_code == 401
    assert "família" in reuse.json()["detail"].lower()

    # Now rt2 (same family) MUST also be rejected
    after_reuse = client.post("/api/v1/auth/refresh", json={"refresh_token": rt2})
    assert after_reuse.status_code == 401

    # Fresh login -> logout revokes refresh token
    login_a = client.post("/api/v1/auth/login", json={"email": "rotacao@obra.com.br", "password": "SenhaForte123!"})
    assert login_a.status_code == 200
    rt_a = login_a.json()["refresh_token"]

    login_b = client.post("/api/v1/auth/login", json={"email": "rotacao@obra.com.br", "password": "SenhaForte123!"})
    assert login_b.status_code == 200
    rt_b = login_b.json()["refresh_token"]
    access_b = login_b.json()["access_token"]

    # Single-session logout revokes only rt_a
    lo1 = client.post("/api/v1/auth/logout", json={"refresh_token": rt_a})
    assert lo1.status_code == 200
    assert lo1.json()["revoked_count"] == 1
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": rt_a}).status_code == 401

    # all_sessions logout revokes remaining rt_b
    lo_all = client.post(
        "/api/v1/auth/logout",
        headers={"Authorization": f"Bearer {access_b}"},
        json={"all_sessions": True},
    )
    assert lo_all.status_code == 200
    assert lo_all.json()["revoked_count"] >= 1
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": rt_b}).status_code == 401


def test_b1_password_reset_revokes_all_active_refresh_tokens(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    sess = _register(client, "reset.revoga@obra.com.br", "Construtora Reset")
    rt = sess["refresh_token"]

    client.post("/api/v1/auth/forgot-password", json={"email": "reset.revoga@obra.com.br"})
    reset_emails = [m for m in app.state.email_service.outbox if m.metadata.get("type") == "password_reset"]
    assert len(reset_emails) == 1
    raw_reset_token = reset_emails[0].text.split("Token: ")[-1].strip()

    r_reset = client.post(
        "/api/v1/auth/reset-password",
        json={"token": raw_reset_token, "new_password": "NovaSenhaSegura456!"},
    )
    assert r_reset.status_code == 200

    # Existing refresh token must now be rejected
    assert client.post("/api/v1/auth/refresh", json={"refresh_token": rt}).status_code == 401


def test_b1_password_hashing_supports_pbkdf2_and_current_hasher():
    # Legacy PBKDF2 hash still verifies
    salt = "00112233445566778899aabbccddeeff"
    dk = hashlib.pbkdf2_hmac("sha256", b"MinhaSenha123", salt.encode("utf-8"), 200_000).hex()
    legacy_hash = f"pbkdf2_sha256$200000${salt}${dk}"
    assert verify_password("MinhaSenha123", legacy_hash) is True
    assert verify_password("Errada", legacy_hash) is False

    # Newly generated hash verifies cleanly
    new_hash = hash_password("SenhaNova999!")
    assert verify_password("SenhaNova999!", new_hash) is True
    assert verify_password("Outra", new_hash) is False


# ---------------------------------------------------------------------------
# #3 — Redis-backed rate limiting, /refresh & /org/accept-invite, X-Forwarded-For spoofing
# ---------------------------------------------------------------------------
def test_b1_rate_limiting_refresh_accept_invite_and_xff_spoofing(tmp_path: Path):
    # Trusted proxies does NOT include TestClient's "testclient" host, so X-Forwarded-For spoofing MUST be ignored!
    app = create_app(_make_settings(tmp_path, auth_rate_limit_per_min=3, trusted_proxies=("10.0.0.1",)))
    client = TestClient(app)

    # 3 attempts on /refresh with DIFFERENT spoofed X-Forwarded-For headers must still hit the same client IP limit!
    for i in range(3):
        resp = client.post(
            "/api/v1/auth/refresh",
            headers={"X-Forwarded-For": f"203.0.113.{i+1}"},
            json={"refresh_token": "not-a-valid-jwt-token"},
        )
        assert resp.status_code == 401

    blocked = client.post(
        "/api/v1/auth/refresh",
        headers={"X-Forwarded-For": "198.51.100.99"},
        json={"refresh_token": "not-a-valid-jwt-token"},
    )
    assert blocked.status_code == 429

    # /org/accept-invite is also rate limited
    for i in range(3):
        r = client.post(
            "/api/v1/org/accept-invite",
            headers={"X-Forwarded-For": f"198.51.100.{i+10}"},
            json={"token": "invalid-invite-token-00000"},
        )
        assert r.status_code == 400
    r4 = client.post(
        "/api/v1/org/accept-invite",
        headers={"X-Forwarded-For": "198.51.100.250"},
        json={"token": "invalid-invite-token-00000"},
    )
    assert r4.status_code == 429


def test_b1_redis_rate_limiter_uses_incr_and_expire():
    fake_redis = MagicMock()
    counts = {"n": 0}

    def _incr(key):
        counts["n"] += 1
        return counts["n"]

    fake_redis.incr.side_effect = _incr
    limiter = AuthRateLimiter(max_requests_per_minute=2, redis_client=fake_redis)
    assert limiter.backend == "redis"

    limiter.check("login:ip:1.2.3.4")
    limiter.check("login:ip:1.2.3.4")
    fake_redis.expire.assert_called_once()

    from fastapi import HTTPException
    with pytest.raises(HTTPException) as exc:
        limiter.check("login:ip:1.2.3.4")
    assert exc.value.status_code == 429


# ---------------------------------------------------------------------------
# #4 & #5 — Production checkout 503, real Asaas/Stripe httpx calls, webhook idempotency & Stripe replay
# ---------------------------------------------------------------------------
def test_b1_production_checkout_returns_503_without_gateway_keys(tmp_path: Path):
    app = create_app(
        _make_settings(
            tmp_path,
            orcaobras_env="production",
            s3_bucket="orcaobras-prod-media",
            asaas_api_key=None,
            stripe_secret_key=None,
        )
    )
    client = TestClient(app)
    owner = _register(client, "prod.billing@obra.com.br", "Prod Billing")
    headers = {"Authorization": f"Bearer {owner['access_token']}"}

    resp = client.post(
        "/api/v1/billing/checkout",
        headers=headers,
        json={"plan_key": "PRO", "billing_cycle": "MONTHLY", "provider": "ASAAS", "payment_method": "PIX"},
    )
    assert resp.status_code == 503

    # Verify organization was NOT upgraded for free
    sub = client.get("/api/v1/billing/subscription", headers=headers).json()
    assert sub["plan_key"] == "PREMIUM"
    assert sub["subscription_status"] == "TRIALING"


def test_b1_real_asaas_and_stripe_checkout_via_httpx(tmp_path: Path):
    app = create_app(
        _make_settings(
            tmp_path,
            orcaobras_env="production",
            s3_bucket="orcaobras-prod-media",
            asaas_api_key="asaas_live_test_key",
            stripe_secret_key="sk_live_test_key",
        )
    )
    client = TestClient(app)
    mock_tok = MagicMock(status_code=200)
    mock_tok.json.return_value = {"creditCardToken": "tok_asaas_live_123"}
    with patch("app.antifraud.httpx.post", return_value=mock_tok):
        owner = _register(client, "live.billing@obra.com.br", "Live Billing")
    headers = {"Authorization": f"Bearer {owner['access_token']}"}

    # Mock Asaas /customers and /subscriptions
    mock_cust = MagicMock(status_code=200)
    mock_cust.json.return_value = {"id": "cus_asaas_123"}
    mock_sub = MagicMock(status_code=200)
    mock_sub.json.return_value = {"id": "sub_asaas_456", "invoiceUrl": "https://api.asaas.com/i/real-invoice-456"}

    with patch("app.routers.billing.httpx.post", side_effect=[mock_cust, mock_sub]) as mock_post:
        r_asaas = client.post(
            "/api/v1/billing/checkout",
            headers=headers,
            json={"plan_key": "PRO", "billing_cycle": "ANNUAL", "provider": "ASAAS", "payment_method": "PIX"},
        )
        assert r_asaas.status_code == 200, r_asaas.text
        data = r_asaas.json()
        assert data["mode"] == "live"
        assert data["checkout_id"] == "sub_asaas_456"
        assert data["checkout_url"] == "https://api.asaas.com/i/real-invoice-456"
        assert mock_post.call_count == 2

    with app.state.session_factory() as db:
        org = db.get(Organization, owner["organization"]["id"])
        assert org.external_customer_id == "cus_asaas_123"
        assert org.external_subscription_id == "sub_asaas_456"

    # Mock Stripe /v1/checkout/sessions
    mock_stripe = MagicMock(status_code=200)
    mock_stripe.json.return_value = {"id": "cs_live_789", "url": "https://checkout.stripe.com/c/pay/cs_live_789"}

    with patch("app.routers.billing.httpx.post", return_value=mock_stripe) as mock_stripe_post:
        r_stripe = client.post(
            "/api/v1/billing/checkout",
            headers=headers,
            json={"plan_key": "EMPRESA", "billing_cycle": "ANNUAL", "provider": "STRIPE", "payment_method": "CREDIT_CARD"},
        )
        assert r_stripe.status_code == 200, r_stripe.text
        sdata = r_stripe.json()
        assert sdata["mode"] == "live"
        assert sdata["checkout_id"] == "cs_live_789"
        assert sdata["checkout_url"] == "https://checkout.stripe.com/c/pay/cs_live_789"
        called_kwargs = mock_stripe_post.call_args.kwargs
        assert called_kwargs["data"]["metadata[plan_key]"] == "EMPRESA"
        assert called_kwargs["data"]["metadata[billing_cycle]"] == "ANNUAL"


def test_b1_webhook_idempotency_and_stripe_replay_protection(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    owner = _register(client, "idem@obra.com.br", "Idem Obras")
    org_id = owner["organization"]["id"]
    headers = {"Authorization": f"Bearer {owner['access_token']}"}

    # Asaas first delivery upgrades org
    asaas_body = {
        "id": "evt_asaas_001",
        "event": "PAYMENT_CONFIRMED",
        "plan_key": "PRO",
        "billing_cycle": "ANNUAL",
        "payment": {"id": "pay_001", "externalReference": org_id},
    }
    r1 = client.post("/api/v1/billing/webhooks/asaas", headers={"asaas-access-token": "prod-asaas-webhook-secret-xyz"}, json=asaas_body)
    assert r1.status_code == 200
    assert r1.json()["organization_updated"] is True

    # Manually downgrade org to verify second duplicate delivery does NOT re-mutate state
    with app.state.session_factory() as db:
        org = db.get(Organization, org_id)
        org.plan_key = "FREE"
        db.commit()

    r2 = client.post("/api/v1/billing/webhooks/asaas", headers={"asaas-access-token": "prod-asaas-webhook-secret-xyz"}, json=asaas_body)
    assert r2.status_code == 200
    assert r2.json()["status"] == "duplicate_ignored"
    assert client.get("/api/v1/billing/subscription", headers=headers).json()["plan_key"] == "FREE"

    # Stripe replay protection: timestamp older than 300s must be rejected with 401
    stripe_payload = json.dumps(
        {
            "id": "evt_stripe_001",
            "type": "checkout.session.completed",
            "data": {"object": {"id": "cs_001", "metadata": {"org_id": org_id, "plan_key": "EMPRESA", "billing_cycle": "ANNUAL"}}},
        }
    ).encode("utf-8")
    old_ts = str(int(time.time()) - 600)
    old_sig = hmac.new(b"whsec_prod_stripe_secret_xyz", f"{old_ts}.".encode() + stripe_payload, hashlib.sha256).hexdigest()
    replay_resp = client.post(
        "/api/v1/billing/webhooks/stripe",
        content=stripe_payload,
        headers={"stripe-signature": f"t={old_ts},v1={old_sig}", "content-type": "application/json"},
    )
    assert replay_resp.status_code == 401

    # Fresh Stripe timestamp succeeds once, then duplicate is ignored
    fresh_ts = str(int(time.time()))
    fresh_sig = hmac.new(b"whsec_prod_stripe_secret_xyz", f"{fresh_ts}.".encode() + stripe_payload, hashlib.sha256).hexdigest()
    ok1 = client.post(
        "/api/v1/billing/webhooks/stripe",
        content=stripe_payload,
        headers={"stripe-signature": f"t={fresh_ts},v1={fresh_sig}", "content-type": "application/json"},
    )
    assert ok1.status_code == 200
    assert ok1.json()["organization_updated"] is True

    ok2 = client.post(
        "/api/v1/billing/webhooks/stripe",
        content=stripe_payload,
        headers={"stripe-signature": f"t={fresh_ts},v1={fresh_sig}", "content-type": "application/json"},
    )
    assert ok2.status_code == 200
    assert ok2.json()["status"] == "duplicate_ignored"


# ---------------------------------------------------------------------------
# #6 — Email verification on registration (no auto-activation of pending invites!)
# ---------------------------------------------------------------------------
def test_b1_register_does_not_auto_activate_pending_invite_until_email_verified(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    # Org A invites eng.convidado@obra.com.br (pending member, user_id=None)
    owner_a = _register(client, "owner.a@obra.com.br", "Org A")
    with app.state.session_factory() as db:
        org_a = db.get(Organization, owner_a["organization"]["id"])
        org_a.plan_key = "PRO"
        db.commit()

    inv = client.post(
        "/api/v1/members",
        headers={"Authorization": f"Bearer {owner_a['access_token']}"},
        json={"email": "eng.convidado@obra.com.br", "display_name": "Eng Convidado", "role": "ORCAMENTISTA"},
    )
    assert inv.status_code == 201
    member_id = inv.json()["id"]
    assert inv.json()["status"] == "INVITED"

    # Now someone registers with eng.convidado@obra.com.br
    reg = _register(client, "eng.convidado@obra.com.br", "Org Pessoal")
    assert reg["user"]["email_verified"] is False

    # Pending invite in Org A MUST STILL BE INVITED (not auto-activated!)
    with app.state.session_factory() as db:
        m = db.get(OrganizationMember, member_id)
        assert m.status == "INVITED"
        assert m.user_id is None

    # Extract verification token from email body (and confirm metadata has NO raw token)
    verify_emails = [
        m for m in app.state.email_service.outbox
        if m.metadata.get("type") == "email_verification" and m.to == "eng.convidado@obra.com.br"
    ]
    assert len(verify_emails) == 1
    assert "token" not in verify_emails[0].metadata
    verify_token = verify_emails[0].text.split("Token: ")[-1].strip()

    # Verify email -> now pending invite activates cleanly
    v_resp = client.post("/api/v1/auth/verify-email", json={"token": verify_token})
    assert v_resp.status_code == 200, v_resp.text
    assert v_resp.json()["email_verified"] is True
    assert v_resp.json()["activated_memberships"] == 1

    with app.state.session_factory() as db:
        m = db.get(OrganizationMember, member_id)
        assert m.status == "ACTIVE"
        assert m.user_id == reg["user"]["id"]


# ---------------------------------------------------------------------------
# #7, #8, #10 — Security headers, X-Request-ID, /healthz, /readyz, /metrics, /api/health
# ---------------------------------------------------------------------------
def test_b1_security_headers_probes_metrics_and_no_path_leak(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    hz = client.get("/healthz", headers={"X-Request-ID": "req-custom-123"})
    assert hz.status_code == 200
    assert hz.json() == {"status": "ok"}
    assert hz.headers["X-Request-ID"] == "req-custom-123"
    assert hz.headers["X-Content-Type-Options"] == "nosniff"
    assert hz.headers["X-Frame-Options"] == "DENY"
    assert hz.headers["Referrer-Policy"] == "strict-origin-when-cross-origin"
    assert "default-src 'none'" in hz.headers["Content-Security-Policy"]

    rz = client.get("/readyz")
    assert rz.status_code == 200
    assert rz.json()["status"] == "ready"
    assert rz.json()["checks"]["database"]["ok"] is True

    # /api/health must NOT leak filesystem paths
    ah = client.get("/api/health")
    assert ah.status_code == 200
    assert "path" not in ah.json()["bases_catalog"]

    # /metrics exposes Prometheus counters and histogram
    met = client.get("/metrics")
    assert met.status_code == 200
    assert "text/plain" in met.headers["content-type"]
    assert "http_requests_total" in met.text
    assert "http_request_duration_seconds_bucket" in met.text


# ---------------------------------------------------------------------------
# #9 — Alembic upgrade head to 0003 & create_app without auto create_all
# ---------------------------------------------------------------------------
@pytest.mark.no_auto_create
def test_b1_alembic_upgrade_head_0003_and_no_implicit_create_all(tmp_path: Path):
    backend_dir = Path(__file__).resolve().parent.parent
    db_path = tmp_path / "alembic_b1.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite:///{db_path}"}
    alembic_bin = Path(sys.executable).parent / "alembic"

    result = subprocess.run([str(alembic_bin), "upgrade", "head"], cwd=str(backend_dir), env=env, capture_output=True, text=True)
    assert result.returncode == 0, f"Alembic upgrade head falhou: {result.stderr}"

    conn = sqlite3.connect(str(db_path))
    try:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        user_cols = {r[1] for r in conn.execute("PRAGMA table_info(users)").fetchall()}
        rev = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    finally:
        conn.close()

    assert rev == "0007_section6_sync_revisions_backup"
    assert {"refresh_tokens", "webhook_events", "email_verification_tokens"}.issubset(tables)
    assert "email_verified_at" in user_cols

    # App boots and serves /readyz against the Alembic-migrated DB with auto_create_tables=False
    app = create_app(_make_settings(tmp_path, database_url=f"sqlite:///{db_path}", auto_create_tables=False))
    client = TestClient(app)
    rz = client.get("/readyz")
    assert rz.status_code == 200
    assert rz.json()["checks"]["alembic"]["current"] == "0007_section6_sync_revisions_backup"
    assert rz.json()["checks"]["alembic"]["up_to_date"] is True

    # On a brand-new unmigrated DB with auto_create_tables=False, create_app MUST NOT call create_all
    empty_db = tmp_path / "empty_no_create.db"
    create_app(_make_settings(tmp_path, database_url=f"sqlite:///{empty_db}", auto_create_tables=False))
    conn2 = sqlite3.connect(str(empty_db))
    try:
        tables2 = {r[0] for r in conn2.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    finally:
        conn2.close()
    assert "users" not in tables2


# ---------------------------------------------------------------------------
# #12 — Email service strips raw tokens from metadata & bounds dev outbox
# ---------------------------------------------------------------------------
def test_b1_email_service_strips_sensitive_tokens_and_bounds_outbox(tmp_path: Path):
    from app.email_service import EmailService

    svc = EmailService(_make_settings(tmp_path, email_provider="dev"))
    rec = svc.send(
        to="eng@obra.com.br",
        subject="Teste",
        html="<p>Teste</p>",
        text="Teste",
        metadata={
            "type": "password_reset",
            "user_id": "u-1",
            "token": "RAW-SECRET-1",
            "reset_token": "RAW-SECRET-2",
            "invite_token": "RAW-SECRET-3",
            "expires_in_minutes": 60,
        },
    )
    assert rec.metadata == {"type": "password_reset", "user_id": "u-1", "expires_in_minutes": 60}
    assert svc.outbox.maxlen == 200
