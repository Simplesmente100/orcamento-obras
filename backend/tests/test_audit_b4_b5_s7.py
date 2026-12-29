"""Testes de regressão para B4 (desconto por grupo), B5 (BDI diferenciado no portal/worker) e S7 (escape de fórmulas)."""
from __future__ import annotations

import io
from dataclasses import replace
from decimal import Decimal
from pathlib import Path

from fastapi.testclient import TestClient
from openpyxl import load_workbook

from app.config import Settings, load_settings
from app.main import create_app
from tests.helpers import make_register_payload


def _settings(tmp_path: Path) -> Settings:
    base = load_settings()
    return replace(
        base,
        database_url=f"sqlite:///{tmp_path / 'b4_b5_s7.db'}",
        media_local_dir=tmp_path / "media",
        orcaobras_env="dev",
        auto_create_tables=True,
    )


def _register(client: TestClient, email: str = "calc.audit@gmail.com"):
    payload = make_register_payload(email=email, full_name="Calc Audit", org_name="Org Calc")
    r = client.post("/api/v1/auth/register", json=payload)
    assert r.status_code == 201, r.text
    return r.json()


def test_b4_group_discount_maps_sinapi_category_like_frontend(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        owner = _register(client, "b4.owner@gmail.com")
        headers = {"Authorization": f"Bearer {owner['access_token']}"}

        budget_payload = {
            "id": "obra-b4",
            "name": "Obra B4",
            "bdiPadrao": "0",
            "bdiDiferenciado": "0",
            "groupDiscounts": {"SERVICO": "10", "MATERIAL": "5"},
            "stages": [
                {
                    "id": "st-1",
                    "code": "01",
                    "name": "Alvenaria",
                    "items": [
                        {
                            "id": "it-1",
                            "code": "SIN-001",
                            "description": "Alvenaria de bloco",
                            "unit": "M2",
                            "quantity": "10",
                            "baseUnitPrice": "100.00",
                            "category": "PAREDES E PAINÉIS",
                            "kind": "COMPOSICAO",
                        }
                    ],
                }
            ],
        }
        r = client.post(
            "/api/v1/budgets",
            headers=headers,
            json={"id": "obra-b4", "name": "Obra B4", "uf": "CE", "payload": budget_payload},
        )
        assert r.status_code in (200, 201), r.text

        from app.models import BudgetStage
        with app.state.session_factory() as db:
            st = db.query(BudgetStage).filter(BudgetStage.budget_id == "obra-b4").one()
            # 10 * (100 * 0.90) = 900.00 (não 1000.00!)
            assert st.total_direct == Decimal("900.00")


def test_b5_and_s7_differentiated_bdi_in_portal_and_worker_plus_formula_escape(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        owner = _register(client, "b5.s7@gmail.com")
        headers = {"Authorization": f"Bearer {owner['access_token']}"}

        budget_payload = {
            "id": "obra-b5-s7",
            "name": "=CMD|' /C calc'!A0",
            "bdiPadrao": "25",
            "bdiDiferenciado": "10",
            "stages": [
                {
                    "id": "st-1",
                    "code": "01",
                    "name": "Etapa Principal",
                    "items": [
                        {
                            "id": "it-std",
                            "code": "001",
                            "description": "=1+1",
                            "unit": "UN",
                            "quantity": "1",
                            "baseUnitPrice": "1000.00",
                            "useDifferentiatedBdi": False,
                        },
                        {
                            "id": "it-diff",
                            "code": "002",
                            "description": "+SUM(A1:A2)",
                            "unit": "UN",
                            "quantity": "1",
                            "baseUnitPrice": "1000.00",
                            "useDifferentiatedBdi": True,
                        },
                    ],
                }
            ],
        }
        r = client.post(
            "/api/v1/budgets",
            headers=headers,
            json={"id": "obra-b5-s7", "name": "=CMD|' /C calc'!A0", "uf": "CE", "payload": budget_payload},
        )
        assert r.status_code in (200, 201), r.text

        # B5 no Portal do Cliente
        pl = client.post(
            "/api/v1/portal-links",
            headers=headers,
            json={"budget_id": "obra-b5-s7", "title": "Portal B5", "hide_internal_costs": True},
        )
        assert pl.status_code == 201, pl.text
        token = pl.json()["token"]
        pub = client.get(f"/api/v1/portal/{token}")
        assert pub.status_code == 200, pub.text
        pub_data = pub.json()
        assert Decimal(pub_data["summary"]["total_price"]) == Decimal("2350.00")
        sum_items_portal = sum(Decimal(i["client_total"]) for i in pub_data["items"])
        assert sum_items_portal == Decimal("2350.00")

        # B5 + S7 no Worker (CSV)
        j_csv = client.post(
            "/api/v1/jobs/export",
            headers=headers,
            json={"budget_id": "obra-b5-s7", "format": "csv", "include_bdi": True},
        )
        assert j_csv.status_code == 202, j_csv.text
        csv_job = client.get(f"/api/v1/jobs/{j_csv.json()['id']}", headers=headers).json()
        assert csv_job["status"] == "COMPLETED"
        csv_dl = client.get(csv_job["result"]["download_url"], headers=headers)
        assert csv_dl.status_code == 200
        csv_text = csv_dl.content.decode("utf-8-sig")
        assert "'=1+1" in csv_text
        assert "'+SUM(A1:A2)" in csv_text
        assert "1250.00" in csv_text
        assert "1100.00" in csv_text

        # B5 + S7 no Worker (XLSX)
        j_xlsx = client.post(
            "/api/v1/jobs/export",
            headers=headers,
            json={"budget_id": "obra-b5-s7", "format": "xlsx", "include_bdi": True},
        )
        assert j_xlsx.status_code == 202, j_xlsx.text
        xlsx_job = client.get(f"/api/v1/jobs/{j_xlsx.json()['id']}", headers=headers).json()
        xlsx_dl = client.get(xlsx_job["result"]["download_url"], headers=headers)
        assert xlsx_dl.status_code == 200
        wb = load_workbook(io.BytesIO(xlsx_dl.content))
        ws_plan = wb["Planilha Orçamentária"]
        descs = {ws_plan.cell(row=2, column=4).value, ws_plan.cell(row=3, column=4).value}
        assert descs == {"'=1+1", "'+SUM(A1:A2)"}
        bdi_vals = sorted([ws_plan.cell(row=2, column=9).value, ws_plan.cell(row=3, column=9).value])
        assert bdi_vals == [1100.0, 1250.0]
        ws_capa = wb["Capa"]
        assert str(ws_capa.cell(row=2, column=2).value).startswith("'=")
