"""Add ai_model_preset column to users and account_settings

Revision ID: 0012_add_ai_model_preset
Revises: 0011_add_needs_republish
Create Date: 2026-12-01 09:50:00
"""

from alembic import op
import sqlalchemy as sa


revision = "0012_add_ai_model_preset"
down_revision = "0011_add_needs_republish"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.add_column("users", sa.Column("ai_model_preset", sa.String(), nullable=True))
    op.add_column("account_settings", sa.Column("ai_model_preset", sa.String(), nullable=True))


def downgrade() -> None:
    op.drop_column("account_settings", "ai_model_preset")
    op.drop_column("users", "ai_model_preset")
