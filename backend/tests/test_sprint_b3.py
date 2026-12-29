"""Testes automatizados do Sprint B3 — Jobs, Portal do Cliente, Assinaturas, Retenção, Webhooks e Alembic 0005."""
from __future__ import annotations

import io
import os
import sqlite3
import subprocess
import sys
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from openpyxl import load_workbook
from sqlalchemy import select

from app.config import Settings
from app.main import create_app
from app.models import AuditLog, BudgetItem, BudgetStage, CloudBudget, Organization
from app.webhooks_service import (
    OUTBOUND_WEBHOOK_DELIVERIES,
    clear_webhook_deliveries,
    sign_webhook_payload,
    verify_webhook_signature,
)
from tests.helpers import make_register_payload
from worker.maintenance import purge_expired_audit_logs


def _make_settings(tmp_path: Path, **overrides) -> Settings:
    defaults = {
        "database_url": f"sqlite:///{tmp_path / 'sprint_b3.db'}",
        "bases_dir": tmp_path / "bases",
        "bases_pg_url": None,
        "jwt_secret": "test-sprint-b3-jwt-secret-key-at-least-32-bytes-long",
        "jwt_access_ttl_seconds": 900,
        "jwt_refresh_ttl_seconds": 3600 * 24,
        "cors_origins": ["http://localhost:5173"],
        "auth_rate_limit_per_min": 100,
        "asaas_api_key": None,
        "asaas_api_url": "https://api.asaas.com/v3",
        "asaas_webhook_token": "test-asaas-token",
        "stripe_secret_key": None,
        "stripe_webhook_secret": "whsec_test_secret",
        "app_base_url": "https://simplesmente100.github.io/orcamento-obras",
        "media_local_dir": tmp_path / "media",
        "email_provider": "dev",
        "orcaobras_env": "dev",
        "auto_create_tables": True,
        "subscription_grace_days": 7,
    }
    defaults.update(overrides)
    return Settings(**defaults)


