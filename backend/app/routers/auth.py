"""Rotas de autenticação JWT com rotação/revogação de refresh tokens e verificação de e-mail."""
from __future__ import annotations

import hashlib
import re
import secrets
from datetime import datetime, timedelta, timezone
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, status
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from sqlalchemy import select, update
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, bearer_scheme, get_client_ip, get_current_context, get_db, get_settings
from ..email_service import render_password_reset_email, render_verification_email
from ..models import (
    EmailVerificationToken,
    Organization,
    OrganizationMember,
    PasswordResetToken,
    RefreshToken,
    User,
    utcnow,
)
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


class LogoutInput(BaseModel):
    refresh_token: str | None = Field(default=None, min_length=10)
    all_sessions: bool = False


class VerifyEmailInput(BaseModel):
    token: str = Field(..., min_length=10, max_length=255)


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


def issue_session_payload(
    db: Session,
    user: User,
    org: Organization,
    membership: OrganizationMember,
    settings: Settings,
    *,
    ip_address: str | None = None,
    user_agent: str | None = None,
    family_id: str | None = None,
) -> tuple[dict, str]:
    """Emite access + refresh token, persiste hash do refresh token no banco e retorna (payload, token_hash)."""
    tokens = _issue_tokens(user, org, membership.role, settings)
    token_hash = _hash_token(tokens["refresh_token"])
    rt_row = RefreshToken(
        user_id=user.id,
        organization_id=org.id,
        token_hash=token_hash,
        family_id=family_id or str(uuid4()),
        expires_at=utcnow() + timedelta(seconds=settings.jwt_refresh_ttl_seconds),
        ip_address=(ip_address or "")[:64] or None,
        user_agent=(user_agent or "")[:255] or None,
    )
    db.add(rt_row)

    payload = {
        **tokens,
        "user": {
            "id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "email_verified": user.email_verified_at is not None,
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
    return payload, token_hash


def revoke_all_user_refresh_tokens(db: Session, user_id: str) -> int:
    now = utcnow()
    result = db.execute(
        update(RefreshToken)
        .where(RefreshToken.user_id == user_id, RefreshToken.revoked_at.is_(None))
        .values(revoked_at=now)
    )
    return int(result.rowcount or 0)


@router.post("/register", status_code=status.HTTP_201_CREATED)
def register(
    body: RegisterInput,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    email = body.email.strip().lower()
    request.app.state.rate_limiter.check_many([f"register:ip:{ip}", f"register:email:{email}"])

    existing = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if existing is not None:
        raise HTTPException(status_code=status.HTTP_409_CONFLICT, detail="E-mail já cadastrado.")

    user = User(
        email=email,
        full_name=body.full_name.strip(),
        password_hash=hash_password(body.password),
        email_verified_at=None,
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

    # Sprint B1 (#6): NÃO ativa convites pendentes por e-mail sem verificação.
    # Emite token de verificação de e-mail para ativação segura em /verify-email.
    raw_verify_token = secrets.token_urlsafe(32)
    verify_row = EmailVerificationToken(
        user_id=user.id,
        token_hash=_hash_token(raw_verify_token),
        expires_at=utcnow() + timedelta(hours=24),
    )
    db.add(verify_row)

    payload, _ = issue_session_payload(
        db,
        user,
        org,
        membership,
        settings,
        ip_address=ip,
        user_agent=request.headers.get("user-agent"),
    )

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

    subject, html, text = render_verification_email(
        user_name=user.full_name,
        token=raw_verify_token,
        app_base_url=settings.app_base_url,
    )
    request.app.state.email_service.send(
        to=user.email,
        subject=subject,
        html=html,
        text=text,
        metadata={
            "type": "email_verification",
            "user_id": user.id,
            "org_id": org.id,
            "expires_in_minutes": 1440,
        },
    )

    return payload


@router.post("/verify-email")
def verify_email(
    body: VerifyEmailInput,
    request: Request,
    db: Session = Depends(get_db),
):
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"verify_email:ip:{ip}")

    token_hash = _hash_token(body.token.strip())
    token_row = db.execute(
        select(EmailVerificationToken).where(EmailVerificationToken.token_hash == token_hash)
    ).scalar_one_or_none()

    if token_row is None or token_row.used_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Token de verificação inválido ou já utilizado.",
        )
    if _as_utc(token_row.expires_at) < utcnow():
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Token de verificação expirado.",
        )

    user = db.get(User, token_row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Usuário inválido.")

    now = utcnow()
    token_row.used_at = now
    user.email_verified_at = now

    pending_invites = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.invited_email == user.email,
            OrganizationMember.user_id.is_(None),
        )
    ).scalars().all()

    activated = 0
    for inv in pending_invites:
        inv.user_id = user.id
        inv.status = "ACTIVE"
        activated += 1
        record_audit(
            db,
            organization_id=inv.organization_id,
            user_id=user.id,
            user_email=user.email,
            action="MEMBER_ACTIVATED_AFTER_EMAIL_VERIFICATION",
            resource_type="member",
            resource_id=inv.id,
            details={"email": user.email, "role": inv.role},
            ip_address=ip,
        )

    db.commit()
    return {
        "ok": True,
        "email_verified": True,
        "activated_memberships": activated,
    }


