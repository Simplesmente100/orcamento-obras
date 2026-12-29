"""Observabilidade: Request ID, logs JSON enriquecidos, Sentry opcional e métricas Prometheus."""
from __future__ import annotations

import contextvars
import json
import logging
import re
import threading
import time
from collections import defaultdict
from collections.abc import Callable
from uuid import uuid4

from fastapi import Request, Response
from fastapi.responses import JSONResponse
from starlette.middleware.base import BaseHTTPMiddleware

logger = logging.getLogger("orcaobras.api")

request_id_var: contextvars.ContextVar[str] = contextvars.ContextVar("request_id", default="")
user_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("user_id", default=None)
org_id_var: contextvars.ContextVar[str | None] = contextvars.ContextVar("org_id", default=None)

_SAFE_REQ_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")
_DURATION_BUCKETS = (0.01, 0.05, 0.1, 0.25, 0.5, 1.0, 2.5, 5.0)


def set_request_actor(user_id: str | None, org_id: str | None) -> None:
    user_id_var.set(user_id)
    org_id_var.set(org_id)



SENSITIVE_FIELD_PATTERNS = (
    "card_number",
    "card_cvv",
    "card_exp",
    "card_holder",
    "card_",
    "cvv",
    "cvc",
    "pan",
    "password",
    "senha",
    "cpf",
    "phone",
    "telefone",
    "token",
    "secret",
    "authorization",
    "cookie",
    "api_key",
    "apikey",
)


def is_sensitive_field(field_name: str) -> bool:
    low = str(field_name or "").strip().lower()
    return any(p in low for p in SENSITIVE_FIELD_PATTERNS)


def scrub_sensitive_data(obj: object) -> object:
    """Redige recursivamente qualquer campo sensível (PCI/PII/credenciais) antes de logs ou Sentry."""
    if isinstance(obj, dict):
        return {
            k: ("[REDACTED]" if is_sensitive_field(str(k)) else scrub_sensitive_data(v))
            for k, v in obj.items()
        }
    if isinstance(obj, list):
        return [scrub_sensitive_data(item) for item in obj]
    return obj


def _sentry_before_send(event: dict, _hint: dict) -> dict:
    return scrub_sensitive_data(event)  # type: ignore[return-value]


def init_sentry(dsn: str | None, environment: str = "dev") -> bool:
    """Inicializa Sentry opcionalmente quando SENTRY_DSN está configurado e sentry-sdk instalado."""
    if not dsn or not dsn.strip():
        return False
    try:
        import sentry_sdk  # type: ignore

        sentry_sdk.init(
            dsn=dsn.strip(),
            environment=environment,
            traces_sample_rate=0.1,
            send_default_pii=False,
            before_send=_sentry_before_send,
        )
        return True
    except ImportError:
        logger.info(json.dumps({"event": "sentry_skipped", "reason": "sentry_sdk_not_installed"}))
        return False
    except Exception as exc:  # pragma: no cover
        logger.warning(json.dumps({"event": "sentry_init_error", "error": str(exc)}))
        return False


def _esc_label(val: str) -> str:
    return val.replace("\\", "\\\\").replace('"', '\\"').replace("\n", "\\n")


