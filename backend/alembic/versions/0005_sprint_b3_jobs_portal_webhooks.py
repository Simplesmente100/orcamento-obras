"""Sprint B3: background_jobs, portal_links e outbound_webhooks.

Revision ID: 0005_sprint_b3_jobs_portal_webhooks
Revises: 0004_sprint_b2_budgets_revisions
Create Date: 2026-12-28 00:15:00.000000
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0005_sprint_b3_jobs_portal_webhooks"
down_revision: Union[str, None] = "0004_sprint_b2_budgets_revisions"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "background_jobs",
        sa.Column("id", sa.String(length=36), primary_key=True, nullable=False),
        sa.Column(
            "organization_id",
            sa.String(length=36),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("job_type", sa.String(length=64), nullable=False),
        sa.Column("status", sa.String(length=32), nullable=False, server_default="PENDING"),
        sa.Column("payload_json", sa.Text(), nullable=False, server_default="{}"),
        sa.Column("result_json", sa.Text(), nullable=True),
        sa.Column(
            "result_media_id",
            sa.String(length=36),
            sa.ForeignKey("media_assets.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("error_message", sa.Text(), nullable=True),
        sa.Column("attempts", sa.Integer(), nullable=False, server_default="0"),
        sa.Column(
            "created_by",
            sa.String(length=36),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.create_index("ix_background_jobs_organization_id", "background_jobs", ["organization_id"])
    op.create_index("ix_background_jobs_job_type", "background_jobs", ["job_type"])
    op.create_index("ix_background_jobs_status", "background_jobs", ["status"])
    op.create_index("ix_background_jobs_org_created", "background_jobs", ["organization_id", "created_at"])

    op.create_table(
        "portal_links",
        sa.Column("id", sa.String(length=36), primary_key=True, nullable=False),
        sa.Column(
            "organization_id",
            sa.String(length=36),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("budget_id", sa.String(length=120), nullable=False),
        sa.Column("token", sa.String(length=64), nullable=False),
        sa.Column("title", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("hide_internal_costs", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column("password_hash", sa.String(length=255), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("views_count", sa.Integer(), nullable=False, server_default="0"),
        sa.Column("last_viewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_by",
            sa.String(length=36),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_portal_links_organization_id", "portal_links", ["organization_id"])
    op.create_index("ix_portal_links_budget_id", "portal_links", ["budget_id"])
    op.create_index("ix_portal_links_token", "portal_links", ["token"], unique=True)
    op.create_index("ix_portal_links_org_budget", "portal_links", ["organization_id", "budget_id", "created_at"])

    op.create_table(
        "outbound_webhooks",
        sa.Column("id", sa.String(length=36), primary_key=True, nullable=False),
        sa.Column(
            "organization_id",
            sa.String(length=36),
            sa.ForeignKey("organizations.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("url", sa.String(length=1024), nullable=False),
        sa.Column("secret", sa.String(length=255), nullable=False),
        sa.Column("events_csv", sa.String(length=512), nullable=False, server_default="*"),
        sa.Column("active", sa.Boolean(), nullable=False, server_default=sa.text("true")),
        sa.Column(
            "created_by",
            sa.String(length=36),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_outbound_webhooks_organization_id", "outbound_webhooks", ["organization_id"])
    op.create_index("ix_outbound_webhooks_org_active", "outbound_webhooks", ["organization_id", "active"])


def downgrade() -> None:
    op.drop_index("ix_outbound_webhooks_org_active", table_name="outbound_webhooks")
    op.drop_index("ix_outbound_webhooks_organization_id", table_name="outbound_webhooks")
    op.drop_table("outbound_webhooks")

    op.drop_index("ix_portal_links_org_budget", table_name="portal_links")
    op.drop_index("ix_portal_links_token", table_name="portal_links")
    op.drop_index("ix_portal_links_budget_id", table_name="portal_links")
    op.drop_index("ix_portal_links_organization_id", table_name="portal_links")
    op.drop_table("portal_links")

    op.drop_index("ix_background_jobs_org_created", table_name="background_jobs")
    op.drop_index("ix_background_jobs_status", table_name="background_jobs")
    op.drop_index("ix_background_jobs_job_type", table_name="background_jobs")
    op.drop_index("ix_background_jobs_organization_id", table_name="background_jobs")
    op.drop_table("background_jobs")
