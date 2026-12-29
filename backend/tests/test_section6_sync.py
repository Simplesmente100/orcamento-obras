"""Testes da Seção 6: idempotência, conflitos 409, soft delete/lixeira/tombstones, revisões e backups SHA-256."""
from __future__ import annotations

from pathlib import Path
from uuid import uuid4

from fastapi.testclient import TestClient

from app.config import Settings
from app.main import create_app
from tests.helpers import make_register_payload
from worker.seed_cloud_bases import seed_cloud_bases


def _make_client(tmp_path: Path) -> TestClient:
    bases_dir = tmp_path / "bases"
    seed_cloud_bases(bases_dir)
    settings = Settings(
        database_url=f"sqlite:///{tmp_path / 'section6.db'}",
        bases_dir=bases_dir,
        bases_pg_url=None,
        public_bases=False,
        jwt_secret="section6-sync-super-secret-key-32bytes!",
        jwt_access_ttl_seconds=900,
        jwt_refresh_ttl_seconds=86400 * 7,
        cors_origins=["https://simplesmente100.github.io", "http://localhost:5173"],
        auth_rate_limit_per_min=200,
        asaas_api_key=None,
        asaas_api_url="https://api.asaas.com/v3",
        asaas_webhook_token="test-asaas",
        stripe_secret_key=None,
        stripe_webhook_secret="whsec_test",
        app_base_url="https://simplesmente100.github.io/orcamento-obras",
        media_local_dir=tmp_path / "media",
        email_provider="dev",
        orcaobras_env="dev",
        auto_create_tables=True,
        subscription_grace_days=7,
    )
    app = create_app(settings)
    return TestClient(app)


def _register_and_auth(client: TestClient, email: str, org_name: str, seed: int) -> dict[str, str]:
    payload = make_register_payload(email=email, org_name=org_name, seed=seed)
    res = client.post("/api/v1/auth/register", json=payload)
    assert res.status_code == 201, res.text
    token = res.json()["access_token"]
    return {"Authorization": f"Bearer {token}"}


def _sample_budget_payload(budget_id: str, name: str, qty: str = "10", price: str = "100.00") -> dict:
    return {
        "id": budget_id,
        "name": name,
        "uf": "CE",
        "bdiPadrao": "20.00",
        "bdiDiferenciado": "10.00",
        "stages": [
            {
                "id": "st-1",
                "name": "Serviços Preliminares",
                "order": 1,
                "items": [
                    {
                        "id": "it-1",
                        "code": "88309",
                        "description": "Pedreiro com encargos",
                        "unit": "H",
                        "quantity": qty,
                        "baseUnitPrice": price,
                        "manualUnitPrice": None,
                        "priceStatus": "BASE",
                        "useDifferentiatedBdi": False,
                    }
                ],
            }
        ],
    }


def test_idempotent_create_and_upsert_prevent_duplicates(tmp_path: Path):
    client = _make_client(tmp_path)
    headers = _register_and_auth(client, "idem@engenharia.com.br", "Construtora Idem", seed=601)

    bid = str(uuid4())
    idem_key = f"op-{uuid4()}"
    body = {
        "name": "Escola Municipal",
        "uf": "CE",
        "base_revision": 0,
        "payload": _sample_budget_payload(bid, "Escola Municipal"),
    }

    r1 = client.put(f"/api/v1/budgets/{bid}/upsert", json=body, headers={**headers, "Idempotency-Key": idem_key})
    assert r1.status_code == 200, r1.text
    assert r1.json()["version"] == 1

    # Repetir a mesma chave de idempotência NÃO pode duplicar nem incrementar versão
    r2 = client.put(f"/api/v1/budgets/{bid}/upsert", json=body, headers={**headers, "Idempotency-Key": idem_key})
    assert r2.status_code == 200, r2.text
    assert r2.json()["version"] == 1
    assert r2.json()["id"] == bid

    listed = client.get("/api/v1/budgets", headers=headers)
    assert listed.status_code == 200
    assert listed.json()["total"] == 1


