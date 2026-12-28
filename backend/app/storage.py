"""Armazenamento de mídia S3 / Cloudflare R2 com fallback automático em disco local e Presigned PUT (Sprint B2)."""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from fastapi import HTTPException

from .config import Settings

logger = logging.getLogger("orcaobras.storage")


def validate_magic_bytes(data: bytes, declared_mime: str) -> None:
    """Valida a assinatura binária (magic bytes) contra o MIME declarado (JPEG, PNG, WebP, PDF)."""
    mime = (declared_mime or "").split(";")[0].strip().lower()
    if not data:
        raise HTTPException(status_code=400, detail="Arquivo vazio não pode ser enviado.")

    if mime == "image/jpeg":
        if not data.startswith(b"\xff\xd8\xff"):
            raise HTTPException(
                status_code=400,
                detail="Assinatura binária inválida: o arquivo não é um JPEG válido.",
            )
        return

    if mime == "image/png":
        if not data.startswith(b"\x89PNG\r\n\x1a\n"):
            raise HTTPException(
                status_code=400,
                detail="Assinatura binária inválida: o arquivo não é um PNG válido.",
            )
        return

    if mime == "image/webp":
        if not (len(data) >= 12 and data[:4] == b"RIFF" and data[8:12] == b"WEBP"):
            raise HTTPException(
                status_code=400,
                detail="Assinatura binária inválida: o arquivo não é um WebP válido.",
            )
        return

    if mime == "application/pdf":
        if not data.startswith(b"%PDF-"):
            raise HTTPException(
                status_code=400,
                detail="Assinatura binária inválida: o arquivo não é um PDF válido.",
            )
        return

    raise HTTPException(
        status_code=400,
        detail=f"Tipo de arquivo não suportado para validação de assinatura ({mime or 'desconhecido'}).",
    )


class MediaStorage:
    """Abstração de storage para fotos do RDO e anexos com suporte a S3/R2 e disco local."""

    def __init__(self, settings: Settings) -> None:
        self.settings = settings
        self.bucket = settings.s3_bucket
        self.local_dir = Path(settings.media_local_dir)
        self._s3_client: Any | None = None

        if self.bucket:
            try:
                import boto3  # type: ignore

                client_kwargs: dict[str, Any] = {
                    "region_name": settings.s3_region or "auto",
                }
                if settings.s3_endpoint_url:
                    client_kwargs["endpoint_url"] = settings.s3_endpoint_url
                if settings.s3_access_key_id and settings.s3_secret_access_key:
                    client_kwargs["aws_access_key_id"] = settings.s3_access_key_id
                    client_kwargs["aws_secret_access_key"] = settings.s3_secret_access_key
                self._s3_client = boto3.client("s3", **client_kwargs)
            except Exception as exc:  # pragma: no cover
                logger.warning("Falha ao inicializar cliente S3/R2 (%s); usando disco local.", exc)
                self._s3_client = None

        if not self.is_s3:
            self.local_dir.mkdir(parents=True, exist_ok=True)

    @property
    def is_s3(self) -> bool:
        return bool(self.bucket and self._s3_client is not None)

    @property
    def mode(self) -> str:
        return "s3_r2" if self.is_s3 else "local_disk"

    def _local_path(self, storage_key: str) -> Path:
        safe_rel = storage_key.lstrip("/").replace("..", "_")
        target = (self.local_dir / safe_rel).resolve()
        if not str(target).startswith(str(self.local_dir.resolve())):
            raise ValueError("Chave de armazenamento inválida.")
        return target

    def put_object(self, storage_key: str, data: bytes, content_type: str) -> None:
        if self.is_s3:
            self._s3_client.put_object(
                Bucket=self.bucket,
                Key=storage_key,
                Body=data,
                ContentType=content_type,
            )
            return
        target = self._local_path(storage_key)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)

    def head_object(self, storage_key: str) -> int | None:
        if self.is_s3:
            try:
                resp = self._s3_client.head_object(Bucket=self.bucket, Key=storage_key)
                return int(resp.get("ContentLength", 0))
            except Exception:
                return None
        target = self._local_path(storage_key)
        if not target.exists():
            return None
        return target.stat().st_size

    def get_object(self, storage_key: str) -> bytes | None:
        if self.is_s3:
            try:
                resp = self._s3_client.get_object(Bucket=self.bucket, Key=storage_key)
                return resp["Body"].read()
            except Exception:
                return None
        target = self._local_path(storage_key)
        if not target.exists():
            return None
        return target.read_bytes()

    def generate_presigned_put(
        self,
        storage_key: str,
        content_type: str,
        max_bytes: int,
        upload_token: str,
        expires_in: int = 900,
    ) -> dict[str, Any]:
        """Gera URL pré-assinada PUT no S3/R2 ou endpoint local assinado em modo fallback."""
        if self.is_s3:
            params: dict[str, Any] = {
                "Bucket": self.bucket,
                "Key": storage_key,
                "ContentType": content_type,
            }
            url = self._s3_client.generate_presigned_url(
                "put_object",
                Params=params,
                ExpiresIn=expires_in,
                HttpMethod="PUT",
            )
            return {
                "method": "PUT",
                "upload_url": url,
                "headers": {"Content-Type": content_type},
                "max_bytes": max_bytes,
                "expires_in": expires_in,
                "storage_mode": "s3_r2",
            }
        return {
            "method": "PUT",
            "upload_url": f"/api/v1/media/direct-upload/{upload_token}",
            "headers": {"Content-Type": content_type},
            "max_bytes": max_bytes,
            "expires_in": expires_in,
            "storage_mode": "local_disk",
        }

    def get_redirect_url(self, storage_key: str, expires_in: int = 3600) -> str | None:
        if not self.is_s3:
            return None
        if self.settings.s3_public_base_url:
            base = self.settings.s3_public_base_url.rstrip("/")
            return f"{base}/{storage_key.lstrip('/')}"
        try:
            return self._s3_client.generate_presigned_url(
                "get_object",
                Params={"Bucket": self.bucket, "Key": storage_key},
                ExpiresIn=expires_in,
            )
        except Exception:  # pragma: no cover
            return None

    def delete_object(self, storage_key: str) -> None:
        if self.is_s3:
            try:
                self._s3_client.delete_object(Bucket=self.bucket, Key=storage_key)
            except Exception:  # pragma: no cover
                pass
            return
        target = self._local_path(storage_key)
        if target.exists():
            target.unlink(missing_ok=True)
