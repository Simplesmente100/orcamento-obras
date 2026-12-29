"""Testes de regressão da Fase B — A-CALC-001, A-CALC-004 e A-CALC-005 (alinhamento backend × motor único)."""
from __future__ import annotations

import json
from decimal import ROUND_DOWN, ROUND_HALF_UP, Decimal

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker

from app.database import Base
from app.models import CloudBudget, Organization
from app.routers.budgets import _extract_bdi_rates, _to_decimal, sync_budget_normalized_tables


def _make_golden_sinapi_ce_payload(mode: str) -> dict:
    """Orçamento de referência com itens reais da SINAPI 2026-11 CE (desconto, preço manual e BDI diferenciado)."""
    return {
        "bdiPadrao": "22.12",
        "bdiDiferenciado": "14.02",
        "roundingConfig": {
            "unitPriceDecimals": 2,
            "totalDecimals": 2,
            "quantityDecimals": 4,
            "mode": mode,
        },
        "stages": [
            {
                "id": "st-1",
                "name": "SERVIÇOS ESTRUTURAIS E TRANSPORTE",
                "order": 1,
                "items": [
                    {"id": "it-1", "code": "100068", "source_key": "sinapi", "quantity": "123.45", "baseUnitPrice": "8.48", "useDifferentiatedBdi": False},
                    {"id": "it-2", "code": "100128", "source_key": "sinapi", "quantity": "3", "baseUnitPrice": "1894.04", "manualUnitPrice": "1950.33", "useDifferentiatedBdi": False},
                    {"id": "it-3", "code": "100207", "source_key": "sinapi", "quantity": "7.75", "baseUnitPrice": "935.34", "discountPercent": "5", "useDifferentiatedBdi": False},
                ],
            },
            {
                "id": "st-2",
                "name": "FORNECIMENTO DE MATERIAIS",
                "order": 2,
                "items": [
                    {"id": "it-4", "code": "1000", "source_key": "sinapi", "quantity": "45.5", "baseUnitPrice": "238.39", "useDifferentiatedBdi": True},
                    {"id": "it-5", "code": "100", "source_key": "sinapi", "quantity": "19", "baseUnitPrice": "53.18", "useDifferentiatedBdi": True},
                    {"id": "it-6", "code": "1", "source_key": "sinapi", "quantity": "0", "baseUnitPrice": "99.85", "useDifferentiatedBdi": True},
                ],
            },
        ],
    }


@pytest.mark.parametrize(
    "mode,rmode,expected_direct,expected_sale",
    [
        ("HALF_UP", ROUND_HALF_UP, Decimal("25641.44"), Decimal("30353.36")),
        ("DOWN", ROUND_DOWN, Decimal("25641.41"), Decimal("30351.92")),
    ],
)
def test_backend_normalized_totals_match_frontend_and_independent_decimal_cent_by_cent(
    mode: str, rmode: str, expected_direct: Decimal, expected_sale: Decimal
) -> None:
    engine = create_engine("sqlite:///:memory:")
    Base.metadata.create_all(engine)
    session_cls = sessionmaker(bind=engine)
    with session_cls() as db:
        org = Organization(id="org-calc", name="Org Calc", slug="org-calc")
        db.add(org)
        db.flush()
        payload = _make_golden_sinapi_ce_payload(mode)
        cb = CloudBudget(
            id=f"golden-{mode}",
            organization_id="org-calc",
            name=f"Golden {mode}",
            uf="CE",
            default_source_key="sinapi",
            default_regime="SEM_DESONERACAO",
            version=1,
            payload_json=json.dumps(payload),
        )
        db.add(cb)
        db.flush()
        direct, sale = sync_budget_normalized_tables(db, cb)
        assert direct == expected_direct
        assert sale == expected_sale


def test_to_decimal_parses_pt_br_thousands_and_currency() -> None:
    assert _to_decimal("1.234,56") == Decimal("1234.56")
    assert _to_decimal("R$ 12.345,67") == Decimal("12345.67")
    assert _to_decimal("1234,56") == Decimal("1234.56")
    assert _to_decimal("1234.56") == Decimal("1234.56")
    assert _to_decimal("—") == Decimal("0")


def test_negative_bdi_is_rejected_with_422_instead_of_silently_zeroed() -> None:
    with pytest.raises(HTTPException) as exc1:
        _extract_bdi_rates({"bdiPadrao": "-15"})
    assert exc1.value.status_code == 422

    with pytest.raises(HTTPException) as exc2:
        _extract_bdi_rates({"bdiPadrao": "22.12", "bdiDiferenciado": "-0.01"})
    assert exc2.value.status_code == 422