class MetricsRegistry:
    """Coletor leve em memória no formato Prometheus text exposition 0.0.4."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._requests: dict[tuple[str, str, str], int] = defaultdict(int)
        self._errors: dict[tuple[str, str, str], int] = defaultdict(int)
        self._duration_sum: dict[tuple[str, str], float] = defaultdict(float)
        self._duration_count: dict[tuple[str, str], int] = defaultdict(int)
        self._duration_buckets: dict[tuple[str, str, str], int] = defaultdict(int)

    def observe(self, method: str, path: str, status_code: int, duration_seconds: float) -> None:
        status_str = str(status_code)
        with self._lock:
            self._requests[(method, path, status_str)] += 1
            if status_code >= 400:
                self._errors[(method, path, status_str)] += 1
            self._duration_sum[(method, path)] += duration_seconds
            self._duration_count[(method, path)] += 1
            for b in _DURATION_BUCKETS:
                if duration_seconds <= b:
                    self._duration_buckets[(method, path, str(b))] += 1
            self._duration_buckets[(method, path, "+Inf")] += 1

    def render_prometheus(self) -> str:
        lines: list[str] = [
            "# HELP http_requests_total Total HTTP requests handled by OrçaObras Pro API.",
            "# TYPE http_requests_total counter",
        ]
        with self._lock:
            for (method, path, status_str), count in sorted(self._requests.items()):
                lines.append(
                    f'http_requests_total{{method="{_esc_label(method)}",path="{_esc_label(path)}",status="{status_str}"}} {count}'
                )

            lines.extend(
                [
                    "# HELP http_errors_total Total HTTP 4xx/5xx responses.",
                    "# TYPE http_errors_total counter",
                ]
            )
            for (method, path, status_str), count in sorted(self._errors.items()):
                lines.append(
                    f'http_errors_total{{method="{_esc_label(method)}",path="{_esc_label(path)}",status="{status_str}"}} {count}'
                )

            lines.extend(
                [
                    "# HELP http_request_duration_seconds HTTP request latency histogram.",
                    "# TYPE http_request_duration_seconds histogram",
                ]
            )
            for (method, path), total_count in sorted(self._duration_count.items()):
                m_esc = _esc_label(method)
                p_esc = _esc_label(path)
                for b in (*[str(x) for x in _DURATION_BUCKETS], "+Inf"):
                    b_count = self._duration_buckets.get((method, path, b), 0)
                    lines.append(
                        f'http_request_duration_seconds_bucket{{method="{m_esc}",path="{p_esc}",le="{b}"}} {b_count}'
                    )
                lines.append(
                    f'http_request_duration_seconds_sum{{method="{m_esc}",path="{p_esc}"}} {self._duration_sum[(method, path)]:.6f}'
                )
                lines.append(
                    f'http_request_duration_seconds_count{{method="{m_esc}",path="{p_esc}"}} {total_count}'
                )

        return "\n".join(lines) + "\n"


class RequestContextMiddleware(BaseHTTPMiddleware):
    """Propaga X-Request-ID, grava logs JSON estruturados e atualiza métricas."""

    def __init__(self, app, metrics: MetricsRegistry) -> None:
        super().__init__(app)
        self.metrics = metrics

    async def dispatch(self, request: Request, call_next: Callable) -> Response:
        incoming_id = (request.headers.get("x-request-id") or "").strip()
        req_id = incoming_id if incoming_id and _SAFE_REQ_ID_RE.match(incoming_id) else uuid4().hex

        tok_req = request_id_var.set(req_id)
        tok_user = user_id_var.set(None)
        tok_org = org_id_var.set(None)
        request.state.request_id = req_id

        start = time.perf_counter()
        try:
            response = await call_next(request)
            duration_s = time.perf_counter() - start
            duration_ms = round(duration_s * 1000, 2)
            response.headers["X-Request-ID"] = req_id
            self.metrics.observe(request.method, request.url.path, response.status_code, duration_s)
            log_record = {
                "event": "http_request",
                "request_id": req_id,
                "method": request.method,
                "path": request.url.path,
                "status": response.status_code,
                "duration_ms": duration_ms,
                "user_id": user_id_var.get(),
                "org_id": org_id_var.get(),
            }
            logger.info(json.dumps(log_record))
            return response
        except Exception as exc:
            duration_s = time.perf_counter() - start
            duration_ms = round(duration_s * 1000, 2)
            self.metrics.observe(request.method, request.url.path, 500, duration_s)
            log_record = {
                "event": "http_unhandled_exception",
                "request_id": req_id,
                "method": request.method,
                "path": request.url.path,
                "status": 500,
                "duration_ms": duration_ms,
                "user_id": user_id_var.get(),
                "org_id": org_id_var.get(),
                "exception_type": type(exc).__name__,
                "exception_message": str(exc),
            }
            logger.error(json.dumps(log_record))
            return JSONResponse(
                status_code=500,
                content={"detail": "Erro interno do servidor.", "request_id": req_id},
                headers={"X-Request-ID": req_id},
            )
        finally:
            request_id_var.reset(tok_req)
            user_id_var.reset(tok_user)
            org_id_var.reset(tok_org)
