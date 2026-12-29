"""Portal do Cliente persistido e revogável no servidor (Sprint B3 #21)."""
from __future__ import annotations

import json
import secrets
from datetime import UTC, datetime, timedelta
from decimal import Decimal
from typing import Any

from fastapi import APIRouter, Depends, Header, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_client_ip, get_current_context, get_db, get_settings, require_active_subscription
from ..email_service import render_portal_share_email
from ..models import BudgetItem, BudgetStage, CloudBudget, PortalLink, utcnow
from ..security import hash_password, require_any_permission, require_role_permission, verify_password
from ..webhooks_service import dispatch_outbound_webhook
from .budgets import _extract_bdi_multiplier, compute_item_bdi_totals_from_payload

router = APIRouter(prefix="/api/v1", tags=["portal"])


class PortalLinkCreateInput(BaseModel):
    budget_id: str = Field(..., min_length=1, max_length=120)
    title: str = Field(default="", max_length=255)
    hide_internal_costs: bool = True
    password: str | None = Field(default=None, min_length=8, max_length=128)
    expires_at: datetime | None = None
    expires_in_days: int | None = Field(default=None, ge=1, le=365)
    recipient_email: str | None = Field(default=None, max_length=255)


def _as_utc(dt: datetime | None) -> datetime | None:
    if dt is None:
        return None
    if dt.tzinfo is None:
        return dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)


def _serialize_portal_link(link: PortalLink, app_base_url: str) -> dict[str, Any]:
    return {
        "id": link.id,
        "organization_id": link.organization_id,
        "budget_id": link.budget_id,
        "token": link.token,
        "title": link.title,
        "hide_internal_costs": link.hide_internal_costs,
        "has_password": bool(link.password_hash),
        "expires_at": link.expires_at.isoformat() if link.expires_at else None,
        "revoked_at": link.revoked_at.isoformat() if link.revoked_at else None,
        "views_count": link.views_count,
        "last_viewed_at": link.last_viewed_at.isoformat() if link.last_viewed_at else None,
        "created_by": link.created_by,
        "created_at": link.created_at.isoformat(),
        "portal_path": f"/api/v1/portal/{link.token}",
        "portal_url": f"{app_base_url.rstrip('/')}/#portal-token={link.token}",
    }


