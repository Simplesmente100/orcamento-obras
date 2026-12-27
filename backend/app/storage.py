"""Armazenamento de mídia S3 / Cloudflare R2 com fallback automático em disco local."""
from __future__ import annotations

import logging
from pathlib import Path
from typing import Any

from .config import Settings

logger = logging.getLogger("orcaobras.storage")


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
