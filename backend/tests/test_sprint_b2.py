"""Testes automatizados do Sprint B2 (itens #8, #9, #10, #11, #17, #18 e migração Alembic 0004)."""
from __future__ import annotations

import base64
import json
import os
import sqlite3
import subprocess
import sys
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from app.bases_service import (
    dispose_bases_pg_engines,
    get_bases_cache,
    get_bases_pg_engine,
    invalidate_bases_cache,
    load_catalog,
)
from app.config import Settings
from app.main import create_app
from app.plans import get_plan
from tests.helpers import make_register_payload
from worker.seed_cloud_bases import seed_cloud_bases
from worker.sync_bases import (
    build_pg_atomic_swap_sql,
    build_pg_staging_ddl,
    build_pg_staging_indexes_ddl,
    compute_file_sha256,
    ingest_extractor_package,
)


def _make_settings(tmp_path: Path, **overrides) -> Settings:
    defaults = {
        "database_url": f"sqlite:///{tmp_path / 'b2_test.db'}",
        "bases_dir": tmp_path / "bases",
        "bases_pg_url": None,
        "jwt_secret": "b2-test-secret-key-with-more-than-32-bytes-123456",
        "jwt_access_ttl_seconds": 900,
        "jwt_refresh_ttl_seconds": 3600,
        "cors_origins": ["*"],
        "auth_rate_limit_per_min": 200,
        "asaas_api_key": None,
        "asaas_api_url": "https://api.asaas.com/v3",
        "asaas_webhook_token": "test-asaas-tok",
        "app_base_url": "http://localhost:5173",
        "media_local_dir": tmp_path / "media",
        "email_provider": "dev",
        "orcaobras_env": "dev",
        "auto_create_tables": True,
        "public_bases": False,
    }
    defaults.update(overrides)
    return Settings(**defaults)


def _register(client: TestClient, email: str, org_name: str, password: str = "SenhaForte#123") -> dict:
    resp = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email=email, org_name=org_name, password=password),
    )
    assert resp.status_code == 201, resp.text
    return resp.json()


def _auth(token: str) -> dict[str, str]:
    return {"Authorization": f"Bearer {token}"}


def _seed_bases(tmp_path: Path) -> Path:
    bases_dir = tmp_path / "bases"
    seed_cloud_bases(bases_dir)
    invalidate_bases_cache()
    return bases_dir


# ---------------------------------------------------------------------------
# #8 — Autenticação obrigatória e rate limit por plano em /api/bases*
# ---------------------------------------------------------------------------
def test_b2_bases_require_auth_and_enforce_plan_rate_limit(tmp_path: Path):
    bases_dir = _seed_bases(tmp_path)
    app = create_app(_make_settings(tmp_path, bases_dir=bases_dir))
    client = TestClient(app)

    # Todas as rotas /api/bases* rejeitam sem Bearer token por padrão
    for url in (
        "/api/bases",
        "/api/bases/catalog/status",
        "/api/bases/sinapi/references",
        "/api/bases/sinapi/items?reference_key=sinapi:2026-10:CE:SEM_DESONERACAO&region=CE",
        "/api/bases/sinapi/compositions?reference_key=sinapi:2026-10:CE:SEM_DESONERACAO&region=CE",
        "/api/v1/bases/sync-status",
    ):
        assert client.get(url).status_code == 401, f"{url} deveria exigir auth"

    # Cotas por plano configuradas corretamente
    assert get_plan("FREE").bases_rate_limit_per_min == 60
    # Plano único: chaves legadas usam o limite mais amplo já oferecido
    assert get_plan("PRO").bases_rate_limit_per_min == 1200
    assert get_plan("EMPRESA").bases_rate_limit_per_min == 1200
    assert get_plan("PREMIUM").bases_rate_limit_per_min == 1200

    sess = _register(client, "eng-rl@obra.com.br", "Construtora RateLimit")
    headers = _auth(sess["access_token"])

    # Simula organização no plano legado FREE (60 req/min) para validar rate limit por plano
    with app.state.session_factory() as db:
        from app.models import Organization
        org_row = db.get(Organization, sess["organization"]["id"])
        org_row.plan_key = "FREE"
        org_row.subscription_status = "ACTIVE"
        db.commit()
    for _ in range(60):
        r = client.get("/api/bases", headers=headers)
        assert r.status_code == 200
    r61 = client.get("/api/bases", headers=headers)
    assert r61.status_code == 429

    # Opt-in explícito ORCAOBRAS_PUBLIC_BASES=1 permite leitura sem Bearer
    app_pub = create_app(_make_settings(tmp_path, database_url=f"sqlite:///{tmp_path / 'pub.db'}", bases_dir=bases_dir, public_bases=True))
    client_pub = TestClient(app_pub)
    assert client_pub.get("/api/bases").status_code == 200


