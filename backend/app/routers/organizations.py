"""Rotas de organização multi-tenant e gestão de equipe/RBAC."""
from __future__ import annotations

import hashlib
import secrets
from datetime import UTC, datetime, timedelta

from fastapi import APIRouter, Depends, HTTPException, Query, Request, Response, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_client_ip, get_current_context, get_db, get_settings
from ..email_service import render_invite_email
from ..models import Organization, OrganizationMember, OrgInvitation, User, utcnow
from ..plans import enforce_member_quota, get_plan
from ..security import VALID_ROLES, decode_jwt, require_role_permission, verify_password
from .auth import _set_refresh_cookie, issue_session_payload

router = APIRouter(prefix="/api/v1", tags=["organizations"])


class UpdateOrgInput(BaseModel):
    name: str = Field(..., min_length=2, max_length=200)
    cnpj: str | None = Field(default=None, max_length=32)


class InviteMemberInput(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    display_name: str = Field(..., min_length=2, max_length=200)
    role: str = Field(default="ORCAMENTISTA")


class EmailInviteInput(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    display_name: str = Field(default="", max_length=200)
    role: str = Field(default="ORCAMENTISTA")


class AcceptInviteInput(BaseModel):
    token: str = Field(..., min_length=10, max_length=255)
    full_name: str | None = Field(default=None, min_length=2, max_length=200)
    password: str | None = Field(default=None, min_length=6, max_length=128)


class UpdateMemberRoleInput(BaseModel):
    role: str


def _hash_token(raw_token: str) -> str:
    return hashlib.sha256(raw_token.encode("utf-8")).hexdigest()


def _as_utc(dt: datetime) -> datetime:
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _count_active_owners(db: Session, org_id: str) -> int:
    return int(
        db.execute(
            select(func.count(OrganizationMember.id)).where(
                OrganizationMember.organization_id == org_id,
                OrganizationMember.role == "OWNER",
                OrganizationMember.status == "ACTIVE",
            )
        ).scalar_one()
    )


def _authenticate_existing_user_for_invite(
    request: Request,
    settings: Settings,
    user: User,
    password: str | None,
) -> bool:
    """S1: exige que o dono de uma conta já existente esteja logado nela ou informe a senha correta."""
    auth_header = (request.headers.get("authorization") or "").strip()
    if auth_header.lower().startswith("bearer "):
        raw_jwt = auth_header[7:].strip()
        if raw_jwt:
            try:
                claims = decode_jwt(raw_jwt, settings.jwt_secret, expected_type="access")
                if claims.get("sub") == user.id:
                    return True
            except HTTPException:
                pass

    return bool(password and verify_password(password, user.password_hash))


@router.get("/organizations/current")
def get_current_org(ctx: AuthContext = Depends(get_current_context), db: Session = Depends(get_db)):
    member_count = db.execute(
        select(func.count(OrganizationMember.id)).where(
            OrganizationMember.organization_id == ctx.organization.id
        )
    ).scalar_one()
    plan = get_plan(ctx.organization.plan_key)
    return {
        "id": ctx.organization.id,
        "name": ctx.organization.name,
        "slug": ctx.organization.slug,
        "cnpj": ctx.organization.cnpj,
        "plan_key": ctx.organization.plan_key,
        "subscription_status": ctx.organization.subscription_status,
        "member_count": member_count,
        "max_members": plan.max_members,
        "max_budgets": plan.max_budgets,
    }


@router.put("/organizations/current")
def update_current_org(
    body: UpdateOrgInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "team:manage")
    ctx.organization.name = body.name.strip()
    ctx.organization.cnpj = body.cnpj.strip() if body.cnpj else None
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="ORG_UPDATE",
        resource_type="organization",
        resource_id=ctx.organization.id,
        details={"name": ctx.organization.name, "cnpj": ctx.organization.cnpj},
        ip_address=ctx.ip_address,
    )
    db.commit()
    return {
        "id": ctx.organization.id,
        "name": ctx.organization.name,
        "cnpj": ctx.organization.cnpj,
    }


@router.get("/members")
def list_members(
    limit: int = Query(default=100, ge=1, le=500),
    offset: int = Query(default=0, ge=0),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    rows = db.execute(
        select(OrganizationMember)
        .where(OrganizationMember.organization_id == ctx.organization.id)
        .order_by(OrganizationMember.created_at.asc())
        .limit(limit)
        .offset(offset)
    ).scalars().all()
    return [
        {
            "id": m.id,
            "user_id": m.user_id,
            "email": m.invited_email,
            "display_name": m.display_name,
            "role": m.role,
            "status": m.status,
            "created_at": m.created_at.isoformat(),
        }
        for m in rows
    ]


@router.post("/members", status_code=status.HTTP_201_CREATED)
def invite_member(
    body: InviteMemberInput,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """S4: cria apenas convite pendente (status=INVITED). Nunca cria conta com senha nem vincula usuário sem aceite."""
    require_role_permission(ctx.membership.role, "team:manage")
    role = body.role.upper()
    if role not in VALID_ROLES:
        raise HTTPException(status_code=400, detail=f"Papel inválido: '{role}'.")
    if role == "OWNER" and ctx.membership.role != "OWNER":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Apenas um OWNER pode convidar outro membro como OWNER.",
        )

    current_count = db.execute(
        select(func.count(OrganizationMember.id)).where(
            OrganizationMember.organization_id == ctx.organization.id
        )
    ).scalar_one()
    enforce_member_quota(ctx.organization.plan_key, current_count)

    email = body.email.strip().lower()
    dup = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.organization_id == ctx.organization.id,
            OrganizationMember.invited_email == email,
        )
    ).scalar_one_or_none()
    if dup is not None:
        raise HTTPException(status_code=409, detail="Membro já pertence à organização.")

    member = OrganizationMember(
        organization_id=ctx.organization.id,
        user_id=None,
        invited_email=email,
        display_name=body.display_name.strip(),
        role=role,
        status="INVITED",
    )
    db.add(member)

    raw_token = secrets.token_urlsafe(32)
    invitation = OrgInvitation(
        org_id=ctx.organization.id,
        email=email,
        display_name=body.display_name.strip(),
        role=role,
        token_hash=_hash_token(raw_token),
        invited_by=ctx.user.id,
        expires_at=utcnow() + timedelta(days=7),
    )
    db.add(invitation)
    db.flush()

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="MEMBER_INVITE",
        resource_type="member",
        resource_id=member.id,
        details={"email": email, "role": role, "status": member.status, "invitation_id": invitation.id},
        ip_address=ctx.ip_address,
    )
    db.commit()

    subject, html, text = render_invite_email(
        org_name=ctx.organization.name,
        inviter_name=ctx.user.full_name,
        role=role,
        token=raw_token,
        app_base_url=settings.app_base_url,
    )
    request.app.state.email_service.send(
        to=email,
        subject=subject,
        html=html,
        text=text,
        metadata={
            "type": "org_invite",
            "invitation_id": invitation.id,
            "org_id": ctx.organization.id,
            "expires_in_minutes": 10080,
        },
    )

    return {
        "id": member.id,
        "user_id": member.user_id,
        "email": member.invited_email,
        "display_name": member.display_name,
        "role": member.role,
        "status": member.status,
        "created_at": member.created_at.isoformat(),
    }