@router.post("/login")
def login(
    body: LoginInput,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    email = body.email.strip().lower()
    request.app.state.rate_limiter.check_many([f"login:ip:{ip}", f"login:email:{email}"])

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

    payload, _ = issue_session_payload(
        db,
        user,
        org,
        membership,
        settings,
        ip_address=ip,
        user_agent=request.headers.get("user-agent"),
    )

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
    return payload


@router.post("/refresh")
def refresh_token(
    body: RefreshInput,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"refresh:ip:{ip}")

    payload = decode_jwt(body.refresh_token, settings.jwt_secret, expected_type="refresh")
    token_hash = _hash_token(body.refresh_token)
    rt_row = db.execute(
        select(RefreshToken).where(RefreshToken.token_hash == token_hash)
    ).scalar_one_or_none()

    if rt_row is None:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token inválido ou desconhecido.")

    # Detecção de reutilização (token reuse): revoga toda a família!
    if rt_row.revoked_at is not None:
        now = utcnow()
        db.execute(
            update(RefreshToken)
            .where(RefreshToken.family_id == rt_row.family_id, RefreshToken.revoked_at.is_(None))
            .values(revoked_at=now)
        )
        db.commit()
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Reutilização de refresh token detectada. Todas as sessões da família foram revogadas.",
        )

    if _as_utc(rt_row.expires_at) < utcnow():
        rt_row.revoked_at = utcnow()
        db.commit()
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token expirado.")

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

    new_payload, new_hash = issue_session_payload(
        db,
        user,
        org,
        membership,
        settings,
        ip_address=ip,
        user_agent=request.headers.get("user-agent"),
        family_id=rt_row.family_id,
    )
    rt_row.revoked_at = utcnow()
    rt_row.replaced_by_hash = new_hash
    db.commit()
    return new_payload


@router.post("/logout")
def logout(
    body: LogoutInput,
    request: Request,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"logout:ip:{ip}")

    auth_user_id: str | None = None
    if credentials and credentials.credentials:
        try:
            claims = decode_jwt(credentials.credentials, settings.jwt_secret, expected_type="access")
            auth_user_id = claims.get("sub")
        except HTTPException:
            auth_user_id = None

    revoked_count = 0
    now = utcnow()

    if body.all_sessions:
        target_user_id = auth_user_id
        if target_user_id is None and body.refresh_token:
            rt_row = db.execute(
                select(RefreshToken).where(RefreshToken.token_hash == _hash_token(body.refresh_token))
            ).scalar_one_or_none()
            if rt_row is not None:
                target_user_id = rt_row.user_id
        if target_user_id is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Autenticação necessária para encerrar todas as sessões.",
            )
        revoked_count = revoke_all_user_refresh_tokens(db, target_user_id)
    elif body.refresh_token:
        rt_row = db.execute(
            select(RefreshToken).where(RefreshToken.token_hash == _hash_token(body.refresh_token))
        ).scalar_one_or_none()
        if rt_row is not None and rt_row.revoked_at is None:
            rt_row.revoked_at = now
            revoked_count = 1
    elif auth_user_id is not None:
        revoked_count = revoke_all_user_refresh_tokens(db, auth_user_id)
    else:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Informe refresh_token ou envie o token Bearer para logout.",
        )

    db.commit()
    return {"ok": True, "revoked_count": revoked_count}


@router.post("/forgot-password")
def forgot_password(
    body: ForgotPasswordInput,
    request: Request,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    email = body.email.strip().lower()
    request.app.state.rate_limiter.check_many([f"forgot:ip:{ip}", f"forgot:email:{email}"])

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
            metadata={"type": "password_reset", "user_id": user.id, "expires_in_minutes": 60},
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
    request.app.state.rate_limiter.check(f"reset:ip:{ip}")

    token_hash = _hash_token(body.token.strip())
    reset_row = db.execute(
        select(PasswordResetToken).where(PasswordResetToken.token_hash == token_hash)
    ).scalar_one_or_none()

    if reset_row is None or reset_row.used_at is not None:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Token de recuperação inválido ou já utilizado.",
        )
    if _as_utc(reset_row.expires_at) < utcnow():
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Token de recuperação expirado.")

    user = db.get(User, reset_row.user_id)
    if user is None or not user.is_active:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Usuário inválido.")

    user.password_hash = hash_password(body.new_password)
    reset_row.used_at = utcnow()
    # Sprint B1 (#2): revoga todos os refresh tokens ativos do usuário ao redefinir a senha
    revoke_all_user_refresh_tokens(db, user.id)
    db.commit()

    return {"ok": True, "message": "Senha redefinida com sucesso."}


@router.get("/me")
def me(ctx: AuthContext = Depends(get_current_context)):
    return {
        "user": {
            "id": ctx.user.id,
            "email": ctx.user.email,
            "full_name": ctx.user.full_name,
            "email_verified": ctx.user.email_verified_at is not None,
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
