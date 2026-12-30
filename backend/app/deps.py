"""Dependências FastAPI para sessão de banco, configurações e contexto autenticado."""
from __future__ import annotations

import ipaddress
import os
from collections.abc import Generator
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import Settings
from .models import Organization, OrganizationMember, User
from .observability import set_request_actor
from .security import decode_jwt

bearer_scheme = HTTPBearer(auto_error=False)

# Rotas liberadas mesmo quando o teste grátis de 7 dias expirou (para permitir assinar o Premium ou sair)
TRIAL_EXPIRED_ALLOWED_PREFIXES: tuple[str, ...] = (
    "/api/v1/auth/me",
    "/api/v1/auth/logout",
    "/api/v1/auth/refresh",
    "/api/v1/auth/verify-email",
    "/api/v1/billing/",
    "/api/v1/billing",
)


@dataclass
class AuthContext:
    user: User
    organization: Organization
    membership: OrganizationMember
    ip_address: str | None


def get_settings(request: Request) -> Settings:
    return request.app.state.settings


def get_db(request: Request) -> Generator[Session, None, None]:
    session_factory = request.app.state.session_factory
    db = session_factory()
    try:
        yield db
    finally:
        db.close()


def _is_trusted_proxy(client_host: str | None, trusted_proxies: tuple[str, ...]) -> bool:
    if not client_host or not trusted_proxies:
        return False
    if "*" in trusted_proxies:
        return True
    if client_host in trusted_proxies:
        return True
    try:
        addr = ipaddress.ip_address(client_host)
    except ValueError:
        return False
    for entry in trusted_proxies:
        try:
            if "/" in entry:
                if addr in ipaddress.ip_network(entry, strict=False):
                    return True
            else:
                if addr == ipaddress.ip_address(entry):
                    return True
        except ValueError:
            continue
    return False


def get_client_ip(request: Request) -> str | None:
    """S6: Resolve IP real do cliente com segurança atrás de proxies confiáveis (Vercel / nginx).

    Percorre X-Forwarded-For da direita para a esquerda e retorna o primeiro IP que não é proxy confiável,
    impedindo que cabeçalhos forjados pelo cliente à esquerda burlem o rate limit.
    """
    direct_host = request.client.host if request.client else None
    settings = getattr(request.app.state, "settings", None)
    trusted = getattr(settings, "trusted_proxies", ("127.0.0.1", "::1"))
    on_vercel = bool(getattr(settings, "running_on_vercel", False)) or (
        os.environ.get("VERCEL", "").strip().lower() in ("1", "true", "yes")
    )

    # S6: X-Vercel-Forwarded-For só é confiável quando rodando na infraestrutura da Vercel
    # (onde a borda da Vercel sobrescreve o cabeçalho com o IP real do cliente).
    if on_vercel:
        vercel_fwd = (request.headers.get("x-vercel-forwarded-for") or "").strip()
        if vercel_fwd:
            v_parts = [p.strip() for p in vercel_fwd.split(",") if p.strip()]
            for candidate in reversed(v_parts):
                if not _is_trusted_proxy(candidate, trusted):
                    return candidate
            if v_parts:
                return v_parts[-1]

    if _is_trusted_proxy(direct_host, trusted):
        forwarded = (request.headers.get("x-forwarded-for") or "").strip()
        if forwarded:
            parts = [p.strip() for p in forwarded.split(",") if p.strip()]
            for candidate in reversed(parts):
                if not _is_trusted_proxy(candidate, trusted):
                    return candidate
            if parts:
                return parts[-1]

        real_ip = (request.headers.get("x-real-ip") or "").strip()
        if real_ip:
            return real_ip
    return direct_host


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def compute_trial_state(organization: Organization) -> dict[str, object]:
    """Calcula estado do teste grátis de 7 dias da organização."""
    sub_status = (organization.subscription_status or "ACTIVE").strip().upper()
    trial_end = _as_utc(organization.trial_ends_at)
    now = datetime.now(UTC)

    if sub_status == "ACTIVE":
        return {
            "trial_ends_at": trial_end.isoformat() if trial_end else None,
            "trial_days_remaining": 0,
            "trial_expired": False,
        }

    if sub_status in ("TRIALING", "TRIAL_EXPIRED") and trial_end is not None:
        delta_seconds = (trial_end - now).total_seconds()
        expired = delta_seconds <= 0 or sub_status == "TRIAL_EXPIRED"
        days_remaining = 0 if expired else max(1, int((delta_seconds + 86399) // 86400))
        return {
            "trial_ends_at": trial_end.isoformat(),
            "trial_days_remaining": days_remaining,
            "trial_expired": expired,
        }

    return {
        "trial_ends_at": trial_end.isoformat() if trial_end else None,
        "trial_days_remaining": 0,
        "trial_expired": sub_status == "TRIAL_EXPIRED",
    }


def _is_trial_exempt_path(path: str) -> bool:
    return any(path == prefix or path.startswith(prefix) for prefix in TRIAL_EXPIRED_ALLOWED_PREFIXES)


def enforce_trial_not_expired(organization: Organization, request_path: str) -> None:
    """Bloqueia rotas protegidas com 402 Payment Required quando o teste grátis de 7 dias expira."""
    if _is_trial_exempt_path(request_path):
        return
    trial = compute_trial_state(organization)
    if trial["trial_expired"]:
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail={
                "code": "TRIAL_EXPIRED_PREMIUM_REQUIRED",
                "message": (
                    "Seu teste grátis de 7 dias expirou. "
                    "Assine o Plano Premium para continuar utilizando o OrçaObras Pro."
                ),
                "trial_ends_at": trial["trial_ends_at"],
            },
        )


def get_current_context(
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
) -> AuthContext:
    if credentials is None or not credentials.credentials:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Token de autenticação Bearer ausente.",
        )

    payload = decode_jwt(credentials.credentials, settings.jwt_secret, expected_type="access")
    user_id = payload.get("sub")
    org_id = payload.get("org_id")
    if not user_id or not org_id:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Claims JWT incompletas.")

    user = db.get(User, user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Usuário inativo ou inexistente.")

    org = db.get(Organization, org_id)
    if org is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Organização não encontrada.")

    membership = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.organization_id == org.id,
            OrganizationMember.user_id == user.id,
            OrganizationMember.status == "ACTIVE",
        )
    ).scalar_one_or_none()
    if membership is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Associação à organização não ativa.")

    # Bloqueia acesso às rotas protegidas caso o teste grátis de 7 dias tenha expirado sem assinatura ativa
    enforce_trial_not_expired(org, request.url.path)

    set_request_actor(user.id, org.id)
    return AuthContext(
        user=user,
        organization=org,
        membership=membership,
        ip_address=get_client_ip(request),
    )