@router.post("/org/invite", status_code=status.HTTP_201_CREATED)
def send_org_invite(
    body: EmailInviteInput,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    if ctx.membership.role not in ("OWNER", "ADMIN"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Apenas OWNER ou ADMIN pode enviar convites por e-mail.",
        )

    role = body.role.upper()
    if role not in VALID_ROLES:
        raise HTTPException(status_code=400, detail=f"Papel inválido: '{role}'.")
    if role == "OWNER" and ctx.membership.role != "OWNER":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Apenas um OWNER pode convidar outro membro como OWNER.",
        )

    current_count = db.execute(
        select(func.count(OrganizationMember.id)).where(
            OrganizationMember.organization_id == ctx.organization.id
        )
    ).scalar_one()
    enforce_member_quota(ctx.organization.plan_key, current_count)

    email = body.email.strip().lower()
    existing_member = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.organization_id == ctx.organization.id,
            OrganizationMember.invited_email == email,
            OrganizationMember.status == "ACTIVE",
        )
    ).scalar_one_or_none()
    if existing_member is not None:
        raise HTTPException(status_code=409, detail="Este e-mail já é membro ativo da organização.")

    raw_token = secrets.token_urlsafe(32)
    invitation = OrgInvitation(
        org_id=ctx.organization.id,
        email=email,
        display_name=(body.display_name or email.split("@")[0]).strip(),
        role=role,
        token_hash=_hash_token(raw_token),
        invited_by=ctx.user.id,
        expires_at=utcnow() + timedelta(days=7),
    )
    db.add(invitation)
    db.flush()

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="ORG_INVITE_SENT",
        resource_type="org_invitation",
        resource_id=invitation.id,
        details={"email": email, "role": role},
        ip_address=ctx.ip_address,
    )
    db.commit()

    subject, html, text = render_invite_email(
        org_name=ctx.organization.name,
        inviter_name=ctx.user.full_name,
        role=role,
        token=raw_token,
        app_base_url=settings.app_base_url,
    )
    request.app.state.email_service.send(
        to=email,
        subject=subject,
        html=html,
        text=text,
        metadata={
            "type": "org_invite",
            "invitation_id": invitation.id,
            "org_id": ctx.organization.id,
            "expires_in_minutes": 10080,
        },
    )

    provider = str(getattr(request.app.state.email_service, "provider", "") or "").strip().lower()
    email_sent = provider not in ("", "dev", "console", "mock")
    # B1: sem envio de e-mail, quem convida recebe o link para entregar pessoalmente.
    # A resposta é idêntica exista ou não a conta. O link sozinho nunca emite sessão:
    # o aceite por link exige estar autenticado na conta do e-mail convidado.
    invite_url = (
        None
        if email_sent
        else f"{settings.app_base_url.rstrip('/')}/?invite={raw_token}"
    )

    return {
        "id": invitation.id,
        "org_id": invitation.org_id,
        "email": invitation.email,
        "display_name": invitation.display_name,
        "role": invitation.role,
        "status": "PENDING",
        "email_sent": email_sent,
        "invite_url": invite_url,
        "expires_at": invitation.expires_at.isoformat(),
        "created_at": invitation.created_at.isoformat(),
    }


