"""Testes de regressão da Fase B — A-SEC-001 (sanitização 422/500 e proteção PCI/PII em erros e logs)."""
from __future__ import annotations

import logging

import pytest
from fastapi.testclient import TestClient

from app.config import load_settings
from app.main import create_app
from app.observability import scrub_sensitive_data


@pytest.fixture
def client(tmp_path, monkeypatch) -> TestClient:
    db_file = tmp_path / "sec001.db"
    monkeypatch.setenv("DATABASE_URL", f"sqlite:///{db_file}")
    monkeypatch.setenv("ORCAOBRAS_JWT_SECRET", "test-sec001-secret-key-32-chars!!")
    monkeypatch.setenv("ORCAOBRAS_ENV", "dev")
    app = create_app(load_settings())
    return TestClient(app)



def test_register_422_never_echoes_pan_cvv_password_cpf_phone_in_response_or_logs(
    client: TestClient, caplog
) -> None:
    caplog.set_level(logging.DEBUG)
    fake_pan = "4539148803436467"
    fake_cvv = "99"  # força 422 (min_length=3)
    fake_pwd = "SecretAuditPass987!"
    fake_cpf = "52998224725"
    fake_phone = "85999887766"

    resp = client.post(
        "/api/v1/auth/register",
        json={
            "full_name": "Teste PCI",
            "email": "pci.reg@gmail.com",
            "password": fake_pwd,
            "cpf": fake_cpf,
            "phone": fake_phone,
            "card_holder_name": "TESTE PCI",
            "card_number": fake_pan,
            "card_exp_month": 12,
            "card_exp_year": 2029,
            "card_cvv": fake_cvv,
        },
    )
    assert resp.status_code == 422
    body_text = resp.text
    logs_text = "\n".join(r.getMessage() for r in caplog.records)

    for secret in (fake_pan, fake_pwd, fake_cpf, fake_phone):
        assert secret not in body_text, f"Valor sensível vazou na resposta 422: {secret}"
        assert secret not in logs_text, f"Valor sensível vazou nos logs: {secret}"

    data = resp.json()
    assert isinstance(data.get("detail"), list) and len(data["detail"]) >= 1
    for item in data["detail"]:
        assert "input" not in item
        assert "msg" in item and "field" in item


def test_auth_and_billing_422_endpoints_never_echo_sensitive_inputs(
    client: TestClient, caplog
) -> None:
    caplog.set_level(logging.DEBUG)
    secrets_by_call = [
        (
            "/api/v1/auth/login",
            {"email": "bad-login@gmail.com", "password": "x"},  # min_length fail or missing
            ["x_secret_login_999"],
        ),
        (
            "/api/v1/auth/reset-password",
            {"token": "tok_sensitive_reset_998877", "new_password": "12"},
            ["tok_sensitive_reset_998877"],
        ),
        (
            "/api/v1/auth/refresh",
            {"refresh_token": 1234567890123456},  # tipo inválido
            ["1234567890123456"],
        ),
        (
            "/api/v1/billing/checkout",
            {"plan_key": "INVALID_PLAN", "billing_cycle": "MONTHLY", "payment_method": "PIX"},
            ["INVALID_PLAN"],
        ),
    ]
    for path, payload, forbidden in secrets_by_call:
        resp = client.post(path, json=payload)
        assert resp.status_code in (400, 401, 422)
        if resp.status_code == 422:
            for item in resp.json().get("detail", []):
                assert "input" not in item
            for val in forbidden:
                assert val not in resp.text

    # /metrics nunca contém valores de payload
    m_resp = client.get("/metrics")
    assert m_resp.status_code == 200
    assert "tok_sensitive_reset_998877" not in m_resp.text


def test_scrub_sensitive_data_redacts_nested_pci_and_pii() -> None:
    event = {
        "request": {
            "data": {
                "card_number": "4539148803436467",
                "card_cvv": "739",
                "password": "MyPassword123!",
                "cpf": "52998224725",
                "phone": "+5585999112233",
                "refresh_token": "tok123",
                "safe_field": "ok",
            }
        }
    }
    scrubbed = scrub_sensitive_data(event)
    data = scrubbed["request"]["data"]  # type: ignore[index]
    for key in ("card_number", "card_cvv", "password", "cpf", "phone", "refresh_token"):
        assert data[key] == "[REDACTED]"
    assert data["safe_field"] == "ok"

def test_register_rejects_raw_card_over_http_in_production(tmp_path):
    """A-SEC-002: em produção, rejeita PAN/CVV enviados fora de HTTPS e não ecoa o número."""
    from dataclasses import replace

    from app.config import load_settings
    from app.main import create_app

    fake_pan = "4111111111111111"
    fake_cvv = "987"
    base = load_settings()
    prod_settings = replace(
        base,
        orcaobras_env="production",
        database_url=f"sqlite:///{tmp_path / 'sec002.db'}",
        s3_bucket="orcaobras-prod-media",
        jwt_secret="test-production-jwt-secret-with-more-than-32-bytes-ok",
        asaas_webhook_token="test-prod-asaas-webhook-token-ok",
        stripe_webhook_secret="whsec_test_prod_stripe_webhook_secret_ok",
        cors_origins=["https://simplesmente100.github.io"],
    )
    prod_client = TestClient(create_app(prod_settings))
    resp = prod_client.post(
        "/api/v1/auth/register",
        headers={"x-forwarded-proto": "http"},
        json={
            "email": "eng.teste@gmail.com",
            "password": "StrongPassword123!",
            "full_name": "Eng. Teste Producao",
            "organization_name": "Construtora Teste",
            "cpf": "52998224725",
            "phone": "(85) 99999-8888",
            "card_holder_name": "ENG TESTE PRODUCAO",
            "card_number": fake_pan,
            "card_exp_month": 12,
            "card_exp_year": 2030,
            "card_cvv": fake_cvv,
        },
    )
    assert resp.status_code == 400
    assert "HTTPS" in resp.text
    assert fake_pan not in resp.text
    assert fake_cvv not in resp.text
    assert resp.headers.get("cache-control") == "no-store"
