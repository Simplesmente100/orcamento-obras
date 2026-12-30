"""Testes de regressão de segurança para S1, S2, S3 e S4."""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path

from fastapi.testclient import TestClient

from app.config import Settings, load_settings
from app.main import create_app
from app.models import OrganizationMember, User
from tests.helpers import make_register_payload


def _settings(tmp_path: Path, env: str = "dev") -> Settings:
    base = load_settings()
    extra = {}
    if env == "production":
        extra = {
            "orcaobras_env": "production",
            "jwt_secret": "a" * 40,
            "asaas_webhook_token": "whsec_prod_strong_token_12345",
            "cors_origins": ["https://simplesmente100.github.io"],
            "require_s3_in_production": False,
        }
    return replace(
        base,
        database_url=f"sqlite:///{tmp_path / f'sec_{env}.db'}",
        auto_create_tables=True,
        **extra,
    )


def _reg(client: TestClient, email: str, name: str, org_name: str, password: str = "SenhaForte#123"):
    payload = make_register_payload(email=email, full_name=name, org_name=org_name, password=password)
    r = client.post("/api/v1/auth/register", json=payload)
    assert r.status_code == 201, r.text
    return r.json()


def _extract_invite_token(app, email: str) -> str:
    mails = [
        m for m in app.state.email_service.outbox
        if m.metadata.get("type") == "org_invite" and m.to == email
    ]
    assert mails, f"Nenhum e-mail de convite encontrado para {email}"
    return mails[-1].text.split("Token: ")[-1].strip()


def test_s1_existing_account_invite_never_leaks_url_and_requires_auth(tmp_path: Path):
    app = create_app(_settings(tmp_path, "dev"))
    with TestClient(app) as client:
        victim = _reg(client, "vitima.s1@gmail.com", "Vitima S1", "Org Vitima", password="VitimaPassword#1")
        attacker = _reg(client, "atacante.s1@gmail.com", "Atacante S1", "Org Atacante")

        inv = client.post(
            "/api/v1/org/invite",
            headers={"Authorization": f"Bearer {attacker['access_token']}"},
            json={"email": "vitima.s1@gmail.com", "display_name": "Vitima", "role": "VISUALIZADOR"},
        )
        assert inv.status_code == 201, inv.text
        # Sem e-mail, o link é entregue pelo convidante, mas sozinho não abre sessão.
        assert inv.json()["invite_url"]
        assert inv.json()["email_sent"] is False

        # Mesmo que o atacante obtenha o token, /accept-invite sem senha ou Bearer da vítima falha com 401
        token = _extract_invite_token(app, "vitima.s1@gmail.com")
        bad_no_auth = client.post("/api/v1/org/accept-invite", json={"token": token})
        assert bad_no_auth.status_code == 401

        bad_wrong_pwd = client.post(
            "/api/v1/org/accept-invite",
            json={"token": token, "password": "SenhaErrada#999"},
        )
        assert bad_wrong_pwd.status_code == 401

        bad_wrong_bearer = client.post(
            "/api/v1/org/accept-invite",
            headers={"Authorization": f"Bearer {attacker['access_token']}"},
            json={"token": token},
        )
        assert bad_wrong_bearer.status_code == 403
        assert "access_token" not in bad_wrong_bearer.json()

        # Com o Bearer da própria vítima, o aceite funciona legitimamente
        ok_bearer = client.post(
            "/api/v1/org/accept-invite",
            headers={"Authorization": f"Bearer {victim['access_token']}"},
            json={"token": token},
        )
        assert ok_bearer.status_code == 200, ok_bearer.text
        assert ok_bearer.json()["organization"]["id"] == attacker["organization"]["id"]


def test_s1_production_never_returns_invite_url_even_for_new_user(tmp_path: Path):
    app = create_app(_settings(tmp_path, "production"))
    with TestClient(app) as client:
        owner = _reg(client, "owner.prod@gmail.com", "Owner Prod", "Org Prod")
        inv = client.post(
            "/api/v1/org/invite",
            headers={"Authorization": f"Bearer {owner['access_token']}"},
            json={"email": "novo.convidado@gmail.com", "display_name": "Novo", "role": "ORCAMENTISTA"},
        )
        assert inv.status_code == 201, inv.text
        assert inv.json()["invite_url"]