def _account_may_accept_invite_by_id(user: User, invitation: OrgInvitation) -> bool:
    """Aceite por ID só vale se o e-mail foi comprovadamente verificado ou a conta já existia antes do convite."""
    if user.email_verified_at is not None:
        return True
    user_created = _as_utc(user.created_at)
    invite_created = _as_utc(invitation.created_at)
    return bool(user_created and invite_created and user_created < invite_created)


def _bearer_user(request: Request, settings: Settings, db: Session) -> User | None:
    auth_header = (request.headers.get("authorization") or "").strip()
    if not auth_header.lower().startswith("bearer "):
        return None
    raw_jwt = auth_header[7:].strip()
    if not raw_jwt:
        return None
    try:
        claims = decode_jwt(raw_jwt, settings.jwt_secret, expected_type="access")
    except HTTPException:
        return None
    user_id = claims.get("sub")
    if not user_id:
        return None
    return db.get(User, user_id)


@router.get("/org/my-invites")
def list_my_pending_invites(
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    """B1: Lista convites pendentes para o e-mail do usuário autenticado (funciona sem e-mail configurado)."""
    now = utcnow()
    user_email = ctx.user.email.strip().lower()
    rows = db.execute(
        select(OrgInvitation, Organization)
        .join(Organization, Organization.id == OrgInvitation.org_id)
        .where(
            OrgInvitation.email == user_email,
            OrgInvitation.accepted_at.is_(None),
            OrgInvitation.expires_at > now,
        )
        .order_by(OrgInvitation.created_at.desc())
    ).all()
    return {
        "invites": [
            {
                "id": inv.id,
                "org_id": org.id,
                "org_name": org.name,
                "role": inv.role,
                "display_name": inv.display_name,
                "expires_at": inv.expires_at.isoformat(),
                "created_at": inv.created_at.isoformat(),
                "accept_by_id": _account_may_accept_invite_by_id(ctx.user, inv),
            }
            for inv, org in rows
        ]
    }


@router.post("/org/my-invites/{invitation_id}/accept")
def accept_my_pending_invite(
    invitation_id: str,
    request: Request,
    response: Response,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """B1: Aceita um convite pendente pertencente ao usuário já autenticado, sem expor tokens ao remetente."""
    user_email = ctx.user.email.strip().lower()
    invitation = db.execute(
        select(OrgInvitation).where(
            OrgInvitation.id == invitation_id,
            OrgInvitation.email == user_email,
            OrgInvitation.accepted_at.is_(None),
        )
    ).scalar_one_or_none()
    if invitation is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Convite pendente não encontrado para sua conta.",
        )
    if _as_utc(invitation.expires_at) < utcnow():
        raise HTTPException(status_code=400, detail="Convite expirado.")
    if not _account_may_accept_invite_by_id(ctx.user, invitation):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail=(
                "Este convite só pode ser aceito pelo link entregue por quem convidou, "
                "com a conta do e-mail convidado já conectada."
            ),
        )

    org = db.get(Organization, invitation.org_id)
    if org is None:
        raise HTTPException(status_code=404, detail="Organização do convite não encontrada.")

    membership = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.organization_id == org.id,
            OrganizationMember.invited_email == user_email,
        )
    ).scalar_one_or_none()
    if membership is None:
        membership = OrganizationMember(
            organization_id=org.id,
            user_id=ctx.user.id,
            invited_email=user_email,
            display_name=ctx.user.full_name,
            role=invitation.role,
            status="ACTIVE",
        )
        db.add(membership)
    else:
        membership.user_id = ctx.user.id
        membership.role = invitation.role
        membership.status = "ACTIVE"

    invitation.accepted_at = utcnow()

    ip = get_client_ip(request) or "unknown"
    payload, _ = issue_session_payload(
        db,
        ctx.user,
        org,
        membership,
        settings,
        ip_address=ip,
        user_agent=request.headers.get("user-agent"),
    )
    record_audit(
        db,
        organization_id=org.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="ORG_INVITE_ACCEPTED",
        resource_type="org_invitation",
        resource_id=invitation.id,
        details={"email": ctx.user.email, "role": invitation.role, "via": "in_app_pending_invite"},
        ip_address=ip,
    )
    db.commit()
    _set_refresh_cookie(response, payload["refresh_token"], settings)
    return payload