def require_active_subscription(
    organization: Organization,
    settings: Settings | None = None,
) -> None:
    """Enforça ciclo de vida de assinatura em operações de escrita (Sprint B3 #22 + Trial 7 dias).

    - ACTIVE: permitido.
    - TRIALING: permitido enquanto trial_ends_at > now; após expirar retorna 402.
    - PAST_DUE: permite durante SUBSCRIPTION_GRACE_DAYS (padrão 7 dias) após current_period_end;
      após a carência retorna 402 Payment Required.
    - CANCELED / EXPIRED / SUSPENDED: permite somente se current_period_end ainda está no futuro;
      caso contrário retorna 402 Payment Required (mantendo leitura GET liberada).
    """
    plan_key = (organization.plan_key or "PREMIUM").strip().upper()
    sub_status = (organization.subscription_status or "ACTIVE").strip().upper()

    now = datetime.now(UTC)
    period_end = _as_utc(organization.current_period_end)
    grace_days = settings.subscription_grace_days if settings is not None else 7

    if sub_status == "ACTIVE":
        if plan_key != "FREE" and period_end is not None:
            grace_limit = period_end + timedelta(days=max(0, grace_days))
            if now > grace_limit:
                raise HTTPException(
                    status_code=status.HTTP_402_PAYMENT_REQUIRED,
                    detail=(
                        "Assinatura expirada após o fim do período contratado e carência. "
                        "Regularize o pagamento para voltar a criar ou editar dados (leitura preservada)."
                    ),
                )
        return

    if sub_status in ("TRIALING", "TRIAL_EXPIRED"):
        trial = compute_trial_state(organization)
        if not trial["trial_expired"]:
            return
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail={
                "code": "TRIAL_EXPIRED_PREMIUM_REQUIRED",
                "message": (
                    "Seu teste grátis de 7 dias expirou. "
                    "Assine o Plano Premium para continuar utilizando o OrçaObras Pro."
                ),
                "trial_ends_at": trial["trial_ends_at"],
            },
        )

    if plan_key == "FREE":
        return

    if sub_status == "PAST_DUE":
        if period_end is None:
            return
        grace_limit = period_end + timedelta(days=max(0, grace_days))
        if now <= grace_limit:
            return
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=(
                "Assinatura em atraso além do período de carência. "
                "Regularize o pagamento para voltar a criar ou editar dados (leitura preservada)."
            ),
        )

    if sub_status in ("CANCELED", "CANCELLED", "EXPIRED", "SUSPENDED"):
        if period_end is not None and now <= period_end:
            return
        raise HTTPException(
            status_code=status.HTTP_402_PAYMENT_REQUIRED,
            detail=(
                "Assinatura cancelada ou expirada. "
                "Sua organização está em modo somente leitura; reative o plano para voltar a editar."
            ),
        )