def _register(client: TestClient, email: str, org_name: str = "Construtora B3") -> dict:
    resp = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email=email, org_name=org_name, password="StrongPassword#2026"),
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _create_sample_budget(client: TestClient, headers: dict[str, str], budget_id: str = "obra-b3-01") -> dict:
    resp = client.post(
        "/api/v1/budgets",
        headers=headers,
        json={
            "id": budget_id,
            "name": "Residencial Horizonte",
            "uf": "CE",
            "payload": {
                "bdi_percent": 25.0,
                "stages": [
                    {
                        "stage_code": "01",
                        "name": "Serviços Preliminares",
                        "items": [
                            {
                                "item_code": "74209/001",
                                "source_key": "sinapi",
                                "description": "Placa de obra em chapa de aço galvanizado",
                                "unit": "M2",
                                "quantity": 6,
                                "unit_price": 450.0,
                            },
                            {
                                "item_code": "98459",
                                "source_key": "sinapi",
                                "description": "Tapume com telha metálica",
                                "unit": "M2",
                                "quantity": 40,
                                "unit_price": 120.0,
                            },
                        ],
                    },
                    {
                        "stage_code": "02",
                        "name": "Infraestrutura",
                        "items": [
                            {
                                "item_code": "93358",
                                "source_key": "sinapi",
                                "description": "Escavação manual de vala",
                                "unit": "M3",
                                "quantity": 25,
                                "unit_price": 80.0,
                            }
                        ],
                    },
                ],
            },
        },
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


# ---------------------------------------------------------------------------
# #19 / #20 — Jobs de exportação (.xlsx / .json) e importação (CSV / JSON)
# ---------------------------------------------------------------------------

def test_b3_jobs_export_xlsx_and_json_and_download(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    sess = _register(client, "jobs_export@construtora-b3.com.br")
    headers = _auth(sess["access_token"])
    _create_sample_budget(client, headers, "obra-exp-01")

    # Export XLSX
    exp_xlsx = client.post(
        "/api/v1/jobs/export",
        headers=headers,
        json={"budget_id": "obra-exp-01", "format": "xlsx", "include_bdi": True},
    )
    assert exp_xlsx.status_code == 202, exp_xlsx.text
    job_xlsx = exp_xlsx.json()
    assert job_xlsx["status"] == "COMPLETED"
    assert job_xlsx["result_media_id"]
    assert job_xlsx["download_url"] == f"/api/v1/media/{job_xlsx['result_media_id']}"

    # Download do arquivo XLSX gerado e validação das 3 abas via openpyxl
    dl = client.get(job_xlsx["download_url"], headers=headers)
    assert dl.status_code == 200
    wb = load_workbook(io.BytesIO(dl.content))
    assert wb.sheetnames == ["Capa", "Planilha Orçamentária", "Resumo de Etapas"]
    assert wb["Planilha Orçamentária"].max_row == 4  # header + 3 itens
    assert wb["Resumo de Etapas"].max_row == 3  # header + 2 etapas

    # Export JSON
    exp_json = client.post(
        "/api/v1/jobs/export",
        headers=headers,
        json={"budget_id": "obra-exp-01", "format": "json", "include_bdi": True},
    )
    assert exp_json.status_code == 202
    job_json = exp_json.json()
    assert job_json["status"] == "COMPLETED"
    dl_json = client.get(job_json["download_url"], headers=headers)
    assert dl_json.status_code == 200
    exported = dl_json.json()
    assert exported["budget"]["id"] == "obra-exp-01"
    assert len(exported["stages"]) == 2
    assert len(exported["items"]) == 3

    # Listagem e consulta individual de jobs
    listing = client.get("/api/v1/jobs", headers=headers)
    assert listing.status_code == 200
    assert listing.json()["total"] == 2

    detail = client.get(f"/api/v1/jobs/{job_xlsx['id']}", headers=headers)
    assert detail.status_code == 200
    assert detail.json()["status"] == "COMPLETED"


def test_b3_jobs_import_csv_creates_budget_and_normalized_tables(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    sess = _register(client, "jobs_import@construtora-b3.com.br")
    headers = _auth(sess["access_token"])

    csv_content = (
        "etapa;codigo;descricao;unidade;quantidade;preco_unitario\n"
        "01 - Preliminares;SIN-001;Limpeza de terreno;M2;100;12,50\n"
        "01 - Preliminares;SIN-002;Locação de obra;M2;80;15,00\n"
        "02 - Fundação;SIN-003;Concreto FCK 25MPa;M3;10;550,00\n"
    )
    resp = client.post(
        "/api/v1/jobs/import",
        headers=headers,
        json={"title": "Obra Importada CSV", "format": "csv", "content": csv_content, "bdi_percent": 20.0},
    )
    assert resp.status_code == 202, resp.text
    job = resp.json()
    assert job["status"] == "COMPLETED", job
    res = job["result"]
    assert res["stages_count"] == 2
    assert res["items_count"] == 3
    # 100*12.50 + 80*15 + 10*550 = 1250 + 1200 + 5500 = 7950.0000
    assert res["total_direct"] == "7950.0000"

    # Confirma no banco CloudBudget + BudgetStage + BudgetItem
    with app.state.session_factory() as db:
        budget = db.execute(select(CloudBudget).where(CloudBudget.id == res["budget_id"])).scalar_one()
        assert budget.name == "Obra Importada CSV"
        stages = db.execute(select(BudgetStage).where(BudgetStage.budget_id == budget.id)).scalars().all()
        items = db.execute(select(BudgetItem).where(BudgetItem.budget_id == budget.id)).scalars().all()
        assert len(stages) == 2
        assert len(items) == 3


# ---------------------------------------------------------------------------
# #21 — Portal do Cliente persistido, com senha, expiração, revogação e views
# ---------------------------------------------------------------------------

def test_b3_portal_links_lifecycle_privacy_password_expiry_and_revoke(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    sess = _register(client, "portal@construtora-b3.com.br")
    headers = _auth(sess["access_token"])
    _create_sample_budget(client, headers, "obra-portal-01")

    # 1. Link com hide_internal_costs=True e senha + envio de e-mail
    created = client.post(
        "/api/v1/portal-links",
        headers=headers,
        json={
            "budget_id": "obra-portal-01",
            "title": "Proposta Executiva — Cliente Alpha",
            "hide_internal_costs": True,
            "password": "cliente2026",
            "recipient_email": "cliente@alpha.com.br",
        },
    )
    assert created.status_code == 201, created.text
    link = created.json()
    token = link["token"]
    assert link["has_password"] is True
    assert link["views_count"] == 0

    # Sem senha -> 401
    r_no_pw = client.get(f"/api/v1/portal/{token}")
    assert r_no_pw.status_code == 401

    # Senha errada -> 401
    r_bad_pw = client.get(f"/api/v1/portal/{token}", headers={"X-Portal-Password": "errada"})
    assert r_bad_pw.status_code == 401

    # Senha correta -> 200, ocultando custos internos/BDI e incrementando views_count
    r_ok = client.get(f"/api/v1/portal/{token}", headers={"X-Portal-Password": "cliente2026"})
    assert r_ok.status_code == 200, r_ok.text
    data = r_ok.json()
    assert data["portal"]["views_count"] == 1
    assert "total_direct" not in data["summary"]
    assert "bdi_percent" not in data["summary"]
    assert all("unit_price" not in it for it in data["items"])
    assert all("total_direct" not in st for st in data["stages"])

    # Segunda visualização incrementa views_count para 2
    r_ok2 = client.get(f"/api/v1/portal/{token}", headers={"X-Portal-Password": "cliente2026"})
    assert r_ok2.status_code == 200
    assert r_ok2.json()["portal"]["views_count"] == 2

    # Listagem autenticada mostra views_count=2
    listing = client.get("/api/v1/portal-links", headers=headers)
    assert listing.status_code == 200
    assert listing.json()["links"][0]["views_count"] == 2

    # Revogação -> 410 Gone
    rev = client.post(f"/api/v1/portal-links/{link['id']}/revoke", headers=headers)
    assert rev.status_code == 200
    assert rev.json()["revoked_at"] is not None
    r_revoked = client.get(f"/api/v1/portal/{token}", headers={"X-Portal-Password": "cliente2026"})
    assert r_revoked.status_code == 410

    # 2. Link expirado -> 410 Gone
    past = (datetime.now(UTC) - timedelta(hours=2)).isoformat()
    exp_link = client.post(
        "/api/v1/portal-links",
        headers=headers,
        json={"budget_id": "obra-portal-01", "expires_at": past, "hide_internal_costs": False},
    ).json()
    r_expired = client.get(f"/api/v1/portal/{exp_link['token']}")
    assert r_expired.status_code == 410

    # 3. Token inexistente -> 404
    assert client.get("/api/v1/portal/token-inexistente-xyz").status_code == 404


# ---------------------------------------------------------------------------
# #22 — Ciclo de vida de assinatura, expurgo de audit_logs e webhooks outbound
# ---------------------------------------------------------------------------

def test_b3_subscription_lifecycle_grace_period_and_readonly_enforcement(tmp_path: Path):
    app = create_app(_make_settings(tmp_path, subscription_grace_days=7))
    client = TestClient(app)
    sess = _register(client, "billing_life@construtora-b3.com.br")
    headers = _auth(sess["access_token"])
    org_id = sess["organization"]["id"]

    # Cria obra enquanto ativo
    _create_sample_budget(client, headers, "obra-sub-01")

    # 1. PAST_DUE dentro da carência (venceu há 3 dias, carência 7 dias) -> escrita permitida
    with app.state.session_factory() as db:
        org = db.get(Organization, org_id)
        org.plan_key = "PRO"
        org.subscription_status = "PAST_DUE"
        org.current_period_end = datetime.now(UTC) - timedelta(days=3)
        db.commit()

    r_grace = client.post(
        "/api/v1/budgets",
        headers=headers,
        json={"id": "obra-sub-02", "name": "Dentro da Carência", "uf": "CE", "payload": {}},
    )
    assert r_grace.status_code == 201, r_grace.text

    # 2. PAST_DUE após carência (venceu há 10 dias) -> escrita bloqueada com 402, leitura GET continua 200
    with app.state.session_factory() as db:
        org = db.get(Organization, org_id)
        org.current_period_end = datetime.now(UTC) - timedelta(days=10)
        db.commit()

    assert client.post(
        "/api/v1/budgets",
        headers=headers,
        json={"id": "obra-sub-03", "name": "Bloqueada", "uf": "CE", "payload": {}},
    ).status_code == 402
    assert client.post(
        "/api/v1/portal-links",
        headers=headers,
        json={"budget_id": "obra-sub-01"},
    ).status_code == 402
    assert client.post(
        "/api/v1/jobs/export",
        headers=headers,
        json={"budget_id": "obra-sub-01", "format": "json"},
    ).status_code == 402
    # Leitura preservada
    assert client.get("/api/v1/budgets", headers=headers).status_code == 200
    assert client.get("/api/v1/budgets/obra-sub-01", headers=headers).status_code == 200

    # 3. CANCELED com período expirado -> escrita 402, leitura 200
    with app.state.session_factory() as db:
        org = db.get(Organization, org_id)
        org.subscription_status = "CANCELED"
        org.current_period_end = datetime.now(UTC) - timedelta(days=1)
        db.commit()

    assert client.put(
        "/api/v1/budgets/obra-sub-01",
        headers=headers,
        json={"name": "Tentativa Edit", "uf": "CE", "version": 1, "payload": {}},
    ).status_code == 402
    assert client.get("/api/v1/budgets/obra-sub-01", headers=headers).status_code == 200


def test_b3_audit_log_retention_purge_respects_plan_tiers(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    s_free = _register(client, "free_ret@construtora-b3.com.br", "Org Free")
    s_pro = _register(client, "pro_ret@construtora-b3.com.br", "Org Pro")

    free_org_id = s_free["organization"]["id"]
    pro_org_id = s_pro["organization"]["id"]
    now = datetime.now(UTC)

    with app.state.session_factory() as db:
        pro_org = db.get(Organization, pro_org_id)
        pro_org.plan_key = "PRO"

        # FREE retém 30 dias: log de 45 dias deve sumir, log de 5 dias deve ficar
        free_org = db.get(Organization, s_free["organization"]["id"])
        free_org.plan_key = "FREE"
        free_org.subscription_status = "ACTIVE"
        db.add(
            AuditLog(
                organization_id=free_org_id,
                user_email="free_ret@construtora-b3.com.br",
                action="OLD_FREE_EVENT",
                resource_type="budget",
                created_at=now - timedelta(days=45),
            )
        )
        db.add(
            AuditLog(
                organization_id=free_org_id,
                user_email="free_ret@construtora-b3.com.br",
                action="RECENT_FREE_EVENT",
                resource_type="budget",
                created_at=now - timedelta(days=5),
            )
        )

        # PRO retém 365 dias: log de 45 dias deve FICAR, log de 400 dias deve SUMIR
        db.add(
            AuditLog(
                organization_id=pro_org_id,
                user_email="pro_ret@construtora-b3.com.br",
                action="MID_PRO_EVENT",
                resource_type="budget",
                created_at=now - timedelta(days=45),
            )
        )
        db.add(
            AuditLog(
                organization_id=pro_org_id,
                user_email="pro_ret@construtora-b3.com.br",
                action="OLD_PRO_EVENT",
                resource_type="budget",
                created_at=now - timedelta(days=400),
            )
        )
        db.commit()

        summary = purge_expired_audit_logs(db, now=now)
        assert summary["purged_total"] == 2
        assert summary["by_organization"][free_org_id] == 1
        assert summary["by_organization"][pro_org_id] == 1

        remaining_actions = {row.action for row in db.execute(select(AuditLog)).scalars().all()}
        assert "OLD_FREE_EVENT" not in remaining_actions
        assert "OLD_PRO_EVENT" not in remaining_actions
        assert "RECENT_FREE_EVENT" in remaining_actions
        assert "MID_PRO_EVENT" in remaining_actions


def test_b3_outbound_webhooks_crud_hmac_and_domain_events(tmp_path: Path, monkeypatch):
    import socket

    monkeypatch.setattr(
        socket,
        "getaddrinfo",
        lambda host, port, *a, **kw: [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("93.184.216.34", int(port or 443)))],
    )
    clear_webhook_deliveries()
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)
    sess = _register(client, "webhooks@construtora-b3.com.br")
    headers = _auth(sess["access_token"])

    # Cria webhook assinado
    created = client.post(
        "/api/v1/webhooks",
        headers=headers,
        json={
            "url": "https://erp.cliente.com.br/hooks/orcaobras",
            "events": ["budget.saved", "budget.revision.created", "portal.created", "job.completed"],
            "secret": "whsec_my_super_secret_key_123456",
        },
    )
    assert created.status_code == 201, created.text
    wh = created.json()
    assert wh["secret"] == "whsec_my_super_secret_key_123456"
    assert "****" in wh["secret_masked"]

    # GET mascara o segredo (nunca devolve plaintext)
    listed = client.get("/api/v1/webhooks", headers=headers)
    assert listed.status_code == 200
    item = listed.json()["webhooks"][0]
    assert "secret" not in item
    assert item["secret_masked"].endswith("3456")

    # Dispara eventos de domínio: budget.saved, budget.revision.created, portal.created, job.completed
    _create_sample_budget(client, headers, "obra-wh-01")
    rev_r = client.post(
        "/api/v1/budgets/obra-wh-01/revisions",
        headers=headers,
        json={"label": "Entrega R00"},
    )
    assert rev_r.status_code == 201
    port_r = client.post(
        "/api/v1/portal-links",
        headers=headers,
        json={"budget_id": "obra-wh-01"},
    )
    assert port_r.status_code == 201
    job_r = client.post(
        "/api/v1/jobs/export",
        headers=headers,
        json={"budget_id": "obra-wh-01", "format": "json"},
    )
    assert job_r.status_code == 202

    events_seen = [d["event"] for d in OUTBOUND_WEBHOOK_DELIVERIES]
    assert "budget.saved" in events_seen
    assert "budget.revision.created" in events_seen
    assert "portal.created" in events_seen
    assert "job.completed" in events_seen

    # Valida assinatura HMAC-SHA256 de uma entrega capturada
    sample = OUTBOUND_WEBHOOK_DELIVERIES[0]
    sig_header = sample["headers"]["X-OrcaObras-Signature"]
    body_bytes = sample["body"].encode("utf-8")
    assert verify_webhook_signature("whsec_my_super_secret_key_123456", sig_header, body_bytes) is True
    assert verify_webhook_signature("wrong_secret", sig_header, body_bytes) is False

    # Teste direto de sign_webhook_payload
    direct_sig = sign_webhook_payload("sec-123", 1700000000, b'{"ok":true}')
    assert direct_sig.startswith("t=1700000000,v1=")
    assert verify_webhook_signature("sec-123", direct_sig, b'{"ok":true}') is True

    # Delete webhook
    del_r = client.delete(f"/api/v1/webhooks/{wh['id']}", headers=headers)
    assert del_r.status_code == 204
    assert client.get("/api/v1/webhooks", headers=headers).json()["total"] == 0


# ---------------------------------------------------------------------------
# Alembic 0005 — upgrade head -> downgrade 0004 -> upgrade head
# ---------------------------------------------------------------------------

@pytest.mark.no_auto_create
def test_b3_alembic_0005_upgrade_downgrade_upgrade_cycle(tmp_path: Path):
    backend_dir = Path(__file__).resolve().parent.parent
    db_path = tmp_path / "alembic_b3_cycle.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite:///{db_path}", "ORCAOBRAS_ENV": "dev"}
    alembic_bin = Path(sys.executable).parent / "alembic"

    up1 = subprocess.run([str(alembic_bin), "upgrade", "head"], cwd=str(backend_dir), env=env, capture_output=True, text=True)
    assert up1.returncode == 0, up1.stdout + up1.stderr

    with sqlite3.connect(db_path) as conn:
        tables = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        rev_up1 = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    assert rev_up1 == "0007_section6_sync_revisions_backup"
    assert {"background_jobs", "portal_links", "outbound_webhooks"}.issubset(tables)

    down = subprocess.run(
        [str(alembic_bin), "downgrade", "0004_sprint_b2_budgets_revisions"],
        cwd=str(backend_dir),
        env=env,
        capture_output=True,
        text=True,
    )
    assert down.returncode == 0, down.stdout + down.stderr

    with sqlite3.connect(db_path) as conn:
        tables_down = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        rev_down = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    assert rev_down == "0004_sprint_b2_budgets_revisions"
    assert "background_jobs" not in tables_down
    assert "portal_links" not in tables_down
    assert "outbound_webhooks" not in tables_down

    up2 = subprocess.run([str(alembic_bin), "upgrade", "head"], cwd=str(backend_dir), env=env, capture_output=True, text=True)
    assert up2.returncode == 0, up2.stdout + up2.stderr

    with sqlite3.connect(db_path) as conn:
        rev_up2 = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    assert rev_up2 == "0007_section6_sync_revisions_backup"
