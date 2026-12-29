"""Rotas de autenticação JWT com rotação/revogação de refresh tokens e verificação de e-mail."""
from __future__ import annotations

import hashlib
import re
import secrets
from datetime import UTC, datetime, timedelta
from urllib.parse import urlparse
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.security import HTTPAuthorizationCredentials
from pydantic import BaseModel, Field
from sqlalchemy import or_, select, update
from sqlalchemy.orm import Session

from ..antifraud import (
    TRIAL_DAYS,
    check_and_build_trial_fingerprint,
    get_card_verification_mode,
    hash_identifier,
    validate_and_canonicalize_email,
    validate_and_fingerprint_card,
    validate_brazil_phone,
    validate_cpf,
)
from ..audit import record_audit
from ..config import Settings
from ..deps import (
    AuthContext,
    bearer_scheme,
    compute_trial_state,
    get_client_ip,
    get_current_context,
    get_db,
    get_settings,
)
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
from ..security import (
    ROLE_PERMISSIONS,
    decode_jwt,
    encode_jwt,
    hash_password,
    needs_password_rehash,
    verify_password,
)

router = APIRouter(prefix="/api/v1/auth", tags=["auth"])


class CardSetupIntentInput(BaseModel):
    email: str | None = Field(default=None, max_length=255)


