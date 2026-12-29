"""Seção 6: sincronização idempotente, metadados de revisão e backups com SHA-256.

Revision ID: 0007_section6_sync_revisions_backup
Revises: 0006_antifraud_trial_7d_premium
Create Date: 2026-12-28 21:15:00.000000
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0007_section6_sync_revisions_backup"
down_revision: Union[str, None] = "0006_antifraud_trial_7d_premium"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("cloud_budgets", sa.Column("updated_by_email", sa.String(length=255), nullable=True))

    op.add_column(
        "budget_revisions",
        sa.Column("source", sa.String(length=32), nullable=False, server_default="MANUAL"),
    )
    op.add_column(
        "budget_revisions",
        sa.Column("summary_json", sa.Text(), nullable=False, server_default="{}"),
    )

    op.create_table(
        "sync_idempotency_keys",
        sa.Column("id", sa.String(length=36), primary_key=True, nullable=False),
        sa.Column(
            "organization_id",
            sa.String(length=36),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("idempotency_key", sa.String(length=128), nullable=False),
        sa.Column("operation", sa.String(length=64), nullable=False),
        sa.Column("resource_id", sa.String(length=120), nullable=True),
        sa.Column("response_status", sa.Integer(), nullable=False, server_default="200"),
        sa.Column("response_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.UniqueConstraint("organization_id", "idempotency_key", name="uq_sync_idempotency_org_key"),
    )
    op.create_index("ix_sync_idempotency_keys_organization_id", "sync_idempotency_keys", ["organization_id"])
    op.create_index("ix_sync_idempotency_org_created", "sync_idempotency_keys", ["organization_id", "created_at"])

    op.create_table(
        "budget_backups",
        sa.Column("id", sa.String(length=36), primary_key=True, nullable=False),
        sa.Column(
            "organization_id",
            sa.String(length=36),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column(
            "created_by",
            sa.String(length=36),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("schema_version", sa.String(length=32), nullable=False, server_default="2.0"),
        sa.Column("label", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("budget_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("sha256_checksum", sa.String(length=64), nullable=False),
        sa.Column("payload_json", sa.Text(), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_budget_backups_organization_id", "budget_backups", ["organization_id"])
    op.create_index("ix_budget_backups_org_created", "budget_backups", ["organization_id", "created_at"])


def downgrade() -> None:
    op.drop_index("ix_budget_backups_org_created", table_name="budget_backups")
    op.drop_index("ix_budget_backups_organization_id", table_name="budget_backups")
    op.drop_table("budget_backups")

    op.drop_index("ix_sync_idempotency_org_created", table_name="sync_idempotency_keys")
    op.drop_index("ix_sync_idempotency_keys_organization_id", table_name="sync_idempotency_keys")
    op.drop_table("sync_idempotency_keys")

    op.drop_column("budget_revisions", "summary_json")
    op.drop_column("budget_revisions", "source")
    op.drop_column("cloud_budgets", "updated_by_email")