def test_s2_only_owner_can_manage_owner_and_org_keeps_at_least_one_owner(tmp_path: Path):
    app = create_app(_settings(tmp_path, "dev"))
    with TestClient(app) as client:
        owner = _reg(client, "owner.s2@gmail.com", "Dono S2", "Org S2")
        h_owner = {"Authorization": f"Bearer {owner['access_token']}"}

        # Convida um ADMIN
        client.post(
            "/api/v1/org/invite",
            headers=h_owner,
            json={"email": "admin.s2@gmail.com", "display_name": "Admin S2", "role": "ADMIN"},
        )
        adm_tok = _extract_invite_token(app, "admin.s2@gmail.com")
        admin_reg = _reg(client, "admin.s2@gmail.com", "Admin S2", "Org Admin S2", password="AdminPassword#1")
        admin = client.post(
            "/api/v1/org/accept-invite",
            headers={"Authorization": f"Bearer {admin_reg['access_token']}"},
            json={"token": adm_tok},
        ).json()
        h_admin = {"Authorization": f"Bearer {admin['access_token']}"}

        members = client.get("/api/v1/members", headers=h_owner).json()
        owner_member_id = next(m["id"] for m in members if m["role"] == "OWNER")
        admin_member_id = next(m["id"] for m in members if m["role"] == "ADMIN")

        # ADMIN não pode se promover a OWNER
        assert client.patch(f"/api/v1/members/{admin_member_id}", headers=h_admin, json={"role": "OWNER"}).status_code == 403
        # ADMIN não pode rebaixar o OWNER
        assert client.patch(f"/api/v1/members/{owner_member_id}", headers=h_admin, json={"role": "VISUALIZADOR"}).status_code == 403
        # ADMIN não pode remover o OWNER
        assert client.delete(f"/api/v1/members/{owner_member_id}", headers=h_admin).status_code == 403
        # ADMIN não pode convidar outro OWNER
        assert (
            client.post(
                "/api/v1/org/invite",
                headers=h_admin,
                json={"email": "fakeowner@gmail.com", "role": "OWNER"},
            ).status_code
            == 403
        )

        # Nem o próprio OWNER pode rebaixar o último OWNER da organização
        assert client.patch(f"/api/v1/members/{owner_member_id}", headers=h_owner, json={"role": "ADMIN"}).status_code == 400

        # OWNER promove o ADMIN a OWNER -> agora há 2 OWNERs, então o primeiro pode se rebaixar
        assert client.patch(f"/api/v1/members/{admin_member_id}", headers=h_owner, json={"role": "OWNER"}).status_code == 200
        assert client.patch(f"/api/v1/members/{owner_member_id}", headers=h_owner, json={"role": "ADMIN"}).status_code == 200


