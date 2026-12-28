"""Serviço de webhooks de saída assinados com HMAC-SHA256 e proteção anti-SSRF."""
from __future__ import annotations

import hashlib
import hmac
import ipaddress
import json
import logging
import socket
import threading
import time
from typing import Any
from urllib.parse import urlparse

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import Settings
from .models import OutboundWebhook

logger = logging.getLogger("orcaobras.webhooks")

# Registro em memória para inspeção em modo dev/testes (últimos 200 envios)
OUTBOUND_WEBHOOK_DELIVERIES: list[dict[str, Any]] = []

BLOCKED_METADATA_IPS = {
    ipaddress.ip_address("169.254.169.254"),
    ipaddress.ip_address("169.254.170.2"),
    ipaddress.ip_address("100.100.100.200"),
    ipaddress.ip_address("fd00:ec2::254"),
}

BLOCKED_HOSTNAMES = {
    "localhost",
    "localhost.localdomain",
    "metadata.google.internal",
    "metadata",
    "metadata.azure.internal",
}


class WebhookSSRFError(ValueError):
    """Erro lançado quando uma URL de webhook viola as regras de proteção anti-SSRF."""


def clear_webhook_deliveries() -> None:
    OUTBOUND_WEBHOOK_DELIVERIES.clear()


def _is_ip_blocked(ip: ipaddress.IPv4Address | ipaddress.IPv6Address) -> bool:
    if ip in BLOCKED_METADATA_IPS:
        return True
    if isinstance(ip, ipaddress.IPv6Address) and ip.ipv4_mapped is not None and _is_ip_blocked(ip.ipv4_mapped):
        return True
    return bool(
        ip.is_private
        or ip.is_loopback
        or ip.is_link_local
        or ip.is_multicast
        or ip.is_reserved
        or ip.is_unspecified
    )


def validate_webhook_url(
    url: str,
    *,
    allow_http: bool = False,
    strict_dns: bool = False,
) -> str:
    """Valida estritamente URL de webhook contra SSRF (esquema, hostname, DNS e IPs privados/metadata)."""
    cleaned = (url or "").strip()
    parsed = urlparse(cleaned)
    scheme = (parsed.scheme or "").lower()

    if scheme == "http":
        if not allow_http:
            raise WebhookSSRFError("Apenas URLs HTTPS são permitidas para webhooks.")
    elif scheme != "https":
        raise WebhookSSRFError("URL do webhook deve utilizar o protocolo https://.")

    if parsed.username or parsed.password:
        raise WebhookSSRFError("URL do webhook não pode conter credenciais embutidas.")

    hostname = (parsed.hostname or "").strip().lower().rstrip(".")
    if not hostname:
        raise WebhookSSRFError("URL do webhook inválida: hostname ausente.")

    if hostname in BLOCKED_HOSTNAMES or hostname.endswith((".local", ".internal", ".localhost")):
        raise WebhookSSRFError(f"Hostname '{hostname}' bloqueado por política anti-SSRF.")

    # Tenta interpretar diretamente como IP literal (IPv4 ou IPv6)
    try:
        literal_ip = ipaddress.ip_address(hostname)
    except ValueError:
        literal_ip = None

    if literal_ip is not None:
        if _is_ip_blocked(literal_ip):
            raise WebhookSSRFError(f"Endereço IP '{literal_ip}' bloqueado por política anti-SSRF.")
        return cleaned

    # Resolve DNS e valida todos os IPs retornados
    port = parsed.port or (443 if scheme == "https" else 80)
    try:
        infos = socket.getaddrinfo(hostname, port, type=socket.SOCK_STREAM)
    except socket.gaierror as exc:
        if strict_dns:
            raise WebhookSSRFError(f"Não foi possível resolver DNS para '{hostname}'.") from exc
        return cleaned

    if not infos:
        if strict_dns:
            raise WebhookSSRFError(f"Nenhum endereço IP resolvido para '{hostname}'.")
        return cleaned

    for info in infos:
        sockaddr = info[4]
        if not sockaddr:
            continue
        ip_str = sockaddr[0]
        try:
            resolved_ip = ipaddress.ip_address(ip_str)
        except ValueError as exc:
            raise WebhookSSRFError(f"Endereço IP resolvido inválido: '{ip_str}'.") from exc
        if _is_ip_blocked(resolved_ip):
            raise WebhookSSRFError(
                f"Hostname '{hostname}' resolve para IP bloqueado ({resolved_ip}) por política anti-SSRF."
            )

    return cleaned


def sign_webhook_payload(secret: str, timestamp: int | str, body_bytes: bytes) -> str:
    """Assina payload de webhook com HMAC-SHA256 no formato t=<ts>,v1=<hex>."""
    ts_str = str(timestamp)
    signed_content = f"{ts_str}.".encode() + body_bytes
    digest = hmac.new(secret.encode(), signed_content, hashlib.sha256).hexdigest()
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


def _send_http_post(url: str, headers: dict[str, str], body_bytes: bytes, *, strict_dns: bool = True) -> None:
    try:
        validate_webhook_url(url, allow_http=False, strict_dns=strict_dns)
    except WebhookSSRFError as exc:
        logger.warning("Disparo de webhook bloqueado por anti-SSRF (%s): %s", url, exc)
        return

    try:
        timeout = httpx.Timeout(connect=3.0, read=5.0, write=5.0, pool=3.0)
        with httpx.Client(timeout=timeout, follow_redirects=False) as client:
            resp = client.post(url, content=body_bytes, headers=headers)
            if 300 <= resp.status_code < 400:
                logger.warning(
                    "Webhook outbound %s retornou redirecionamento HTTP %s (bloqueado por política anti-SSRF).",
                    url,
                    resp.status_code,
                )
            elif resp.status_code >= 400:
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
    body_bytes = json.dumps(envelope, ensure_ascii=False, separators=(",", ":")).encode()
    is_prod = bool(settings and settings.is_production)
    dispatched: list[dict[str, Any]] = []

    for hook in hooks:
        if not _event_matches(hook.events_csv, event_type):
            continue
        try:
            validate_webhook_url(hook.url, allow_http=False, strict_dns=is_prod)
        except WebhookSSRFError as exc:
            logger.warning("Webhook %s (%s) bloqueado por anti-SSRF: %s", hook.id, hook.url, exc)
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
            "dispatched_http": is_prod,
        }
        OUTBOUND_WEBHOOK_DELIVERIES.append(record)
        if len(OUTBOUND_WEBHOOK_DELIVERIES) > 200:
            del OUTBOUND_WEBHOOK_DELIVERIES[: len(OUTBOUND_WEBHOOK_DELIVERIES) - 200]
        dispatched.append(record)

        if is_prod:
            t = threading.Thread(
                target=_send_http_post,
                args=(hook.url, headers, body_bytes),
                kwargs={"strict_dns": True},
                daemon=True,
            )
            t.start()

    return dispatched
