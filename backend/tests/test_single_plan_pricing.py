"""Plano único Premium e preço por ciclo e forma de pagamento."""
from __future__ import annotations

from decimal import ROUND_HALF_UP, Decimal
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from app.plans import PLANS, get_plan, normalize_plan_key
from app.pricing import price_for, prices_by_method
from tests.helpers import make_register_payload


def _settings(tmp_path: Path) -> Settings:
    from dataclasses import replace

    from app.config import load_settings

    base = load_settings()
    return replace(base, database_url=f"sqlite:///{tmp_path / 'pricing.db'}", orcaobras_env="dev", auto_create_tables=True)


def _net(price: Decimal, fixed: str, pct: str) -> Decimal:
    fee = (Decimal(fixed) + price * Decimal(pct) / Decimal(100)).quantize(Decimal("0.01"), rounding=ROUND_HALF_UP)
    return price - fee


def test_single_plan_uses_widest_limits():
    assert list(PLANS) == ["PREMIUM"]
    plan = PLANS["PREMIUM"]
    assert plan.name == "Premium"
    assert (plan.max_budgets, plan.max_members, plan.max_custom_bases) == (500, 100, 100)
    assert plan.audit_retention_days == 1825
    assert plan.trial_days == 7
    for legacy in ("PRO", "EMPRESA"):
        assert normalize_plan_key(legacy) == "PREMIUM"
        assert get_plan(legacy).max_budgets == 500


def test_default_prices_by_method():
    assert prices_by_method() == {
        "MONTHLY": {"PIX": "60.00", "CREDIT_CARD": "60.31", "BOLETO": "60.00"},
        "ANNUAL": {"PIX": "600.00", "CREDIT_CARD": "616.95", "BOLETO": "600.00"},
    }


COST = {"PIX": ("1.99", "0"), "BOLETO": ("1.99", "0"), "CREDIT_CARD": ("0.49", "2.99")}


@pytest.mark.parametrize("cycle", ["MONTHLY", "ANNUAL"])
def test_net_amount_is_not_below_pix(cycle: str):
    pix_net = _net(price_for(cycle, "PIX"), *COST["PIX"])
    for method in ("CREDIT_CARD", "BOLETO"):
        net = _net(price_for(cycle, method), *COST[method])
        assert net >= pix_net
        assert net - pix_net <= Decimal("0.01")


def test_prices_follow_environment_overrides(monkeypatch: pytest.MonkeyPatch):
    monkeypatch.setenv("PLAN_BASE_PRICE_MONTHLY", "100.00")
    monkeypatch.setenv("ASAAS_COST_CARD_PERCENT", "3.99")
    # (100 - 1,99 + 0,49) / (1 - 0,0399) = 102,5943... -> 102,60
    assert price_for("MONTHLY", "CREDIT_CARD") == Decimal("102.60")
    assert price_for("MONTHLY", "PIX") == Decimal("100.00")


def test_plans_endpoint_and_checkout_amount(tmp_path: Path):
    client = TestClient(create_app(_settings(tmp_path)))
    plans = client.get("/api/v1/billing/plans").json()["plans"]
    assert [p["key"] for p in plans] == ["PREMIUM"]
    assert plans[0]["price_monthly_brl"] == "60.00"
    assert plans[0]["price_annual_brl"] == "600.00"
    assert plans[0]["prices_by_method"]["ANNUAL"]["CREDIT_CARD"] == "616.95"

    reg = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email="preco.unico@gmail.com", org_name="Preco Obras", seed=777),
    )
    assert reg.status_code == 201, reg.text
    headers = {"Authorization": f"Bearer {reg.json()['access_token']}"}
    expected = {
        ("MONTHLY", "PIX"): "60.00",
        ("MONTHLY", "CREDIT_CARD"): "60.31",
        ("MONTHLY", "BOLETO"): "60.00",
        ("ANNUAL", "PIX"): "600.00",
        ("ANNUAL", "CREDIT_CARD"): "616.95",
        ("ANNUAL", "BOLETO"): "600.00",
    }
    for (cycle, method), amount in expected.items():
        resp = client.post(
            "/api/v1/billing/checkout",
            headers=headers,
            json={"plan_key": "EMPRESA", "billing_cycle": cycle, "payment_method": method},
        )
        assert resp.status_code == 200, resp.text
        body = resp.json()
        assert body["amount_brl"] == amount
        assert body["plan_key"] == "PREMIUM"
        assert body["provider"] == "ASAAS"
