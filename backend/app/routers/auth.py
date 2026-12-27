"""Rotas de autenticação JWT (/api/v1/auth/*)."""
from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_client_ip, get_current_context, get_db, get_settings
from ..email_service import render_password_reset_email
from ..models import Organization, OrganizationMember, PasswordResetToken, User, utcnow
from ..security import ROLE_PERMISSIONS, decode_jwt, encode_jwt, hash_password, verify_password

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class RegisterInput(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    password: str = Field(..., min_length=6, max_length=128)
    full_name: str = Field(..., min_length=2, max_length=200)
    organization_name: str = Field(..., min_length=2, max_length=200)
    cnpj: str | None = Field(default=None, max_length=32)


class LoginInput(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)


class RefreshInput(BaseModel):
    refresh_token: str = Field(..., min_length=10)


class ForgotPasswordInput(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)


class ResetPasswordInput(BaseModel):
    token: str = Field(..., min_length=10, max_length=255)
    new_password: str = Field(..., min_length=6, max_length=128)


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=timezone.utc)
    return dt.astimezone(timezone.utc)


def _slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return (slug or "org")[:80] + "-" + uuid4().hex[:6]


def _issue_tokens(user: User, org: Organization, role: str, settings: Settings) -> dict[str, str]:
    claims = {"sub": user.id, "email": user.email, "org_id": org.id, "role": role}
    return {
        "access_token": encode_jwt(claims, settings.jwt_secret, settings.jwt_access_ttl_seconds, "access"),
        "refresh_token": encode_jwt(claims, settings.jwt_secret, settings.jwt_refresh_ttl_seconds, "refresh"),
        "token_type": "bearer",
    }


def _session_payload(user: User, org: Organization, membership: OrganizationMember, settings: Settings) -> dict:
    tokens = _issue_tokens(user, org, membership.role, settings)
    return {
        **tokens,
        "user": {
            "id": user.id,
            "email": user.email,
            "full_name": user.full_name,
        },
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "cnpj": org.cnpj,
            "plan_key": org.plan_key,
            "subscription_status": org.subscription_status,
        },
        "role": membership.role,
        "permissions": sorted(ROLE_PERMISSIONS.get(membership.role, set())),
    }


@router.post("/register", status_code=status.HTTP_201_CREATED)
def register(
    body: RegisterInput,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"register:{ip}")

    email = body.email.strip().lower()
    existing = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="E-mail já cadastrado.")

    user = User(
        email=email,
        full_name=body.full_name.strip(),
        password_hash=hash_password(body.password),
    )
    org = Organization(
        name=body.organization_name.strip(),
        slug=_slugify(body.organization_name),
        cnpj=body.cnpj.strip() if body.cnpj else None,
        plan_key="FREE",
        subscription_status="ACTIVE",
    )
    db.add(user)
    db.add(org)
    db.flush()

    membership = OrganizationMember(
        organization_id=org.id,
        user_id=user.id,
        invited_email=email,
        display_name=user.full_name,
        role="OWNER",
        status="ACTIVE",
    )
    db.add(membership)

    pending_invites = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.invited_email == email,
            OrganizationMember.user_id.is_(None),
        )
    ).scalars().all()
    for inv in pending_invites:
        inv.user_id = user.id
        inv.status = "ACTIVE"

    record_audit(
        db,
        organization_id=org.id,
        user_id=user.id,
        user_email=user.email,
        action="AUTH_REGISTER",
        resource_type="organization",
        resource_id=org.id,
        details={"organization_name": org.name, "plan_key": org.plan_key},
        ip_address=ip,
    )
    db.commit()
    return _session_payload(user, org, membership, settings)


@router.post("/login")
def login(
    body: LoginInput,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"login:{ip}")

    email = body.email.strip().lower()
    user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Credenciais inválidas.")

    membership = db.execute(
        select(OrganizationMember)
        .where(OrganizationMember.user_id == user.id, OrganizationMember.status == "ACTIVE")
        .order_by(OrganizationMember.created_at.asc())
    ).scalars().first()
    if membership is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Usuário sem organização ativa.")

    org = db.get(Organization, membership.organization_id)
    if org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organização não encontrada.")

    record_audit(
        db,
        organization_id=org.id,
        user_id=user.id,
        user_email=user.email,
        action="AUTH_LOGIN",
        resource_type="session",
        resource_id=user.id,
        details={"role": membership.role},
        ip_address=ip,
    )
    db.commit()
    return _session_payload(user, org, membership, settings)


@router.post("/refresh")
def refresh_token(
    body: RefreshInput,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    payload = decode_jwt(body.refresh_token, settings.jwt_secret, expected_type="refresh")
    user = db.get(User, payload.get("sub"))
    org = db.get(Organization, payload.get("org_id"))
    if user is None or org is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Sessão inválida.")

    membership = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.organization_id == org.id,
            OrganizationMember.user_id == user.id,
            OrganizationMember.status == "ACTIVE",
        )
    ).scalar_one_or_none()
    if membership is None:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Associação removida.")

    return _session_payload(user, org, membership, settings)


@router.post("/forgot-password")
def forgot_password(
    body: ForgotPasswordInput,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"forgot:{ip}")

    email = body.email.strip().lower()
    user = db.execute(select(User).where(User.email == email, User.is_active.is_(True))).scalar_one_or_none()
    if user is not None:
        raw_token = secrets.token_urlsafe(32)
        reset_row = PasswordResetToken(
            user_id=user.id,
            token_hash=_hash_token(raw_token),
            expires_at=utcnow() + timedelta(hours=1),
        )
        db.add(reset_row)
        db.commit()

        subject, html, text = render_password_reset_email(
            user_name=user.full_name,
            token=raw_token,
            app_base_url=settings.app_base_url,
        )
        request.app.state.email_service.send(
            to=user.email,
            subject=subject,
            html=html,
            text=text,
            metadata={"type": "password_reset", "user_id": user.id, "token": raw_token},
        )

    return {
        "ok": True,
        "message": "Se o e-mail estiver cadastrado, enviaremos as instruções para redefinição de senha.",
    }


@router.post("/reset-password")
def reset_password(
    body: ResetPasswordInput,
    request: Request,
    db: Session = Depends(get_db),
):
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"reset:{ip}")

    token_hash = _hash_token(body.token.strip())
    reset_row = db.execute(
        select(PasswordResetToken).where(PasswordResetToken.token_hash == token_hash)
    ).scalar_one_or_none()

    if reset_row is None or reset_row.used_at is not None:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Token de recuperação inválido ou já utilizado.")
    if _as_utc(reset_row.expires_at) < utcnow():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Token de recuperação expirado.")

    user = db.get(User, reset_row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Usuário inválido.")

    user.password_hash = hash_password(body.new_password)
    reset_row.used_at = utcnow()
    db.commit()

    return {"ok": True, "message": "Senha redefinida com sucesso."}


@router.get("/me")
def me(ctx: AuthContext = Depends(get_current_context)):
    return {
        "user": {
            "id": ctx.user.id,
            "email": ctx.user.email,
            "full_name": ctx.user.full_name,
        },
        "organization": {
            "id": ctx.organization.id,
            "name": ctx.organization.name,
            "slug": ctx.organization.slug,
            "cnpj": ctx.organization.cnpj,
            "plan_key": ctx.organization.plan_key,
            "subscription_status": ctx.organization.subscription_status,
        },
        "role": ctx.membership.role,
        "permissions": sorted(ROLE_PERMISSIONS.get(ctx.membership.role, set())),
    }
