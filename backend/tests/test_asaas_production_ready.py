"""Preparação para a conta real do Asaas: cadastro sem tokenização, checkout seguro e webhook idempotente por cobrança."""
from __future__ import annotations

from dataclasses import replace
from datetime import UTC, timedelta
from pathlib import Path

import httpx
import pytest
from fastapi.testclient import TestClient

from app.config import load_settings
from app.main import create_app
from app.models import Organization, utcnow
from app.pricing import prices_by_method
from tests.helpers import make_register_payload


def _brt_date(dt) -> str:
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return (dt - timedelta(hours=3)).strftime("%Y-%m-%d")


WEBHOOK_TOKEN = "whsec_asaas_prod_ready_test"


def _settings(tmp_path: Path, *, key: str | None = "asaas_fake_key", env: str = "dev"):
    base = load_settings()
    return replace(
        base,
        database_url=f"sqlite:///{tmp_path / 'asaas_ready.db'}",
        orcaobras_env=env,
        auto_create_tables=True,
        asaas_api_key=key,
        asaas_api_url="https://api.asaas.com/v3",
        asaas_webhook_token=WEBHOOK_TOKEN,
        subscription_grace_days=7,
        s3_bucket="bucket-test" if env == "production" else base.s3_bucket,
    )


def _register(client: TestClient, email: str = "ready.owner@gmail.com", seed: int = 4242):
    r = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email=email, org_name="Ready Obras", seed=seed),
    )
    assert r.status_code == 201, r.text
    data = r.json()
    return data["access_token"], data["organization"]["id"], data


def _resp(status_code: int, payload: dict) -> httpx.Response:
    return httpx.Response(status_code, json=payload, request=httpx.Request("GET", "https://api.asaas.com/v3/x"))


class FakeAsaas:
    def __init__(self) -> None:
        self.calls: list[tuple[str, str, dict | None, dict]] = []
        self.customers_by_ref: list[dict] = []
        self.customer_by_id: dict[str, dict] = {}
        self.subscriptions_by_ref: list[dict] = []
        self.subscription_by_id: dict[str, dict] = {}
        self.payments: dict[str, list[dict]] = {}

    def get(self, url: str, *, headers=None, timeout=None):
        self.calls.append(("GET", url, None, dict(headers or {})))
        if "/customers?externalReference=" in url:
            return _resp(200, {"data": self.customers_by_ref})
        if "/customers/" in url:
            cid = url.rsplit("/", 1)[1]
            if cid in self.customer_by_id:
                return _resp(200, self.customer_by_id[cid])
            return _resp(404, {"errors": [{"code": "not_found"}]})
        if "/subscriptions?externalReference=" in url:
            return _resp(200, {"data": self.subscriptions_by_ref})
        if url.endswith("/payments"):
            sid = url.split("/subscriptions/")[1].split("/")[0]
            return _resp(200, {"data": self.payments.get(sid, [])})
        if "/subscriptions/" in url:
            sid = url.rsplit("/", 1)[1]
            if sid in self.subscription_by_id:
                return _resp(200, self.subscription_by_id[sid])
            return _resp(404, {})
        raise AssertionError(url)

    def post(self, url: str, *, headers=None, json=None, timeout=None):
        self.calls.append(("POST", url, json, dict(headers or {})))
        if url.endswith("/customers"):
            return _resp(200, {"id": "cus_new"})
        if url.endswith("/subscriptions"):
            self.payments.setdefault("sub_new", [
                {"id": "pay_new", "status": "PENDING", "invoiceUrl": "https://www.asaas.com/i/pay_new"}
            ])
            return _resp(200, {"id": "sub_new", "status": "ACTIVE"})
        raise AssertionError(url)

    def put(self, url: str, *, headers=None, json=None, timeout=None):
        self.calls.append(("PUT", url, json, dict(headers or {})))
        return _resp(200, {"id": url.rsplit("/", 1)[1]})


def _install(monkeypatch: pytest.MonkeyPatch, fake: FakeAsaas) -> None:
    monkeypatch.setattr("app.routers.billing.httpx.get", fake.get)
    monkeypatch.setattr("app.routers.billing.httpx.post", fake.post)
    monkeypatch.setattr("app.routers.billing.httpx.put", fake.put)


