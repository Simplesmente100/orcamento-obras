"""Segurança: Argon2id/PBKDF2-SHA256, JWT HS256 com jti, RBAC e rate limiting (Redis + fallback)."""
from __future__ import annotations

import base64
import hashlib
import hmac
import json
import logging
import secrets
import time
from collections import defaultdict, deque
from typing import Any
from uuid import uuid4

from fastapi import HTTPException, status

logger = logging.getLogger("orcaobras.security")

try:
    from argon2 import PasswordHasher as _Argon2Hasher
    from argon2 import Type as _Argon2Type
    from argon2.exceptions import VerifyMismatchError as _Argon2Mismatch

    _ARGON2: _Argon2Hasher | None = _Argon2Hasher(type=_Argon2Type.ID)
except ImportError:  # pragma: no cover
    _ARGON2 = None
    _Argon2Mismatch = Exception

PBKDF2_ITERATIONS = 200_000

VALID_ROLES = ("OWNER", "ADMIN", "ORCAMENTISTA", "ENGENHEIRO", "VISUALIZADOR")

ROLE_PERMISSIONS: dict[str, set[str]] = {
    "OWNER": {
        "budget:read",
        "budget:write",
        "budget:delete",
        "budgets:read",
        "budgets:write",
        "rdo:write",
        "team:manage",
        "billing:manage",
        "audit:read",
    },
    "ADMIN": {
        "budget:read",
        "budget:write",
        "budget:delete",
        "budgets:read",
        "budgets:write",
        "rdo:write",
        "team:manage",
        "billing:manage",
        "audit:read",
    },
    "ORCAMENTISTA": {
        "budget:read",
        "budget:write",
        "budgets:read",
        "budgets:write",
        "rdo:write",
    },
    "ENGENHEIRO": {
        "budget:read",
        "budget:write",
        "budgets:read",
        "budgets:write",
        "rdo:write",
    },
    "VISUALIZADOR": {
        "budget:read",
        "budgets:read",
    },
}


def hash_password(password: str) -> str:
    """Usa Argon2id quando argon2-cffi está instalado; caso contrário PBKDF2-SHA256 200k."""
    if _ARGON2 is not None:
        return _ARGON2.hash(password)
    salt = secrets.token_hex(16)
    dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), PBKDF2_ITERATIONS)
    return f"pbkdf2_sha256${PBKDF2_ITERATIONS}${salt}${dk.hex()}"


def needs_password_rehash(stored_hash: str) -> bool:
    """Retorna True se o hash legado (PBKDF2) ou Argon2 desatualizado deve ser migrado para Argon2id."""
    if _ARGON2 is None:
        return False
    if not stored_hash.startswith("$argon2id$"):
        return True
    try:
        return bool(_ARGON2.check_needs_rehash(stored_hash))
    except Exception:
        return True


def verify_password(password: str, stored_hash: str) -> bool:
    """Verifica senha suportando hashes Argon2id e PBKDF2-SHA256 legados."""
    if stored_hash.startswith("$argon2"):
        if _ARGON2 is None:
            return False
        try:
            return bool(_ARGON2.verify(stored_hash, password))
        except _Argon2Mismatch:
            return False
        except Exception:
            return False

    try:
        algo, iter_str, salt, digest_hex = stored_hash.split("$")
        if algo != "pbkdf2_sha256":
            return False
        dk = hashlib.pbkdf2_hmac("sha256", password.encode("utf-8"), salt.encode("utf-8"), int(iter_str))
        return hmac.compare_digest(dk.hex(), digest_hex)
    except Exception:
        return False


def _b64url_encode(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def _b64url_decode(data: str) -> bytes:
    padding = "=" * (-len(data) % 4)
    return base64.urlsafe_b64decode(data + padding)


def encode_jwt(payload: dict[str, Any], secret: str, ttl_seconds: int, token_type: str = "access") -> str:
    now = int(time.time())
    header = {"alg": "HS256", "typ": "JWT"}
    body = {
        **payload,
        "type": token_type,
        "iat": now,
        "exp": now + ttl_seconds,
        "jti": payload.get("jti") or uuid4().hex,
    }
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
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Assinatura JWT inválida.") from exc
    if not hmac.compare_digest(actual_sig, expected_sig):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Assinatura JWT inválida.")

    try:
        payload = json.loads(_b64url_decode(b_b64).decode("utf-8"))
    except Exception as exc:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Payload JWT inválido.") from exc

    if payload.get("type") != expected_type:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Tipo de token inválido.")
    if int(payload.get("exp", 0)) < int(time.time()):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Token expirado.")
    return payload


def require_role_permission(role: str, permission: str) -> None:
    perms = ROLE_PERMISSIONS.get(role, set())
    if permission not in perms:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Papel '{role}' não possui permissão '{permission}'.",
        )


def require_any_permission(role: str, permissions: tuple[str, ...]) -> None:
    perms = ROLE_PERMISSIONS.get(role, set())
    if not any(p in perms for p in permissions):
        joined = " ou ".join(permissions)
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=f"Papel '{role}' não possui permissão ({joined}).",
        )