def test_conflict_409_and_force_resolution_with_backup_revision(tmp_path: Path):
    client = _make_client(tmp_path)
    headers = _register_and_auth(client, "conflito@engenharia.com.br", "Construtora Conflito", seed=602)

    bid = str(uuid4())
    # Dispositivo A cria v1
    r1 = client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={"name": "Obra v1", "uf": "CE", "base_revision": 0, "payload": _sample_budget_payload(bid, "Obra v1")},
        headers=headers,
    )
    assert r1.status_code == 200
    assert r1.json()["version"] == 1

    # Dispositivo A atualiza para v2
    r2 = client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={"name": "Obra v2 (Servidor)", "uf": "CE", "base_revision": 1, "payload": _sample_budget_payload(bid, "Obra v2 (Servidor)", qty="20")},
        headers=headers,
    )
    assert r2.status_code == 200
    assert r2.json()["version"] == 2

    # Dispositivo B tenta salvar com base_revision=1 (desatualizada) -> 409 Conflict
    r_conflict = client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={"name": "Obra v2 (Local B)", "uf": "CE", "base_revision": 1, "payload": _sample_budget_payload(bid, "Obra v2 (Local B)", qty="30")},
        headers=headers,
    )
    assert r_conflict.status_code == 409, r_conflict.text
    err = r_conflict.json()
    assert err["code"] == "VERSION_CONFLICT"
    assert err["server_revision"] == 2
    assert err["server_budget"]["name"] == "Obra v2 (Servidor)"

    # Resolução: Manter local (force=True) -> cria CONFLICT_BACKUP e sobe para v3
    r_force = client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={
            "name": "Obra v2 (Local B)",
            "uf": "CE",
            "base_revision": 1,
            "force": True,
            "payload": _sample_budget_payload(bid, "Obra v2 (Local B)", qty="30"),
        },
        headers=headers,
    )
    assert r_force.status_code == 200, r_force.text
    assert r_force.json()["version"] == 3

    revs = client.get(f"/api/v1/budgets/{bid}/revisions", headers=headers).json()
    sources = [r["source"] for r in revs]
    assert "CONFLICT_BACKUP" in sources


def test_soft_delete_tombstones_trash_restore_and_purge(tmp_path: Path):
    client = _make_client(tmp_path)
    headers = _register_and_auth(client, "lixeira@engenharia.com.br", "Construtora Lixeira", seed=603)

    bid = str(uuid4())
    client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={"name": "Obra Descartável", "uf": "CE", "base_revision": 0, "payload": _sample_budget_payload(bid, "Obra Descartável")},
        headers=headers,
    )

    # Soft delete via /sync deleted_ids
    sync_del = client.post(
        "/api/v1/budgets/sync",
        json={"budgets": [], "deleted_ids": [{"id": bid}], "include_deleted": True},
        headers=headers,
    )
    assert sync_del.status_code == 200, sync_del.text
    data = sync_del.json()
    assert bid in data["deleted_ids"]
    assert len(data["budgets"]) == 0
    assert any(t["id"] == bid and t["deleted_at"] is not None for t in data["deleted_budgets"])

    # Lixeira lista o item
    trash = client.get("/api/v1/budgets/trash", headers=headers)
    assert trash.status_code == 200
    assert trash.json()["total"] == 1

    # Restaurar da lixeira
    restored = client.post(f"/api/v1/budgets/{bid}/restore", headers=headers)
    assert restored.status_code == 200, restored.text
    assert restored.json()["deleted_at"] is None
    assert client.get("/api/v1/budgets/trash", headers=headers).json()["total"] == 0

    # Deletar novamente e purgar permanentemente
    assert client.delete(f"/api/v1/budgets/{bid}", headers=headers).status_code == 204
    assert client.delete(f"/api/v1/budgets/{bid}/purge", headers=headers).status_code == 204
    assert client.get(f"/api/v1/budgets/{bid}?include_deleted=true", headers=headers).status_code == 404


