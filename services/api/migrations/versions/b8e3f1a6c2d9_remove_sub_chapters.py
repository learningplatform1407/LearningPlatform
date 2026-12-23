"""remove sub-chapters: lessons move up into their chapter

The library becomes Book -> Chapter -> Lesson (-> Section). Every lesson
moves into the chapter its sub-chapter belonged to, then the sub-chapters
are dropped:

- `documents.chapter_id` replaces `documents.sub_chapter_id` (FK to
  chapters, SET NULL as before: a lesson with no chapter is Uncategorized).
- Within a chapter, lessons are renumbered in the order they were read
  before: sub-chapter by sub-chapter, and within each the lesson's own order.
- `learning_plans.chapter_ids` replaces `sub_chapter_ids`: each plan records
  the chapters its sub-chapters were in. The plan's lessons and days are
  stored rows and do not change.
- Stored quiz-session filters keep their old `sub_chapter_ids` key: they are
  a record of what was asked, never read back.

The downgrade can't bring back the sub-chapters' titles or grouping. It
gives each chapter one sub-chapter, with the chapter's id and title, and
puts the chapter's lessons in it.

Revision ID: b8e3f1a6c2d9
Revises: 22f720ee303f
Create Date: 2026-12-23 23:30:00.000000

"""

import json
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "b8e3f1a6c2d9"
down_revision: str | Sequence[str] | None = "22f720ee303f"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _as_list(value: Any) -> list[str]:
    # psycopg decodes JSON columns; SQLite hands back the text.
    decoded = json.loads(value) if isinstance(value, str) else value
    return [str(item) for item in decoded or []]


def upgrade() -> None:
    """Upgrade schema."""
    bind = op.get_bind()

    op.add_column("documents", sa.Column("chapter_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_documents_chapter_id_chapters",
        "documents",
        "chapters",
        ["chapter_id"],
        ["id"],
        ondelete="SET NULL",
    )

    # Each lesson, in its chapter, in the order it was read before.
    rows = bind.execute(
        sa.text(
            """
            SELECT d.id, s.chapter_id
            FROM documents d JOIN sub_chapters s ON s.id = d.sub_chapter_id
            ORDER BY s.chapter_id, s.order_index, s.created_at,
                     d.order_index, d.created_at DESC
            """
        )
    ).fetchall()
    position_in_chapter: dict[Any, int] = {}
    for document_id, chapter_id in rows:
        position = position_in_chapter.get(chapter_id, 0)
        position_in_chapter[chapter_id] = position + 1
        bind.execute(
            sa.text("UPDATE documents SET chapter_id = :c, order_index = :o WHERE id = :d"),
            {"c": chapter_id, "o": position, "d": document_id},
        )

    # A plan's chosen sub-chapters become their chapters, in the order chosen.
    chapter_of = {
        str(sub_id): str(chapter_id)
        for sub_id, chapter_id in bind.execute(sa.text("SELECT id, chapter_id FROM sub_chapters"))
    }
    op.add_column(
        "learning_plans",
        sa.Column("chapter_ids", sa.JSON(), nullable=False, server_default="[]"),
    )
    for plan_id, sub_chapter_ids in bind.execute(
        sa.text("SELECT id, sub_chapter_ids FROM learning_plans")
    ).fetchall():
        chapter_ids: list[str] = []
        for sub_id in _as_list(sub_chapter_ids):
            chapter_id = chapter_of.get(sub_id)
            if chapter_id is not None and chapter_id not in chapter_ids:
                chapter_ids.append(chapter_id)
        bind.execute(
            sa.text("UPDATE learning_plans SET chapter_ids = :c WHERE id = :p").bindparams(
                sa.bindparam("c", type_=sa.JSON())
            ),
            {"c": chapter_ids, "p": plan_id},
        )
    op.alter_column("learning_plans", "chapter_ids", server_default=None)
    op.drop_column("learning_plans", "sub_chapter_ids")

    op.drop_constraint("fk_documents_sub_chapter_id_sub_chapters", "documents", type_="foreignkey")
    op.drop_column("documents", "sub_chapter_id")
    op.drop_table("sub_chapters")


def downgrade() -> None:
    """Downgrade schema."""
    bind = op.get_bind()

    op.create_table(
        "sub_chapters",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("chapter_id", sa.Uuid(), nullable=False),
        sa.Column("title", sa.String(), nullable=False),
        sa.Column("order_index", sa.Integer(), nullable=False),
        sa.Column("created_by", sa.Uuid(), nullable=False),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.Column(
            "updated_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(["chapter_id"], ["chapters.id"], ondelete="CASCADE"),
        sa.ForeignKeyConstraint(["created_by"], ["profiles.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    # One sub-chapter per chapter, sharing its id and title.
    bind.execute(
        sa.text(
            """
            INSERT INTO sub_chapters (id, chapter_id, title, order_index, created_by)
            SELECT id, id, title, 0, created_by FROM chapters
            """
        )
    )

    op.add_column("documents", sa.Column("sub_chapter_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_documents_sub_chapter_id_sub_chapters",
        "documents",
        "sub_chapters",
        ["sub_chapter_id"],
        ["id"],
        ondelete="SET NULL",
    )
    bind.execute(sa.text("UPDATE documents SET sub_chapter_id = chapter_id"))

    op.add_column(
        "learning_plans",
        sa.Column("sub_chapter_ids", sa.JSON(), nullable=False, server_default="[]"),
    )
    # The chapter ids are now also the sub-chapter ids.
    bind.execute(sa.text("UPDATE learning_plans SET sub_chapter_ids = chapter_ids"))
    op.alter_column("learning_plans", "sub_chapter_ids", server_default=None)
    op.drop_column("learning_plans", "chapter_ids")

    op.drop_constraint("fk_documents_chapter_id_chapters", "documents", type_="foreignkey")
    op.drop_column("documents", "chapter_id")
