"""Testes de regressão para proteção da cota gratuita do Neon (N-002 e N-003)."""
from __future__ import annotations

import time
from datetime import timedelta

import pytest
from fastapi import HTTPException
from sqlalchemy import create_engine, select
from sqlalchemy.orm import sessionmaker

from app.models import (
    Base,
    BudgetBackup,
    CloudBudget,
    Organization,
    RateLimitEvent,
    SyncIdempotencyKey,
    utcnow,
)
from app.routers.budgets import (
    compute_org_storage_usage,
    enforce_org_storage_quota,
    prune_expired_idempotency_keys,
)
from app.security import AuthRateLimiter


def _make_session_factory():
    engine = create_engine("sqlite:///:memory:", future=True)
    Base.metadata.create_all(engine)
    return sessionmaker(bind=engine, autoflush=False, autocommit=False)


def test_n002_org_storage_quota_blocks_with_ptbr_message():
    SessionLocal = _make_session_factory()
    with SessionLocal() as db:
        org = Organization(id="org-quota-1", name="Construtora Limite", slug="construtora-limite")
        db.add(org)
        db.add(
            CloudBudget(
                id="b-1",
                organization_id=org.id,
                name="Obra Grande",
                payload_json="x" * 1000,
            )
        )
        db.add(
            BudgetBackup(
                id="bk-1",
                organization_id=org.id,
                created_by=None,
                label="Backup 1",
                budget_count=1,
                sha256_checksum="abc",
                payload_json="y" * 600,
                size_bytes=600,
            )
        )
        db.commit()

        usage = compute_org_storage_usage(db, org.id)
        assert usage["budgets_bytes"] == 1000
        assert usage["backups_bytes"] == 600
        assert usage["total_bytes"] == 1600

        # Teto de backups atingido -> 413 com mensagem em pt-BR preservando cópia local
        with pytest.raises(HTTPException) as exc_bk:
            enforce_org_storage_quota(db, org.id, 500, is_backup=True, max_backup_bytes=1000)
        assert exc_bk.value.status_code == 413
        assert "cópia local" in exc_bk.value.detail

        # Teto total da empresa atingido -> 413
        with pytest.raises(HTTPException) as exc_tot:
            enforce_org_storage_quota(db, org.id, 500, is_backup=False, max_total_bytes=2000)
        assert exc_tot.value.status_code == 413
        assert "Limite de armazenamento na nuvem atingido" in exc_tot.value.detail


def test_n003_prune_expired_idempotency_keys():
    SessionLocal = _make_session_factory()
    with SessionLocal() as db:
        org = Organization(id="org-idemp-1", name="Org Idemp", slug="org-idemp")
        db.add(org)
        old_key = SyncIdempotencyKey(
            organization_id=org.id,
            idempotency_key="old-key",
            operation="sync",
            response_status=200,
            response_json="{}",
            created_at=utcnow() - timedelta(days=10),
        )
        fresh_key = SyncIdempotencyKey(
            organization_id=org.id,
            idempotency_key="fresh-key",
            operation="sync",
            response_status=200,
            response_json="{}",
            created_at=utcnow() - timedelta(days=1),
        )
        db.add_all([old_key, fresh_key])
        db.commit()

        deleted = prune_expired_idempotency_keys(db, ttl_days=7, force=True)
        db.commit()
        assert deleted == 1

        remaining = db.execute(select(SyncIdempotencyKey.idempotency_key)).scalars().all()
        assert remaining == ["fresh-key"]


def test_n003_rate_limit_events_global_24h_cleanup():
    SessionLocal = _make_session_factory()
    now = time.time()
    with SessionLocal() as db:
        db.add(RateLimitEvent(bucket_key="stale-ip:1.2.3.4", created_at_ts=now - 100_000.0))
        db.add(RateLimitEvent(bucket_key="recent-ip:5.6.7.8", created_at_ts=now - 300.0))
        db.commit()

    limiter = AuthRateLimiter(max_requests_per_minute=10, session_factory=SessionLocal)
    limiter.check("active-ip:9.9.9.9")

    with SessionLocal() as db:
        keys = db.execute(select(RateLimitEvent.bucket_key)).scalars().all()
        assert "stale-ip:1.2.3.4" not in keys
        assert "recent-ip:5.6.7.8" in keys
        assert "active-ip:9.9.9.9" in keys
