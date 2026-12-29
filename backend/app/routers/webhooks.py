"""CRUD de Webhooks de Saída assinados com HMAC-SHA256 (Sprint B3 #22)."""
from __future__ import annotations

import secrets
from typing import Any

from fastapi import APIRouter, Depends, HTTPException, Query, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_current_context, get_db, get_settings
from ..models import OutboundWebhook
from ..webhooks_service import (
    OUTBOUND_WEBHOOK_DELIVERIES,
    WebhookSSRFError,
    clear_webhook_deliveries,
    dispatch_outbound_webhook,
    sign_webhook_payload,
    validate_webhook_url,
    verify_webhook_signature,
)

__all__ = [
    "router",
    "sign_webhook_payload",
    "verify_webhook_signature",
    "dispatch_outbound_webhook",
    "OUTBOUND_WEBHOOK_DELIVERIES",
    "clear_webhook_deliveries",
]

router = APIRouter(prefix="/api/v1/webhooks", tags=["webhooks"])


class OutboundWebhookCreateInput(BaseModel):
    url: str = Field(..., min_length=8, max_length=1024)
    events: list[str] = Field(default_factory=lambda: ["*"])
    secret: str | None = Field(default=None, min_length=16, max_length=255)
    active: bool = True


def _require_owner_or_admin(role: str) -> None:
    if (role or "").upper() not in ("OWNER", "ADMIN"):
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="Apenas OWNER ou ADMIN podem gerenciar webhooks de saída.",
        )


def _mask_secret(secret: str) -> str:
    if len(secret) <= 8:
        return "****"
    return f"{secret[:6]}****{secret[-4:]}"


def _serialize_webhook(hook: OutboundWebhook, include_secret: bool = False) -> dict[str, Any]:
    events = [e.strip() for e in (hook.events_csv or "*").split(",") if e.strip()]
    out: dict[str, Any] = {
        "id": hook.id,
        "organization_id": hook.organization_id,
        "url": hook.url,
        "events": events,
        "events_csv": hook.events_csv,
        "active": hook.active,
        "secret_masked": _mask_secret(hook.secret),
        "created_by": hook.created_by,
        "created_at": hook.created_at.isoformat(),
    }
    if include_secret:
        out["secret"] = hook.secret
    return out


@router.post("", status_code=status.HTTP_201_CREATED)
def create_webhook(
    body: OutboundWebhookCreateInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    _require_owner_or_admin(ctx.membership.role)

    try:
        url = validate_webhook_url(body.url, allow_http=False, strict_dns=settings.is_production)
    except WebhookSSRFError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    cleaned_events = [e.strip() for e in body.events if e and e.strip()] or ["*"]
    secret_val = body.secret.strip() if body.secret else f"whsec_{secrets.token_hex(24)}"

    hook = OutboundWebhook(
        organization_id=ctx.organization.id,
        url=url,
        secret=secret_val,
        events_csv=",".join(cleaned_events),
        active=body.active,
        created_by=ctx.user.id,
    )
    db.add(hook)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="WEBHOOK_CREATE",
        resource_type="outbound_webhook",
        resource_id=hook.id,
        details={"url": hook.url, "events": cleaned_events},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(hook)
    return _serialize_webhook(hook, include_secret=True)


@router.get("")
def list_webhooks(
    limit: int = Query(default=50, ge=1, le=200),
    offset: int = Query(default=0, ge=0),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    _require_owner_or_admin(ctx.membership.role)
    total = db.execute(
        select(func.count(OutboundWebhook.id)).where(
            OutboundWebhook.organization_id == ctx.organization.id
        )
    ).scalar_one()
    rows = (
        db.execute(
            select(OutboundWebhook)
            .where(OutboundWebhook.organization_id == ctx.organization.id)
            .order_by(OutboundWebhook.created_at.desc())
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
        "webhooks": [_serialize_webhook(r, include_secret=False) for r in rows],
    }


@router.delete("/{webhook_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_webhook(
    webhook_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    _require_owner_or_admin(ctx.membership.role)
    hook = db.execute(
        select(OutboundWebhook).where(
            OutboundWebhook.id == webhook_id,
            OutboundWebhook.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if hook is None:
        raise HTTPException(status_code=404, detail="Webhook não encontrado.")

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="WEBHOOK_DELETE",
        resource_type="outbound_webhook",
        resource_id=hook.id,
        details={"url": hook.url},
        ip_address=ctx.ip_address,
    )
    db.delete(hook)
    db.commit()
