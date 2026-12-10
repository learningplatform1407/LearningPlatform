"""learning plans can be named

Revision ID: f2c6d8e14b37
Revises: e3b8c41d7a52
Create Date: 2026-12-10 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "f2c6d8e14b37"
down_revision: str | Sequence[str] | None = "e3b8c41d7a52"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The learner's own title for a plan; without one, the apps name it by its
# books. A new nullable column, so existing plans stay unnamed.


def upgrade() -> None:
    """Upgrade schema."""
    op.add_column("learning_plans", sa.Column("name", sa.String(), nullable=True))


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_column("learning_plans", "name")
