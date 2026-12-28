"""Jobs assíncronos de exportação (.xlsx/.csv/.json) e importação server-side (Sprint B3 #19/#20)."""
from __future__ import annotations

import json
from typing import Any, Literal

from fastapi import APIRouter, Depends, HTTPException, Query, Request, status
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from worker.queue import enqueue_job

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_current_context, get_db, get_settings, require_active_subscription
from ..models import BackgroundJob, CloudBudget
from ..security import require_any_permission, require_role_permission

router = APIRouter(prefix="/api/v1/jobs", tags=["jobs"])


class ExportJobInput(BaseModel):
    budget_id: str = Field(..., min_length=1, max_length=120)
    format: Literal["xlsx", "csv", "json"] = "xlsx"
    include_bdi: bool = True


class ImportJobInput(BaseModel):
    title: str = Field(..., min_length=1, max_length=255)
    format: Literal["csv", "json"] = "csv"
    content: str | dict[str, Any]
    uf: str = Field(default="CE", max_length=10)
    default_source_key: str = Field(default="sinapi", max_length=64)
    default_regime: str = Field(default="SEM_DESONERACAO", max_length=32)
    bdi_percent: float = Field(default=25.0, ge=0.0, le=200.0)


def _serialize_job(job: BackgroundJob) -> dict[str, Any]:
    result: dict[str, Any] | None = None
    if job.result_json:
        try:
            result = json.loads(job.result_json)
        except json.JSONDecodeError:
            result = {"raw": job.result_json}

    download_url = f"/api/v1/media/{job.result_media_id}" if job.result_media_id else None
    progress = 100 if job.status in ("COMPLETED", "FAILED") else (50 if job.status == "RUNNING" else 0)

    return {
        "id": job.id,
        "organization_id": job.organization_id,
        "job_type": job.job_type,
        "status": job.status,
        "progress": progress,
        "result": result,
        "result_json": job.result_json,
        "result_media_id": job.result_media_id,
        "download_url": download_url,
        "error_message": job.error_message,
        "attempts": job.attempts,
        "created_by": job.created_by,
        "created_at": job.created_at.isoformat(),
        "started_at": job.started_at.isoformat() if job.started_at else None,
        "finished_at": job.finished_at.isoformat() if job.finished_at else None,
    }


@router.post("/export", status_code=status.HTTP_202_ACCEPTED)
def create_export_job(
    body: ExportJobInput,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_any_permission(ctx.membership.role, ("budget:read", "budgets:read"))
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

    job = BackgroundJob(
        organization_id=ctx.organization.id,
        job_type="export_budget",
        status="PENDING",
        payload_json=json.dumps(
            {
                "budget_id": budget.id,
                "format": body.format,
                "include_bdi": body.include_bdi,
            },
            ensure_ascii=False,
        ),
        created_by=ctx.user.id,
    )
    db.add(job)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="JOB_EXPORT_CREATE",
        resource_type="background_job",
        resource_id=job.id,
        details={"budget_id": budget.id, "format": body.format},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(job)

    storage = request.app.state.media_storage
    job = enqueue_job(db, job, storage, settings)
    return _serialize_job(job)


@router.post("/import", status_code=status.HTTP_202_ACCEPTED)
def create_import_job(
    body: ImportJobInput,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    require_role_permission(ctx.membership.role, "budget:write")
    require_active_subscription(ctx.organization, settings)

    job = BackgroundJob(
        organization_id=ctx.organization.id,
        job_type="import_budget",
        status="PENDING",
        payload_json=json.dumps(
            {
                "title": body.title.strip(),
                "format": body.format,
                "content": body.content,
                "uf": body.uf.strip().upper(),
                "default_source_key": body.default_source_key.strip(),
                "default_regime": body.default_regime.strip(),
                "bdi_percent": body.bdi_percent,
            },
            ensure_ascii=False,
        ),
        created_by=ctx.user.id,
    )
    db.add(job)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="JOB_IMPORT_CREATE",
        resource_type="background_job",
        resource_id=job.id,
        details={"title": body.title.strip(), "format": body.format},
        ip_address=ctx.ip_address,
    )
    db.commit()
    db.refresh(job)

    storage = request.app.state.media_storage
    job = enqueue_job(db, job, storage, settings)
    return _serialize_job(job)


@router.get("")
def list_jobs(
    limit: int = Query(default=20, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_any_permission(ctx.membership.role, ("budget:read", "budgets:read"))

    total = db.execute(
        select(func.count(BackgroundJob.id)).where(BackgroundJob.organization_id == ctx.organization.id)
    ).scalar_one()

    rows = (
        db.execute(
            select(BackgroundJob)
            .where(BackgroundJob.organization_id == ctx.organization.id)
            .order_by(BackgroundJob.created_at.desc())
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
        "jobs": [_serialize_job(j) for j in rows],
    }


@router.get("/{job_id}")
def get_job(
    job_id: str,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_any_permission(ctx.membership.role, ("budget:read", "budgets:read"))

    job = db.execute(
        select(BackgroundJob).where(
            BackgroundJob.id == job_id,
            BackgroundJob.organization_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if job is None:
        raise HTTPException(status_code=404, detail="Job não encontrado.")
    return _serialize_job(job)
