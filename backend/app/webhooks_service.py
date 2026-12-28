"""Serviço de webhooks de saída assinados com HMAC-SHA256 (Sprint B3 #22)."""
from __future__ import annotations

import hashlib
import hmac
import json
import logging
import threading
import time
from typing import Any

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import Settings
from .models import OutboundWebhook

logger = logging.getLogger("orcaobras.webhooks")

# Registro em memória para inspeção em modo dev/testes (últimos 200 envios)
OUTBOUND_WEBHOOK_DELIVERIES: list[dict[str, Any]] = []


def clear_webhook_deliveries() -> None:
    OUTBOUND_WEBHOOK_DELIVERIES.clear()


def sign_webhook_payload(secret: str, timestamp: int | str, body_bytes: bytes) -> str:
    """Assina payload de webhook com HMAC-SHA256 no formato t=<ts>,v1=<hex>."""
    ts_str = str(timestamp)
    signed_content = f"{ts_str}.".encode("utf-8") + body_bytes
    digest = hmac.new(secret.encode("utf-8"), signed_content, hashlib.sha256).hexdigest()
    return f"t={ts_str},v1={digest}"


def verify_webhook_signature(secret: str, signature_header: str, body_bytes: bytes) -> bool:
    """Valida cabeçalho X-OrcaObras-Signature contra segredo e corpo."""
    parts: dict[str, str] = {}
    for piece in (signature_header or "").split(","):
        if "=" in piece:
            k, v = piece.split("=", 1)
            parts[k.strip()] = v.strip()
    ts = parts.get("t")
    v1 = parts.get("v1")
    if not ts or not v1:
        return False
    expected = sign_webhook_payload(secret, ts, body_bytes)
    expected_v1 = expected.split("v1=", 1)[1]
    return hmac.compare_digest(v1, expected_v1)


def _event_matches(events_csv: str, event_type: str) -> bool:
    raw = (events_csv or "*").strip()
    if not raw or raw == "*":
        return True
    allowed = {e.strip().lower() for e in raw.split(",") if e.strip()}
    return "*" in allowed or event_type.strip().lower() in allowed


def _send_http_post(url: str, headers: dict[str, str], body_bytes: bytes) -> None:
    try:
        with httpx.Client(timeout=10.0) as client:
            resp = client.post(url, content=body_bytes, headers=headers)
            if resp.status_code >= 400:
                logger.warning("Webhook outbound %s retornou HTTP %s", url, resp.status_code)
    except Exception as exc:  # pragma: no cover
        logger.warning("Falha ao entregar webhook outbound %s: %s", url, exc)


def dispatch_outbound_webhook(
    db: Session,
    org_id: str,
    event_type: str,
    payload: dict[str, Any],
    settings: Settings | None = None,
) -> list[dict[str, Any]]:
    """Envia evento assinado para todos os webhooks ativos inscritos da organização."""
    hooks = (
        db.execute(
            select(OutboundWebhook).where(
                OutboundWebhook.organization_id == org_id,
                OutboundWebhook.active.is_(True),
            )
        )
        .scalars()
        .all()
    )
    if not hooks:
        return []

    ts = int(time.time())
    envelope = {
        "event": event_type,
        "organization_id": org_id,
        "timestamp": ts,
        "data": payload,
    }
    body_bytes = json.dumps(envelope, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    is_prod = bool(settings and settings.is_production)
    dispatched: list[dict[str, Any]] = []

    for hook in hooks:
        if not _event_matches(hook.events_csv, event_type):
            continue
        signature = sign_webhook_payload(hook.secret, ts, body_bytes)
        headers = {
            "Content-Type": "application/json",
            "X-OrcaObras-Event": event_type,
            "X-OrcaObras-Timestamp": str(ts),
            "X-OrcaObras-Signature": signature,
        }
        record = {
            "webhook_id": hook.id,
            "organization_id": org_id,
            "url": hook.url,
            "event": event_type,
            "timestamp": ts,
            "headers": headers,
            "body": body_bytes.decode("utf-8"),
            "mode": "http_async" if is_prod else "dev_capture",
        }
        dispatched.append(record)

        if is_prod:
            t = threading.Thread(
                target=_send_http_post,
                args=(hook.url, headers, body_bytes),
                daemon=True,
            )
            t.start()
        else:
            OUTBOUND_WEBHOOK_DELIVERIES.append(record)
            if len(OUTBOUND_WEBHOOK_DELIVERIES) > 200:
                del OUTBOUND_WEBHOOK_DELIVERIES[: len(OUTBOUND_WEBHOOK_DELIVERIES) - 200]

    return dispatched