class AuthRateLimiter:
    """Rate limiter distribuído (Redis INCR + EXPIRE) com fallback em memória para dev/testes."""

    def __init__(
        self,
        max_requests_per_minute: int = 20,
        redis_url: str | None = None,
        redis_client: Any = None,
        session_factory: Any = None,
    ) -> None:
        self.max_requests = max_requests_per_minute
        self._hits: dict[str, deque[float]] = defaultdict(deque)
        self._redis: Any = redis_client
        self._session_factory: Any = session_factory

        if self._redis is None and redis_url:
            try:
                import redis  # type: ignore

                self._redis = redis.Redis.from_url(
                    redis_url,
                    decode_responses=True,
                    socket_connect_timeout=1.5,
                    socket_timeout=1.5,
                )
            except Exception as exc:  # pragma: no cover
                logger.warning("Redis indisponível para rate limiting (%s); usando fallback em memória.", exc)
                self._redis = None

    @property
    def backend(self) -> str:
        if self._redis is not None:
            return "redis"
        if self._session_factory is not None:
            try:
                bind = getattr(self._session_factory, "kw", {}).get("bind")
                dialect = getattr(getattr(bind, "dialect", None), "name", "")
                if dialect == "postgresql":
                    return "postgres"
            except Exception:
                pass
            return "database"
        return "memory"

    def _check_database(
        self,
        key: str,
        *,
        max_requests: int,
        detail: str,
    ) -> bool:
        if self._session_factory is None:
            return False
        from sqlalchemy import delete, func, select

        from .models import RateLimitEvent

        now = time.time()
        window_start = now - 60.0
        try:
            with self._session_factory() as db:
                db.execute(
                    delete(RateLimitEvent).where(
                        RateLimitEvent.bucket_key == key,
                        RateLimitEvent.created_at_ts < window_start,
                    )
                )
                # N-003: limpeza global oportunista (no máx. 1x/hora) de eventos com > 24h
                last_prune = getattr(self, "_last_global_prune_ts", 0.0)
                if now - last_prune >= 3600.0:
                    self._last_global_prune_ts = now
                    db.execute(
                        delete(RateLimitEvent).where(
                            RateLimitEvent.created_at_ts < (now - 86400.0),
                        )
                    )
                count = db.execute(
                    select(func.count(RateLimitEvent.id)).where(
                        RateLimitEvent.bucket_key == key,
                        RateLimitEvent.created_at_ts >= window_start,
                    )
                ).scalar_one()
                if int(count) >= max_requests:
                    db.commit()
                    raise HTTPException(
                        status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                        detail=detail,
                    )
                db.add(RateLimitEvent(bucket_key=key, created_at_ts=now))
                db.commit()
            return True
        except HTTPException:
            raise
        except Exception as exc:
            logger.warning("Falha no DB rate limiter (%s); usando fallback em memória.", exc)
            return False

    def _check_redis(
        self,
        key: str,
        *,
        max_requests: int | None = None,
        detail: str | None = None,
    ) -> bool:
        if self._redis is None:
            return False
        limit = max_requests if max_requests is not None else self.max_requests
        err_detail = detail or "Muitas tentativas de autenticação. Aguarde 1 minuto."
        bucket = int(time.time() // 60)
        redis_key = f"orcaobras:rl:{key}:{bucket}"
        try:
            count = self._redis.incr(redis_key)
            if int(count) == 1:
                self._redis.expire(redis_key, 60)
            if int(count) > limit:
                raise HTTPException(
                    status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                    detail=err_detail,
                )
            return True
        except HTTPException:
            raise
        except Exception as exc:  # pragma: no cover
            logger.warning("Falha no Redis rate limiter (%s); usando fallback em memória.", exc)
            return False

    def check(
        self,
        key: str,
        *,
        max_requests: int | None = None,
        detail: str | None = None,
    ) -> None:
        limit = max_requests if max_requests is not None else self.max_requests
        err_detail = detail or "Muitas tentativas de autenticação. Aguarde 1 minuto."
        if self._check_redis(key, max_requests=limit, detail=err_detail):
            return
        if self._check_database(key, max_requests=limit, detail=err_detail):
            return
        now = time.time()
        window_start = now - 60.0
        q = self._hits[key]
        while q and q[0] < window_start:
            q.popleft()
        if len(q) >= limit:
            raise HTTPException(
                status_code=status.HTTP_429_TOO_MANY_REQUESTS,
                detail=err_detail,
            )
        q.append(now)

    def check_many(
        self,
        keys: list[str],
        *,
        max_requests: int | None = None,
        detail: str | None = None,
    ) -> None:
        for k in keys:
            if k:
                self.check(k, max_requests=max_requests, detail=detail)

    def reset(self) -> None:
        self._hits.clear()
        if self._session_factory is not None:
            try:
                from sqlalchemy import delete

                from .models import RateLimitEvent

                with self._session_factory() as db:
                    db.execute(delete(RateLimitEvent))
                    db.commit()
            except Exception:
                pass


RateLimiter = AuthRateLimiter
