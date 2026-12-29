"""Testes de regressão para S5, S6, B7, B9 e B12."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient

from worker.seed_cloud_bases import seed_cloud_bases
from app.config import Settings, load_settings
from app.main import create_app
from tests.helpers import make_register_payload


def _settings(tmp_path: Path, **overrides) -> Settings:
    base = load_settings()
    opts = {
        "database_url": f"sqlite:///{tmp_path / 's5_s6_b9_b12.db'}",
        "orcaobras_env": "dev",
        "auto_create_tables": True,
        "auth_rate_limit_per_min": 5,
        "trusted_proxies": ("127.0.0.1", "testclient"),
        **overrides,
    }
    return replace(base, **opts)


def _reg(client: TestClient, email: str, org_name: str, password: str = "SenhaForte#123"):
    r = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email=email, full_name=org_name, org_name=org_name, password=password),
    )
    assert r.status_code == 201, r.text
    return r.json()


def test_s5_portal_min_password_header_only_and_rate_limit(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        owner = _reg(client, "s5.owner@gmail.com", "Org S5")
        headers = {"Authorization": f"Bearer {owner['access_token']}"}
        client.post("/api/v1/budgets", headers=headers, json={"id": "b-s5", "name": "Obra S5", "uf": "CE", "payload": {}})

        # Senha curta (< 8 chars) rejeitada com 422
        r_short = client.post(
            "/api/v1/portal-links",
            headers=headers,
            json={"budget_id": "b-s5", "password": "1234"},
        )
        assert r_short.status_code == 422

        # Senha válida (>= 8 chars)
        r_ok = client.post(
            "/api/v1/portal-links",
            headers=headers,
            json={"budget_id": "b-s5", "password": "SenhaPortal#2026"},
        )
        assert r_ok.status_code == 201
        tok = r_ok.json()["token"]

        # Senha na URL (?password=...) NÃO é aceita (retorna 401)
        r_query = client.get(f"/api/v1/portal/{tok}?password=SenhaPortal%232026")
        assert r_query.status_code == 401

        # Header X-Portal-Password funciona
        r_hdr = client.get(f"/api/v1/portal/{tok}", headers={"X-Portal-Password": "SenhaPortal#2026"})
        assert r_hdr.status_code == 200

        # Múltiplas senhas erradas disparam rate limit 429
        got_429 = False
        for _ in range(10):
            rr = client.get(f"/api/v1/portal/{tok}", headers={"X-Portal-Password": "Errada#999"})
            if rr.status_code == 429:
                got_429 = True
                break
        assert got_429 is True


def test_s6_forged_left_x_forwarded_for_does_not_bypass_rate_limit(tmp_path: Path):
    app = create_app(_settings(tmp_path, auth_rate_limit_per_min=3))
    with TestClient(app) as client:
        got_429 = False
        for i in range(6):
            # Atacante forja primeiro IP diferente em cada tentativa, mas proxy acrescenta IP real à direita
            r = client.post(
                "/api/v1/auth/login",
                headers={"X-Forwarded-For": f"10.0.0.{i + 1}, 203.0.113.50"},
                json={"email": "ninguem@gmail.com", "password": "errada"},
            )
            if r.status_code == 429:
                got_429 = True
                break
        assert got_429 is True


def test_b7_backup_restore_replace_removes_newer_budgets(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        owner = _reg(client, "b7.owner@gmail.com", "Org B7")
        h = {"Authorization": f"Bearer {owner['access_token']}"}

        client.post("/api/v1/budgets", headers=h, json={"id": "obra-antiga", "name": "Obra Antiga", "uf": "CE", "payload": {}})
        bk = client.post("/api/v1/budgets/backups", headers=h, json={"label": "Backup 1"}).json()

        # Cria obra nova DEPOIS do backup
        client.post("/api/v1/budgets", headers=h, json={"id": "obra-nova", "name": "Obra Nova", "uf": "CE", "payload": {}})
        assert len(client.get("/api/v1/budgets", headers=h).json()["items"]) == 2

        # Restore em modo replace deve remover obra-nova
        res = client.post(
            "/api/v1/budgets/backups/restore",
            headers=h,
            json={"backup_id": bk["id"], "mode": "replace", "confirm_overwrite": True},
        )
        assert res.status_code == 200, res.text
        assert res.json()["removed"] == 1
        active_ids = [b["id"] for b in client.get("/api/v1/budgets", headers=h).json()["items"]]
        assert active_ids == ["obra-antiga"]


def test_b9_user_in_two_orgs_can_list_and_switch_organization(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        u1 = _reg(client, "multi.user@gmail.com", "Empresa Um", password="MultiPassword#1")
        u2 = _reg(client, "owner.dois@gmail.com", "Empresa Dois")

        # Empresa Dois convida multi.user@gmail.com
        client.post(
            "/api/v1/org/invite",
            headers={"Authorization": f"Bearer {u2['access_token']}"},
            json={"email": "multi.user@gmail.com", "role": "ADMIN"},
        )
        mails = [m for m in app.state.email_service.outbox if m.metadata.get("type") == "org_invite" and m.to == "multi.user@gmail.com"]
        tok = mails[-1].text.split("Token: ")[-1].strip()
        acc = client.post(
            "/api/v1/org/accept-invite",
            headers={"Authorization": f"Bearer {u1['access_token']}"},
            json={"token": tok},
        )
        assert acc.status_code == 200, acc.text

        # Lista organizações do usuário -> vê as 2
        orgs_resp = client.get("/api/v1/auth/organizations", headers={"Authorization": f"Bearer {u1['access_token']}"})
        assert orgs_resp.status_code == 200
        org_ids = {o["id"] for o in orgs_resp.json()["organizations"]}
        assert org_ids == {u1["organization"]["id"], u2["organization"]["id"]}

        # Troca para Empresa Dois
        sw = client.post(
            "/api/v1/auth/switch-organization",
            headers={"Authorization": f"Bearer {u1['access_token']}"},
            json={"organization_id": u2["organization"]["id"]},
        )
        assert sw.status_code == 200, sw.text
        assert sw.json()["organization"]["id"] == u2["organization"]["id"]
        assert sw.json()["role"] == "ADMIN"


def test_b12_cursor_pagination_with_search_never_repeats_or_drops_items(tmp_path: Path):
    bases_dir = tmp_path / "bases"
    seed_cloud_bases(bases_dir)
    app = create_app(_settings(tmp_path, bases_dir=bases_dir))
    with TestClient(app) as client:
        u = _reg(client, "b12.user@gmail.com", "Org B12")
        h = {"Authorization": f"Bearer {u['access_token']}"}
        refs = client.get("/api/bases/sinapi/references", headers=h).json()
        ref_key = refs[0]["reference_key"]
        region = refs[0]["region"]

        # Busca com termo amplo usando paginação por cursor de 2 em 2
        collected: list[str] = []
        cursor = None
        for _ in range(20):
            params = {"reference_key": ref_key, "region": region, "q": "a", "limit": 2}
            if cursor:
                params["cursor"] = cursor
            r = client.get("/api/bases/sinapi/items", headers=h, params=params)
            assert r.status_code == 200, r.text
            data = r.json()
            collected.extend(it["code"] for it in data["items"])
            if not data["next_cursor"]:
                break
            cursor = data["next_cursor"]

        # Sem duplicatas e mesma ordem/quantidade que offset=0 limit=100
        r_all = client.get(
            "/api/bases/sinapi/items",
            headers=h,
            params={"reference_key": ref_key, "region": region, "q": "a", "limit": 100},
        )
        all_codes = [it["code"] for it in r_all.json()["items"]]
        assert len(collected) == len(set(collected))
        assert collected == all_codes
