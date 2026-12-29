"""Aplicação FastAPI SaaS Comercial — OrçaObras Pro (Sprint B1)."""
from __future__ import annotations

import hmac
import json
import logging
import os
from collections.abc import Callable

from fastapi import FastAPI, Request, Response
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, PlainTextResponse

from .bases_service import load_catalog
from .config import Settings, load_settings, validate_production_settings
from .database import Base, build_engine, build_session_factory, check_alembic_status, check_db_health
from .email_service import EmailService
from .observability import MetricsRegistry, RequestContextMiddleware, init_sentry, is_sensitive_field
from .routers import assistant, audit, auth, bases, billing, budgets, jobs, media, organizations, portal, webhooks
from .security import AuthRateLimiter, RateLimiter
from .storage import MediaStorage

logger = logging.getLogger("orcaobras.api")
if not logger.handlers:
    handler = logging.StreamHandler()
    handler.setFormatter(logging.Formatter("%(message)s"))
    logger.addHandler(handler)
    logger.setLevel(logging.INFO)


def _check_storage_ready(storage: MediaStorage) -> tuple[bool, str]:
    if storage.is_s3:
        return True, "s3"
    try:
        storage.local_dir.mkdir(parents=True, exist_ok=True)
        probe = storage.local_dir / ".readyz_probe"
        probe.write_bytes(b"ok")
        probe.unlink(missing_ok=True)
        return True, "local_disk"
    except Exception as exc:  # pragma: no cover
        return False, f"local_disk_error:{exc}"