# ---------------------------------------------------------------------------
# #9 — Magic bytes, RBAC, validação de budget_id e Presigned PUT + confirm
# ---------------------------------------------------------------------------
def test_b2_media_magic_bytes_rbac_budget_isolation_and_presign(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    owner_a = _register(client, "owner-a@media.com", "Org Media A")
    owner_b = _register(client, "owner-b@media.com", "Org Media B")
    h_a = _auth(owner_a["access_token"])
    h_b = _auth(owner_b["access_token"])

    # Upgrade Org A para PRO e adiciona um membro VISUALIZADOR
    up = client.post(
        "/api/v1/billing/checkout",
        headers=h_a,
        json={"plan_key": "PRO", "billing_cycle": "MONTHLY", "provider": "ASAAS", "payment_method": "PIX"},
    )
    assert up.status_code == 503, up.text  # sem chave do Asaas nada é ativado; o trial já libera convites
    inv = client.post(
        "/api/v1/org/invite",
        headers=h_a,
        json={
            "email": "viewer@media.com",
            "display_name": "Auditor Media",
            "role": "VISUALIZADOR",
        },
    )
    assert inv.status_code == 201, inv.text
    invite_emails = [
        m for m in client.app.state.email_service.outbox
        if m.metadata.get("type") == "org_invite" and m.to == "viewer@media.com"
    ]
    invite_token = invite_emails[-1].text.split("Token: ")[-1].strip()
    from tests.helpers import make_register_payload
    reg_viewer = client.post(
        "/api/v1/auth/register",
        json=make_register_payload(email="viewer@media.com", org_name="Org Viewer", password="ViewerPassword#1"),
    )
    assert reg_viewer.status_code == 201, reg_viewer.text
    viewer_login = client.post(
        "/api/v1/org/accept-invite",
        headers=_auth(reg_viewer.json()["access_token"]),
        json={"token": invite_token},
    )
    assert viewer_login.status_code == 200, viewer_login.text
    h_viewer = _auth(viewer_login.json()["access_token"])

    # Cria orçamento na Org A e na Org B
    bud_a = client.post("/api/v1/budgets", headers=h_a, json={"id": "obra-a", "name": "Obra A", "uf": "CE", "payload": {}}).json()
    bud_b = client.post("/api/v1/budgets", headers=h_b, json={"id": "obra-b", "name": "Obra B", "uf": "CE", "payload": {}}).json()

    valid_png = b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01"
    valid_webp = b"RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00"
    valid_pdf = b"%PDF-1.7\n1 0 obj\n<<>>\nendobj\n%%EOF"
    spoofed_png = b"<html><script>alert(1)</script></html>"

    # 1) Spoofed magic bytes rejeitado com 400
    r_spoof = client.post(
        "/api/v1/media/upload",
        headers=h_a,
        json={
            "data_url": "data:image/png;base64," + base64.b64encode(spoofed_png).decode("ascii"),
            "filename": "fake.png",
            "budget_id": bud_a["id"],
        },
    )
    assert r_spoof.status_code == 400

    # 2) budget_id de outra organização rejeitado com 404
    r_foreign = client.post(
        "/api/v1/media/upload",
        headers=h_a,
        json={
            "data_url": "data:image/png;base64," + base64.b64encode(valid_png).decode("ascii"),
            "filename": "ok.png",
            "budget_id": bud_b["id"],
        },
    )
    assert r_foreign.status_code == 404

    # 3) RBAC: VISUALIZADOR não pode fazer upload nem presign (403)
    r_v_up = client.post(
        "/api/v1/media/upload",
        headers=h_viewer,
        json={
            "data_url": "data:image/png;base64," + base64.b64encode(valid_png).decode("ascii"),
            "filename": "v.png",
            "budget_id": bud_a["id"],
        },
    )
    assert r_v_up.status_code == 403
    assert client.post(
        "/api/v1/media/presign-upload",
        headers=h_viewer,
        json={"filename": "v.pdf", "content_type": "application/pdf", "budget_id": bud_a["id"]},
    ).status_code == 403

    # 4) WebP e PDF válidos aceitos
    r_webp = client.post(
        "/api/v1/media/upload",
        headers=h_a,
        json={
            "data_url": "data:image/webp;base64," + base64.b64encode(valid_webp).decode("ascii"),
            "filename": "foto.webp",
            "budget_id": bud_a["id"],
        },
    )
    assert r_webp.status_code == 201, r_webp.text

    # VISUALIZADOR pode baixar (GET 200), mas não pode deletar (DELETE 403)
    webp_id = r_webp.json()["id"]
    assert client.get(f"/api/v1/media/{webp_id}", headers=h_viewer).status_code == 200
    assert client.delete(f"/api/v1/media/{webp_id}", headers=h_viewer).status_code == 403

    # 5) Fluxo completo Presigned PUT -> PUT direct-upload -> confirm-upload -> GET
    pre = client.post(
        "/api/v1/media/presign-upload",
        headers=h_a,
        json={
            "filename": "relatorio-rdo.pdf",
            "content_type": "application/pdf",
            "size_bytes": len(valid_pdf),
            "budget_id": bud_a["id"],
            "rdo_id": "rdo-99",
        },
    )
    assert pre.status_code == 200, pre.text
    pre_data = pre.json()
    assert pre_data["method"] == "PUT"
    assert pre_data["upload_url"].startswith("/api/v1/media/direct-upload/")

    # PUT com assinatura falsa falha com 400
    bad_put = client.put(pre_data["upload_url"], content=b"NOT_A_PDF", headers=pre_data["headers"])
    assert bad_put.status_code == 400

    # PUT com PDF válido passa e confirm-upload grava MediaAsset
    ok_put = client.put(pre_data["upload_url"], content=valid_pdf, headers=pre_data["headers"])
    assert ok_put.status_code == 200, ok_put.text

    confirmed = client.post(
        "/api/v1/media/confirm-upload",
        headers=h_a,
        json={"upload_token": pre_data["upload_token"]},
    )
    assert confirmed.status_code == 201, confirmed.text
    asset_id = confirmed.json()["id"]
    assert confirmed.json()["size_bytes"] == len(valid_pdf)
    fetched = client.get(f"/api/v1/media/{asset_id}", headers=h_a)
    assert fetched.status_code == 200
    assert fetched.content == valid_pdf


# ---------------------------------------------------------------------------
# #10 — Normalização SQL, paginação, analytics, revisões e isolamento de PK
# ---------------------------------------------------------------------------
def test_b2_budgets_pagination_normalization_analytics_revisions_and_cross_org_pk(tmp_path: Path):
    app = create_app(_make_settings(tmp_path))
    client = TestClient(app)

    org_a = _register(client, "org-a@bud.com", "Construtora Alpha")
    org_b = _register(client, "org-b@bud.com", "Construtora Beta")
    h_a = _auth(org_a["access_token"])
    h_b = _auth(org_b["access_token"])

    payload_1 = {
        "bdiPercent": 25.0,
        "stages": [
            {
                "code": "01",
                "name": "Serviços Preliminares",
                "items": [
                    {
                        "code": "87529",
                        "source_key": "sinapi",
                        "reference_key": "sinapi:2026-10:CE:SEM_DESONERACAO",
                        "description": "Alvenaria de vedação",
                        "unit": "M2",
                        "quantity": 100,
                        "unit_price": 50.0,
                        "price_status": "AVAILABLE",
                    },
                    {
                        "code": "99999",
                        "source_key": "seinfra_ce",
                        "reference_key": "seinfra_ce:2026-10:CE:SEM_DESONERACAO",
                        "description": "Item sem cotação",
                        "unit": "UN",
                        "quantity": 2,
                        "unit_price": 0,
                        "price_status": "SEM_CUSTO",
                    },
                ],
            },
            {
                "code": "02",
                "name": "Estrutura de Concreto",
                "items": [
                    {
                        "code": "92720",
                        "source_key": "sinapi",
                        "reference_key": "sinapi:2026-10:CE:SEM_DESONERACAO",
                        "description": "Concreto fck 25 MPa",
                        "unit": "M3",
                        "quantity": 20,
                        "unit_price": 500.0,
                        "price_status": "AVAILABLE",
                    }
                ],
            },
        ],
    }

    # Org A e Org B criam orçamento com o MESMO ID ("obra-001") sem colisão/409
    r_a = client.post(
        "/api/v1/budgets",
        headers=h_a,
        json={"id": "obra-001", "name": "Escola Municipal Alpha", "uf": "CE", "payload": payload_1},
    )
    assert r_a.status_code == 201, r_a.text

    r_b = client.post(
        "/api/v1/budgets",
        headers=h_b,
        json={"id": "obra-001", "name": "Hospital Beta", "uf": "SP", "payload": {"stages": []}},
    )
    # N6: um ID já usado por outra organização é recusado (antes a PK composta permitia).
    assert r_b.status_code == 409, r_b.text
    r_b2 = client.post(
        "/api/v1/budgets",
        headers=h_b,
        json={"id": "obra-001-beta", "name": "Hospital Beta", "uf": "SP", "payload": {"stages": []}},
    )
    assert r_b2.status_code == 201, r_b2.text
    assert r_b2.json()["name"] == "Hospital Beta"

    # Segundo orçamento na Org A para testar paginação e busca
    r_a2 = client.post(
        "/api/v1/budgets",
        headers=h_a,
        json={"id": "obra-002", "name": "Creche Modelo", "uf": "CE", "payload": {"stages": []}},
    )
    assert r_a2.status_code == 201

    # Paginação sem payload por padrão
    page1 = client.get("/api/v1/budgets", headers=h_a, params={"limit": 1, "offset": 0})
    assert page1.status_code == 200
    p1 = page1.json()
    assert p1["total"] == 2
    assert len(p1["items"]) == 1
    assert "payload" not in p1["items"][0]

    # Com include_payload=true e search
    filtered = client.get(
        "/api/v1/budgets",
        headers=h_a,
        params={"search": "Escola", "include_payload": "true"},
    )
    assert filtered.status_code == 200
    fdata = filtered.json()
    assert fdata["total"] == 1
    assert "payload" in fdata["items"][0]

    # Analytics summary via budget_stages e budget_items
    summary = client.get("/api/v1/budgets/analytics/summary", headers=h_a)
    assert summary.status_code == 200, summary.text
    sdata = summary.json()
    assert sdata["budgets_count"] == 2
    assert sdata["total_direct"] == pytest.approx(15000.0)
    assert sdata["total_with_bdi"] == pytest.approx(18750.0)
    assert sdata["missing_price_count"] == 1
    assert sdata["top_stages"][0]["stage_code"] == "02"
    sources_map = {s["source_key"]: s["count"] for s in sdata["items_by_source"]}
    assert sources_map["sinapi"] == 2
    assert sources_map["seinfra_ce"] == 1

    # Revisões imutáveis no servidor (R00, R01)
    rev0 = client.post(
        "/api/v1/budgets/obra-001/revisions",
        headers=h_a,
        json={"label": "Entrega Licitação", "notes": "Versão inicial protocolada"},
    )
    assert rev0.status_code == 201, rev0.text
    assert rev0.json()["revision_code"] == "R00"
    assert rev0.json()["total_direct"] == pytest.approx(15000.0)

    # Revisão duplicada rejeitada com 409
    rev_dup = client.post(
        "/api/v1/budgets/obra-001/revisions",
        headers=h_a,
        json={"revision_code": "R00", "label": "Duplicada"},
    )
    assert rev_dup.status_code == 409

    rev1 = client.post(
        "/api/v1/budgets/obra-001/revisions",
        headers=h_a,
        json={"label": "Ajuste Pós-TCU"},
    )
    assert rev1.status_code == 201
    assert rev1.json()["revision_code"] == "R01"

    revs = client.get("/api/v1/budgets/obra-001/revisions", headers=h_a)
    assert revs.status_code == 200
    assert {r["revision_code"] for r in revs.json()} == {"R00", "R01"}


# ---------------------------------------------------------------------------
# #11 — Cursor pagination, shared PG engine singleton & TTL cache invalidation
# ---------------------------------------------------------------------------
def test_b2_cursor_pagination_shared_pg_pool_and_cache(tmp_path: Path):
    bases_dir = _seed_bases(tmp_path)
    app = create_app(_make_settings(tmp_path, bases_dir=bases_dir))
    client = TestClient(app)

    sess = _register(client, "cursor@obra.com.br", "Org Cursor")
    headers = _auth(sess["access_token"])

    # Percorre todos os itens SINAPI em páginas de 3 usando next_cursor
    collected_codes: list[str] = []
    cursor: str | None = None
    pages = 0
    while True:
        params = {
            "reference_key": "sinapi:2026-10:CE:SEM_DESONERACAO",
            "region": "CE",
            "regime": "SEM_DESONERACAO",
            "limit": 3,
        }
        if cursor:
            params["cursor"] = cursor
        r = client.get("/api/bases/sinapi/items", headers=headers, params=params)
        assert r.status_code == 200, r.text
        data = r.json()
        collected_codes.extend(row["code"] for row in data["items"])
        pages += 1
        cursor = data["next_cursor"]
        if not cursor:
            break
    assert pages >= 3
    assert len(collected_codes) == len(set(collected_codes))  # sem duplicatas
    assert collected_codes == sorted(collected_codes)

    # Paginação em /compositions também emite next_cursor
    c_page = client.get(
        "/api/bases/sinapi/compositions",
        headers=headers,
        params={
            "reference_key": "sinapi:2026-10:CE:SEM_DESONERACAO",
            "region": "CE",
            "regime": "SEM_DESONERACAO",
            "limit": 2,
        },
    )
    assert c_page.status_code == 200
    assert c_page.json()["next_cursor"] is not None

    # Shared engine pool singleton
    dispose_bases_pg_engines()
    url = f"sqlite:///{tmp_path / 'pool_singleton.db'}"
    eng1 = get_bases_pg_engine(url)
    eng2 = get_bases_pg_engine(url)
    assert eng1 is eng2
    dispose_bases_pg_engines()

    # Cache TTL hit e invalidação
    invalidate_bases_cache()
    cache = get_bases_cache()
    hits_before = cache.hits
    load_catalog(bases_dir)
    load_catalog(bases_dir)
    assert cache.hits >= hits_before + 1

    # References endpoint também usa cache TTL
    r1 = client.get("/api/bases/sinapi/references", headers=headers)
    assert r1.status_code == 200
    hits_mid = cache.hits
    r2 = client.get("/api/bases/sinapi/references", headers=headers)
    assert r2.status_code == 200
    assert cache.hits >= hits_mid + 1
    invalidate_bases_cache()


# ---------------------------------------------------------------------------
# #17 — Pipeline real de ingestão extrator-multi-bases (SHA-256 + merge incremental)
# ---------------------------------------------------------------------------
def _create_mini_base_sqlite(path: Path, ref_key: str, ref_code: str, item_code: str, item_desc: str) -> None:
    conn = sqlite3.connect(str(path))
    try:
        conn.executescript(
            """
            CREATE TABLE base_references (
                reference_key TEXT PRIMARY KEY, reference_code TEXT NOT NULL, region TEXT NOT NULL,
                regime TEXT NOT NULL, published_at TEXT, imported_at TEXT NOT NULL, status TEXT NOT NULL
            );
            CREATE TABLE items (
                reference_key TEXT NOT NULL, code TEXT NOT NULL, description TEXT NOT NULL,
                description_norm TEXT NOT NULL, unit TEXT NOT NULL, category TEXT, item_group TEXT,
                price_origin TEXT, status TEXT, PRIMARY KEY (reference_key, code)
            );
            CREATE TABLE item_prices (
                reference_key TEXT NOT NULL, code TEXT NOT NULL, region TEXT NOT NULL, regime TEXT NOT NULL,
                locality_key TEXT DEFAULT '', locality TEXT, unit_price TEXT, currency TEXT DEFAULT 'BRL',
                price_status TEXT NOT NULL, price_origin TEXT
            );
            CREATE TABLE compositions (
                reference_key TEXT NOT NULL, code TEXT NOT NULL, description TEXT NOT NULL,
                description_norm TEXT NOT NULL, unit TEXT NOT NULL, category TEXT, status TEXT,
                PRIMARY KEY (reference_key, code)
            );
            CREATE TABLE composition_prices (
                reference_key TEXT NOT NULL, code TEXT NOT NULL, region TEXT NOT NULL, regime TEXT NOT NULL,
                locality_key TEXT DEFAULT '', locality TEXT, base_unit_cost TEXT, currency TEXT DEFAULT 'BRL',
                price_status TEXT NOT NULL, as_percent TEXT
            );
            CREATE TABLE composition_items (
                reference_key TEXT NOT NULL, composition_code TEXT NOT NULL, sequence_no INTEGER NOT NULL,
                item_type TEXT NOT NULL, item_code TEXT NOT NULL, description TEXT NOT NULL,
                unit TEXT NOT NULL, coefficient TEXT NOT NULL, situation TEXT
            );
            """
        )
        conn.execute(
            "INSERT INTO base_references VALUES (?, ?, 'CE', 'SEM_DESONERACAO', '2026-10-01', '2026-10-02', 'PUBLISHED')",
            (ref_key, ref_code),
        )
        conn.execute(
            "INSERT INTO items VALUES (?, ?, ?, ?, 'KG', 'MATERIAL', 'A', 'OFICIAL', 'ATIVO')",
            (ref_key, item_code, item_desc, item_desc.upper()),
        )
        conn.execute(
            "INSERT INTO item_prices VALUES (?, ?, 'CE', 'SEM_DESONERACAO', '', 'Fortaleza', '42.50', 'BRL', 'AVAILABLE', 'OFICIAL')",
            (ref_key, item_code),
        )
        conn.commit()
    finally:
        conn.close()


def test_b2_ingest_extractor_package_checksums_validation_and_incremental_merge(tmp_path: Path):
    target_dir = tmp_path / "published_bases"

    # Pacote 1 (competência 2026-10)
    pkg1 = tmp_path / "pkg_2026_10"
    pkg1.mkdir()
    _create_mini_base_sqlite(pkg1 / "sinapi.sqlite", "sinapi:2026-10:CE:SEM_DESONERACAO", "2026-10", "00001379", "Cimento CP II")
    sha1 = compute_file_sha256(pkg1 / "sinapi.sqlite")
    (pkg1 / "catalog.json").write_text(
        json.dumps({"schema_version": "1.0", "bases": [{"source_key": "sinapi", "display_name": "SINAPI", "database": "sinapi.sqlite"}]}),
        encoding="utf-8",
    )
    (pkg1 / "checksums.json").write_text(json.dumps({"files": {"sinapi.sqlite": sha1}}), encoding="utf-8")

    res1 = ingest_extractor_package(pkg1, target_dir, verify_checksums=True)
    assert res1["status"] == "SUCCESS"
    assert res1["sources"][0]["all_references"] == ["sinapi:2026-10:CE:SEM_DESONERACAO"]

    # Checksum corrompido deve falhar
    (pkg1 / "checksums.json").write_text(json.dumps({"files": {"sinapi.sqlite": "0" * 64}}), encoding="utf-8")
    with pytest.raises(ValueError, match="SHA-256"):
        ingest_extractor_package(pkg1, target_dir, verify_checksums=True)

    # Banco vazio/corrompido deve falhar
    pkg_bad = tmp_path / "pkg_bad"
    pkg_bad.mkdir()
    (pkg_bad / "sinapi.sqlite").write_bytes(b"not a sqlite file")
    (pkg_bad / "catalog.json").write_text(
        json.dumps({"schema_version": "1.0", "bases": [{"source_key": "sinapi", "database": "sinapi.sqlite"}]}),
        encoding="utf-8",
    )
    with pytest.raises(ValueError):
        ingest_extractor_package(pkg_bad, target_dir, verify_checksums=False)

    # Pacote 2 (competência 2026-11) faz merge incremental preservando 2026-10
    pkg2 = tmp_path / "pkg_2026_11"
    pkg2.mkdir()
    _create_mini_base_sqlite(pkg2 / "sinapi.sqlite", "sinapi:2026-11:CE:SEM_DESONERACAO", "2026-11", "00001380", "Areia Média")
    sha2 = compute_file_sha256(pkg2 / "sinapi.sqlite")
    (pkg2 / "catalog.json").write_text(
        json.dumps({"schema_version": "1.0", "bases": [{"source_key": "sinapi", "display_name": "SINAPI", "database": "sinapi.sqlite"}]}),
        encoding="utf-8",
    )
    (pkg2 / "checksums.json").write_text(json.dumps({"files": {"sinapi.sqlite": sha2}}), encoding="utf-8")

    res2 = ingest_extractor_package(pkg2, target_dir, verify_checksums=True)
    assert res2["sources"][0]["all_references"] == [
        "sinapi:2026-10:CE:SEM_DESONERACAO",
        "sinapi:2026-11:CE:SEM_DESONERACAO",
    ]
    assert res2["sources"][0]["items_count"] == 2
    assert (target_dir / "checksums.json").exists()


# ---------------------------------------------------------------------------
# #18 — SQL de carga atômica PostgreSQL com NUMERIC(18, 6), pg_trgm e tsvector
# ---------------------------------------------------------------------------
def test_b2_atomic_postgres_staging_ddl_and_swap_sql():
    staging = "base_sinapi__staging_1766900000"
    ddl = "\n".join(build_pg_staging_ddl(staging))
    idx_ddl = "\n".join(build_pg_staging_indexes_ddl(staging))
    swap_sql = "\n".join(build_pg_atomic_swap_sql("base_sinapi", staging))

    assert "unit_price NUMERIC(18, 6)" in ddl
    assert "base_unit_cost NUMERIC(18, 6)" in ddl
    assert "coefficient NUMERIC(18, 6)" in ddl
    assert "DELETE FROM" not in ddl

    assert "CREATE EXTENSION IF NOT EXISTS pg_trgm" in idx_ddl
    assert "gin_trgm_ops" in idx_ddl
    assert "to_tsvector('portuguese', description)" in idx_ddl

    assert "DROP SCHEMA IF EXISTS base_sinapi__prev CASCADE" in swap_sql
    assert "ALTER SCHEMA base_sinapi RENAME TO base_sinapi__prev" in swap_sql
    assert f"ALTER SCHEMA {staging} RENAME TO base_sinapi" in swap_sql
    assert "DELETE FROM" not in swap_sql


# ---------------------------------------------------------------------------
# Alembic 0004 — upgrade head -> downgrade 0003 -> upgrade head
# ---------------------------------------------------------------------------
def test_b2_alembic_0004_upgrade_downgrade_upgrade_cycle(tmp_path: Path):
    backend_dir = Path(__file__).resolve().parent.parent
    db_path = tmp_path / "alembic_b2_cycle.db"
    env = {**os.environ, "DATABASE_URL": f"sqlite:///{db_path}"}
    alembic_bin = Path(sys.executable).parent / "alembic"

    up1 = subprocess.run([str(alembic_bin), "upgrade", "head"], cwd=str(backend_dir), env=env, capture_output=True, text=True)
    assert up1.returncode == 0, up1.stderr

    conn = sqlite3.connect(str(db_path))
    try:
        tables_up1 = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        rev_up1 = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    finally:
        conn.close()
    assert rev_up1 == "0008_phase_c_rate_limit_events"
    assert {"budget_stages", "budget_items", "budget_revisions"}.issubset(tables_up1)

    down = subprocess.run(
        [str(alembic_bin), "downgrade", "0003_sprint_b1_security_billing"],
        cwd=str(backend_dir),
        env=env,
        capture_output=True,
        text=True,
    )
    assert down.returncode == 0, down.stderr

    conn = sqlite3.connect(str(db_path))
    try:
        tables_down = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
        rev_down = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    finally:
        conn.close()
    assert rev_down == "0003_sprint_b1_security_billing"
    assert "budget_stages" not in tables_down
    assert "budget_items" not in tables_down
    assert "budget_revisions" not in tables_down

    up2 = subprocess.run([str(alembic_bin), "upgrade", "head"], cwd=str(backend_dir), env=env, capture_output=True, text=True)
    assert up2.returncode == 0, up2.stderr

    conn = sqlite3.connect(str(db_path))
    try:
        rev_up2 = conn.execute("SELECT version_num FROM alembic_version").fetchone()[0]
    finally:
        conn.close()
    assert rev_up2 == "0008_phase_c_rate_limit_events"
