"""lesson explanations: drop `orphaned`, an explanation now goes with its paragraph

Revision ID: e5b1c7d3a9f2
Revises: d7e2b4c9a1f3
Create Date: 2026-12-24

Explanations whose paragraph was removed used to be kept as "orphaned" for an
admin to place again. They are now deleted with the paragraph, so the flag
has nothing left to say. Any row still orphaned is deleted first: it was on
a paragraph that is gone.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "e5b1c7d3a9f2"
down_revision: str | None = "d7e2b4c9a1f3"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.execute("DELETE FROM lesson_explanations WHERE orphaned")
    op.drop_column("lesson_explanations", "orphaned")


def downgrade() -> None:
    op.add_column(
        "lesson_explanations",
        sa.Column("orphaned", sa.Boolean(), server_default="false", nullable=False),
    )