def test_register_with_api_key_uses_local_validation_and_never_calls_asaas(tmp_path: Path, monkeypatch):
    def boom(*args, **kwargs):
        raise AssertionError("O cadastro não deve chamar o Asaas")

    monkeypatch.setattr("app.routers.billing.httpx.post", boom)
    monkeypatch.setattr(httpx, "post", boom)
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        mode = client.post("/api/v1/auth/card-setup-intent", json={"email": "ready.owner@gmail.com"})
        assert mode.status_code == 200
        assert mode.json()["mode"] == "local_strict"
        _, _, data = _register(client)
        assert data.get("card_verification_mode", "local_strict") == "local_strict"


def test_checkout_without_key_never_activates_plan(tmp_path: Path):
    app = create_app(_settings(tmp_path, key=None, env="dev"))
    with TestClient(app) as client:
        token, org_id, _ = _register(client)
        r = client.post(
            "/api/v1/billing/checkout",
            headers={"Authorization": f"Bearer {token}"},
            json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "payment_method": "PIX"},
        )
        assert r.status_code == 503
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            assert org.subscription_status == "TRIALING"
            assert org.billing_provider in (None, "")


def test_checkout_creates_customer_without_paid_notifications_and_sends_user_agent(tmp_path: Path, monkeypatch):
    fake = FakeAsaas()
    _install(monkeypatch, fake)
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        token, org_id, _ = _register(client)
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
        body = r.json()
        assert body["mode"] == "live"
        assert body["status"] == "PENDING"
        assert body["checkout_url"] == "https://www.asaas.com/i/pay_new"
        assert body["amount_brl"] == "62.36"
        created = [c for c in fake.calls if c[0] == "POST" and c[1].endswith("/customers")]
        assert len(created) == 1
        assert created[0][2]["notificationDisabled"] is True
        assert all(c[3].get("User-Agent") == "OrcaObrasPro-Backend/1.0" for c in fake.calls)
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            assert org.subscription_status == "TRIALING"
            assert org.external_subscription_id == "sub_new"


def test_checkout_reuses_pending_subscription_instead_of_creating_duplicate(tmp_path: Path, monkeypatch):
    fake = FakeAsaas()
    fake.customers_by_ref = [{"id": "cus_existing", "notificationDisabled": True}]
    fake.subscriptions_by_ref = [
        {
            "id": "sub_existing",
            "status": "ACTIVE",
            "customer": "cus_existing",
            "billingType": "PIX",
            "cycle": "MONTHLY",
            "value": 60.0,
        }
    ]
    fake.payments["sub_existing"] = [
        {"id": "pay_existing", "status": "PENDING", "invoiceUrl": "https://www.asaas.com/i/pay_existing"}
    ]
    _install(monkeypatch, fake)
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        token, org_id, _ = _register(client)
        for _ in range(2):
            r = client.post(
                "/api/v1/billing/checkout",
                headers={"Authorization": f"Bearer {token}"},
                json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "payment_method": "PIX"},
            )
            assert r.status_code == 200, r.text
            assert r.json()["checkout_id"] == "sub_existing"
            assert r.json()["checkout_url"] == "https://www.asaas.com/i/pay_existing"
        assert not [c for c in fake.calls if c[0] == "POST"]


def test_checkout_blocks_second_subscription_when_already_paid(tmp_path: Path, monkeypatch):
    fake = FakeAsaas()
    fake.customers_by_ref = [{"id": "cus_paid", "notificationDisabled": False}]
    fake.subscriptions_by_ref = [
        {"id": "sub_paid", "status": "ACTIVE", "customer": "cus_paid", "billingType": "PIX", "cycle": "MONTHLY", "value": 60.0}
    ]
    fake.payments["sub_paid"] = [{"id": "pay_paid", "status": "RECEIVED", "invoiceUrl": "https://www.asaas.com/i/pay_paid"}]
    _install(monkeypatch, fake)
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        token, org_id, _ = _register(client)
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            org.subscription_status = "ACTIVE"
            org.current_period_end = utcnow() + timedelta(days=20)
            db.commit()
        r = client.post(
            "/api/v1/billing/checkout",
            headers={"Authorization": f"Bearer {token}"},
            json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "payment_method": "PIX"},
        )
        assert r.status_code == 409, r.text
        put_calls = [c for c in fake.calls if c[0] == "PUT"]
        assert put_calls and put_calls[0][2] == {"notificationDisabled": True}