def test_revisions_history_and_restore(tmp_path: Path):
    client = _make_client(tmp_path)
    headers = _register_and_auth(client, "revisoes@engenharia.com.br", "Construtora Revisões", seed=604)

    bid = str(uuid4())
    client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={"name": "Galpão Rev 1", "uf": "CE", "base_revision": 0, "payload": _sample_budget_payload(bid, "Galpão Rev 1", qty="10")},
        headers=headers,
    )
    manual_rev = client.post(
        f"/api/v1/budgets/{bid}/revisions",
        json={"label": "Fechamento Licitação", "notes": "Antes de alteração de quantitativos"},
        headers=headers,
    )
    assert manual_rev.status_code == 201, manual_rev.text
    rev_id = manual_rev.json()["id"]

    # Altera orçamento para v2
    r2 = client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={"name": "Galpão Rev 2", "uf": "CE", "base_revision": 1, "payload": _sample_budget_payload(bid, "Galpão Rev 2", qty="99")},
        headers=headers,
    )
    assert r2.status_code == 200
    assert r2.json()["version"] == 2

    # Restaura revisão manual -> v3 e cria snapshot PRE_RESTORE
    restored = client.post(f"/api/v1/budgets/{bid}/revisions/{rev_id}/restore", headers=headers)
    assert restored.status_code == 200, restored.text
    assert restored.json()["version"] == 3
    assert restored.json()["name"] == "Galpão Rev 1"
    assert restored.json()["payload"]["stages"][0]["items"][0]["quantity"] == "10"

    revs = client.get(f"/api/v1/budgets/{bid}/revisions", headers=headers).json()
    assert any(r["source"] == "PRE_RESTORE" for r in revs)


def test_server_backup_sha256_validation_and_restore(tmp_path: Path):
    client = _make_client(tmp_path)
    headers = _register_and_auth(client, "backup@engenharia.com.br", "Construtora Backup", seed=605)
    other_headers = _register_and_auth(client, "outra@engenharia.com.br", "Outra Construtora", seed=606)

    bid = str(uuid4())
    client.put(
        f"/api/v1/budgets/{bid}/upsert",
        json={"name": "Hospital Regional", "uf": "CE", "base_revision": 0, "payload": _sample_budget_payload(bid, "Hospital Regional")},
        headers=headers,
    )

    # Criar backup no servidor
    bk_res = client.post("/api/v1/budgets/backups", json={"label": "Backup Pré-Entrega", "include_trash": True}, headers=headers)
    assert bk_res.status_code == 201, bk_res.text
    bk = bk_res.json()
    assert bk["budget_count"] == 1
    assert len(bk["sha256_checksum"]) == 64

    # Isolamento multi-tenant: outra organização não vê nem baixa o backup
    assert client.get(f"/api/v1/budgets/backups/{bk['id']}/download", headers=other_headers).status_code == 404

    # Download do envelope
    envelope = client.get(f"/api/v1/budgets/backups/{bk['id']}/download", headers=headers).json()
    assert envelope["format"] == "orcaobras-backup"
    assert envelope["sha256"] == bk["sha256_checksum"]

    # Adulteração do backup deve ser rejeitada (400)
    tampered = dict(envelope)
    tampered["data"] = {"budgets": [{"id": bid, "name": "ADULTERADO"}]}
    bad_restore = client.post(
        "/api/v1/budgets/backups/restore",
        json={"envelope": tampered, "mode": "merge", "confirm_overwrite": True},
        headers=headers,
    )
    assert bad_restore.status_code == 400
    assert "SHA-256" in bad_restore.json()["detail"]

    # Replace sem confirmação explícita deve retornar 409
    no_confirm = client.post(
        "/api/v1/budgets/backups/restore",
        json={"backup_id": bk["id"], "mode": "replace", "confirm_overwrite": False},
        headers=headers,
    )
    assert no_confirm.status_code == 409

    # Exclui e purga o orçamento, depois restaura do backup no servidor
    assert client.delete(f"/api/v1/budgets/{bid}", headers=headers).status_code == 204
    assert client.delete(f"/api/v1/budgets/{bid}/purge", headers=headers).status_code == 204

    ok_restore = client.post(
        "/api/v1/budgets/backups/restore",
        json={"backup_id": bk["id"], "mode": "merge", "confirm_overwrite": True},
        headers=headers,
    )
    assert ok_restore.status_code == 200, ok_restore.text
    assert ok_restore.json()["restored"] == 1
    assert ok_restore.json()["sha256_verified"] is True

    fetched = client.get(f"/api/v1/budgets/{bid}", headers=headers)
    assert fetched.status_code == 200
    assert fetched.json()["name"] == "Hospital Regional"
