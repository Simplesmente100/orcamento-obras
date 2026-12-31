"""N6 (servidor): sync/upsert não podem gravar obra com ID que já pertence a outra organização."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import load_settings
from app.main import create_app
from tests.helpers import make_register_payload


def _client(tmp_path: Path) -> TestClient:
    s = replace(
        load_settings(),
        database_url=f"sqlite:///{tmp_path / 'n6.db'}",
        orcaobras_env="dev",
        auto_create_tables=True,
        auth_rate_limit_per_min=100,
        trusted_proxies=("127.0.0.1", "testclient"),
    )
    return TestClient(create_app(s))


def _reg(client: TestClient, email: str, org: str):
    r = client.post("/api/v1/auth/register", json=make_register_payload(email=email, full_name=org, org_name=org, password="SenhaForte#123"))
    assert r.status_code == 201, r.text
    return {"Authorization": f"Bearer {r.json()['access_token']}"}


def test_n6_sync_recusa_id_de_outra_organizacao(tmp_path: Path):
    client = _client(tmp_path)
    a = _reg(client, "n6a@gmail.com", "Empresa A")
    b = _reg(client, "n6b@gmail.com", "Empresa B")
    r = client.post("/api/v1/budgets", headers=a, json={"id": "obra-da-empresa-a", "name": "Obra A", "uf": "CE", "payload": {"x": 1}})
    assert r.status_code == 201, r.text

    sync = client.post(
        "/api/v1/budgets/sync",
        headers=b,
        json={"budgets": [{"id": "obra-da-empresa-a", "name": "Obra A", "uf": "CE", "version": 0, "payload": {"x": 1}}]},
    )
    assert sync.status_code == 200, sync.text
    data = sync.json()
    assert "obra-da-empresa-a" not in data["pushed_ids"]
    assert all(row["id"] != "obra-da-empresa-a" for row in data["budgets"])

    lst = client.get("/api/v1/budgets", headers=b)
    assert lst.status_code == 200
    body = lst.json()
    rows = body["items"] if isinstance(body, dict) and "items" in body else body
    assert all(row["id"] != "obra-da-empresa-a" for row in rows)


def test_n6_upsert_recusa_id_de_outra_organizacao(tmp_path: Path):
    client = _client(tmp_path)
    a = _reg(client, "n6c@gmail.com", "Empresa C")
    b = _reg(client, "n6d@gmail.com", "Empresa D")
    r = client.post("/api/v1/budgets", headers=a, json={"id": "obra-da-empresa-c", "name": "Obra C", "uf": "CE", "payload": {}})
    assert r.status_code == 201, r.text
    up = client.put("/api/v1/budgets/obra-da-empresa-c/upsert", headers=b, json={"name": "Obra C", "uf": "CE", "payload": {}, "base_revision": 0})
    assert up.status_code in (403, 409), up.text
    lst = client.get("/api/v1/budgets", headers=b).json()
    rows = lst["items"] if isinstance(lst, dict) and "items" in lst else lst
    assert all(row["id"] != "obra-da-empresa-c" for row in rows)
