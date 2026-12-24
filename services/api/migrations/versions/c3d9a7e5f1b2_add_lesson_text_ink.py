"""lesson text ink: drawings on the Text view's fixed sheet

One row per lesson per user, the whole stroke array as JSON (each stroke
anchored to a block of the lesson's text), like `lesson_page_ink` is for
PDF pages.

Revision ID: c3d9a7e5f1b2
Revises: b8e3f1a6c2d9
Create Date: 2026-12-24 10:00:00.000000

"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "c3d9a7e5f1b2"
down_revision: str | None = "b8e3f1a6c2d9"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "lesson_text_ink",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column("user_id", sa.Uuid(), nullable=False),
        sa.Column("strokes", sa.JSON(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(
            ["document_id"],
            ["documents.id"],
            name="fk_lesson_text_ink_document_id_documents",
            ondelete="CASCADE",
        ),
        sa.ForeignKeyConstraint(
            ["user_id"],
            ["profiles.id"],
            name="fk_lesson_text_ink_user_id_profiles",
            ondelete="CASCADE",
        ),
        sa.PrimaryKeyConstraint("id", name="pk_lesson_text_ink"),
        sa.UniqueConstraint("document_id", "user_id", name="uq_lesson_text_ink_document_user"),
    )


def downgrade() -> None:
    op.drop_table("lesson_text_ink")
