"""Rotas de upload, leitura e remoção de mídia do RDO (/api/v1/media/*)."""
from __future__ import annotations

import base64
import re
from uuid import uuid4

from fastapi import APIRouter, Depends, HTTPException, Request, Response, status
from fastapi.responses import RedirectResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..audit import record_audit
from ..deps import AuthContext, get_current_context, get_db
from ..models import MediaAsset

router = APIRouter(prefix="/api/v1/media", tags=["media"])

ALLOWED_MIME_TYPES = {
    "image/jpeg": ".jpg",
    "image/png": ".png",
    "image/webp": ".webp",
    "application/pdf": ".pdf",
}
MAX_MEDIA_BYTES = 10 * 1024 * 1024  # 10 MB

_DATA_URL_RE = re.compile(r"^data:([a-zA-Z0-9/+.-]+);base64,(.+)$", re.DOTALL)


def _sanitize_filename(name: str, default_ext: str) -> str:
    clean = re.sub(r"[^a-zA-Z0-9._-]+", "_", name.strip()).strip("._")
    if not clean:
        clean = f"anexo{default_ext}"
    if "." not in clean:
        clean = f"{clean}{default_ext}"
    return clean[:120]


@router.post("/upload", status_code=status.HTTP_201_CREATED)
async def upload_media(
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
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
        except Exception:
            raise HTTPException(status_code=400, detail="Envie multipart/form-data ou JSON com data_url.")
        data_url = str(body.get("data_url") or "").strip()
        match = _DATA_URL_RE.match(data_url)
        if not match:
            raise HTTPException(status_code=400, detail="data_url inválido. Use formato data:<mime>;base64,<dados>.")
        mime_type = match.group(1).strip().lower()
        try:
            raw_bytes = base64.b64decode(match.group(2), validate=True)
        except Exception:
            raise HTTPException(status_code=400, detail="Conteúdo base64 inválido.")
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

    safe_name = _sanitize_filename(filename, ALLOWED_MIME_TYPES[mime_type])
    asset_id = str(uuid4())
    storage_key = f"orgs/{ctx.organization.id}/{asset_id}_{safe_name}"

    storage = request.app.state.media_storage
    storage.put_object(storage_key, raw_bytes, mime_type)

    asset = MediaAsset(
        id=asset_id,
        org_id=ctx.organization.id,
        budget_id=budget_id,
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
        details={"filename": safe_name, "content_type": mime_type, "size_bytes": size_bytes, "rdo_id": rdo_id},
        ip_address=ctx.ip_address,
    )
    db.commit()

    return {
        "id": asset.id,
        "org_id": asset.org_id,
        "budget_id": asset.budget_id,
        "rdo_id": asset.rdo_id,
        "filename": asset.filename,
        "content_type": asset.content_type,
        "size_bytes": asset.size_bytes,
        "storage_mode": storage.mode,
        "url": f"/api/v1/media/{asset.id}",
        "created_at": asset.created_at.isoformat(),
    }


@router.get("/{asset_id}")
def get_media(
    asset_id: str,
    request: Request,
    ctx: AuthContext = Depends(get_current_context),
    db: Session = Depends(get_db),
):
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
