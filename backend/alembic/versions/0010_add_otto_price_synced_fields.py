"""Track last manually updated price pushed directly to OTTO Market.

Revision ID: 0010_otto_price_synced_fields
Revises: 0009_db_index_cleanup
Create Date: 2026-11-30 09:15:00.000000
"""
from typing import Sequence, Union
from alembic import op
import sqlalchemy as sa

revision: str = "0010_otto_price_synced_fields"
down_revision: Union[str, None] = "0009_db_index_cleanup"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.add_column("product_mappings", sa.Column("otto_price_synced_value", sa.String(), nullable=True))
    op.add_column("product_mappings", sa.Column("otto_price_synced_at", sa.DateTime(timezone=True), nullable=True))


def downgrade() -> None:
    op.drop_column("product_mappings", "otto_price_synced_at")
    op.drop_column("product_mappings", "otto_price_synced_value")
