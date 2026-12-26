"""plan today: re-estimated plans, and questions to repeat

Revision ID: a4c2e8f6b1d9
Revises: e5b1c7d3a9f2
Create Date: 2026-12-25

- `learning_plans.estimate_version`: which time estimate a plan's lessons
  were measured with. Existing plans are version 1 and are re-estimated the
  next time they're read.
- `question_progress.missed` and `.correct_streak`: a question to repeat is
  one the learner missed and hasn't since got right twice in a row. Only the
  latest outcome was kept before, so existing rows are seeded from it: a
  latest answer that wasn't correct is missed; a correct one starts a streak
  of one.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "a4c2e8f6b1d9"
down_revision: str | None = "e5b1c7d3a9f2"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "learning_plans",
        sa.Column("estimate_version", sa.Integer(), server_default="1", nullable=False),
    )
    op.add_column(
        "question_progress",
        sa.Column("missed", sa.Boolean(), server_default="false", nullable=False),
    )
    op.add_column(
        "question_progress",
        sa.Column("correct_streak", sa.Integer(), server_default="0", nullable=False),
    )
    op.execute(
        "UPDATE question_progress SET missed = (outcome <> 'correct'), "
        "correct_streak = CASE WHEN outcome = 'correct' THEN 1 ELSE 0 END"
    )


def downgrade() -> None:
    op.drop_column("question_progress", "correct_streak")
    op.drop_column("question_progress", "missed")
    op.drop_column("learning_plans", "estimate_version")
