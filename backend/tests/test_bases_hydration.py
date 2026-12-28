"""Testes de catálogo real SINAPI 2026-11, hidratação automática (.sqlite.gz + SHA-256) e CSP do /docs."""
from __future__ import annotations

import gzip
import hashlib
import json
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from app.bases_service import (
    ensure_sqlite_hydrated,
    invalidate_bases_cache,
    load_catalog,
    stage_writable_bases_dir,
)
from app.config import Settings
from app.main import create_app


def _make_mini_sinapi_sqlite(db_path: Path) -> None:
    conn = sqlite3.connect(db_path)
    conn.executescript(
        """
        CREATE TABLE base_references (
            reference_key TEXT PRIMARY KEY,
            reference_code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            published_at TEXT,
            imported_at TEXT,
            status TEXT
        );
        CREATE TABLE items (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            description TEXT NOT NULL,
            description_norm TEXT NOT NULL,
            unit TEXT NOT NULL,
            category TEXT,
            item_group TEXT,
            price_origin TEXT,
            status TEXT,
            PRIMARY KEY (reference_key, code)
        );
        CREATE TABLE item_prices (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            locality_key TEXT DEFAULT '',
            locality TEXT,
            unit_price TEXT,
            currency TEXT DEFAULT 'BRL',
            price_status TEXT NOT NULL,
            price_origin TEXT
        );
        CREATE TABLE compositions (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            description TEXT NOT NULL,
            description_norm TEXT NOT NULL,
            unit TEXT NOT NULL,
            category TEXT,
            status TEXT,
            PRIMARY KEY (reference_key, code)
        );
        CREATE TABLE composition_prices (
            reference_key TEXT NOT NULL,
            code TEXT NOT NULL,
            region TEXT NOT NULL,
            regime TEXT NOT NULL,
            locality_key TEXT DEFAULT '',
            locality TEXT,
            base_unit_cost TEXT,
            currency TEXT DEFAULT 'BRL',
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
        INSERT INTO base_references VALUES
            ('2026-11|BR|ALL', '2026-11', 'BR', 'ALL', '2026-11-01', '2026-12-28', 'ACTIVE');
        INSERT INTO items VALUES
            ('2026-11|BR|ALL', '1379', 'CIMENTO PORTLAND COMPOSTO CP II-32', 'CIMENTO PORTLAND COMPOSTO CP II-32', 'KG', 'MATERIAL', 'MATERIAL', 'C', 'ATIVO');
        INSERT INTO item_prices VALUES
            ('2026-11|BR|ALL', '1379', 'CE', 'SEM_DESONERACAO', '', 'CE', '0.87', 'BRL', 'AVAILABLE', 'C'),
            ('2026-11|BR|ALL', '1379', 'SP', 'DESONERADA', '', 'SP', '0.82', 'BRL', 'AVAILABLE', 'C');
        INSERT INTO compositions VALUES
            ('2026-11|BR|ALL', '88309', 'PEDREIRO COM ENCARGOS COMPLEMENTARES', 'PEDREIRO COM ENCARGOS COMPLEMENTARES', 'H', 'MAO DE OBRA', 'ATIVO');
        INSERT INTO composition_prices VALUES
            ('2026-11|BR|ALL', '88309', 'CE', 'SEM_DESONERACAO', '', 'CE', '32.77', 'BRL', 'AVAILABLE', '0');
        INSERT INTO composition_items VALUES
            ('2026-11|BR|ALL', '88309', 1, 'INSUMO', '4750', 'PEDREIRO (HORISTA)', 'H', '1.0000', 'ATIVO');
        """
    )
    conn.commit()
    conn.close()


def _sha256(path: Path) -> str:
    return hashlib.sha256(path.read_bytes()).hexdigest()


def test_bundled_catalog_declares_real_sinapi_2026_11():
    bundled = Path(__file__).resolve().parent.parent / "data" / "bases"
    invalidate_bases_cache()
    catalog = load_catalog(bundled, use_cache=False)
    by_key = {b["source_key"]: b for b in catalog["bases"]}
    assert "sinapi" in by_key and "seinfra_ce" in by_key
    sinapi = by_key["sinapi"]
    assert sinapi["reference_code"] == "2026-11"
    assert sinapi["latest_reference_key"] == "2026-11|BR|ALL"
    assert sinapi["items_count"] == 5038
    assert sinapi["compositions_count"] == 10757
    assert len(sinapi["regions"]) == 27
    assert set(sinapi["regimes"]) >= {"SEM_DESONERACAO", "DESONERADA", "SEM_ENCARGOS"}
    assert sinapi["download_url"].endswith("/sinapi-2026-11/sinapi.sqlite.gz")


