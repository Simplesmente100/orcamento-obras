"""Rotas de upload seguro, Presigned PUT S3/R2, leitura e remoção de mídia do RDO (/api/v1/media/*)."""
from __future__ import annotations

import base64
import re
from typing import Any
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from pydantic import BaseModel, Field
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..config import Settings
from ..deps import AuthContext, get_current_context, get_db, get_settings
from ..models import CloudBudget, MediaAsset
from ..security import decode_jwt, encode_jwt, require_any_permission
from ..storage import validate_magic_bytes

router = APIRouter(prefix="/api/v1/media", tags=["media"])

ALLOWED_MIME_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "application/pdf": ".pdf",
}
MAX_MEDIA_BYTES = 10 * 1024 * 1024  # 10 MB
PRESIGN_TTL_SECONDS = 900  # 15 minutos

_DATA_URL_RE = re.compile(r"^data:([a-zA-Z0-9/+.-]+);base64,(.+)$", re.DOTALL)


class PresignUploadInput(BaseModel):
    filename: str = Field(..., min_length=1, max_length=255)
    content_type: str = Field(..., min_length=3, max_length=128)
    size_bytes: int | None = Field(default=None, ge=1)
    budget_id: str | None = Field(default=None, max_length=120)
    rdo_id: str | None = Field(default=None, max_length=120)


class ConfirmUploadInput(BaseModel):
    upload_token: str = Field(..., min_length=10)


def _sanitize_filename(name: str, default_ext: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9._-]+", "_", name.strip()).strip("._")
    if not clean:
        clean = f"anexo{default_ext}"
    if "." not in clean:
        clean = f"{clean}{default_ext}"
    return clean[:120]


def _validate_org_budget_id(db: Session, org_id: str, budget_id: str | None) -> str | None:
    if not budget_id:
        return None
    clean_id = budget_id.strip()
    if not clean_id:
        return None
    found = db.execute(
        select(CloudBudget.id).where(
            CloudBudget.id == clean_id,
            CloudBudget.organization_id == org_id,
            CloudBudget.deleted_at.is_(None),
        )
    ).scalar_one_or_none()
    if found is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail="Orçamento informado em budget_id não pertence à organização.",
        )
    return clean_id


def _serialize_asset(asset: MediaAsset, storage_mode: str) -> dict[str, Any]:
    return {
        "id": asset.id,
        "org_id": asset.org_id,
        "budget_id": asset.budget_id,
        "rdo_id": asset.rdo_id,
        "filename": asset.filename,
        "content_type": asset.content_type,
        "size_bytes": asset.size_bytes,
        "storage_mode": storage_mode,
        "url": f"/api/v1/media/{asset.id}",
        "created_at": asset.created_at.isoformat(),
    }


@router.post("/upload", status_code=status.HTTP_201_CREATED)
async def upload_media(
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_any_permission(ctx.membership.role, ("rdo:write", "budgets:write", "budget:write"))

    content_type_header = (request.headers.get("content-type") or "").lower()
    raw_bytes: bytes
    mime_type: str
    filename: str
    budget_id: str | None = None
    rdo_id: str | None = None

    if "multipart/form-data" in content_type_header:
        form = await request.form()
        upload = form.get("file")
        if upload is None or not hasattr(upload, "read"):
            raise HTTPException(status_code=400, detail="Campo 'file' obrigatório no upload multipart.")
        raw_bytes = await upload.read()
        mime_type = (getattr(upload, "content_type", None) or "").split(";")[0].strip().lower()
        filename = getattr(upload, "filename", None) or "arquivo"
        budget_id = str(form.get("budget_id")).strip() if form.get("budget_id") else None
        rdo_id = str(form.get("rdo_id")).strip() if form.get("rdo_id") else None
    else:
        try:
            body = await request.json()
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Envie multipart/form-data ou JSON com data_url.") from exc
        data_url = str(body.get("data_url") or "").strip()
        match = _DATA_URL_RE.match(data_url)
        if not match:
            raise HTTPException(status_code=400, detail="data_url inválido. Use formato data:<mime>;base64,<dados>.")
        mime_type = match.group(1).strip().lower()
        try:
            raw_bytes = base64.b64decode(match.group(2), validate=True)
        except Exception as exc:
            raise HTTPException(status_code=400, detail="Conteúdo base64 inválido.") from exc
        filename = str(body.get("filename") or "foto-rdo")
        budget_id = str(body.get("budget_id")).strip() if body.get("budget_id") else None
        rdo_id = str(body.get("rdo_id")).strip() if body.get("rdo_id") else None

    if mime_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=415,
            detail=f"Tipo de arquivo não permitido ({mime_type or 'desconhecido'}). Aceitos: JPEG, PNG, WebP e PDF.",
        )

    size_bytes = len(raw_bytes)
    if size_bytes == 0:
        raise HTTPException(status_code=400, detail="Arquivo vazio não pode ser enviado.")
    if size_bytes > MAX_MEDIA_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Arquivo excede o limite máximo de 10 MB ({size_bytes} bytes).",
        )

    validate_magic_bytes(raw_bytes, mime_type)
    validated_budget_id = _validate_org_budget_id(db, ctx.organization.id, budget_id)

    safe_name = _sanitize_filename(filename, ALLOWED_MIME_TYPES[mime_type])
    asset_id = str(uuid4())
    storage_key = f"orgs/{ctx.organization.id}/{asset_id}_{safe_name}"

    storage = request.app.state.media_storage
    storage.put_object(storage_key, raw_bytes, mime_type)

    asset = MediaAsset(
        id=asset_id,
        org_id=ctx.organization.id,
        budget_id=validated_budget_id,
        rdo_id=rdo_id,
        storage_key=storage_key,
        filename=safe_name,
        content_type=mime_type,
        size_bytes=size_bytes,
        created_by=ctx.user.id,
    )
    db.add(asset)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="MEDIA_UPLOAD",
        resource_type="media_asset",
        resource_id=asset.id,
        details={
            "filename": safe_name,
            "content_type": mime_type,
            "size_bytes": size_bytes,
            "budget_id": validated_budget_id,
            "rdo_id": rdo_id,
        },
        ip_address=ctx.ip_address,
    )
    db.commit()

    return _serialize_asset(asset, storage.mode)


