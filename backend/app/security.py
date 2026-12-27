"""Autenticação PBKDF2, JWT HS256 (RFC 7519), RBAC e rate limiting."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import os
import time
from collections import defaultdict, deque
from typing import Any

from fastapi import HTTPException, status

VALID_ROLES = ("OWNER", "ADMIN", "ORCAMENTISTA", "ENGENHEIRO_OBRA", "VISUALIZADOR")

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "OWNER": {
        "budget:read",
        "budget:write",
        "budget:delete",
        "rdo:write",
        "measurement:write",
        "procurement:write",
        "finance:write",
        "team:manage",
        "billing:manage",
        "audit:read",
        "bases:sync",
    },
    "ADMIN": {
        "budget:read",
        "budget:write",
        "budget:delete",
        "rdo:write",
        "measurement:write",
        "procurement:write",
        "finance:write",
        "team:manage",
        "billing:manage",
        "audit:read",
        "bases:sync",
    },
    "ORCAMENTISTA": {
        "budget:read",
        "budget:write",
        "measurement:write",
        "procurement:write",
    },
    "ENGENHEIRO_OBRA": {
        "budget:read",
        "rdo:write",
        "measurement:write",
        "procurement:write",
    },
    "VISUALIZADOR": {
        "budget:read",
    },
}


def has_permission(role: str, permission: str) -> bool:
    return permission in ROLE_PERMISSIONS.get(role, set())


def require_role_permission(role: str, permission: str) -> None:
    if not has_permission(role, permission):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Papel '{role}' não possui permissão '{permission}'.",
        )


def hash_password(password: str) -> str:
    salt = os.urandom(16)
    iterations = 200_000
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
    return f"pbkdf2_sha256${iterations}${salt.hex()}${dk.hex()}"


def verify_password(password: str, stored_hash: str) -> bool:
    try:
        scheme, iter_str, salt_hex, dk_hex = stored_hash.split("$", 3)
        if scheme != "pbkdf2_sha256":
            return False
        iterations = int(iter_str)
        salt = bytes.fromhex(salt_hex)
        expected = bytes.fromhex(dk_hex)
        actual = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt, iterations)
        return hmac.compare_digest(actual, expected)
    except Exception:
        return False


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(segment: str) -> bytes:
    padding = "=" * (-len(segment) % 4)
    return base64.urlsafe_b64decode(segment + padding)


def encode_jwt(payload: dict[str, Any], secret: str, ttl_seconds: int, token_type: str) -> str:
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    body = {**payload, "type": token_type, "iat": now, "exp": now + ttl_seconds}
    h_b64 = _b64url_encode(json.dumps(header, separators=(",", ":")).encode("utf-8"))
    b_b64 = _b64url_encode(json.dumps(body, separators=(",", ":")).encode("utf-8"))
    signing_input = f"{h_b64}.{b_b64}".encode("ascii")
    sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    return f"{h_b64}.{b_b64}.{_b64url_encode(sig)}"


def decode_jwt(token: str, secret: str, expected_type: str = "access") -> dict[str, Any]:
    parts = token.split(".")
    if len(parts) != 3:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token JWT malformado.")
    h_b64, b_b64, sig_b64 = parts
    signing_input = f"{h_b64}.{b_b64}".encode("ascii")
    expected_sig = hmac.new(secret.encode("utf-8"), signing_input, hashlib.sha256).digest()
    try:
        actual_sig = _b64url_decode(sig_b64)
    except Exception:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Assinatura JWT inválida.")
    if not hmac.compare_digest(actual_sig, expected_sig):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Assinatura JWT inválida.")

    try:
        payload = json.loads(_b64url_decode(b_b64).decode("utf-8"))
    except Exception:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Payload JWT inválido.")

    if payload.get("type") != expected_type:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Tipo de token inválido.")
    if int(payload.get("exp", 0)) < int(time.time()):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token expirado.")
    return payload


class AuthRateLimiter:
    """Sliding-window in-memory rate limiter para rotas de autenticação."""

    def __init__(self, max_requests_per_minute: int = 60) -> None:
        self.max_requests = max_requests_per_minute
        self._hits: dict[str, deque[float]] = defaultdict(deque)

    def check(self, key: str) -> None:
        now = time.time()
        window_start = now - 60.0
        q = self._hits[key]
        while q and q[0] < window_start:
            q.popleft()
        if len(q) >= self.max_requests:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail="Muitas tentativas de autenticação. Aguarde 1 minuto.",
            )
        q.append(now)

    def reset(self) -> None:
        self._hits.clear()
