"""Entrypoint de compatibilidade para 'uvicorn main:app' e entrypoint detectado pela Vercel."""
from __future__ import annotations

import os
import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from app.bases_service import stage_writable_bases_dir  # noqa: E402

bundled_bases = BACKEND_DIR / "data" / "bases"

# Defaults para execução serverless gratuita na Vercel (SQLite efêmero em /tmp quando sem Postgres)
if os.environ.get("VERCEL"):
    os.environ.setdefault("DATABASE_URL", "sqlite:////tmp/orcaobras_saas.db")
    os.environ.setdefault("ORCAOBRAS_AUTO_MIGRATE", "1")
    os.environ.setdefault("MEDIA_LOCAL_DIR", "/tmp/orcaobras_media")
    os.environ.setdefault("ORCAOBRAS_REQUIRE_S3_IN_PROD", "false")
    os.environ.setdefault("ORCAOBRAS_ENABLE_REMOTE_BASES_HYDRATION", "1")
    if "ORCAOBRAS_BASES_DIR" not in os.environ and bundled_bases.exists():
        staged = stage_writable_bases_dir(bundled_bases, Path("/tmp/orcaobras_bases"))
        os.environ["ORCAOBRAS_BASES_DIR"] = str(staged)

if bundled_bases.exists():
    os.environ.setdefault("ORCAOBRAS_BASES_DIR", str(bundled_bases))

from app.config import load_settings  # noqa: E402
from app.database import run_alembic_upgrade_head  # noqa: E402
from app.main import create_app  # noqa: E402

_settings = load_settings()
if os.environ.get("ORCAOBRAS_AUTO_MIGRATE", "0").lower() in ("1", "true", "yes"):
    run_alembic_upgrade_head(_settings.database_url)

app = create_app(_settings)

__all__ = ["app", "create_app"]
