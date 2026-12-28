"""Antifraude de cadastro, trava de 12 meses (trial_fingerprints) e trial de 7 dias para Premium.

Revision ID: 0006_antifraud_trial_7d_premium
Revises: 0005_sprint_b3_jobs_portal_webhooks
Create Date: 2026-12-28 02:00:00.000000
"""
from __future__ import annotations

from typing import Sequence, Union

import sqlalchemy as sa
from alembic import op

revision: str = "0006_antifraud_trial_7d_premium"
down_revision: Union[str, None] = "0005_sprint_b3_jobs_portal_webhooks"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("users", sa.Column("email_canonical", sa.String(length=255), nullable=True))
    op.add_column("users", sa.Column("cpf_hash", sa.String(length=64), nullable=True))
    op.add_column("users", sa.Column("cpf_masked", sa.String(length=20), nullable=True))
    op.add_column("users", sa.Column("phone_e164", sa.String(length=24), nullable=True))
    op.create_index("ix_users_email_canonical", "users", ["email_canonical"], unique=False)
    op.create_index("ix_users_cpf_hash", "users", ["cpf_hash"], unique=False)

    op.add_column("organizations", sa.Column("trial_ends_at", sa.DateTime(timezone=True), nullable=True))

    op.create_table(
        "trial_fingerprints",
        sa.Column("id", sa.String(length=36), primary_key=True, nullable=False),
        sa.Column(
            "organization_id",
            sa.String(length=36),
            sa.ForeignKey("organizations.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column(
            "user_id",
            sa.String(length=36),
            sa.ForeignKey("users.id", ondelete="SET NULL"),
            nullable=True,
        ),
        sa.Column("email_canonical_hash", sa.String(length=64), nullable=False),
        sa.Column("cpf_hash", sa.String(length=64), nullable=False),
        sa.Column("phone_hash", sa.String(length=64), nullable=False),
        sa.Column("card_fingerprint", sa.String(length=128), nullable=False),
        sa.Column("cardholder_name_hash", sa.String(length=64), nullable=False),
        sa.Column("device_fingerprint_hash", sa.String(length=64), nullable=True),
        sa.Column("card_brand", sa.String(length=32), nullable=True),
        sa.Column("card_last4", sa.String(length=4), nullable=True),
        sa.Column("card_verification_mode", sa.String(length=32), nullable=False, server_default="local_strict"),
        sa.Column("blocked_until", sa.DateTime(timezone=True), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )
    op.create_index("ix_trial_fingerprints_organization_id", "trial_fingerprints", ["organization_id"], unique=False)
    op.create_index("ix_trial_fingerprints_user_id", "trial_fingerprints", ["user_id"], unique=False)
    op.create_index("ix_trial_fp_blocked_until", "trial_fingerprints", ["blocked_until"], unique=False)
    op.create_index("ix_trial_fp_email_hash", "trial_fingerprints", ["email_canonical_hash"], unique=False)
    op.create_index("ix_trial_fp_cpf_hash", "trial_fingerprints", ["cpf_hash"], unique=False)
    op.create_index("ix_trial_fp_phone_hash", "trial_fingerprints", ["phone_hash"], unique=False)
    op.create_index("ix_trial_fp_card_fp", "trial_fingerprints", ["card_fingerprint"], unique=False)
    op.create_index("ix_trial_fp_holder_hash", "trial_fingerprints", ["cardholder_name_hash"], unique=False)
    op.create_index("ix_trial_fp_device_hash", "trial_fingerprints", ["device_fingerprint_hash"], unique=False)


def downgrade() -> None:
    op.drop_index("ix_trial_fp_device_hash", table_name="trial_fingerprints")
    op.drop_index("ix_trial_fp_holder_hash", table_name="trial_fingerprints")
    op.drop_index("ix_trial_fp_card_fp", table_name="trial_fingerprints")
    op.drop_index("ix_trial_fp_phone_hash", table_name="trial_fingerprints")
    op.drop_index("ix_trial_fp_cpf_hash", table_name="trial_fingerprints")
    op.drop_index("ix_trial_fp_email_hash", table_name="trial_fingerprints")
    op.drop_index("ix_trial_fp_blocked_until", table_name="trial_fingerprints")
    op.drop_index("ix_trial_fingerprints_user_id", table_name="trial_fingerprints")
    op.drop_index("ix_trial_fingerprints_organization_id", table_name="trial_fingerprints")
    op.drop_table("trial_fingerprints")

    op.drop_column("organizations", "trial_ends_at")

    op.drop_index("ix_users_cpf_hash", table_name="users")
    op.drop_index("ix_users_email_canonical", table_name="users")
    op.drop_column("users", "phone_e164")
    op.drop_column("users", "cpf_masked")
    op.drop_column("users", "cpf_hash")
    op.drop_column("users", "email_canonical")