def test_checkout_timeout_returns_504(tmp_path: Path, monkeypatch):
    def timeout(*args, **kwargs):
        raise httpx.ConnectTimeout("timeout")

    monkeypatch.setattr("app.routers.billing.httpx.get", timeout)
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        token, _, _ = _register(client)
        r = client.post(
            "/api/v1/billing/checkout",
            headers={"Authorization": f"Bearer {token}"},
            json={"plan_key": "PREMIUM", "billing_cycle": "MONTHLY", "payment_method": "PIX", "cpf_cnpj": "52998224725"},
        )
        assert r.status_code == 504


def _webhook(client: TestClient, event_id: str, event: str, payment: dict, token: str = WEBHOOK_TOKEN):
    return client.post(
        "/api/v1/billing/webhooks/asaas",
        headers={"asaas-access-token": token},
        json={"id": event_id, "event": event, "payment": payment},
    )


def test_webhook_confirmed_then_received_extends_period_only_once(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        token, org_id, _ = _register(client)
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            org.external_subscription_id = "sub_card"
            db.commit()
        pay = {"id": "pay_card_1", "subscription": "sub_card", "dueDate": "2027-01-10", "billingType": "CREDIT_CARD"}
        r1 = _webhook(client, "evt_confirmed_1", "PAYMENT_CONFIRMED", pay)
        assert r1.status_code == 200 and r1.json()["organization_updated"] is True
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            first_end = org.current_period_end
            assert org.subscription_status == "ACTIVE"
        assert _brt_date(first_end) == "2027-02-10"

        r2 = _webhook(client, "evt_received_1", "PAYMENT_RECEIVED", pay)
        assert r2.status_code == 200
        assert r2.json()["organization_updated"] is False
        with app.state.session_factory() as db:
            assert db.get(Organization, org_id).current_period_end == first_end

        renewal = {"id": "pay_card_2", "subscription": "sub_card", "dueDate": "2027-02-10"}
        r3 = _webhook(client, "evt_confirmed_2", "PAYMENT_CONFIRMED", renewal)
        assert r3.json()["organization_updated"] is True
        with app.state.session_factory() as db:
            assert _brt_date(db.get(Organization, org_id).current_period_end) == "2027-03-10"


def test_webhook_received_before_confirmed_and_annual_cycle(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        token, org_id, _ = _register(client)
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            org.external_subscription_id = "sub_year"
            db.commit()
        from app.models import AuditLog

        with app.state.session_factory() as db:
            db.add(
                AuditLog(
                    organization_id=org_id,
                    user_email="ready.owner@gmail.com",
                    action="BILLING_CHECKOUT_CREATED",
                    resource_type="subscription",
                    resource_id="sub_year",
                    details_json='{"plan_key": "PREMIUM", "billing_cycle": "ANNUAL"}',
                )
            )
            db.commit()
        pay = {"id": "pay_year_1", "subscription": "sub_year", "dueDate": "2027-01-31"}
        assert _webhook(client, "evt_year_recv", "PAYMENT_RECEIVED", pay).json()["organization_updated"] is True
        with app.state.session_factory() as db:
            end = db.get(Organization, org_id).current_period_end
        assert _brt_date(end) == "2028-01-31"
        assert _webhook(client, "evt_year_conf", "PAYMENT_CONFIRMED", pay).json()["organization_updated"] is False


def test_webhook_ignores_payment_from_replaced_subscription(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        _, org_id, _ = _register(client)
        with app.state.session_factory() as db:
            org = db.get(Organization, org_id)
            org.external_subscription_id = "sub_current"
            org.external_customer_id = "cus_same"
            db.commit()
        r = _webhook(
            client,
            "evt_old_sub",
            "PAYMENT_OVERDUE",
            {"id": "pay_old", "subscription": "sub_old", "customer": "cus_same"},
        )
        assert r.status_code == 200
        with app.state.session_factory() as db:
            assert db.get(Organization, org_id).subscription_status == "TRIALING"


def test_webhook_rejects_invalid_token_and_bad_payload(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        r = _webhook(client, "evt_x", "PAYMENT_RECEIVED", {"id": "p"}, token="wrong-token-with-different-length")
        assert r.status_code == 401
        bad = client.post(
            "/api/v1/billing/webhooks/asaas",
            headers={"asaas-access-token": WEBHOOK_TOKEN, "content-type": "application/json"},
            content=b"{not json",
        )
        assert bad.status_code == 400


def test_prices_by_method_match_decision():
    assert prices_by_method() == {
        "MONTHLY": {"PIX": "60.00", "CREDIT_CARD": "62.36", "BOLETO": "61.99"},
        "ANNUAL": {"PIX": "600.00", "CREDIT_CARD": "619.00", "BOLETO": "601.99"},
    }
