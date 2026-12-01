"""Add needs_republish flag to product_mappings so edited Published items can be republished via Drip Feed.

Revision ID: 0011_add_needs_republish
Revises: 0010_otto_price_synced_fields
Create Date: 2026-11-30 11:12:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "0011_add_needs_republish"
down_revision: Union[str, None] = "0010_otto_price_synced_fields"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column(
        "product_mappings",
        sa.Column("needs_republish", sa.Boolean(), nullable=False, server_default=sa.text("false")),
    )


def downgrade() -> None:
    op.drop_column("product_mappings", "needs_republish")