@router.post("/org/accept-invite")
def accept_org_invite(
    body: AcceptInviteInput,
    request: Request,
    response: Response,
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Aceite por link: exige o link E estar autenticado na conta do e-mail convidado.

    O link sozinho nunca cria conta nem emite sessão. A resposta não revela se o e-mail já tem conta.
    Este caminho não marca o e-mail como verificado.
    """
    ip = get_client_ip(request) or "unknown"
    request.app.state.rate_limiter.check(f"accept_invite:ip:{ip}")

    caller = _bearer_user(request, settings, db)
    if caller is None:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Entre na conta do e-mail convidado para aceitar este convite.",
        )

    token_hash = _hash_token(body.token.strip())
    invitation = db.execute(
        select(OrgInvitation).where(OrgInvitation.token_hash == token_hash)
    ).scalar_one_or_none()

    if invitation is None or invitation.accepted_at is not None:
        raise HTTPException(status_code=400, detail="Convite inválido ou já aceito.")
    if _as_utc(invitation.expires_at) < utcnow():
        raise HTTPException(status_code=400, detail="Convite expirado.")

    if caller.email.strip().lower() != invitation.email.strip().lower():
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Este convite pertence a outro e-mail. Entre na conta do e-mail convidado.",
        )

    org = db.get(Organization, invitation.org_id)
    if org is None:
        raise HTTPException(status_code=404, detail="Organização do convite não encontrada.")

    membership = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.organization_id == org.id,
            OrganizationMember.invited_email == invitation.email,
        )
    ).scalar_one_or_none()

    if membership is None:
        membership = OrganizationMember(
            organization_id=org.id,
            user_id=caller.id,
            invited_email=invitation.email,
            display_name=caller.full_name,
            role=invitation.role,
            status="ACTIVE",
        )
        db.add(membership)
    else:
        membership.user_id = caller.id
        membership.role = invitation.role
        membership.status = "ACTIVE"

    invitation.accepted_at = utcnow()
    payload, _ = issue_session_payload(
        db,
        caller,
        org,
        membership,
        settings,
        ip_address=ip,
        user_agent=request.headers.get("user-agent"),
    )
    record_audit(
        db,
        organization_id=org.id,
        user_id=caller.id,
        user_email=caller.email,
        action="ORG_INVITE_ACCEPTED",
        resource_type="org_invitation",
        resource_id=invitation.id,
        details={"email": caller.email, "role": invitation.role, "via": "invite_link"},
        ip_address=ip,
    )
    db.commit()
    _set_refresh_cookie(response, payload["refresh_token"], settings)
    return payload


@router.patch("/members/{member_id}")
def update_member_role(
    member_id: str,
    body: UpdateMemberRoleInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "team:manage")
    role = body.role.upper()
    if role not in VALID_ROLES:
        raise HTTPException(status_code=400, detail=f"Papel inválido: '{role}'.")

    member = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.id == member_id,
            OrganizationMember.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if member is None:
        raise HTTPException(status_code=404, detail="Membro não encontrado.")

    # S2: somente OWNER pode alterar outro OWNER ou promover alguém a OWNER
    if (member.role == "OWNER" or role == "OWNER") and ctx.membership.role != "OWNER":
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Apenas um OWNER pode promover alguém a OWNER ou alterar o papel de outro OWNER.",
        )

    # S2: manter sempre ao menos um OWNER ativo na organização
    if (
        member.role == "OWNER"
        and role != "OWNER"
        and member.status == "ACTIVE"
        and _count_active_owners(db, ctx.organization.id) <= 1
    ):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A organização deve manter pelo menos um OWNER ativo.",
            )

    old_role = member.role
    member.role = role
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="MEMBER_ROLE_CHANGE",
        resource_type="member",
        resource_id=member.id,
        details={"email": member.invited_email, "from_role": old_role, "to_role": role},
        ip_address=ctx.ip_address,
    )
    db.commit()
    return {"id": member.id, "email": member.invited_email, "role": member.role}


@router.delete("/members/{member_id}", status_code=status.HTTP_204_NO_CONTENT)
def remove_member(
    member_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "team:manage")
    member = db.execute(
        select(OrganizationMember).where(
            OrganizationMember.id == member_id,
            OrganizationMember.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if member is None:
        raise HTTPException(status_code=404, detail="Membro não encontrado.")
    if member.id == ctx.membership.id:
        raise HTTPException(status_code=400, detail="Você não pode remover sua própria associação.")

    # S2: somente OWNER pode remover outro OWNER e a organização deve manter pelo menos um
    if member.role == "OWNER":
        if ctx.membership.role != "OWNER":
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail="Apenas um OWNER pode remover outro OWNER.",
            )
        if member.status == "ACTIVE" and _count_active_owners(db, ctx.organization.id) <= 1:
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="A organização deve manter pelo menos um OWNER ativo.",
            )

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="MEMBER_REMOVE",
        resource_type="member",
        resource_id=member.id,
        details={"email": member.invited_email, "role": member.role},
        ip_address=ctx.ip_address,
    )
    db.delete(member)
    db.commit()
