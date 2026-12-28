"""Sprint B2: normalização de orçamentos (budget_stages, budget_items, budget_revisions) e PK composta em cloud_budgets.

Revision ID: 0004_sprint_b2_budgets_revisions
Revises: 0003_sprint_b1_security_billing
Create Date: 2026-12-28 00:05:00
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0004_sprint_b2_budgets_revisions"
down_revision = "0003_sprint_b1_security_billing"
branch_labels = None
depends_on = None


def upgrade() -> None:
    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        with op.batch_alter_table("cloud_budgets", recreate="always") as batch_op:
            batch_op.create_primary_key("pk_cloud_budgets_org_id", ["organization_id", "id"])
    else:
        op.drop_constraint("cloud_budgets_pkey", "cloud_budgets", type_="primary")
        op.create_primary_key("pk_cloud_budgets_org_id", "cloud_budgets", ["organization_id", "id"])

    op.create_table(
        "budget_stages",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("organization_id", sa.String(length=36), nullable=False),
        sa.Column("budget_id", sa.String(length=120), nullable=False),
        sa.Column("stage_code", sa.String(length=64), nullable=False),
        sa.Column("name", sa.String(length=255), nullable=False),
        sa.Column("total_direct", sa.Numeric(precision=18, scale=4), nullable=False, server_default="0"),
        sa.Column("total_with_bdi", sa.Numeric(precision=18, scale=4), nullable=False, server_default="0"),
        sa.Column("sort_order", sa.Integer(), nullable=False, server_default="0"),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_budget_stages_organization_id", "budget_stages", ["organization_id"], unique=False)
    op.create_index("ix_budget_stages_budget_id", "budget_stages", ["budget_id"], unique=False)
    op.create_index("ix_budget_stages_org_budget", "budget_stages", ["organization_id", "budget_id"], unique=False)

    op.create_table(
        "budget_items",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("organization_id", sa.String(length=36), nullable=False),
        sa.Column("budget_id", sa.String(length=120), nullable=False),
        sa.Column("stage_code", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("item_code", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("source_key", sa.String(length=64), nullable=False, server_default=""),
        sa.Column("reference_key", sa.String(length=128), nullable=False, server_default=""),
        sa.Column("description", sa.Text(), nullable=False, server_default=""),
        sa.Column("unit", sa.String(length=32), nullable=False, server_default=""),
        sa.Column("quantity", sa.Numeric(precision=18, scale=6), nullable=False, server_default="0"),
        sa.Column("unit_price", sa.Numeric(precision=18, scale=6), nullable=False, server_default="0"),
        sa.Column("total_price", sa.Numeric(precision=18, scale=4), nullable=False, server_default="0"),
        sa.Column("price_status", sa.String(length=32), nullable=False, server_default="AVAILABLE"),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_budget_items_organization_id", "budget_items", ["organization_id"], unique=False)
    op.create_index("ix_budget_items_budget_id", "budget_items", ["budget_id"], unique=False)
    op.create_index("ix_budget_items_org_budget", "budget_items", ["organization_id", "budget_id"], unique=False)
    op.create_index("ix_budget_items_org_source", "budget_items", ["organization_id", "source_key"], unique=False)
    op.create_index("ix_budget_items_org_status", "budget_items", ["organization_id", "price_status"], unique=False)

    op.create_table(
        "budget_revisions",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("organization_id", sa.String(length=36), nullable=False),
        sa.Column("budget_id", sa.String(length=120), nullable=False),
        sa.Column("revision_code", sa.String(length=32), nullable=False),
        sa.Column("version", sa.Integer(), nullable=False),
        sa.Column("label", sa.String(length=255), nullable=False, server_default=""),
        sa.Column("notes", sa.Text(), nullable=False, server_default=""),
        sa.Column("total_direct", sa.Numeric(precision=18, scale=4), nullable=False, server_default="0"),
        sa.Column("total_with_bdi", sa.Numeric(precision=18, scale=4), nullable=False, server_default="0"),
        sa.Column("payload_json", sa.Text(), nullable=False),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["organization_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("organization_id", "budget_id", "revision_code", name="uq_budget_revision_code"),
    )
    op.create_index("ix_budget_revisions_organization_id", "budget_revisions", ["organization_id"], unique=False)
    op.create_index("ix_budget_revisions_budget_id", "budget_revisions", ["budget_id"], unique=False)
    op.create_index(
        "ix_budget_revisions_org_budget",
        "budget_revisions",
        ["organization_id", "budget_id", "created_at"],
        unique=False,
    )


def downgrade() -> None:
    op.drop_index("ix_budget_revisions_org_budget", table_name="budget_revisions")
    op.drop_index("ix_budget_revisions_budget_id", table_name="budget_revisions")
    op.drop_index("ix_budget_revisions_organization_id", table_name="budget_revisions")
    op.drop_table("budget_revisions")

    op.drop_index("ix_budget_items_org_status", table_name="budget_items")
    op.drop_index("ix_budget_items_org_source", table_name="budget_items")
    op.drop_index("ix_budget_items_org_budget", table_name="budget_items")
    op.drop_index("ix_budget_items_budget_id", table_name="budget_items")
    op.drop_index("ix_budget_items_organization_id", table_name="budget_items")
    op.drop_table("budget_items")

    op.drop_index("ix_budget_stages_org_budget", table_name="budget_stages")
    op.drop_index("ix_budget_stages_budget_id", table_name="budget_stages")
    op.drop_index("ix_budget_stages_organization_id", table_name="budget_stages")
    op.drop_table("budget_stages")

    bind = op.get_bind()
    if bind.dialect.name == "sqlite":
        with op.batch_alter_table("cloud_budgets", recreate="always") as batch_op:
            batch_op.create_primary_key("pk_cloud_budgets_id", ["id"])
    else:
        op.drop_constraint("pk_cloud_budgets_org_id", "cloud_budgets", type_="primary")
        op.create_primary_key("cloud_budgets_pkey", "cloud_budgets", ["id"])
