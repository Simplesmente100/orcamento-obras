"""Rotas de organização multi-tenant e gestão de equipe/RBAC."""
from __future__ import annotations

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..deps import AuthContext, get_current_context, get_db
from ..models import OrganizationMember, User
from ..plans import enforce_member_quota, get_plan
from ..security import VALID_ROLES, hash_password, require_role_permission

router = APIRouter(prefix="/api/v1", tags=["organizations"])


class UpdateOrgInput(BaseModel):
    name: str = Field(..., min_length=2, max_length=200)
    cnpj: str | None = Field(default=None, max_length=32)


class InviteMemberInput(BaseModel):
    email: str = Field(..., min_length=5, max_length=255)
    display_name: str = Field(..., min_length=2, max_length=200)
    role: str = Field(default="ORCAMENTISTA")
    password: str | None = Field(default=None, min_length=6, max_length=128)


class UpdateMemberRoleInput(BaseModel):
    role: str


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
def list_members(ctx: AuthContext = Depends(get_current_context), db: Session = Depends(get_db)):
    rows = db.execute(
        select(OrganizationMember)
        .where(OrganizationMember.organization_id == ctx.organization.id)
        .order_by(OrganizationMember.created_at.asc())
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
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "team:manage")
    role = body.role.upper()
    if role not in VALID_ROLES:
        raise HTTPException(status_code=400, detail=f"Papel inválido: '{role}'.")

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

    existing_user = db.execute(select(User).where(User.email == email)).scalar_one_or_none()
    if existing_user is None and body.password:
        existing_user = User(
            email=email,
            full_name=body.display_name.strip(),
            password_hash=hash_password(body.password),
        )
        db.add(existing_user)
        db.flush()

    member = OrganizationMember(
        organization_id=ctx.organization.id,
        user_id=existing_user.id if existing_user else None,
        invited_email=email,
        display_name=body.display_name.strip(),
        role=role,
        status="ACTIVE" if existing_user else "INVITED",
    )
    db.add(member)
    db.flush()

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="MEMBER_INVITE",
        resource_type="member",
        resource_id=member.id,
        details={"email": email, "role": role, "status": member.status},
        ip_address=ctx.ip_address,
    )
    db.commit()
    return {
        "id": member.id,
        "user_id": member.user_id,
        "email": member.invited_email,
        "display_name": member.display_name,
        "role": member.role,
        "status": member.status,
        "created_at": member.created_at.isoformat(),
    }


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
