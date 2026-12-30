"""Testes de regressão para B3 (Asaas) e B2 (expiração de assinatura ACTIVE e webhooks)."""
from __future__ import annotations

from dataclasses import replace
from datetime import timedelta
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import Settings, load_settings
from app.main import create_app
from app.models import Organization, utcnow
from tests.helpers import make_register_payload


def _live_settings(tmp_path: Path) -> Settings:
    base = load_settings()
    return replace(
        base,
        database_url=f"sqlite:///{tmp_path / 'asaas_b2_b3.db'}",
        orcaobras_env="dev",
        auto_create_tables=True,
        asaas_api_key="asaas_test_key_123",
        asaas_api_url="https://sandbox.asaas.com/api/v3",
        asaas_webhook_token="whsec_asaas_test_secret",
        subscription_grace_days=5,
    )


def _register_user(client: TestClient, email: str = "asaas.owner@gmail.com", cnpj: str | None = None):

    payload = make_register_payload(email=email, full_name="Owner Asaas", org_name="Obra Asaas")
    if cnpj:
        payload["cnpj"] = cnpj
    r = client.post("/api/v1/auth/register", json=payload)
    assert r.status_code == 201, r.text
    data = r.json()
    return data["access_token"], data["organization"]["id"]


def test_b3_asaas_checkout_requires_cpf_or_cnpj_when_org_has_none(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    def fake_get(url: str, *, headers=None, timeout=None):
        assert "externalReference=" in url
        return httpx.Response(200, json={"data": []})

    def no_post(*args, **kwargs):
        raise AssertionError("Não deve criar cliente sem CPF/CNPJ")

    monkeypatch.setattr("app.routers.billing.httpx.get", fake_get)
    monkeypatch.setattr("app.routers.billing.httpx.post", no_post)
    app = create_app(_live_settings(tmp_path))
    with TestClient(app) as client:
        token, _ = _register_user(client)
        r = client.post(
            "/api/v1/billing/checkout",
            headers={"Authorization": f"Bearer {token}"},
            json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "payment_method": "PIX"},
        )
        assert r.status_code == 422
        assert "CPF ou CNPJ" in r.json()["detail"]


def test_b3_asaas_checkout_sends_next_due_date_cpf_and_fetches_payments_invoice_url(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
):
    app = create_app(_live_settings(tmp_path))
    calls: list[tuple[str, str, dict | None]] = []

    def fake_post(url: str, *, headers=None, json=None, timeout=None):
        calls.append(("POST", url, json))
        if url.endswith("/customers"):
            assert json["cpfCnpj"] == "52998224725"
            return httpx.Response(200, json={"id": "cus_asaas_001"})
        if url.endswith("/subscriptions"):
            assert "nextDueDate" in json and len(json["nextDueDate"]) == 10
            assert json["billingType"] == "CREDIT_CARD"
            assert json["value"] == 62.36
            assert json["cycle"] == "MONTHLY"
            # API v3 real do Asaas NÃO retorna invoiceUrl em POST /subscriptions
            return httpx.Response(200, json={"id": "sub_asaas_001", "status": "ACTIVE"})
        raise AssertionError(f"URL inesperada: {url}")

    def fake_get(url: str, *, headers=None, timeout=None):
        calls.append(("GET", url, None))
        if "externalReference=" in url:
            return httpx.Response(200, json={"data": []})
        assert url.endswith("/subscriptions/sub_asaas_001/payments")
        return httpx.Response(
            200,
            json={
                "data": [
                    {
                        "id": "pay_asaas_001",
                        "invoiceUrl": "https://sandbox.asaas.com/i/pay_asaas_001",
                        "status": "PENDING",
                    }
                ]
            },
        )

    monkeypatch.setattr("app.routers.billing.httpx.post", fake_post)
    monkeypatch.setattr("app.routers.billing.httpx.get", fake_get)

    with TestClient(app) as client:
        token, _ = _register_user(client)
        r = client.post(
            "/api/v1/billing/checkout",
            headers={"Authorization": f"Bearer {token}"},
            json={
                "plan_key": "PREMIUM",
                "billing_cycle": "MONTHLY",
                "payment_method": "CREDIT_CARD",
                "cpf_cnpj": "529.982.247-25",
            },
        )
        assert r.status_code == 200, r.text
        data = r.json()
        assert data["mode"] == "live"
        assert data["checkout_id"] == "sub_asaas_001"
        assert data["amount_brl"] == "62.36"
        assert data["checkout_url"] == "https://sandbox.asaas.com/i/pay_asaas_001"
        assert [c[0] for c in calls] == ["GET", "POST", "GET", "POST", "GET"]