@router.post("/portal-links", status_code=status.HTTP_201_CREATED)
def create_portal_link(
    body: PortalLinkCreateInput,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)

    budget = db.execute(
        select(CloudBudget).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.id == body.budget_id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if budget is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado na organização.")

    expires_at = _as_utc(body.expires_at)
    if expires_at is None and body.expires_in_days is not None:
        expires_at = utcnow() + timedelta(days=body.expires_in_days)

    token = secrets.token_urlsafe(12)
    link = PortalLink(
        organization_id=ctx.organization.id,
        budget_id=budget.id,
        token=token,
        title=(body.title.strip() or budget.name)[:255],
        hide_internal_costs=body.hide_internal_costs,
        password_hash=hash_password(body.password) if body.password else None,
        expires_at=expires_at,
        created_by=ctx.user.id,
    )
    db.add(link)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="portal.created",
        resource_type="portal_link",
        resource_id=link.id,
        details={
            "budget_id": budget.id,
            "hide_internal_costs": link.hide_internal_costs,
            "has_password": bool(link.password_hash),
            "expires_at": expires_at.isoformat() if expires_at else None,
        },
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(link)

    serialized = _serialize_portal_link(link, settings.app_base_url)

    if body.recipient_email and body.recipient_email.strip():
        subject, html_body, text_body = render_portal_share_email(
            budget_name=link.title,
            sender_name=ctx.user.full_name,
            portal_url=serialized["portal_url"],
        )
        request.app.state.email_service.send(
            to=body.recipient_email.strip(),
            subject=subject,
            html=html_body,
            text=text_body,
            metadata={"kind": "portal_share", "portal_link_id": link.id},
        )

    dispatch_outbound_webhook(
        db,
        ctx.organization.id,
        "portal.created",
        {
            "portal_link_id": link.id,
            "budget_id": budget.id,
            "title": link.title,
            "hide_internal_costs": link.hide_internal_costs,
            "portal_path": serialized["portal_path"],
        },
        settings=settings,
    )

    return serialized


@router.get("/portal-links")
def list_portal_links(
    budget_id: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_any_permission(ctx.membership.role, ("budget:read", "budgets:read"))

    filters = [PortalLink.organization_id == ctx.organization.id]
    if budget_id:
        filters.append(PortalLink.budget_id == budget_id)
    total = db.execute(select(func.count(PortalLink.id)).where(*filters)).scalar_one()
    rows = (
        db.execute(
            select(PortalLink)
            .where(*filters)
            .order_by(PortalLink.created_at.desc())
            .limit(limit)
            .offset(offset)
        )
        .scalars()
        .all()
    )
    return {
        "total": int(total),
        "limit": limit,
        "offset": offset,
        "links": [_serialize_portal_link(r, settings.app_base_url) for r in rows],
    }


@router.post("/portal-links/{link_id}/revoke")
def revoke_portal_link(
    link_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "budget:write")
    link = db.execute(
        select(PortalLink).where(
            PortalLink.id == link_id,
            PortalLink.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if link is None:
        raise HTTPException(status_code=404, detail="Link do Portal do Cliente não encontrado.")

    if link.revoked_at is None:
        link.revoked_at = utcnow()
        record_audit(
            db,
            organization_id=ctx.organization.id,
            user_id=ctx.user.id,
            user_email=ctx.user.email,
            action="portal.revoked",
            resource_type="portal_link",
            resource_id=link.id,
            details={"budget_id": link.budget_id},
            ip_address=ctx.ip_address,
        )
        db.commit()
        db.refresh(link)

    return _serialize_portal_link(link, settings.app_base_url)


@router.get("/portal/{token}")
def get_public_portal(
    token: str,
    request: Request,
    x_portal_password: str | None = Header(default=None, alias="X-Portal-Password"),
    db: Session = Depends(get_db),
):
    """Rota pública somente leitura do Portal do Cliente com controle de revogação, expiração e senha."""
    link = db.execute(select(PortalLink).where(PortalLink.token == token)).scalar_one_or_none()
    if link is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Link do Portal do Cliente não encontrado.")

    if link.revoked_at is not None:
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="Este link do Portal do Cliente foi revogado pelo responsável.",
        )

    exp = _as_utc(link.expires_at)
    if exp is not None and utcnow() > exp:
        raise HTTPException(
            status_code=status.HTTP_410_GONE,
            detail="Este link do Portal do Cliente expirou.",
        )

    if link.password_hash:
        ip = get_client_ip(request) or "unknown"
        request.app.state.rate_limiter.check_many([f"portal_pwd:ip:{ip}", f"portal_pwd:token:{token}"])
        if not x_portal_password or not verify_password(x_portal_password, link.password_hash):
            raise HTTPException(
                status_code=status.HTTP_401_UNAUTHORIZED,
                detail="Senha de acesso ao Portal do Cliente obrigatória ou incorreta (envie via cabeçalho X-Portal-Password).",
            )

    budget = db.execute(
        select(CloudBudget).where(
            CloudBudget.organization_id == link.organization_id,
            CloudBudget.id == link.budget_id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if budget is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Orçamento associado não encontrado.")

    stages = (
        db.execute(
            select(BudgetStage)
            .where(
                BudgetStage.organization_id == link.organization_id,
                BudgetStage.budget_id == budget.id,
            )
            .order_by(BudgetStage.sort_order.asc(), BudgetStage.stage_code.asc())
        )
        .scalars()
        .all()
    )
    items = (
        db.execute(
            select(BudgetItem)
            .where(
                BudgetItem.organization_id == link.organization_id,
                BudgetItem.budget_id == budget.id,
            )
            .order_by(BudgetItem.stage_code.asc(), BudgetItem.id.asc())
        )
        .scalars()
        .all()
    )

    try:
        raw_payload = json.loads(budget.payload_json or "{}")
    except json.JSONDecodeError:
        raw_payload = {}

    bdi_mult = _extract_bdi_multiplier(raw_payload)
    item_bdi_totals = compute_item_bdi_totals_from_payload(raw_payload)
    total_direct = sum((s.total_direct for s in stages), Decimal("0"))
    total_with_bdi = sum((s.total_with_bdi for s in stages), Decimal("0"))

    link.views_count = (link.views_count or 0) + 1
    link.last_viewed_at = utcnow()
    db.commit()
    db.refresh(link)

    stages_out: list[dict[str, Any]] = []
    for st in stages:
        st_row: dict[str, Any] = {
            "stage_code": st.stage_code,
            "name": st.name,
            "total_price": str(st.total_with_bdi),
        }
        if not link.hide_internal_costs:
            st_row["total_direct"] = str(st.total_direct)
            st_row["total_with_bdi"] = str(st.total_with_bdi)
        stages_out.append(st_row)

    items_out: list[dict[str, Any]] = []
    for it in items:
        bucket = item_bdi_totals.get((it.stage_code, it.item_code, it.description))
        if bucket:
            client_total = bucket.pop(0).quantize(Decimal("0.01"))
        else:
            client_total = (it.total_price * bdi_mult).quantize(Decimal("0.01"))
        it_row: dict[str, Any] = {
            "stage_code": it.stage_code,
            "item_code": it.item_code,
            "description": it.description,
            "unit": it.unit,
            "quantity": str(it.quantity),
            "client_total": str(client_total),
        }
        if not link.hide_internal_costs:
            it_row["unit_price"] = str(it.unit_price)
            it_row["total_price"] = str(it.total_price)
        items_out.append(it_row)

    summary: dict[str, Any] = {
        "total_price": str(total_with_bdi),
        "stages_count": len(stages),
        "items_count": len(items),
    }
    if not link.hide_internal_costs:
        summary["total_direct"] = str(total_direct)
        summary["bdi_percent"] = str(((bdi_mult - Decimal("1")) * Decimal("100")).quantize(Decimal("0.01")))

    return {
        "portal": {
            "title": link.title,
            "hide_internal_costs": link.hide_internal_costs,
            "views_count": link.views_count,
            "expires_at": link.expires_at.isoformat() if link.expires_at else None,
        },
        "budget": {
            "id": budget.id,
            "name": budget.name,
            "uf": budget.uf,
            "version": budget.version,
            "updated_at": budget.updated_at.isoformat(),
        },
        "summary": summary,
        "stages": stages_out,
        "items": items_out,
    }
