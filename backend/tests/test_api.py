"""Suíte de testes automatizados (pytest + FastAPI TestClient) do backend SaaS Fase 4."""
from __future__ import annotations

import hashlib
import hmac
import json
import sqlite3
import time
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from tests.helpers import make_register_payload


def _create_sample_sqlite_base(bases_dir: Path) -> None:
    bases_dir.mkdir(parents=True, exist_ok=True)
    db_path = bases_dir / "sinapi.sqlite"
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE base_references (
            reference_key TEXT PRIMARY KEY,
            reference_code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            published_at TEXT,
            imported_at TEXT NOT NULL,
            status TEXT NOT NULL
        );
        CREATE TABLE items (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            description TEXT NOT NULL,
            description_norm TEXT NOT NULL,
            unit TEXT NOT NULL,
            category TEXT
        );
        CREATE TABLE item_prices (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            locality TEXT,
            unit_price TEXT,
            price_status TEXT NOT NULL
        );
        CREATE TABLE compositions (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            description TEXT NOT NULL,
            description_norm TEXT NOT NULL,
            unit TEXT NOT NULL,
            category TEXT
        );
        CREATE TABLE composition_prices (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            locality TEXT,
            base_unit_cost TEXT,
            price_status TEXT NOT NULL,
            as_percent TEXT
        );
        CREATE TABLE composition_items (
            reference_key TEXT NOT NULL,
            composition_code TEXT NOT NULL,
            sequence_no INTEGER NOT NULL,
            item_type TEXT NOT NULL,
            item_code TEXT NOT NULL,
            description TEXT NOT NULL,
            unit TEXT NOT NULL,
            coefficient TEXT NOT NULL,
            situation TEXT
        );
        INSERT INTO base_references VALUES ('sinapi_2026_02', '2026-02', 'CE', 'SEM_DESONERACAO', '2026-02-10', '2026-02-11', 'ACTIVE');
        INSERT INTO items VALUES ('sinapi_2026_02', '00001379', 'CIMENTO PORTLAND CP II-32', 'CIMENTO PORTLAND CP II-32', 'KG', 'MATERIAL');
        INSERT INTO item_prices VALUES ('sinapi_2026_02', '00001379', 'CE', 'SEM_DESONERACAO', 'FORTALEZA', '0.78', 'AVAILABLE');
        INSERT INTO compositions VALUES ('sinapi_2026_02', '87529', 'ALVENARIA DE VEDACAO 9X19X19', 'ALVENARIA DE VEDACAO 9X19X19', 'M2', 'SERVICO');
        INSERT INTO composition_prices VALUES ('sinapi_2026_02', '87529', 'CE', 'SEM_DESONERACAO', 'FORTALEZA', '92.45', 'AVAILABLE', '114.20');
        INSERT INTO composition_items VALUES ('sinapi_2026_02', '87529', 1, 'INSUMO', '00001379', 'CIMENTO PORTLAND CP II-32', 'KG', '4.5000', 'ATIVO');
        """
    )
    conn.commit()
    conn.close()

    catalog = {
        "schema_version": "1.0",
        "updated_at": "2026-02-11T00:00:00Z",
        "bases": [
            {
                "source_key": "sinapi",
                "display_name": "SINAPI",
                "database": "sinapi.sqlite",
                "storage": "sqlite",
            }
        ],
    }
    (bases_dir / "catalog.json").write_text(json.dumps(catalog), encoding="utf-8")


@pytest.fixture()
def client(tmp_path: Path) -> TestClient:
    bases_dir = tmp_path / "bases"
    _create_sample_sqlite_base(bases_dir)
    settings = Settings(
        database_url="sqlite:///:memory:",
        bases_dir=bases_dir,
        bases_pg_url=None,
        jwt_secret="test-secret-key-orcaobras-fase4",
        jwt_access_ttl_seconds=3600,
        jwt_refresh_ttl_seconds=86400,
        cors_origins=["*"],
        auth_rate_limit_per_min=200,
        asaas_api_key=None,
        asaas_api_url="https://sandbox.asaas.com/api/v3",
        asaas_webhook_token="test-asaas-secret-token",
        stripe_secret_key=None,
        stripe_webhook_secret="whsec_test_secret_123",
        app_base_url="http://localhost:5173",
    )
    app = create_app(settings)
    return TestClient(app)


def _register(client: TestClient, email: str, org_name: str, password: str = "SenhaForte123") -> dict:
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


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def test_health_endpoint(client: TestClient):
    resp = client.get("/api/health")
    assert resp.status_code == 200
    data = resp.json()
    assert data["status"] == "ok"
    assert data["database"]["connected"] is True
    assert data["bases_catalog"]["bases_count"] == 1


def test_auth_register_login_me_and_refresh(client: TestClient):
    reg = _register(client, "lucas@construtora-a.com.br", "Construtora A")
    assert reg["role"] == "OWNER"
    assert reg["organization"]["plan_key"] == "PREMIUM"
    assert reg["organization"]["subscription_status"] == "TRIALING"

    me = client.get("/api/v1/auth/me", headers=_auth(reg["access_token"]))
    assert me.status_code == 200
    assert me.json()["user"]["email"] == "lucas@construtora-a.com.br"

    login = client.post(
        "/api/v1/auth/login",
        json={"email": "lucas@construtora-a.com.br", "password": "SenhaForte123"},
    )
    assert login.status_code == 200
    assert "access_token" in login.json()

    refreshed = client.post(
        "/api/v1/auth/refresh",
        json={"refresh_token": reg["refresh_token"]},
    )
    assert refreshed.status_code == 200
    assert refreshed.json()["user"]["email"] == "lucas@construtora-a.com.br"


def test_multi_tenant_isolation_between_organizations(client: TestClient):
    org_a = _register(client, "dono-a@construtora-alfa.com.br", "Org A")
    org_b = _register(client, "dono-b@construtora-beta.com.br", "Org B")

    created = client.post(
        "/api/v1/budgets",
        headers=_auth(org_a["access_token"]),
        json={"name": "Obra Secreta Org A", "uf": "CE", "payload": {"items": []}},
    )
    assert created.status_code == 201
    budget_id = created.json()["id"]

    # Org B cannot list, read, update or delete Org A's budget
    list_b = client.get("/api/v1/budgets", headers=_auth(org_b["access_token"]))
    assert list_b.status_code == 200
    assert list_b.json()["items"] == []
    assert list_b.json()["total"] == 0

    get_b = client.get(f"/api/v1/budgets/{budget_id}", headers=_auth(org_b["access_token"]))
    assert get_b.status_code == 404

    put_b = client.put(
        f"/api/v1/budgets/{budget_id}",
        headers=_auth(org_b["access_token"]),
        json={"name": "Hack", "uf": "CE", "version": 1, "payload": {}},
    )
    assert put_b.status_code == 404


def test_rbac_visualizador_cannot_write_or_delete(client: TestClient):
    owner = _register(client, "owner@rbac.com", "Construtora RBAC")
    # Upgrade to PRO so org can invite members
    up = client.post(
        "/api/v1/billing/checkout",
        headers=_auth(owner["access_token"]),
        json={"plan_key": "PRO", "billing_cycle": "MONTHLY", "provider": "ASAAS", "payment_method": "PIX"},
    )
    assert up.status_code == 200
    assert up.json()["status"] == "ACTIVE"

    inv = client.post(
        "/api/v1/members",
        headers=_auth(owner["access_token"]),
        json={
            "email": "leitor@rbac.com",
            "display_name": "Auditor Externo",
            "role": "VISUALIZADOR",
            "password": "LeitorPassword1",
        },
    )
    assert inv.status_code == 201

    viewer = client.post(
        "/api/v1/auth/login",
        json={"email": "leitor@rbac.com", "password": "LeitorPassword1"},
    ).json()
    assert viewer["role"] == "VISUALIZADOR"

    # Owner creates a budget
    b = client.post(
        "/api/v1/budgets",
        headers=_auth(owner["access_token"]),
        json={"name": "Escola Municipal", "uf": "CE", "payload": {}},
    ).json()

    # Viewer can read, but gets 403 on POST/PUT/DELETE and audit-logs
    assert client.get("/api/v1/budgets", headers=_auth(viewer["access_token"])).status_code == 200
    assert (
        client.post(
            "/api/v1/budgets",
            headers=_auth(viewer["access_token"]),
            json={"name": "Bloqueada", "uf": "CE", "payload": {}},
        ).status_code
        == 403
    )
    assert (
        client.put(
            f"/api/v1/budgets/{b['id']}",
            headers=_auth(viewer["access_token"]),
            json={"name": "Editada", "uf": "CE", "version": 1, "payload": {}},
        ).status_code
        == 403
    )
    assert (
        client.delete(f"/api/v1/budgets/{b['id']}", headers=_auth(viewer["access_token"])).status_code
        == 403
    )
    assert client.get("/api/v1/audit-logs", headers=_auth(viewer["access_token"])).status_code == 403


def test_budget_crud_optimistic_locking_409_and_sync(client: TestClient):
    owner = _register(client, "sync@obra.com", "Sync Engenharia")
    headers = _auth(owner["access_token"])

    created = client.post(
        "/api/v1/budgets",
        headers=headers,
        json={"id": "obra-001", "name": "Galpão Industrial", "uf": "SP", "payload": {"bdi": "25.0"}},
    )
    assert created.status_code == 201
    assert created.json()["version"] == 1

    # Valid update increments version to 2
    u1 = client.put(
        "/api/v1/budgets/obra-001",
        headers=headers,
        json={"name": "Galpão Industrial Rev 1", "uf": "SP", "version": 1, "payload": {"bdi": "26.5"}},
    )
    assert u1.status_code == 200
    assert u1.json()["version"] == 2

    # Stale version 1 triggers HTTP 409 Conflict
    stale = client.put(
        "/api/v1/budgets/obra-001",
        headers=headers,
        json={"name": "Conflito", "uf": "SP", "version": 1, "payload": {}},
    )
    assert stale.status_code == 409

    # Bidirectional sync reports conflict for stale client version and pushes new local budget
    sync_resp = client.post(
        "/api/v1/budgets/sync",
        headers=headers,
        json={
            "budgets": [
                {"id": "obra-001", "name": "Stale Local", "uf": "SP", "version": 1, "payload": {}},
                {"id": "obra-002", "name": "Nova Local", "uf": "CE", "version": 0, "payload": {"a": 1}},
            ]
        },
    )
    assert sync_resp.status_code == 200
    sdata = sync_resp.json()
    assert "obra-002" in sdata["pushed_ids"]
    assert len(sdata["conflicts"]) == 1
    assert sdata["conflicts"][0]["budget_id"] == "obra-001"


def test_audit_trail_records_actions(client: TestClient):
    owner = _register(client, "audit@obra.com", "Auditoria Engenharia")
    headers = _auth(owner["access_token"])

    client.post(
        "/api/v1/budgets",
        headers=headers,
        json={"name": "Hospital Regional", "uf": "CE", "payload": {}},
    )

    logs = client.get("/api/v1/audit-logs", headers=headers)
    assert logs.status_code == 200
    actions = [item["action"] for item in logs.json()["items"]]
    assert "AUTH_REGISTER" in actions
    assert "BUDGET_CREATE" in actions


def test_billing_plans_quotas_and_webhooks(client: TestClient):
    plans_resp = client.get("/api/v1/billing/plans")
    assert plans_resp.status_code == 200
    plan_keys = [p["key"] for p in plans_resp.json()["plans"]]
    assert plan_keys == ["PREMIUM", "EMPRESA"]

    owner = _register(client, "billing@obra.com", "Billing Obras")
    headers = _auth(owner["access_token"])
    org_id = owner["organization"]["id"]

    # Simula organização em cota reduzida legada (max 3 obras) para validar enforcement de cota 402
    with client.app.state.session_factory() as db:
        from app.models import Organization
        org_row = db.get(Organization, org_id)
        org_row.plan_key = "FREE"
        org_row.subscription_status = "ACTIVE"
        db.commit()
    for i in range(3):
        r = client.post("/api/v1/budgets", headers=headers, json={"name": f"Obra {i+1}", "uf": "CE", "payload": {}})
        assert r.status_code == 201
    r4 = client.post("/api/v1/budgets", headers=headers, json={"name": "Obra 4", "uf": "CE", "payload": {}})
    assert r4.status_code == 402

    # Asaas webhook rejects wrong token
    bad_asaas = client.post(
        "/api/v1/billing/webhooks/asaas",
        headers={"asaas-access-token": "wrong"},
        json={"event": "PAYMENT_CONFIRMED", "payment": {"externalReference": org_id}},
    )
    assert bad_asaas.status_code == 401

    # Asaas webhook with valid token upgrades org to PRO
    ok_asaas = client.post(
        "/api/v1/billing/webhooks/asaas",
        headers={"asaas-access-token": "test-asaas-secret-token"},
        json={"event": "PAYMENT_CONFIRMED", "plan_key": "PRO", "payment": {"id": "pay_1", "externalReference": org_id}},
    )
    assert ok_asaas.status_code == 200
    sub = client.get("/api/v1/billing/subscription", headers=headers).json()
    assert sub["plan_key"] == "PREMIUM"

    # Stripe webhook rejects invalid signature and accepts valid HMAC-SHA256
    stripe_payload = json.dumps(
        {
            "type": "checkout.session.completed",
            "data": {"object": {"id": "cs_1", "metadata": {"organization_id": org_id, "plan_key": "EMPRESA"}}},
        }
    ).encode("utf-8")
    assert (
        client.post(
            "/api/v1/billing/webhooks/stripe",
            content=stripe_payload,
            headers={"stripe-signature": "t=123,v1=invalid"},
        ).status_code
        == 401
    )

    ts = str(int(time.time()))
    sig = hmac.new(b"whsec_test_secret_123", f"{ts}.".encode("utf-8") + stripe_payload, hashlib.sha256).hexdigest()
    ok_stripe = client.post(
        "/api/v1/billing/webhooks/stripe",
        content=stripe_payload,
        headers={"stripe-signature": f"t={ts},v1={sig}", "content-type": "application/json"},
    )
    assert ok_stripe.status_code == 200
    sub2 = client.get("/api/v1/billing/subscription", headers=headers).json()
    assert sub2["plan_key"] == "EMPRESA"


def test_bases_contract_and_invalid_source_key(client: TestClient):
    # Sprint B2 (#8): /api/bases* exige Bearer auth por padrão
    assert client.get("/api/bases").status_code == 401
    user = _register(client, "bases-contract@obra.com", "Org Bases")
    headers = _auth(user["access_token"])

    bases = client.get("/api/bases", headers=headers)
    assert bases.status_code == 200
    assert bases.json()["bases"][0]["source_key"] == "sinapi"

    refs = client.get("/api/bases/sinapi/references", headers=headers)
    assert refs.status_code == 200
    assert refs.json()[0]["reference_key"] == "sinapi_2026_02"

    items = client.get(
        "/api/bases/sinapi/items",
        headers=headers,
        params={"reference_key": "sinapi_2026_02", "region": "CE", "regime": "SEM_DESONERACAO", "q": "cimento"},
    )
    assert items.status_code == 200
    items_data = items.json()
    assert items_data["items"][0]["code"] == "00001379"
    assert items_data["items"][0]["price_status"] == "AVAILABLE"
    assert "next_cursor" in items_data

    comp_items = client.get(
        "/api/bases/sinapi/compositions/87529/items",
        headers=headers,
        params={"reference_key": "sinapi_2026_02"},
    )
    assert comp_items.status_code == 200
    assert comp_items.json()[0]["item_code"] == "00001379"

    # Invalid / unknown source_key must be rejected
    assert client.get("/api/bases/inexistente/references", headers=headers).status_code == 404
    assert client.get("/api/bases/sinapi;DROP/references", headers=headers).status_code == 400

    # Sync status endpoint
    sync_status = client.get("/api/v1/bases/sync-status", headers=headers)
    assert sync_status.status_code == 200
    assert sync_status.json()["catalog_bases_count"] == 1
