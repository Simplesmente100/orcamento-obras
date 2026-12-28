"""Dependências FastAPI para sessão de banco, configurações e contexto autenticado."""
from __future__ import annotations

import ipaddress
from dataclasses import dataclass
from typing import Generator

from fastapi import Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials, HTTPBearer
from sqlalchemy import select
from sqlalchemy.orm import Session

from .config import Settings
from .models import Organization, OrganizationMember, User
from .observability import set_request_actor
from .security import decode_jwt

bearer_scheme = HTTPBearer(auto_error=False)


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
    """Só confia em X-Forwarded-For quando o peer direto está em TRUSTED_PROXIES."""
    direct_host = request.client.host if request.client else None
    settings = getattr(request.app.state, "settings", None)
    trusted = getattr(settings, "trusted_proxies", ("127.0.0.1", "::1"))

    if _is_trusted_proxy(direct_host, trusted):
        forwarded = request.headers.get("x-forwarded-for")
        if forwarded:
            first_ip = forwarded.split(",")[0].strip()
            if first_ip:
                return first_ip
    return direct_host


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

    set_request_actor(user.id, org.id)
    return AuthContext(
        user=user,
        organization=org,
        membership=membership,
        ip_address=get_client_ip(request),
    )