def test_stage_writable_bases_dir_skips_stale_seed(tmp_path: Path):
    bundled = Path(__file__).resolve().parent.parent / "data" / "bases"
    staged = stage_writable_bases_dir(bundled, tmp_path / "staged_bases")
    assert (staged / "catalog.json").exists()
    assert (staged / "seinfra_ce.sqlite").exists()
    # seed pequeno de sinapi.sqlite não deve ser copiado quando database_size_bytes é 100MB
    assert not (staged / "sinapi.sqlite").exists()


def test_remote_hydration_validates_sha256_and_serves_queries(tmp_path: Path, monkeypatch):
    src_dir = tmp_path / "remote_src"
    src_dir.mkdir()
    src_db = src_dir / "sinapi.sqlite"
    _make_mini_sinapi_sqlite(src_db)
    src_gz = src_dir / "sinapi.sqlite.gz"
    with src_db.open("rb") as f_in, gzip.open(src_gz, "wb") as f_out:
        f_out.write(f_in.read())

    db_sha = _sha256(src_db)
    gz_sha = _sha256(src_gz)
    db_size = src_db.stat().st_size

    bases_dir = tmp_path / "bases_live"
    bases_dir.mkdir()
    catalog = {
        "schema_version": "1.0",
        "updated_at": "2026-12-28T04:19:41+00:00",
        "bases": [
            {
                "source_key": "sinapi",
                "display_name": "SINAPI (CAIXA/IBGE)",
                "database": "sinapi.sqlite",
                "reference_code": "2026-11",
                "region": "BR",
                "latest_reference_key": "2026-11|BR|ALL",
                "items_count": 1,
                "compositions_count": 1,
                "database_sha256": db_sha,
                "database_size_bytes": db_size,
                "gzip_sha256": gz_sha,
                "download_url": src_gz.as_uri(),
            }
        ],
    }
    (bases_dir / "catalog.json").write_text(json.dumps(catalog), encoding="utf-8")

    monkeypatch.setenv("ORCAOBRAS_ENABLE_REMOTE_BASES_HYDRATION", "1")
    invalidate_bases_cache()

    settings = Settings(
        database_url=f"sqlite:///{tmp_path / 'app.db'}",
        bases_dir=bases_dir,
        bases_pg_url=None,
        jwt_secret="test-hydration-secret-key-with-more-than-32-bytes-1234",
        jwt_access_ttl_seconds=900,
        jwt_refresh_ttl_seconds=3600,
        cors_origins=["*"],
        auth_rate_limit_per_min=200,
        asaas_api_key=None,
        asaas_api_url="https://api.asaas.com/v3",
        asaas_webhook_token="tok",
        stripe_secret_key=None,
        stripe_webhook_secret="whsec_test",
        app_base_url="http://localhost:5173",
        media_local_dir=tmp_path / "media",
        orcaobras_env="dev",
        auto_create_tables=True,
        public_bases=True,
    )
    app = create_app(settings)
    with TestClient(app) as client:
        # Antes da primeira consulta, sinapi.sqlite ainda não foi baixado
        assert not (bases_dir / "sinapi.sqlite").exists()

        r_items = client.get(
            "/api/bases/sinapi/items",
            params={"reference_key": "2026-11|BR|ALL", "region": "CE", "regime": "SEM_DESONERACAO", "q": "CIMENTO"},
        )
        assert r_items.status_code == 200, r_items.text
        items = r_items.json()["items"]
        assert len(items) == 1
        assert items[0]["code"] == "1379"
        assert items[0]["unit_price"] == "0.87"
        assert (bases_dir / "sinapi.sqlite").exists()

        r_comps = client.get(
            "/api/bases/sinapi/compositions",
            params={"reference_key": "2026-11|BR|ALL", "region": "CE", "regime": "SEM_DESONERACAO", "q": "PEDREIRO"},
        )
        assert r_comps.status_code == 200
        assert r_comps.json()["items"][0]["base_unit_cost"] == "32.77"

        r_comp_items = client.get(
            "/api/bases/sinapi/compositions/88309/items",
            params={"reference_key": "2026-11|BR|ALL"},
        )
        assert r_comp_items.status_code == 200
        assert len(r_comp_items.json()) == 1

        # Verifica CSP do /docs vs /healthz
        r_docs = client.get("/docs")
        assert r_docs.status_code == 200
        assert "cdn.jsdelivr.net" in r_docs.headers.get("content-security-policy", "")
        r_hz = client.get("/healthz")
        assert r_hz.headers.get("content-security-policy") == "default-src 'none'; frame-ancestors 'none'"

    # Rejeita SHA-256 inválido
    bad_entry = dict(catalog["bases"][0], gzip_sha256="0" * 64)
    bad_target = tmp_path / "bad_dir" / "sinapi.sqlite"
    try:
        ensure_sqlite_hydrated(tmp_path / "bad_dir", bad_entry, "sinapi", bad_target)
        raise AssertionError("Esperava erro de SHA-256 inválido")
    except RuntimeError as exc:
        assert "SHA-256 inválido" in str(exc)