def test_b3_webhook_finds_org_by_subscription_id_without_external_reference(tmp_path: Path):
    app = create_app(_live_settings(tmp_path))
    with TestClient(app) as client:
        token, org_id = _register_user(client)
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            assert org is not None
            org.external_customer_id = "cus_sub_lookup"
            org.external_subscription_id = "sub_lookup_123"
            org.subscription_status = "TRIALING"
            db.commit()

        # Cobrança de assinatura sem externalReference no payment
        wh = client.post(
            "/api/v1/billing/webhooks/asaas",
            headers={"asaas-access-token": "whsec_asaas_test_secret"},
            json={
                "id": "evt_sub_paid_1",
                "event": "PAYMENT_CONFIRMED",
                "payment": {
                    "id": "pay_sub_1",
                    "subscription": "sub_lookup_123",
                    "customer": "cus_sub_lookup",
                },
            },
        )
        assert wh.status_code == 200, wh.text
        assert wh.json()["organization_updated"] is True

        sub = client.get("/api/v1/billing/subscription", headers={"Authorization": f"Bearer {token}"})
        assert sub.status_code == 200
        assert sub.json()["subscription_status"] == "ACTIVE"
        assert sub.json()["subscription_expired"] is False

        # Falha -> PAST_DUE
        wh_fail = client.post(
            "/api/v1/billing/webhooks/asaas",
            headers={"asaas-access-token": "whsec_asaas_test_secret"},
            json={
                "id": "evt_sub_fail_1",
                "event": "PAYMENT_OVERDUE",
                "payment": {"id": "pay_sub_2", "subscription": "sub_lookup_123"},
            },
        )
        assert wh_fail.status_code == 200
        assert wh_fail.json()["organization_updated"] is True
        sub2 = client.get("/api/v1/billing/subscription", headers={"Authorization": f"Bearer {token}"})
        assert sub2.json()["subscription_status"] == "PAST_DUE"

        # Cancelamento via objeto subscription (SUBSCRIPTION_INACTIVATED)
        wh_cancel = client.post(
            "/api/v1/billing/webhooks/asaas",
            headers={"asaas-access-token": "whsec_asaas_test_secret"},
            json={
                "id": "evt_sub_cancel_1",
                "event": "SUBSCRIPTION_INACTIVATED",
                "subscription": {"id": "sub_lookup_123"},
            },
        )
        assert wh_cancel.status_code == 200
        assert wh_cancel.json()["organization_updated"] is True
        sub3 = client.get("/api/v1/billing/subscription", headers={"Authorization": f"Bearer {token}"})
        assert sub3.json()["subscription_status"] == "CANCELED"


def test_b2_active_subscription_expires_after_period_end_plus_grace(tmp_path: Path):
    app = create_app(_live_settings(tmp_path))
    with TestClient(app) as client:
        token, org_id = _register_user(client)
        # Dentro da carência (period_end = -2 dias, grace = 5 dias) -> escrita permitida
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            assert org is not None
            org.plan_key = "PREMIUM"
            org.subscription_status = "ACTIVE"
            org.current_period_end = utcnow() - timedelta(days=2)
            db.commit()

        r_ok = client.post(
            "/api/v1/budgets",
            headers={"Authorization": f"Bearer {token}"},
            json={"id": "b-grace", "name": "Obra Carencia", "payload": {"id": "b-grace", "name": "Obra Carencia"}},
        )
        assert r_ok.status_code in (200, 201), r_ok.text

        # Após carência (period_end = -8 dias, grace = 5 dias) -> escrita bloqueada com 402
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            assert org is not None
            org.current_period_end = utcnow() - timedelta(days=8)
            db.commit()

        r_block = client.post(
            "/api/v1/budgets",
            headers={"Authorization": f"Bearer {token}"},
            json={"id": "b-exp", "name": "Obra Expirada", "payload": {"id": "b-exp", "name": "Obra Expirada"}},
        )
        assert r_block.status_code == 402

        # Leitura GET continua liberada
        r_get = client.get("/api/v1/budgets", headers={"Authorization": f"Bearer {token}"})
        assert r_get.status_code == 200
        sub = client.get("/api/v1/billing/subscription", headers={"Authorization": f"Bearer {token}"})
        assert sub.json()["subscription_expired"] is True
