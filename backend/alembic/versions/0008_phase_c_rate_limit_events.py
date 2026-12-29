"""Fase C: tabela persistente de rate limiting (janela deslizante no Postgres/SQLite).

Revision ID: 0008_phase_c_rate_limit_events
Revises: 0007_section6_sync_revisions_backup
Create Date: 2026-12-28 23:30:00.000000
"""
from __future__ import annotations

from collections.abc import Sequence

import sqlalchemy as sa

from alembic import op

revision: str = "0008_phase_c_rate_limit_events"
down_revision: str | None = "0007_section6_sync_revisions_backup"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if not inspector.has_table("rate_limit_events"):
        op.create_table(
            "rate_limit_events",
            sa.Column("id", sa.Integer(), primary_key=True, autoincrement=True),
            sa.Column("bucket_key", sa.String(length=255), nullable=False),
            sa.Column("created_at_ts", sa.Float(), nullable=False),
        )
        op.create_index(
            "ix_rate_limit_events_key_ts",
            "rate_limit_events",
            ["bucket_key", "created_at_ts"],
            unique=False,
        )


def downgrade() -> None:
    bind = op.get_bind()
    inspector = sa.inspect(bind)
    if inspector.has_table("rate_limit_events"):
        op.drop_index("ix_rate_limit_events_key_ts", table_name="rate_limit_events")
        op.drop_table("rate_limit_events")
