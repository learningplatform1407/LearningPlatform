"""sections: the parts of a lesson's text, and where a question comes from

Adds `sections` (one per heading in a lesson's text, plus an untitled one for
any text before the first heading) and `questions.section_id`, then fills
both in for the lessons and questions that already exist.

Revision ID: 22f720ee303f
Revises: a4c7e2b91d58
Create Date: 2026-12-23 18:00:00.000000

"""

import hashlib
import json
import uuid
from collections.abc import Sequence
from typing import Any

import sqlalchemy as sa
from alembic import op

# revision identifiers, used by Alembic.
revision: str = "22f720ee303f"
down_revision: str | Sequence[str] | None = "a4c7e2b91d58"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# The backfill is a frozen copy of app/sections/derive.py as it is today: a
# migration must keep producing the same result after the app code moves on.
OPENING_SECTION_KEY = "__opening__"


def _normalise(text: str) -> str:
    return " ".join(text.split())


def _spans(blocks: list[dict[str, Any]]) -> list[tuple[str | None, str, int, int]]:
    """(title, key, start_block, end_block) per section, in order."""
    if not blocks:
        return []
    starts: list[tuple[int, str | None, str]] = []
    for index, block in enumerate(blocks):
        text = _normalise(block.get("text") or "")
        if block.get("type") == "heading" and text:
            starts.append((index, text, hashlib.sha256(text.encode()).hexdigest()))
    if not starts or starts[0][0] > 0:
        starts.insert(0, (0, None, OPENING_SECTION_KEY))
    return [
        (title, key, start, starts[i + 1][0] if i + 1 < len(starts) else len(blocks))
        for i, (start, title, key) in enumerate(starts)
    ]


def _block_of_quotes(blocks: list[dict[str, Any]], quotes: list[str]) -> int | None:
    texts = [_normalise(block.get("text") or "") for block in blocks]
    for quote in quotes:
        wanted = _normalise(quote)
        if wanted:
            for index, text in enumerate(texts):
                if wanted in text:
                    return index
    return None


def _as_json(value: Any) -> Any:
    # psycopg returns JSON columns decoded; SQLite (should anyone run this
    # there) returns the text.
    return json.loads(value) if isinstance(value, str) else value


def upgrade() -> None:
    """Upgrade schema."""
    op.create_table(
        "sections",
        sa.Column("id", sa.Uuid(), nullable=False),
        sa.Column("document_id", sa.Uuid(), nullable=False),
        sa.Column("position", sa.Integer(), nullable=False),
        sa.Column("title", sa.String(), nullable=True),
        sa.Column("key", sa.String(), nullable=False),
        sa.Column("start_block", sa.Integer(), nullable=True),
        sa.Column("end_block", sa.Integer(), nullable=True),
        sa.Column("retired_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column(
            "created_at", sa.DateTime(timezone=True), server_default=sa.func.now(), nullable=False
        ),
        sa.ForeignKeyConstraint(["document_id"], ["documents.id"], ondelete="CASCADE"),
        sa.PrimaryKeyConstraint("id"),
    )
    op.create_index("ix_sections_document_id_position", "sections", ["document_id", "position"])
    op.add_column("questions", sa.Column("section_id", sa.Uuid(), nullable=True))
    op.create_foreign_key(
        "fk_questions_section_id_sections",
        "questions",
        "sections",
        ["section_id"],
        ["id"],
        ondelete="SET NULL",
    )

    # Backfill: every lesson with ready text gets its sections, and every
    # question with quotes the section its first findable quote is in.
    bind = op.get_bind()
    lessons = bind.execute(
        sa.text(
            """
            SELECT d.id, v.extracted_content
            FROM documents d JOIN document_versions v ON v.id = d.current_version_id
            WHERE v.status = 'ready'
            """
        )
    ).fetchall()
    sections_table = sa.table(
        "sections",
        sa.column("id", sa.Uuid()),
        sa.column("document_id", sa.Uuid()),
        sa.column("position", sa.Integer()),
        sa.column("title", sa.String()),
        sa.column("key", sa.String()),
        sa.column("start_block", sa.Integer()),
        sa.column("end_block", sa.Integer()),
    )
    blocks_by_lesson: dict[Any, list[dict[str, Any]]] = {}
    section_ids: dict[Any, list[tuple[uuid.UUID, int, int]]] = {}
    rows: list[dict[str, Any]] = []
    for document_id, content in lessons:
        blocks = (_as_json(content) or {}).get("blocks", [])
        blocks_by_lesson[document_id] = blocks
        for position, (title, key, start, end) in enumerate(_spans(blocks)):
            section_id = uuid.uuid4()
            section_ids.setdefault(document_id, []).append((section_id, start, end))
            rows.append(
                {
                    "id": section_id,
                    "document_id": document_id,
                    "position": position,
                    "title": title,
                    "key": key,
                    "start_block": start,
                    "end_block": end,
                }
            )
    if rows:
        op.bulk_insert(sections_table, rows)

    questions = bind.execute(
        sa.text(
            "SELECT id, document_id, source_quotes FROM questions WHERE document_id IS NOT NULL"
        )
    ).fetchall()
    for question_id, document_id, quotes in questions:
        blocks = blocks_by_lesson.get(document_id)
        if not blocks:
            continue
        block = _block_of_quotes(blocks, _as_json(quotes) or [])
        if block is None:
            continue
        for section_id, start, end in section_ids.get(document_id, []):
            if start <= block < end:
                bind.execute(
                    sa.text("UPDATE questions SET section_id = :s WHERE id = :q"),
                    {"s": section_id, "q": question_id},
                )
                break


def downgrade() -> None:
    """Downgrade schema."""
    op.drop_constraint("fk_questions_section_id_sections", "questions", type_="foreignkey")
    op.drop_column("questions", "section_id")
    op.drop_index("ix_sections_document_id_position", table_name="sections")
    op.drop_table("sections")
