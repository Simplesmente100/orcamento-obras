"""CRUD multi-tenant de orçamentos na nuvem com controle otimista de versão (409) e sync bidirecional."""
from __future__ import annotations

import json
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..deps import AuthContext, get_current_context, get_db
from ..models import CloudBudget, utcnow
from ..plans import enforce_budget_quota
from ..security import require_role_permission

router = APIRouter(prefix="/api/v1/budgets", tags=["budgets"])


class BudgetCreateInput(BaseModel):
    id: str | None = Field(default=None, max_length=120)
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    payload: dict[str, Any] = Field(default_factory=dict)


class BudgetUpdateInput(BaseModel):
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    version: int = Field(..., ge=1)
    payload: dict[str, Any] = Field(default_factory=dict)


class SyncBudgetItem(BaseModel):
    id: str = Field(..., min_length=1, max_length=120)
    name: str = Field(..., min_length=1, max_length=255)
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    version: int = Field(default=0, ge=0)
    payload: dict[str, Any] = Field(default_factory=dict)


class SyncRequest(BaseModel):
    budgets: list[SyncBudgetItem] = Field(default_factory=list)


def _serialize_budget(row: CloudBudget, include_payload: bool = True) -> dict[str, Any]:
    out: dict[str, Any] = {
        "id": row.id,
        "organization_id": row.organization_id,
        "name": row.name,
        "uf": row.uf,
        "default_source_key": row.default_source_key,
        "default_regime": row.default_regime,
        "version": row.version,
        "updated_by_user_id": row.updated_by_user_id,
        "created_at": row.created_at.isoformat(),
        "updated_at": row.updated_at.isoformat(),
    }
    if include_payload:
        out["payload"] = json.loads(row.payload_json)
    return out


@router.get("")
def list_budgets(ctx: AuthContext = Depends(get_current_context), db: Session = Depends(get_db)):
    require_role_permission(ctx.membership.role, "budget:read")
    rows = db.execute(
        select(CloudBudget)
        .where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
        .order_by(CloudBudget.updated_at.desc())
    ).scalars().all()
    return [_serialize_budget(r, include_payload=True) for r in rows]


@router.post("", status_code=status.HTTP_201_CREATED)
def create_budget(
    body: BudgetCreateInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:write")

    active_count = db.execute(
        select(func.count(CloudBudget.id)).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one()
    enforce_budget_quota(ctx.organization.plan_key, active_count)

    budget_id = body.id or str(uuid4())
    existing = db.get(CloudBudget, budget_id)
    if existing is not None:
        raise HTTPException(status_code=409, detail="Já existe um orçamento com este identificador.")

    row = CloudBudget(
        id=budget_id,
        organization_id=ctx.organization.id,
        name=body.name.strip(),
        uf=body.uf.strip().upper(),
        default_source_key=body.default_source_key.strip(),
        default_regime=body.default_regime.strip(),
        version=1,
        payload_json=json.dumps(body.payload, ensure_ascii=False),
        updated_by_user_id=ctx.user.id,
    )
    db.add(row)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_CREATE",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name, "uf": row.uf, "version": row.version},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(row)
    return _serialize_budget(row)


@router.get("/{budget_id}")
def get_budget(
    budget_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:read")
    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")
    return _serialize_budget(row)


@router.put("/{budget_id}")
def update_budget(
    budget_id: str,
    body: BudgetUpdateInput,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:write")
    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    if body.version != row.version:
        raise HTTPException(
            status_code=status.HTTP_409_CONFLICT,
            detail=(
                f"Conflito de versão: esperado v{row.version}, recebido v{body.version}. "
                "Sincronize o orçamento antes de salvar."
            ),
        )

    row.name = body.name.strip()
    row.uf = body.uf.strip().upper()
    row.default_source_key = body.default_source_key.strip()
    row.default_regime = body.default_regime.strip()
    row.version += 1
    row.payload_json = json.dumps(body.payload, ensure_ascii=False)
    row.updated_by_user_id = ctx.user.id
    row.updated_at = utcnow()

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_UPDATE",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name, "version": row.version},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(row)
    return _serialize_budget(row)


@router.delete("/{budget_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_budget(
    budget_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_role_permission(ctx.membership.role, "budget:delete")
    row = db.execute(
        select(CloudBudget).where(
            CloudBudget.id == budget_id,
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if row is None:
        raise HTTPException(status_code=404, detail="Orçamento não encontrado.")

    row.deleted_at = utcnow()
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_DELETE",
        resource_type="budget",
        resource_id=row.id,
        details={"name": row.name},
        ip_address=ctx.ip_address,
    )
    db.commit()


@router.post("/sync")
def sync_budgets(
    body: SyncRequest,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    """Sincronização bidirecional Local <-> Nuvem com detecção de conflitos otimista."""
    require_role_permission(ctx.membership.role, "budget:read")
    can_write = ctx.membership.role in ("OWNER", "ADMIN", "ORCAMENTISTA")

    existing_rows = db.execute(
        select(CloudBudget).where(
            CloudBudget.organization_id == ctx.organization.id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalars().all()
    by_id = {r.id: r for r in existing_rows}

    pushed: list[str] = []
    conflicts: list[dict[str, Any]] = []
    active_count = len(existing_rows)

    for item in body.budgets:
        existing = by_id.get(item.id)
        if existing is None:
            if not can_write:
                continue
            enforce_budget_quota(ctx.organization.plan_key, active_count)
            new_row = CloudBudget(
                id=item.id,
                organization_id=ctx.organization.id,
                name=item.name.strip(),
                uf=item.uf.strip().upper(),
                default_source_key=item.default_source_key.strip(),
                default_regime=item.default_regime.strip(),
                version=1,
                payload_json=json.dumps(item.payload, ensure_ascii=False),
                updated_by_user_id=ctx.user.id,
            )
            db.add(new_row)
            by_id[new_row.id] = new_row
            active_count += 1
            pushed.append(new_row.id)
        else:
            if item.version == existing.version and can_write:
                existing.name = item.name.strip()
                existing.uf = item.uf.strip().upper()
                existing.default_source_key = item.default_source_key.strip()
                existing.default_regime = item.default_regime.strip()
                existing.version += 1
                existing.payload_json = json.dumps(item.payload, ensure_ascii=False)
                existing.updated_by_user_id = ctx.user.id
                existing.updated_at = utcnow()
                pushed.append(existing.id)
            elif item.version < existing.version:
                conflicts.append({
                    "budget_id": existing.id,
                    "name": existing.name,
                    "client_version": item.version,
                    "server_version": existing.version,
                })

    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="BUDGET_SYNC",
        resource_type="budget",
        resource_id=None,
        details={"pushed": len(pushed), "conflicts": len(conflicts), "total_cloud": len(by_id)},
        ip_address=ctx.ip_address,
    )
    db.commit()

    return {
        "pushed_ids": pushed,
        "conflicts": conflicts,
        "synced_at": utcnow().isoformat(),
        "budgets": [_serialize_budget(r, include_payload=True) for r in by_id.values()],
    }