def create_app(settings: Settings | None = None) -> FastAPI:
    cfg = settings or load_settings()
    validate_production_settings(cfg)
    init_sentry(cfg.sentry_dsn, environment=cfg.orcaobras_env)

    engine = build_engine(
        cfg.database_url,
        pool_size=cfg.db_pool_size,
        max_overflow=cfg.db_max_overflow,
        pool_recycle=cfg.db_pool_recycle,
        pool_timeout=cfg.db_pool_timeout,
    )

    # Sprint B1 (#13): Alembic é a fonte única de verdade do schema em runtime.
    # create_all só executa se explicitamente solicitado por ORCAOBRAS_AUTO_CREATE_TABLES=1.
    auto_create = cfg.auto_create_tables or os.environ.get("ORCAOBRAS_AUTO_CREATE_TABLES", "0").lower() in (
        "1",
        "true",
        "yes",
    )
    if auto_create:
        Base.metadata.create_all(bind=engine)

    session_factory = build_session_factory(engine)
    metrics = MetricsRegistry()

    app = FastAPI(
        title="OrçaObras Pro SaaS API",
        version="4.3.0",
        description=(
            "Plataforma SaaS multi-tenant de orçamentação de obras com autenticação JWT com rotação de refresh tokens, "
            "RBAC, trilha de auditoria, cobrança Asaas/Stripe idempotente, storage S3/R2, e-mail em fila "
            "e bases oficiais isoladas por source_key."
        ),
    )

    app.state.settings = cfg
    app.state.engine = engine
    app.state.session_factory = session_factory
    app.state.rate_limiter = AuthRateLimiter(cfg.auth_rate_limit_per_min, redis_url=cfg.redis_url, session_factory=session_factory)
    app.state.bases_rate_limiter = RateLimiter(60, redis_url=cfg.redis_url, session_factory=session_factory)
    app.state.assistant_rate_limiter = RateLimiter(cfg.assistant_rate_limit_per_min, redis_url=cfg.redis_url, session_factory=session_factory)
    app.state.media_storage = MediaStorage(cfg)
    app.state.email_service = EmailService(cfg)
    app.state.metrics = metrics

    allow_credentials = cfg.cors_origins != ["*"] and "*" not in cfg.cors_origins
    app.add_middleware(
        CORSMiddleware,
        allow_origins=cfg.cors_origins,
        allow_credentials=allow_credentials,
        allow_methods=["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allow_headers=[
            "Authorization",
            "Content-Type",
            "X-Request-ID",
            "asaas-access-token",
            "stripe-signature",
        ],
        expose_headers=["X-Request-ID"],
    )

    @app.middleware("http")
    async def security_headers_middleware(request: Request, call_next: Callable) -> Response:
        response = await call_next(request)
        response.headers.setdefault("X-Content-Type-Options", "nosniff")
        response.headers.setdefault("X-Frame-Options", "DENY")
        response.headers.setdefault("Referrer-Policy", "strict-origin-when-cross-origin")
        if request.url.path.startswith("/api/v1/auth/"):
            response.headers["Cache-Control"] = "no-store"
            response.headers["Pragma"] = "no-cache"
        response.headers.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=()")
        if request.url.path in ("/docs", "/docs/oauth2-redirect", "/redoc"):
            response.headers.setdefault(
                "Content-Security-Policy",
                "default-src 'self'; script-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
                "style-src 'self' 'unsafe-inline' https://cdn.jsdelivr.net; "
                "img-src 'self' data: https://fastapi.tiangolo.com https://cdn.jsdelivr.net; "
                "font-src 'self' https://cdn.jsdelivr.net; frame-ancestors 'none'",
            )
        else:
            response.headers.setdefault("Content-Security-Policy", "default-src 'none'; frame-ancestors 'none'")
        if (
            cfg.is_production
            or request.url.scheme == "https"
            or request.headers.get("x-forwarded-proto") == "https"
        ):
            response.headers.setdefault(
                "Strict-Transport-Security", "max-age=31536000; includeSubDomains"
            )
        return response

    app.add_middleware(RequestContextMiddleware, metrics=metrics)

    _VALIDATION_MSG_PT = {
        "missing": "Campo obrigatório ausente.",
        "string_too_short": "Valor muito curto para este campo.",
        "string_too_long": "Valor excede o tamanho máximo permitido.",
        "string_pattern_mismatch": "Formato inválido para este campo.",
        "int_parsing": "Informe um número inteiro válido.",
        "float_parsing": "Informe um número válido.",
        "bool_parsing": "Informe um valor booleano válido.",
        "json_invalid": "Corpo JSON inválido.",
        "value_error": "Valor inválido para este campo.",
        "extra_forbidden": "Campo não permitido.",
    }

    @app.exception_handler(RequestValidationError)
    async def sanitized_validation_exception_handler(
        request: Request, exc: RequestValidationError
    ) -> JSONResponse:
        """Nunca ecoa 'input' ou valores brutos (PAN, CVV, senha, CPF, telefone, tokens) em respostas 422."""
        sanitized_errors: list[dict[str, object]] = []
        for err in exc.errors():
            raw_loc = list(err.get("loc") or [])
            err_type = str(err.get("type") or "validation_error")
            field_label = str(raw_loc[-1]) if raw_loc else "payload"
            pt_msg = _VALIDATION_MSG_PT.get(err_type)
            if not pt_msg:
                pt_msg = (
                    "Valor inválido para campo sensível."
                    if is_sensitive_field(field_label)
                    else "Dados inválidos na requisição."
                )
            sanitized_errors.append(
                {
                    "loc": raw_loc,
                    "field": field_label,
                    "type": err_type,
                    "msg": pt_msg,
                }
            )
        return JSONResponse(status_code=422, content={"detail": sanitized_errors})

    @app.exception_handler(Exception)
    async def sanitized_unhandled_exception_handler(
        request: Request, exc: Exception
    ) -> JSONResponse:
        """Impede vazamento de stack traces ou payloads sensíveis em respostas 500."""
        logger.error(
            json.dumps(
                {
                    "event": "unhandled_exception",
                    "method": request.method,
                    "path": request.url.path,
                    "error_type": type(exc).__name__,
                }
            )
        )
        return JSONResponse(
            status_code=500,
            content={"detail": "Erro interno inesperado no servidor."},
        )


    @app.get("/healthz", tags=["system"])
    def healthz():
        """Liveness probe leve (sem I/O de banco ou disco)."""
        return {"status": "ok"}

    @app.get("/readyz", tags=["system"])
    def readyz():
        """Readiness probe verificando banco, revisão Alembic e storage."""
        db_ok, dialect = check_db_health(app.state.engine)
        alembic_info = check_alembic_status(app.state.engine) if db_ok else {"up_to_date": False}
        storage_ok, storage_mode = _check_storage_ready(app.state.media_storage)

        ready = db_ok and alembic_info.get("up_to_date", True) and storage_ok
        body = {
            "status": "ready" if ready else "degraded",
            "checks": {
                "database": {"ok": db_ok, "dialect": dialect},
                "alembic": alembic_info,
                "storage": {
                    "ok": storage_ok,
                    "mode": storage_mode,
                    "ephemeral": storage_mode == "local_disk" and cfg.is_production,
                    **(
                        {"warning": "Armazenamento em disco efêmero (/tmp); configure S3/R2 para persistir mídia."}
                        if storage_mode == "local_disk" and cfg.is_production
                        else {}
                    ),
                },
                "rate_limiter": app.state.rate_limiter.backend,
            },
        }
        return JSONResponse(status_code=200 if ready else 503, content=body)

    @app.get("/metrics", tags=["system"], response_class=PlainTextResponse)
    def prometheus_metrics(request: Request):
        if cfg.metrics_token:
            auth_hdr = (request.headers.get("authorization") or "").strip()
            expected = f"Bearer {cfg.metrics_token}"
            if not hmac.compare_digest(auth_hdr, expected):
                return JSONResponse(status_code=401, content={"detail": "Token inválido para /metrics."})
        elif cfg.is_production:
            return JSONResponse(
                status_code=403,
                content={"detail": "Endpoint /metrics desativado em produção sem METRICS_TOKEN."},
            )
        return PlainTextResponse(
            content=app.state.metrics.render_prometheus(),
            media_type="text/plain; version=0.0.4; charset=utf-8",
        )

    @app.get("/api/health", tags=["system"])
    def health():
        db_ok, dialect = check_db_health(app.state.engine)
        catalog = load_catalog(cfg.bases_dir)
        return {
            "status": "ok" if db_ok else "degraded",
            "service": "orcaobras-pro-api",
            "version": "4.4.0",
            "database": {"connected": db_ok, "dialect": dialect},
            "media_storage": app.state.media_storage.mode,
            "email_provider": app.state.email_service.provider,
            "bases_catalog": {
                "bases_count": len(catalog.get("bases", [])),
                "official_bases_count": sum(1 for b in catalog.get("bases", []) if not b.get("is_demo")),
                "demo_bases_count": sum(1 for b in catalog.get("bases", []) if b.get("is_demo")),
                "hydrated_bases_count": sum(1 for b in catalog.get("bases", []) if b.get("hydrated")),
                "pending_hydration": [
                    b.get("source_key") for b in catalog.get("bases", []) if not b.get("hydrated")
                ],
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
    app.include_router(jobs.router)
    app.include_router(portal.router)
    app.include_router(webhooks.router)
    app.include_router(assistant.router)

    return app


app = create_app()
