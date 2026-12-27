"""Rotas da Trilha de Auditoria (/api/v1/audit-logs)."""
from __future__ import annotations

import json

from fastapi import APIRouter, Depends, Query
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..deps import AuthContext, get_current_context, get_db
from ..models import AuditLog
from ..security import require_role_permission

router = APIRouter(prefix="/api/v1/audit-logs", tags=["audit"])


@router.get("")
def list_audit_logs(
    action: str | None = Query(default=None),
    user_email: str | None = Query(default=None),
    resource_type: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "audit:read")

    stmt = select(AuditLog).where(AuditLog.organization_id == ctx.organization.id)
    if action:
        stmt = stmt.where(AuditLog.action.ilike(f"%{action.strip()}%"))
    if user_email:
        stmt = stmt.where(AuditLog.user_email.ilike(f"%{user_email.strip()}%"))
    if resource_type:
        stmt = stmt.where(AuditLog.resource_type == resource_type.strip())

    rows = db.execute(stmt.order_by(AuditLog.created_at.desc()).limit(limit)).scalars().all()
    return {
        "total": len(rows),
        "items": [
            {
                "id": r.id,
                "organization_id": r.organization_id,
                "user_id": r.user_id,
                "user_email": r.user_email,
                "action": r.action,
                "resource_type": r.resource_type,
                "resource_id": r.resource_id,
                "details": json.loads(r.details_json or "{}"),
                "ip_address": r.ip_address,
                "created_at": r.created_at.isoformat(),
            }
            for r in rows
        ],
    }
