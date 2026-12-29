"""Garante o limite de armazenamento em todos os caminhos de gravação de orçamentos."""
from uuid import uuid4

import pytest
from sqlalchemy import event

from app.models import Organization
from app.routers import budgets
from tests.test_section6_sync import _make_client, _register_and_auth, _sample_budget_payload


def _usage(client):
    with client.app.state.session_factory() as db:
        org = db.query(Organization).one()
        return budgets.compute_org_storage_usage(db, org.id)["total_bytes"]


@pytest.fixture
def setup(tmp_path):
    client = _make_client(tmp_path)
    headers = _register_and_auth(client, "cota@engenharia.com.br", "Construtora Cota", seed=701)
    return client, headers


def _body(bid, size=10):
    payload = _sample_budget_payload(bid, "Obra")
    payload["notes"] = "ç" * size
    return {"name": "Obra", "uf": "CE", "payload": payload}


@pytest.mark.parametrize(
    "operation",
    [
        "create",
        "upsert_new",
        "upsert_existing",
        "update",
        "sync_new",
        "sync_existing",
        "manual_revision",
        "restore_revision",
        "restore_backup",
    ],
)
def test_storage_limit_applies_to_every_write(setup, monkeypatch, operation):
    client, headers = setup
    bid = str(uuid4())
    initial = client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={**_body(bid, 1000 if operation == "restore_revision" else 10), "base_revision": 0},
        headers={**headers, "Idempotency-Key": "initial"},
    )
    assert initial.status_code == 200, initial.text

    revision = client.post(
        f"/api/v1/budgets/{bid}/revisions", json={"label": "Inicial"}, headers=headers
    )
    assert revision.status_code == 201, revision.text
    backup = client.post("/api/v1/budgets/backups", json={"label": "Backup"}, headers=headers)
    assert backup.status_code == 201, backup.text

    version = 1
    if operation == "restore_revision":
        changed = client.put(
            f"/api/v1/budgets/{bid}/upsert",
            json={**_body(bid, 1), "base_revision": 1},
            headers=headers,
        )
        assert changed.status_code == 200, changed.text
        version = 2

    before = _usage(client)
    original = client.get(f"/api/v1/budgets/{bid}", headers=headers).json()
    original_revs = client.get(f"/api/v1/budgets/{bid}/revisions", headers=headers).json()
    monkeypatch.setattr(budgets, "MAX_ORG_STORAGE_BYTES", before + 5)

    new_id = str(uuid4())
    big = _body(bid, 3000)
    mutation_headers = {**headers, "Idempotency-Key": "rejected"}
    if operation == "create":
        response = client.post("/api/v1/budgets", json={**big, "id": new_id}, headers=mutation_headers)
    elif operation == "upsert_new":
        response = client.put(
            f"/api/v1/budgets/{new_id}/upsert",
            json={**big, "base_revision": 0},
            headers=mutation_headers,
        )
    elif operation == "upsert_existing":
        response = client.put(
            f"/api/v1/budgets/{bid}/upsert",
            json={**big, "base_revision": version},
            headers=mutation_headers,
        )
    elif operation == "update":
        response = client.put(
            f"/api/v1/budgets/{bid}",
            json={**big, "base_revision": version},
            headers=mutation_headers,
        )
    elif operation in ("sync_new", "sync_existing"):
        item_id = new_id if operation == "sync_new" else bid
        response = client.post(
            "/api/v1/budgets/sync",
            json={"budgets": [{**big, "id": item_id, "base_revision": version}]},
            headers=mutation_headers,
        )
    elif operation == "manual_revision":
        response = client.post(
            f"/api/v1/budgets/{bid}/revisions", json={"label": "Outra"}, headers=headers
        )
    elif operation == "restore_revision":
        response = client.post(
            f"/api/v1/budgets/{bid}/revisions/{revision.json()['id']}/restore", headers=headers
        )
    else:
        new_data = client.get(
            f"/api/v1/budgets/backups/{backup.json()['id']}/download", headers=headers
        ).json()
        new_data["data"]["budgets"][0]["payload"] = big["payload"]
        new_data["sha256"] = budgets._compute_sha256(new_data["data"])
        response = client.post(
            "/api/v1/budgets/backups/restore",
            json={"envelope": new_data, "mode": "merge", "confirm_overwrite": True},
            headers=headers,
        )

    assert response.status_code == 413, response.text
    assert "Limite de armazenamento" in response.json()["detail"]
    assert _usage(client) == before
    assert client.get(f"/api/v1/budgets/{bid}", headers=headers).json() == original
    assert client.get(f"/api/v1/budgets/{bid}/revisions", headers=headers).json() == original_revs
    assert client.get(f"/api/v1/budgets/{new_id}", headers=headers).status_code == 404

    # Uma repetição de operação já confirmada continua retornando o resultado anterior.
    retry = client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={**_body(bid), "base_revision": 0},
        headers={**headers, "Idempotency-Key": "initial"},
    )
    assert retry.status_code == 200, retry.text

    # Liberar espaço permite salvar novamente, inclusive reutilizando a chave rejeitada.
    deleted = client.delete(f"/api/v1/budgets/backups/{backup.json()['id']}", headers=headers)
    assert deleted.status_code == 204
    monkeypatch.setattr(budgets, "MAX_ORG_STORAGE_BYTES", 15 * 1024 * 1024)
    saved = client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={**big, "base_revision": version},
        headers=mutation_headers,
    )
    assert saved.status_code == 200, saved.text


def test_storage_usage_is_calculated_in_database(setup):
    client, headers = setup
    bid = str(uuid4())
    assert client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={**_body(bid, 50), "base_revision": 0},
        headers=headers,
    ).status_code == 200

    from app.models import BudgetBackup, BudgetRevision, CloudBudget

    with client.app.state.session_factory() as db:
        org = db.query(Organization).one()
        expected = {}
        for key, model in (
            ("budgets_bytes", CloudBudget),
            ("revisions_bytes", BudgetRevision),
            ("backups_bytes", BudgetBackup),
        ):
            expected[key] = sum(
                len((row.payload_json or "").encode("utf-8"))
                for row in db.query(model).filter(model.organization_id == org.id)
            )
        statements = []
        engine = db.get_bind()

        def capture(conn, cursor, statement, parameters, context, executemany):
            statements.append(statement)

        event.listen(engine, "before_cursor_execute", capture)
        try:
            usage = budgets.compute_org_storage_usage(db, org.id)
        finally:
            event.remove(engine, "before_cursor_execute", capture)

    for key, value in expected.items():
        assert usage[key] == value
    assert len(statements) == 1
    assert "sum(" in statements[0].lower()
