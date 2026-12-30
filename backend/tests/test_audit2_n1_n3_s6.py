"""Testes de reprodução e regressão para reauditoria: N1, N3 e S6."""
from __future__ import annotations

from dataclasses import replace
from datetime import UTC, datetime, timedelta
from pathlib import Path

from fastapi.testclient import TestClient
from sqlalchemy import select

from app.config import Settings, load_settings
from app.main import create_app
from app.models import Organization
from tests.helpers import make_register_payload


def _settings(tmp_path: Path, **overrides) -> Settings:
    base = load_settings()
    opts = {
        "database_url": f"sqlite:///{tmp_path / 'audit2_n1_n3_s6.db'}",
        "orcaobras_env": "dev",
        "auto_create_tables": True,
        "auth_rate_limit_per_min": 3,
        "trusted_proxies": ("127.0.0.1", "testclient"),
        "asaas_webhook_token": "tok-audit2-test",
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


def _invite_and_accept(client: TestClient, app, owner_token: str, member_email: str, role: str):
    member = _reg(client, member_email, f"Org {role}")
    r_inv = client.post(
        "/api/v1/org/invite",
        headers={"Authorization": f"Bearer {owner_token}"},
        json={"email": member_email, "role": role},
    )
    assert r_inv.status_code in (200, 201), r_inv.text
    mails = [
        m for m in app.state.email_service.outbox
        if m.metadata.get("type") == "org_invite" and m.to == member_email
    ]
    tok = mails[-1].text.split("Token: ")[-1].strip()
    r_acc = client.post(
        "/api/v1/org/accept-invite",
        headers={"Authorization": f"Bearer {member['access_token']}"},
        json={"token": tok},
    )
    assert r_acc.status_code == 200, r_acc.text
    return r_acc.json()


def test_n1_orcamentista_and_engenheiro_sync_ignores_already_deleted_budgets_but_keeps_s3(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        owner = _reg(client, "n1.owner@gmail.com", "Org N1")
        h_owner = {"Authorization": f"Bearer {owner['access_token']}"}

        # Owner cria duas obras e deleta b-deleted
        client.post("/api/v1/budgets", headers=h_owner, json={"id": "b-deleted", "name": "Obra Apagada", "uf": "CE", "payload": {}})
        client.post("/api/v1/budgets", headers=h_owner, json={"id": "b-active", "name": "Obra Ativa", "uf": "CE", "payload": {}})
        r_del = client.delete("/api/v1/budgets/b-deleted", headers=h_owner)
        assert r_del.status_code in (200, 204), r_del.text

        for role, email in (("ORCAMENTISTA", "n1.orc@gmail.com"), ("ENGENHEIRO", "n1.eng@gmail.com")):
            acc = _invite_and_accept(client, app, owner["access_token"], email, role)
            h_mem = {"Authorization": f"Bearer {acc['access_token']}"}

            # 1) Reenviar tombstone de obra já apagada NÃO pode bloquear o sync com 403
            r_sync_ok = client.post(
                "/api/v1/budgets/sync",
                headers=h_mem,
                json={
                    "budgets": [],
                    "deleted_ids": [{"id": "b-deleted", "deleted_at": "2026-12-30T10:00:00Z", "base_revision": 1}],
                },
            )
            assert r_sync_ok.status_code == 200, f"{role} bloqueado por tombstone já aplicado: {r_sync_ok.status_code} {r_sync_ok.text}"

            # 2) S3 preservado: tentar apagar obra ATIVA ainda retorna 403
            r_sync_forbidden = client.post(
                "/api/v1/budgets/sync",
                headers=h_mem,
                json={
                    "budgets": [],
                    "deleted_ids": [{"id": "b-active", "deleted_at": "2026-12-30T10:00:00Z", "base_revision": 1}],
                },
            )
            assert r_sync_forbidden.status_code == 403, f"S3 reaberto para {role}: {r_sync_forbidden.status_code}"


def test_n3_payment_overdue_never_grants_grace_to_unpaid_trial_but_keeps_grace_for_paying_subscriber(tmp_path: Path):
    app = create_app(_settings(tmp_path))
    with TestClient(app) as client:
        # 1) Conta em trial vencido há 2 dias que NUNCA pagou
        unpaid = _reg(client, "n3.unpaid@gmail.com", "Org Unpaid")
        h_unpaid = {"Authorization": f"Bearer {unpaid['access_token']}"}
        org_id_unpaid = unpaid["organization"]["id"]

        expired_at = datetime.now(UTC) - timedelta(days=2)
        with app.state.session_factory() as db:
            org = db.execute(select(Organization).where(Organization.id == org_id_unpaid)).scalar_one()
            org.trial_ends_at = expired_at
            org.current_period_end = expired_at
            org.external_customer_id = "cus_unpaid_1"
            org.external_subscription_id = "sub_unpaid_1"
            db.commit()

        # Antes do webhook: bloqueado com 402
        r_before = client.post("/api/v1/budgets", headers=h_unpaid, json={"id": "b-u1", "name": "Teste", "uf": "CE", "payload": {}})
        assert r_before.status_code == 402

        # Webhook PAYMENT_OVERDUE não pode conceder carência de assinante
        for idx, ev in enumerate(
            ("PAYMENT_OVERDUE", "PAYMENT_CREDIT_CARD_CAPTURE_REFUSED", "PAYMENT_REPROVED_BY_RISK_ANALYSIS", "PAYMENT_CHARGEBACK_REQUESTED")
        ):
            wh = client.post(
                "/api/v1/billing/webhooks/asaas",
                headers={"asaas-access-token": "tok-audit2-test"},
                json={
                    "id": f"evt_unpaid_{idx}",
                    "event": ev,
                    "payment": {
                        "id": f"pay_unpaid_{idx}",
                        "customer": "cus_unpaid_1",
                        "subscription": "sub_unpaid_1",
                        "externalReference": org_id_unpaid,
                    },
                },
            )
            assert wh.status_code == 200, wh.text
            r_after = client.post(
                "/api/v1/budgets",
                headers=h_unpaid,
                json={"id": f"b-u-after-{idx}", "name": "Nao pode criar", "uf": "CE", "payload": {}},
            )
            assert r_after.status_code == 402, f"Evento {ev} devolveu acesso para conta que nunca pagou!"

        # 2) Assinante pagante (já recebeu PAYMENT_CONFIRMED) mantém a carência de 7 dias ao receber PAYMENT_OVERDUE
        paid = _reg(client, "n3.paid@gmail.com", "Org Paid")
        h_paid = {"Authorization": f"Bearer {paid['access_token']}"}
        org_id_paid = paid["organization"]["id"]

        with app.state.session_factory() as db:
            org_p = db.execute(select(Organization).where(Organization.id == org_id_paid)).scalar_one()
            org_p.external_customer_id = "cus_paid_1"
            org_p.external_subscription_id = "sub_paid_1"
            db.commit()

        wh_paid = client.post(
            "/api/v1/billing/webhooks/asaas",
            headers={"asaas-access-token": "tok-audit2-test"},
            json={
                "id": "evt_paid_conf",
                "event": "PAYMENT_CONFIRMED",
                "payment": {
                    "id": "pay_paid_1",
                    "customer": "cus_paid_1",
                    "subscription": "sub_paid_1",
                    "externalReference": org_id_paid,
                },
            },
        )
        assert wh_paid.status_code == 200

        # Simula fim do período pago há 2 dias (dentro dos 7 dias de carência)
        with app.state.session_factory() as db:
            org_p = db.execute(select(Organization).where(Organization.id == org_id_paid)).scalar_one()
            org_p.current_period_end = datetime.now(UTC) - timedelta(days=2)
            db.commit()

        wh_overdue = client.post(
            "/api/v1/billing/webhooks/asaas",
            headers={"asaas-access-token": "tok-audit2-test"},
            json={
                "id": "evt_paid_overdue",
                "event": "PAYMENT_OVERDUE",
                "payment": {
                    "id": "pay_paid_2",
                    "customer": "cus_paid_1",
                    "subscription": "sub_paid_1",
                    "externalReference": org_id_paid,
                },
            },
        )
        assert wh_overdue.status_code == 200

        r_grace = client.post(
            "/api/v1/budgets",
            headers=h_paid,
            json={"id": "b-paid-grace", "name": "Carência Pagante", "uf": "CE", "payload": {}},
        )
        assert r_grace.status_code == 201, f"Pagante perdeu carência: {r_grace.status_code} {r_grace.text}"


def test_s6_vercel_forwarded_for_only_trusted_on_vercel_and_nginx_strips_it(tmp_path: Path, monkeypatch):
    # 1) Fora da Vercel, X-Vercel-Forwarded-For forjado NÃO pode contornar rate limit
    monkeypatch.delenv("VERCEL", raising=False)
    app_non_vercel = create_app(_settings(tmp_path, auth_rate_limit_per_min=3))
    with TestClient(app_non_vercel) as client:
        got_429 = False
        for i in range(6):
            r = client.post(
                "/api/v1/auth/login",
                headers={"X-Vercel-Forwarded-For": f"198.51.100.{i + 1}"},
                json={"email": "nobody@gmail.com", "password": "wrong"},
            )
            if r.status_code == 429:
                got_429 = True
                break
        assert got_429 is True, "Fora da Vercel, X-Vercel-Forwarded-For forjado contornou o rate limit!"

    # 2) Na Vercel (VERCEL=1), X-Vercel-Forwarded-For separa IPs reais dos clientes
    monkeypatch.setenv("VERCEL", "1")
    app_vercel = create_app(_settings(tmp_path, database_url=f"sqlite:///{tmp_path / 'vercel_s6.db'}", auth_rate_limit_per_min=2))
    with TestClient(app_vercel) as client:
        # Cliente A atinge o limite após 2 tentativas
        for _ in range(2):
            r_a = client.post(
                "/api/v1/auth/login",
                headers={"X-Vercel-Forwarded-For": "198.51.100.10"},
                json={"email": "nobody@gmail.com", "password": "wrong"},
            )
            assert r_a.status_code == 401
        r_a_blocked = client.post(
            "/api/v1/auth/login",
            headers={"X-Vercel-Forwarded-For": "198.51.100.10"},
            json={"email": "nobody@gmail.com", "password": "wrong"},
        )
        assert r_a_blocked.status_code == 429

        # Cliente B (IP e e-mail diferentes) NÃO é bloqueado pelo limite do Cliente A
        r_b = client.post(
            "/api/v1/auth/login",
            headers={"X-Vercel-Forwarded-For": "198.51.100.20"},
            json={"email": "client.b@gmail.com", "password": "wrong"},
        )
        assert r_b.status_code == 401, "Na Vercel, usuários diferentes caíram no mesmo bucket de rate limit!"

    # 3) nginx.conf deve limpar X-Vercel-Forwarded-For
    nginx_text = (Path(__file__).resolve().parents[2] / "nginx.conf").read_text(encoding="utf-8")
    assert 'proxy_set_header X-Vercel-Forwarded-For ""' in nginx_text
