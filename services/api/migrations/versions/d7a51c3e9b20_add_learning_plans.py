"""add learning plans

Revision ID: d7a51c3e9b20
Revises: c5e94a2b8d16
Create Date: 2026-12-02 12:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "d7a51c3e9b20"
down_revision: str | Sequence[str] | None = "c5e94a2b8d16"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# Learning plans: a learner's schedule through part of a book
# (docs/architecture/learning-plans.md). New tables only.


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "learning_plans",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("book_id", sa.Uuid(), nullable=False),
        sa.Column("sub_chapter_ids", sa.JSON(), nullable=False),
        sa.Column("start_date", sa.Date(), nullable=False),
        sa.Column("end_date", sa.Date(), nullable=False),
        sa.Column("weekdays", sa.SmallInteger(), nullable=False),
        sa.Column("skip_passed", sa.Boolean(), nullable=False),
        sa.Column("base_daily_minutes", sa.Float(), nullable=False),
        sa.Column("status", sa.String(), nullable=False),
        sa.Column("last_replan_date", sa.Date(), nullable=True),
        sa.Column("last_replan_moved", sa.Integer(), nullable=False),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("finished_at", sa.DateTime(timezone=True), nullable=True),
        sa.CheckConstraint(
            "status IN ('active', 'completed', 'abandoned')", name="ck_learning_plans_status"
        ),
        sa.CheckConstraint("end_date >= start_date", name="ck_learning_plans_dates"),
        sa.CheckConstraint("weekdays > 0 AND weekdays < 128", name="ck_learning_plans_weekdays"),
        sa.ForeignKeyConstraint(["user_id"], ["profiles.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["book_id"], ["books.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index(
        "uq_learning_plans_one_active",
        "learning_plans",
        ["user_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active'"),
    )
    op.create_index(
        "ix_learning_plans_user_id_created_at", "learning_plans", ["user_id", "created_at"]
    )
    op.create_table(
        "learning_plan_lessons",
        sa.Column("plan_id", sa.Uuid(), nullable=False),
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("estimated_minutes", sa.Integer(), nullable=False),
        sa.Column("scheduled_date", sa.Date(), nullable=False),
        sa.Column("done_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("done_source", sa.String(), nullable=True),
        sa.CheckConstraint(
            "done_source IS NULL OR done_source IN ('manual', 'passed')",
            name="ck_learning_plan_lessons_done_source",
        ),
        sa.ForeignKeyConstraint(["plan_id"], ["learning_plans.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["document_id"], ["documents.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("plan_id", "document_id"),
    )
    op.create_index(
        "ix_learning_plan_lessons_document_id", "learning_plan_lessons", ["document_id"]
    )


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_index("ix_learning_plan_lessons_document_id", table_name="learning_plan_lessons")
    op.drop_table("learning_plan_lessons")
    op.drop_index("ix_learning_plans_user_id_created_at", table_name="learning_plans")
    op.drop_index("uq_learning_plans_one_active", table_name="learning_plans")
    op.drop_table("learning_plans")
