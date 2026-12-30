"""Testes de reprodução e regressão para reauditoria: B1 (convites sem e-mail) e N5 (portal com medições aprovadas)."""
from __future__ import annotations

from dataclasses import replace
from decimal import Decimal
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings, load_settings
from app.main import create_app
from app.models import User
from tests.helpers import make_register_payload


def _settings(tmp_path: Path, **overrides) -> Settings:
    base = load_settings()
    opts = {
        "database_url": f"sqlite:///{tmp_path / 'audit2_b1_n5.db'}",
        "orcaobras_env": "dev",
        "auto_create_tables": True,
        "email_provider": "dev",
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


def test_b1_existing_and_new_user_can_view_and_accept_pending_invites_without_email(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        owner = _reg(client, "b1.owner@gmail.com", "Construtora Alpha")
        existing = _reg(client, "b1.existing@gmail.com", "Engenharia Beta")
        attacker = _reg(client, "b1.attacker@gmail.com", "Attacker Org")

        h_owner = {"Authorization": f"Bearer {owner['access_token']}"}
        h_existing = {"Authorization": f"Bearer {existing['access_token']}"}
        h_attacker = {"Authorization": f"Bearer {attacker['access_token']}"}

        # Owner convida conta já existente (sem e-mail configurado)
        inv = client.post(
            "/api/v1/org/invite",
            headers=h_owner,
            json={"email": "b1.existing@gmail.com", "role": "ORCAMENTISTA"},
        )
        assert inv.status_code == 201, inv.text
        assert inv.json()["email_sent"] is False
        assert inv.json()["invite_url"]
        existing_invite_url = inv.json()["invite_url"]

        # Rota exige autenticação
        assert client.get("/api/v1/org/my-invites").status_code == 401

        # Conta convidada vê o convite pendente ao entrar na própria conta
        my_invs = client.get("/api/v1/org/my-invites", headers=h_existing)
        assert my_invs.status_code == 200, my_invs.text
        invites = my_invs.json()["invites"]
        assert len(invites) == 1
        assert invites[0]["org_id"] == owner["organization"]["id"]
        assert invites[0]["org_name"] == "Construtora Alpha"
        assert invites[0]["role"] == "ORCAMENTISTA"
        inv_id = invites[0]["id"]

        # Terceiro não pode aceitar o convite de outra pessoa
        r_atk = client.post(f"/api/v1/org/my-invites/{inv_id}/accept", headers=h_attacker)
        assert r_atk.status_code in (403, 404)

        # Própria conta aceita com segurança
        r_acc = client.post(f"/api/v1/org/my-invites/{inv_id}/accept", headers=h_existing)
        assert r_acc.status_code == 200, r_acc.text
        assert r_acc.json()["organization"]["id"] == owner["organization"]["id"]
        assert r_acc.json()["role"] == "ORCAMENTISTA"

        # Depois de aceito, não aparece mais em pendentes
        my_invs_after = client.get("/api/v1/org/my-invites", headers=h_existing)
        assert my_invs_after.status_code == 200
        assert my_invs_after.json()["invites"] == []

        # Conta criada DEPOIS do convite, sem e-mail verificado, não aceita por ID.
        inv_new = client.post(
            "/api/v1/org/invite",
            headers=h_owner,
            json={"email": "b1.newuser@gmail.com", "role": "ENGENHEIRO"},
        )
        assert inv_new.status_code == 201
        assert inv_new.json()["email_sent"] is False
        assert bool(inv_new.json()["invite_url"]) == bool(existing_invite_url)
        assert set(inv_new.json().keys()) == set(inv.json().keys())
        new_token = inv_new.json()["invite_url"].split("invite=")[-1]

        new_user = _reg(client, "b1.newuser@gmail.com", "Org Nova")
        h_new = {"Authorization": f"Bearer {new_user['access_token']}"}
        new_invs = client.get("/api/v1/org/my-invites", headers=h_new)
        assert new_invs.status_code == 200
        assert len(new_invs.json()["invites"]) == 1
        assert new_invs.json()["invites"][0]["accept_by_id"] is False
        r_acc_new = client.post(
            f"/api/v1/org/my-invites/{new_invs.json()['invites'][0]['id']}/accept",
            headers=h_new,
        )
        assert r_acc_new.status_code == 403, r_acc_new.text

        no_auth = client.post("/api/v1/org/accept-invite", json={"token": new_token})
        assert no_auth.status_code == 401
        assert "access_token" not in no_auth.json()

        wrong = client.post(
            "/api/v1/org/accept-invite",
            headers=h_attacker,
            json={"token": new_token},
        )
        assert wrong.status_code == 403
        assert "access_token" not in wrong.json()

        ok = client.post(
            "/api/v1/org/accept-invite",
            headers=h_new,
            json={"token": new_token},
        )
        assert ok.status_code == 200, ok.text
        assert ok.json()["organization"]["id"] == owner["organization"]["id"]
        assert ok.json()["user"]["email"] == "b1.newuser@gmail.com"

        with app.state.session_factory() as db:
            saved = db.execute(select(User).where(User.email == "b1.newuser@gmail.com")).scalar_one()
            assert saved.email_verified_at is None


def test_n5_public_portal_exposes_approved_measurements_progress_and_bulletins_only(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        owner = _reg(client, "n5.owner@gmail.com", "Org N5")
        h = {"Authorization": f"Bearer {owner['access_token']}"}

        payload = {
            "id": "bud-n5",
            "name": "Residência N5",
            "client": "Cliente N5",
            "uf": "CE",
            "bdiPadrao": "25",
            "bdiDiferenciado": "15",
            "stages": [
                {
                    "id": "st-1",
                    "code": "01",
                    "name": "Estrutura",
                    "items": [
                        {
                            "id": "it-1",
                            "code": "1001",
                            "description": "Concreto estrutural",
                            "unit": "M3",
                            "quantity": "10",
                            "unitPrice": "100",
                            "bdiType": "PADRAO",
                        }
                    ],
                }
            ],
            "measurements": [
                {
                    "id": "bm-1",
                    "number": 1,
                    "title": "1ª Medição Aprovada",
                    "date": "2026-12-10",
                    "periodStart": "2026-12-01",
                    "periodEnd": "2026-12-10",
                    "notes": "Nota interna secreta",
                    "status": "APPROVED",
                    "entries": {"it-1": "4"},
                },
                {
                    "id": "bm-2",
                    "number": 2,
                    "title": "2ª Medição Rascunho",
                    "date": "2026-12-20",
                    "periodStart": "2026-12-11",
                    "periodEnd": "2026-12-20",
                    "notes": "Rascunho não aprovado",
                    "status": "DRAFT",
                    "entries": {"it-1": "6"},
                },
            ],
        }

        r_b = client.post("/api/v1/budgets", headers=h, json={"id": "bud-n5", "name": "Residência N5", "uf": "CE", "payload": payload})
        assert r_b.status_code == 201, r_b.text

        r_link = client.post(
            "/api/v1/portal-links",
            headers=h,
            json={"budget_id": "bud-n5", "title": "Portal N5", "hide_internal_costs": True},
        )
        assert r_link.status_code == 201, r_link.text
        tok = r_link.json()["token"]

        r_pub = client.get(f"/api/v1/portal/{tok}")
        assert r_pub.status_code == 200, r_pub.text
        data = r_pub.json()

        # Total contratado = 10 * 100 * 1.25 = 1250.00
        # Medição aprovada = 4 * 100 * 1.25 = 500.00 (40.00%), saldo = 750.00
        assert Decimal(data["summary"]["total_price"]) == Decimal("1250.00")
        assert data["summary"]["measured_total"] == "500.00"
        assert data["summary"]["remaining_total"] == "750.00"
        assert data["summary"]["progress_pct"] == "40.00"
        assert "total_direct" not in data["summary"]

        assert len(data["stages"]) == 1
        assert data["stages"][0]["measured_price"] == "500.00"
        assert data["stages"][0]["progress_pct"] == "40.00"
        assert "total_direct" not in data["stages"][0]

        assert len(data["bulletins"]) == 1
        assert data["bulletins"][0]["number"] == 1
        assert data["bulletins"][0]["title"] == "1ª Medição Aprovada"
        assert data["bulletins"][0]["date"] == "2026-12-10"
        assert data["bulletins"][0]["total_price"] == "500.00"
        assert data["bulletins"][0]["progress_pct"] == "40.00"
        assert "notes" not in data["bulletins"][0]