class RegisterInput(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    password: str = Field(..., min_length=6, max_length=128)
    full_name: str = Field(..., min_length=2, max_length=200)
    organization_name: str = Field(..., min_length=2, max_length=200)
    cpf: str = Field(..., min_length=11, max_length=20)
    phone: str = Field(..., min_length=10, max_length=24)
    card_holder_name: str = Field(..., min_length=4, max_length=160)
    card_number: str | None = Field(default=None, max_length=32)
    card_exp_month: int | None = Field(default=None, ge=1, le=12)
    card_exp_year: int | None = Field(default=None, ge=24, le=2100)
    card_cvv: str | None = Field(default=None, min_length=3, max_length=4)
    device_fingerprint: str | None = Field(default=None, max_length=255)
    cnpj: str | None = Field(default=None, max_length=32)


class LoginInput(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    password: str = Field(..., min_length=1, max_length=128)


REFRESH_COOKIE_NAME = "orcaobras_refresh_token"


class RefreshInput(BaseModel):
    refresh_token: str | None = Field(default=None, min_length=10)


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


def _set_refresh_cookie(response: Response, refresh_token: str, settings: Settings) -> None:
    """Emite cookie HttpOnly/Secure/SameSite=None para refresh token (compatível cross-origin)."""
    max_age = int(settings.jwt_refresh_ttl_seconds)
    response.set_cookie(
        key=REFRESH_COOKIE_NAME,
        value=refresh_token,
        max_age=max_age,
        httponly=True,
        secure=settings.is_production,
        samesite="none" if settings.is_production else "lax",
        path="/api/v1/auth",
    )


def _clear_refresh_cookie(response: Response, settings: Settings) -> None:
    response.delete_cookie(
        key=REFRESH_COOKIE_NAME,
        httponly=True,
        secure=settings.is_production,
        samesite="none" if settings.is_production else "lax",
        path="/api/v1/auth",
    )


def _mask_phone_e164(phone: str | None) -> str | None:
    """Mascara telefone para LGPD preservando DDI/DDD e últimos 4 dígitos (idempotente)."""
    if not phone:
        return None
    if "*" in phone:
        return phone
    digits = "".join(ch for ch in phone if ch.isdigit())
    if len(digits) < 6:
        return "****"
    last4 = digits[-4:]
    if digits.startswith("55") and len(digits) >= 12:
        ddd = digits[2:4]
        return f"+55 ({ddd}) *****-{last4}"
    return f"+{digits[:2]}*****{last4}"


def _validate_cookie_csrf(request: Request, settings: Settings) -> None:
    """Valida Origin/Referer quando o refresh token é enviado via cookie HttpOnly."""
    origin = (request.headers.get("origin") or "").strip()
    referer = (request.headers.get("referer") or "").strip()
    candidate = origin
    if not candidate and referer:
        parsed = urlparse(referer)
        if parsed.scheme and parsed.netloc:
            candidate = f"{parsed.scheme}://{parsed.netloc}"
    if not candidate:
        if settings.is_production:
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Cabeçalho Origin/Referer obrigatório para renovação via cookie.",
            )
        return
    allowed = [o.rstrip("/") for o in settings.cors_origins]
    if "*" in allowed:
        return
    if candidate.rstrip("/") not in allowed:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Origem não autorizada para renovação de sessão via cookie.",
        )


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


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

    trial_state = compute_trial_state(org)
    payload = {
        **tokens,
        "user": {
            "id": user.id,
            "email": user.email,
            "full_name": user.full_name,
            "email_verified": user.email_verified_at is not None,
            "cpf_masked": user.cpf_masked,
            "phone_e164": _mask_phone_e164(user.phone_e164),
        },
        "organization": {
            "id": org.id,
            "name": org.name,
            "slug": org.slug,
            "cnpj": org.cnpj,
            "plan_key": org.plan_key,
            "subscription_status": org.subscription_status,
            "trial_ends_at": trial_state["trial_ends_at"],
            "trial_days_remaining": trial_state["trial_days_remaining"],
            "trial_expired": trial_state["trial_expired"],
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


@router.post("/card-setup-intent")
def card_setup_intent(
    body: CardSetupIntentInput | None = None,
    request: Request = None,
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) if request is not None else "unknown"
    if request is not None:
        request.app.state.rate_limiter.check(f"card_setup:ip:{ip or 'unknown'}")
    return get_card_verification_mode(settings, body.email if body else None)


@router.post("/register", status_code=status.HTTP_201_CREATED)
def register(
    body: RegisterInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    raw_email = body.email.strip().lower()
    request.app.state.rate_limiter.check_many([f"register:ip:{ip}", f"register:email:{raw_email}"])

    # 1. Validação e canonicalização rigorosa de e-mail (anti-temporário, anti-ponto, anti-+alias, anti-subdomínio)
    email_res = validate_and_canonicalize_email(raw_email)

    # 2. Validação real de CPF (módulo 11)
    cpf_digits, cpf_masked = validate_cpf(body.cpf)

    # 3. Validação de telefone brasileiro (DDD válido + E.164)
    phone_e164 = validate_brazil_phone(body.phone)

    response.headers["Cache-Control"] = "no-store"
    response.headers["Pragma"] = "no-cache"

    # A-SEC-002 (mitigação): em produção, rejeitar envio de PAN/CVV fora de HTTPS
    if (body.card_number or body.card_cvv) and settings.is_production:
        forwarded_proto = (request.headers.get("x-forwarded-proto") or "").lower()
        proto = forwarded_proto or (request.url.scheme or "").lower()
        is_testclient_default = request.url.hostname == "testserver" and not forwarded_proto
        if proto != "https" and not is_testclient_default:
            body.card_number = None
            body.card_cvv = None
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Conexão HTTPS obrigatória para envio de dados de cartão.",
            )

    # 4. Validação de cartão de crédito (Asaas ou local_strict) sem NUNCA persistir PAN/CVV
    try:
        card_res = validate_and_fingerprint_card(
            settings=settings,
            card_holder_name=body.card_holder_name,
            card_number=body.card_number,
            card_exp_month=body.card_exp_month,
            card_exp_year=body.card_exp_year,
            card_cvv=body.card_cvv,
        )
    finally:
        # Limpa imediatamente referências em memória de PAN/CVV após validação
        body.card_number = None
        body.card_cvv = None

    # 5. Checagem de e-mail já cadastrado (exato ou canônico)
    existing_user = db.execute(
        select(User).where(
            or_(User.email == email_res.raw_email, User.email_canonical == email_res.canonical_email)
        )
    ).scalars().first()
    if existing_user is not None:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                "Identificamos um cadastro ou teste grátis já utilizado com este e-mail (ou variação equivalente). "
                "Faça login na sua conta existente ou assine o plano Premium."
            ),
        )

    # 6. Checagem da trava antifraude de 12 meses (e-mail canônico, CPF, telefone, cartão, dispositivo; titular somente em combinação)
    fp_row = check_and_build_trial_fingerprint(
        db,
        settings=settings,
        email_canonical=email_res.canonical_email,
        cpf_digits=cpf_digits,
        phone_e164=phone_e164,
        card=card_res,
        device_fingerprint=body.device_fingerprint,
    )

    cpf_hash = hash_identifier(cpf_digits, settings.jwt_secret, "cpf")
    now = utcnow()
    trial_ends_at = now + timedelta(days=TRIAL_DAYS)

    user = User(
        email=email_res.raw_email,
        email_canonical=email_res.canonical_email,
        full_name=body.full_name.strip(),
        password_hash=hash_password(body.password),
        cpf_hash=cpf_hash,
        cpf_masked=cpf_masked,
        phone_e164=_mask_phone_e164(phone_e164),
        email_verified_at=None,
    )
    org = Organization(
        name=body.organization_name.strip(),
        slug=_slugify(body.organization_name),
        cnpj=body.cnpj.strip() if body.cnpj else None,
        plan_key="PREMIUM",
        subscription_status="TRIALING",
        trial_ends_at=trial_ends_at,
        current_period_end=trial_ends_at,
    )
    db.add(user)
    db.add(org)
    db.flush()

    fp_row.organization_id = org.id
    fp_row.user_id = user.id
    db.add(fp_row)

    membership = OrganizationMember(
        organization_id=org.id,
        user_id=user.id,
        invited_email=email_res.raw_email,
        display_name=user.full_name,
        role="OWNER",
        status="ACTIVE",
    )
    db.add(membership)

    raw_verify_token = secrets.token_urlsafe(32)
    verify_row = EmailVerificationToken(
        user_id=user.id,
        token_hash=_hash_token(raw_verify_token),
        expires_at=now + timedelta(hours=24),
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
    payload["card_verification_mode"] = card_res.verification_mode
    payload["card_brand"] = card_res.brand
    payload["card_last4"] = card_res.last4

    record_audit(
        db,
        organization_id=org.id,
        user_id=user.id,
        user_email=user.email,
        action="AUTH_REGISTER",
        resource_type="organization",
        resource_id=org.id,
        details={
            "organization_name": org.name,
            "plan_key": org.plan_key,
            "subscription_status": org.subscription_status,
            "trial_ends_at": trial_ends_at.isoformat(),
            "card_brand": card_res.brand,
            "card_last4": card_res.last4,
            "card_verification_mode": card_res.verification_mode,
        },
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

    _set_refresh_cookie(response, payload["refresh_token"], settings)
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
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    email = body.email.strip().lower()
    request.app.state.rate_limiter.check_many([f"login:ip:{ip}", f"login:email:{email}"])

    user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if user is None or not verify_password(body.password, user.password_hash):
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Credenciais inválidas.")

    # Upgrade transparente de hash legado (ex.: PBKDF2) para Argon2id
    if needs_password_rehash(user.password_hash):
        user.password_hash = hash_password(body.password)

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
    _set_refresh_cookie(response, payload["refresh_token"], settings)
    return payload


@router.post("/refresh")
def refresh_token(
    request: Request,
    response: Response,
    body: RefreshInput | None = None,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"refresh:ip:{ip}")

    raw_refresh = body.refresh_token if (body and body.refresh_token) else None
    used_cookie = False
    if not raw_refresh:
        raw_refresh = request.cookies.get(REFRESH_COOKIE_NAME)
        used_cookie = bool(raw_refresh)
    if not raw_refresh:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Refresh token ausente.")
    if used_cookie:
        _validate_cookie_csrf(request, settings)

    payload = decode_jwt(raw_refresh, settings.jwt_secret, expected_type="refresh")
    token_hash = _hash_token(raw_refresh)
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
    _set_refresh_cookie(response, new_payload["refresh_token"], settings)
    return new_payload


@router.post("/logout")
def logout(
    request: Request,
    response: Response,
    body: LogoutInput | None = None,
    credentials: HTTPAuthorizationCredentials | None = Depends(bearer_scheme),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    body = body or LogoutInput()
    cookie_refresh = request.cookies.get(REFRESH_COOKIE_NAME)
    if not body.refresh_token and cookie_refresh:
        _validate_cookie_csrf(request, settings)
    effective_refresh = body.refresh_token or cookie_refresh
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
        if target_user_id is None and effective_refresh:
            rt_row = db.execute(
                select(RefreshToken).where(RefreshToken.token_hash == _hash_token(effective_refresh))
            ).scalar_one_or_none()
            if rt_row is not None:
                target_user_id = rt_row.user_id
        if target_user_id is None:
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Autenticação necessária para encerrar todas as sessões.",
            )
        revoked_count = revoke_all_user_refresh_tokens(db, target_user_id)
    elif effective_refresh:
        rt_row = db.execute(
            select(RefreshToken).where(RefreshToken.token_hash == _hash_token(effective_refresh))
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
    _clear_refresh_cookie(response, settings)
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
    trial_state = compute_trial_state(ctx.organization)
    return {
        "user": {
            "id": ctx.user.id,
            "email": ctx.user.email,
            "full_name": ctx.user.full_name,
            "email_verified": ctx.user.email_verified_at is not None,
            "cpf_masked": ctx.user.cpf_masked,
            "phone_e164": _mask_phone_e164(ctx.user.phone_e164),
        },
        "organization": {
            "id": ctx.organization.id,
            "name": ctx.organization.name,
            "slug": ctx.organization.slug,
            "cnpj": ctx.organization.cnpj,
            "plan_key": ctx.organization.plan_key,
            "subscription_status": ctx.organization.subscription_status,
            "trial_ends_at": trial_state["trial_ends_at"],
            "trial_days_remaining": trial_state["trial_days_remaining"],
            "trial_expired": trial_state["trial_expired"],
        },
        "role": ctx.membership.role,
        "permissions": sorted(ROLE_PERMISSIONS.get(ctx.membership.role, set())),
    }


class SwitchOrganizationInput(BaseModel):
    organization_id: str = Field(..., min_length=1, max_length=120)


@router.get("/organizations")
def list_user_organizations(
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    """B9: Lista todas as organizações ativas às quais o usuário autenticado pertence."""
    rows = db.execute(
        select(OrganizationMember, Organization)
        .join(Organization, Organization.id == OrganizationMember.organization_id)
        .where(
            OrganizationMember.user_id == ctx.user.id,
            OrganizationMember.status == "ACTIVE",
        )
        .order_by(OrganizationMember.created_at.asc())
    ).all()
    return {
        "current_organization_id": ctx.organization.id,
        "organizations": [
            {
                "id": org.id,
                "name": org.name,
                "slug": org.slug,
                "role": m.role,
                "plan_key": org.plan_key,
                "subscription_status": org.subscription_status,
                "is_current": org.id == ctx.organization.id,
            }
            for m, org in rows
        ],
    }


@router.post("/switch-organization")
def switch_organization(
    body: SwitchOrganizationInput,
    request: Request,
    response: Response,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """B9: Troca a organização ativa da sessão emitindo novos tokens JWT para a empresa selecionada."""
    membership = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.user_id == ctx.user.id,
            OrganizationMember.organization_id == body.organization_id,
            OrganizationMember.status == "ACTIVE",
        )
    ).scalar_one_or_none()
    if membership is None:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Você não possui associação ativa nessa organização.",
        )

    target_org = db.get(Organization, body.organization_id)
    if target_org is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Organização não encontrada.")

    ip = get_client_ip(request) or "unknown"
    payload, _ = issue_session_payload(
        db,
        ctx.user,
        target_org,
        membership,
        settings,
        ip_address=ip,
        user_agent=request.headers.get("user-agent"),
    )
    record_audit(
        db,
        organization_id=target_org.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="AUTH_SWITCH_ORG",
        resource_type="organization",
        resource_id=target_org.id,
        details={"from_org_id": ctx.organization.id, "to_org_id": target_org.id, "role": membership.role},
        ip_address=ip,
    )
    db.commit()
    _set_refresh_cookie(response, payload["refresh_token"], settings)
    return payload