@router.post("/presign-upload")
def presign_upload(
    body: PresignUploadInput,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Emite URL pré-assinada PUT (S3/R2 ou fallback local assinado) para upload direto."""
    require_any_permission(ctx.membership.role, ("rdo:write", "budgets:write", "budget:write"))

    mime_type = body.content_type.split(";")[0].strip().lower()
    if mime_type not in ALLOWED_MIME_TYPES:
        raise HTTPException(
            status_code=415,
            detail=f"Tipo de arquivo não permitido ({mime_type or 'desconhecido'}). Aceitos: JPEG, PNG, WebP e PDF.",
        )

    if body.size_bytes is not None and body.size_bytes > MAX_MEDIA_BYTES:
        raise HTTPException(
            status_code=413,
            detail=f"Arquivo excede o limite máximo de 10 MB ({body.size_bytes} bytes).",
        )

    validated_budget_id = _validate_org_budget_id(db, ctx.organization.id, body.budget_id)
    safe_name = _sanitize_filename(body.filename, ALLOWED_MIME_TYPES[mime_type])
    asset_id = str(uuid4())
    storage_key = f"orgs/{ctx.organization.id}/{asset_id}_{safe_name}"

    upload_token = encode_jwt(
        {
            "asset_id": asset_id,
            "org_id": ctx.organization.id,
            "user_id": ctx.user.id,
            "storage_key": storage_key,
            "filename": safe_name,
            "content_type": mime_type,
            "budget_id": validated_budget_id,
            "rdo_id": body.rdo_id,
            "max_bytes": MAX_MEDIA_BYTES,
        },
        settings.jwt_secret,
        ttl_seconds=PRESIGN_TTL_SECONDS,
        token_type="media_upload",
    )

    storage = request.app.state.media_storage
    presigned = storage.generate_presigned_put(
        storage_key=storage_key,
        content_type=mime_type,
        max_bytes=MAX_MEDIA_BYTES,
        upload_token=upload_token,
        expires_in=PRESIGN_TTL_SECONDS,
    )

    return {
        "asset_id": asset_id,
        "storage_key": storage_key,
        "filename": safe_name,
        "content_type": mime_type,
        "upload_token": upload_token,
        **presigned,
    }


@router.put("/direct-upload/{upload_token}")
async def direct_local_upload(
    upload_token: str,
    request: Request,
    settings: Settings = Depends(get_settings),
):
    """Recebe upload PUT direto em modo fallback local usando token assinado emitido por /presign-upload."""
    claims = decode_jwt(upload_token, settings.jwt_secret, expected_type="media_upload")
    raw_bytes = await request.body()
    size_bytes = len(raw_bytes)
    max_bytes = int(claims.get("max_bytes") or MAX_MEDIA_BYTES)

    if size_bytes == 0:
        raise HTTPException(status_code=400, detail="Arquivo vazio não pode ser enviado.")
    if size_bytes > max_bytes:
        raise HTTPException(status_code=413, detail=f"Arquivo excede o limite máximo de {max_bytes} bytes.")

    mime_type = str(claims["content_type"])
    validate_magic_bytes(raw_bytes, mime_type)

    storage = request.app.state.media_storage
    storage.put_object(str(claims["storage_key"]), raw_bytes, mime_type)
    return {"ok": True, "asset_id": claims["asset_id"], "size_bytes": size_bytes}


@router.post("/confirm-upload", status_code=status.HTTP_201_CREATED)
def confirm_upload(
    body: ConfirmUploadInput,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
    settings: Settings = Depends(get_settings),
):
    """Finaliza o registro do MediaAsset após o upload direto via /presign-upload."""
    require_any_permission(ctx.membership.role, ("rdo:write", "budgets:write", "budget:write"))

    claims = decode_jwt(body.upload_token, settings.jwt_secret, expected_type="media_upload")
    if claims.get("org_id") != ctx.organization.id:
        raise HTTPException(status_code=status.HTTP_403_FORBIDDEN, detail="Token de upload pertence a outra organização.")

    asset_id = str(claims["asset_id"])
    storage_key = str(claims["storage_key"])
    mime_type = str(claims["content_type"])
    filename = str(claims["filename"])
    budget_id = _validate_org_budget_id(db, ctx.organization.id, claims.get("budget_id"))
    rdo_id = claims.get("rdo_id")

    existing = db.execute(
        select(MediaAsset).where(
            MediaAsset.id == asset_id,
            MediaAsset.org_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    storage = request.app.state.media_storage
    if existing is not None:
        return _serialize_asset(existing, storage.mode)

    data = storage.get_object(storage_key)
    if data is None:
        raise HTTPException(
            status_code=404,
            detail="Objeto ainda não foi enviado ao storage. Faça o PUT na upload_url antes de confirmar.",
        )

    size_bytes = len(data)
    if size_bytes == 0:
        storage.delete_object(storage_key)
        raise HTTPException(status_code=400, detail="Arquivo vazio não pode ser confirmado.")
    if size_bytes > MAX_MEDIA_BYTES:
        storage.delete_object(storage_key)
        raise HTTPException(status_code=413, detail="Arquivo excede o limite máximo de 10 MB.")

    try:
        validate_magic_bytes(data, mime_type)
    except HTTPException:
        storage.delete_object(storage_key)
        raise

    asset = MediaAsset(
        id=asset_id,
        org_id=ctx.organization.id,
        budget_id=budget_id,
        rdo_id=rdo_id,
        storage_key=storage_key,
        filename=filename,
        content_type=mime_type,
        size_bytes=size_bytes,
        created_by=ctx.user.id,
    )
    db.add(asset)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="MEDIA_UPLOAD",
        resource_type="media_asset",
        resource_id=asset.id,
        details={
            "filename": filename,
            "content_type": mime_type,
            "size_bytes": size_bytes,
            "budget_id": budget_id,
            "rdo_id": rdo_id,
            "via": "presigned_put",
        },
        ip_address=ctx.ip_address,
    )
    db.commit()

    return _serialize_asset(asset, storage.mode)


@router.get("/{asset_id}")
def get_media(
    asset_id: str,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_any_permission(ctx.membership.role, ("budgets:read", "budget:read"))

    asset = db.execute(
        select(MediaAsset).where(
            MediaAsset.id == asset_id,
            MediaAsset.org_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if asset is None:
        raise HTTPException(status_code=404, detail="Arquivo de mídia não encontrado.")

    storage = request.app.state.media_storage
    redirect_url = storage.get_redirect_url(asset.storage_key)
    if redirect_url:
        return RedirectResponse(url=redirect_url, status_code=status.HTTP_307_TEMPORARY_REDIRECT)

    data = storage.get_object(asset.storage_key)
    if data is None:
        raise HTTPException(status_code=404, detail="Conteúdo do arquivo não encontrado no storage.")

    return Response(
        content=data,
        media_type=asset.content_type,
        headers={
            "Content-Disposition": f'inline; filename="{asset.filename}"',
            "Cache-Control": "private, max-age=3600",
        },
    )


@router.delete("/{asset_id}", status_code=status.HTTP_204_NO_CONTENT)
def delete_media(
    asset_id: str,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
    require_any_permission(ctx.membership.role, ("rdo:write", "budgets:write", "budget:write"))

    asset = db.execute(
        select(MediaAsset).where(
            MediaAsset.id == asset_id,
            MediaAsset.org_id == ctx.organization.id,
        )
    ).scalar_one_or_none()
    if asset is None:
        raise HTTPException(status_code=404, detail="Arquivo de mídia não encontrado.")

    storage = request.app.state.media_storage
    storage.delete_object(asset.storage_key)
    record_audit(
        db,
        organization_id=ctx.organization.id,
        user_id=ctx.user.id,
        user_email=ctx.user.email,
        action="MEDIA_DELETE",
        resource_type="media_asset",
        resource_id=asset.id,
        details={"filename": asset.filename, "storage_key": asset.storage_key},
        ip_address=ctx.ip_address,
    )
    db.delete(asset)
    db.commit()