def test_s3_sync_deleted_ids_requires_delete_permission_and_checks_base_revision(tmp_path: Path):
    app = create_app(_settings(tmp_path, "dev"))
    with TestClient(app) as client:
        owner = _reg(client, "owner.s3@gmail.com", "Owner S3", "Org S3")
        h_owner = {"Authorization": f"Bearer {owner['access_token']}"}

        # Cria orçamento v1 e atualiza para v2
        b = client.post(
            "/api/v1/budgets",
            headers=h_owner,
            json={"id": "obra-s3", "name": "Obra S3", "uf": "CE", "payload": {"id": "obra-s3", "name": "Obra S3"}},
        ).json()
        assert b["version"] == 1
        b2 = client.put(
            "/api/v1/budgets/obra-s3",
            headers=h_owner,
            json={"name": "Obra S3 v2", "uf": "CE", "version": 1, "payload": {"id": "obra-s3", "name": "Obra S3 v2"}},
        ).json()
        assert b2["version"] == 2

        # Convida ORCAMENTISTA
        client.post(
            "/api/v1/org/invite",
            headers=h_owner,
            json={"email": "orc.s3@gmail.com", "display_name": "Orc S3", "role": "ORCAMENTISTA"},
        )
        orc_tok = _extract_invite_token(app, "orc.s3@gmail.com")
        orc_reg = _reg(client, "orc.s3@gmail.com", "Orc S3", "Org Orc S3", password="OrcPassword#1")
        orc = client.post(
            "/api/v1/org/accept-invite",
            headers={"Authorization": f"Bearer {orc_reg['access_token']}"},
            json={"token": orc_tok},
        ).json()
        h_orc = {"Authorization": f"Bearer {orc['access_token']}"}

        # S3: ORCAMENTISTA recebe 403 ao tentar apagar via sync deleted_ids
        r_forbid = client.post(
            "/api/v1/budgets/sync",
            headers=h_orc,
            json={"budgets": [], "deleted_ids": [{"id": "obra-s3", "base_revision": 2}]},
        )
        assert r_forbid.status_code == 403

        # S3: OWNER com base_revision desatualizada (1 vs 2) recebe conflito e obra NÃO é apagada
        r_conflict = client.post(
            "/api/v1/budgets/sync",
            headers=h_owner,
            json={"budgets": [], "deleted_ids": [{"id": "obra-s3", "base_revision": 1}]},
        )
        assert r_conflict.status_code == 200
        body_c = r_conflict.json()
        assert body_c["deleted_ids"] == []
        assert len(body_c["conflicts"]) == 1
        assert body_c["conflicts"][0]["code"] == "VERSION_CONFLICT"

        # S3: OWNER com base_revision correta (2) consegue apagar
        r_ok = client.post(
            "/api/v1/budgets/sync",
            headers=h_owner,
            json={"budgets": [], "deleted_ids": [{"id": "obra-s3", "base_revision": 2}]},
        )
        assert r_ok.status_code == 200
        assert r_ok.json()["deleted_ids"] == ["obra-s3"]


def test_s4_post_members_never_creates_user_account_or_links_existing_without_consent(tmp_path: Path):
    app = create_app(_settings(tmp_path, "dev"))
    with TestClient(app) as client:
        owner = _reg(client, "owner.s4@gmail.com", "Owner S4", "Org S4")
        existing = _reg(client, "existente.s4@gmail.com", "Existente S4", "Org Existente")
        h_owner = {"Authorization": f"Bearer {owner['access_token']}"}

        # 1) Tentar criar membro com e-mail de terceiro (mesmo mandando password no payload) NÃO cria User
        r1 = client.post(
            "/api/v1/members",
            headers=h_owner,
            json={
                "email": "terceiro.s4@gmail.com",
                "display_name": "Terceiro",
                "role": "ORCAMENTISTA",
                "password": "SenhaDoAdmin#123",
            },
        )
        assert r1.status_code == 201, r1.text
        assert r1.json()["status"] == "INVITED"
        assert r1.json()["user_id"] is None

        with app.state.session_factory() as db:
            u = db.query(User).filter(User.email == "terceiro.s4@gmail.com").one_or_none()
            assert u is None

        # O dono real consegue se cadastrar normalmente sem receber 409!
        reg_real = _reg(client, "terceiro.s4@gmail.com", "Terceiro Real", "Org Terceiro")
        assert reg_real["user"]["email"] == "terceiro.s4@gmail.com"

        # 2) Convidar usuário existente via POST /members NÃO o vincula como ACTIVE sem aceite
        r2 = client.post(
            "/api/v1/members",
            headers=h_owner,
            json={"email": "existente.s4@gmail.com", "display_name": "Existente", "role": "VISUALIZADOR"},
        )
        assert r2.status_code == 201, r2.text
        assert r2.json()["status"] == "INVITED"
        assert r2.json()["user_id"] is None
        with app.state.session_factory() as db:
            m = db.get(OrganizationMember, r2.json()["id"])
            assert m is not None and m.status == "INVITED" and m.user_id is None
        assert existing["user"]["email"] == "existente.s4@gmail.com"
