"""Adiciona media_assets, org_invitations e password_reset_tokens.

Revision ID: 0002_media_invites_reset
Revises: 0001_initial_schema
Create Date: 2026-12-27 18:35:00
"""
from __future__ import annotations

from alembic import op
import sqlalchemy as sa

revision = "0002_media_invites_reset"
down_revision = "0001_initial_schema"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.create_table(
        "media_assets",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("org_id", sa.String(length=36), nullable=False),
        sa.Column("budget_id", sa.String(length=120), nullable=True),
        sa.Column("rdo_id", sa.String(length=120), nullable=True),
        sa.Column("storage_key", sa.String(length=512), nullable=False),
        sa.Column("filename", sa.String(length=255), nullable=False),
        sa.Column("content_type", sa.String(length=128), nullable=False),
        sa.Column("size_bytes", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.String(length=36), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["org_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
        sa.UniqueConstraint("storage_key", name="uq_media_assets_storage_key"),
    )
    op.create_index("ix_media_assets_org_id", "media_assets", ["org_id"], unique=False)
    op.create_index("ix_media_assets_budget_id", "media_assets", ["budget_id"], unique=False)
    op.create_index("ix_media_assets_rdo_id", "media_assets", ["rdo_id"], unique=False)
    op.create_index("ix_media_assets_org_created", "media_assets", ["org_id", "created_at"], unique=False)

    op.create_table(
        "org_invitations",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("org_id", sa.String(length=36), nullable=False),
        sa.Column("email", sa.String(length=255), nullable=False),
        sa.Column("display_name", sa.String(length=200), nullable=False),
        sa.Column("role", sa.String(length=32), nullable=False),
        sa.Column("token_hash", sa.String(length=128), nullable=False),
        sa.Column("invited_by", sa.String(length=36), nullable=True),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("accepted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["org_id"], ["organizations.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["invited_by"], ["users.id"], ondelete="SET NULL"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_org_invitations_org_id", "org_invitations", ["org_id"], unique=False)
    op.create_index("ix_org_invitations_email", "org_invitations", ["email"], unique=False)
    op.create_index("ix_org_invitations_token_hash", "org_invitations", ["token_hash"], unique=True)
    op.create_index("ix_org_invitations_org_email", "org_invitations", ["org_id", "email"], unique=False)

    op.create_table(
        "password_reset_tokens",
        sa.Column("id", sa.String(length=36), nullable=False),
        sa.Column("user_id", sa.String(length=36), nullable=False),
        sa.Column("token_hash", sa.String(length=128), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.ForeignKeyConstraint(["user_id"], ["users.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_password_reset_tokens_user_id", "password_reset_tokens", ["user_id"], unique=False)
    op.create_index("ix_password_reset_tokens_token_hash", "password_reset_tokens", ["token_hash"], unique=True)


def downgrade() -> None:
    op.drop_index("ix_password_reset_tokens_token_hash", table_name="password_reset_tokens")
    op.drop_index("ix_password_reset_tokens_user_id", table_name="password_reset_tokens")
    op.drop_table("password_reset_tokens")
    op.drop_index("ix_org_invitations_org_email", table_name="org_invitations")
    op.drop_index("ix_org_invitations_token_hash", table_name="org_invitations")
    op.drop_index("ix_org_invitations_email", table_name="org_invitations")
    op.drop_index("ix_org_invitations_org_id", table_name="org_invitations")
    op.drop_table("org_invitations")
    op.drop_index("ix_media_assets_org_created", table_name="media_assets")
    op.drop_index("ix_media_assets_rdo_id", table_name="media_assets")
    op.drop_index("ix_media_assets_budget_id", table_name="media_assets")
    op.drop_index("ix_media_assets_org_id", table_name="media_assets")
    op.drop_table("media_assets")
