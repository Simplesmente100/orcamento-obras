"""Aplicação FastAPI SaaS Comercial — OrçaObras Pro (Sprint 6C)."""
from __future__ import annotations

import json
import logging
import time
from typing import Callable

from fastapi import FastAPI, Request, Response
from fastapi.middleware.cors import CORSMiddleware

from .bases_service import load_catalog
from .config import Settings, load_settings
from .database import Base, build_engine, build_session_factory, check_db_health
from .email_service import EmailService
from .routers import audit, auth, bases, billing, budgets, media, organizations
from .security import AuthRateLimiter
from .storage import MediaStorage

logger = logging.getLogger("orcaobras.api")
if not logger.handlers:
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or load_settings()
    engine = build_engine(cfg.database_url)
    Base.metadata.create_all(bind=engine)
    session_factory = build_session_factory(engine)

    app = FastAPI(
        title="OrçaObras Pro SaaS API",
        version="4.1.0",
        description=(
            "Plataforma SaaS multi-tenant de orçamentação de obras com autenticação JWT, "
            "RBAC, trilha de auditoria, cobrança Asaas/Stripe, storage S3/R2, e-mail transacional "
            "e bases oficiais isoladas por source_key."
        ),
    )

    app.state.settings = cfg
    app.state.engine = engine
    app.state.session_factory = session_factory
    app.state.rate_limiter = AuthRateLimiter(cfg.auth_rate_limit_per_min)
    app.state.media_storage = MediaStorage(cfg)
    app.state.email_service = EmailService(cfg)

    allow_credentials = cfg.cors_origins != ["*"]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=allow_credentials,
        allow_methods=["*"],
        allow_headers=["*"],
    )

    @app.middleware("http")
    async def structured_json_logging(request: Request, call_next: Callable) -> Response:
        start = time.perf_counter()
        response = await call_next(request)
        duration_ms = round((time.perf_counter() - start) * 1000, 2)
        log_record = {
            "event": "http_request",
            "method": request.method,
            "path": request.url.path,
            "status_code": response.status_code,
            "duration_ms": duration_ms,
        }
        logger.info(json.dumps(log_record))
        return response

    @app.get("/api/health", tags=["system"])
    def health():
        db_ok, dialect = check_db_health(app.state.engine)
        catalog = load_catalog(cfg.bases_dir)
        return {
            "status": "ok" if db_ok else "degraded",
            "service": "orcaobras-pro-api",
            "version": "4.1.0",
            "database": {"connected": db_ok, "dialect": dialect},
            "media_storage": app.state.media_storage.mode,
            "email_provider": app.state.email_service.provider,
            "bases_catalog": {
                "path": str(cfg.bases_dir / "catalog.json"),
                "bases_count": len(catalog.get("bases", [])),
                "updated_at": catalog.get("updated_at"),
                "storage_mode": "postgres_multi_schema" if cfg.bases_pg_url else "sqlite_per_source",
            },
        }

    app.include_router(auth.router)
    app.include_router(organizations.router)
    app.include_router(budgets.router)
    app.include_router(billing.router)
    app.include_router(audit.router)
    app.include_router(bases.router)
    app.include_router(media.router)

    return app


app = create_app()
