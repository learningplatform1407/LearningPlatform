"""Keeping a lesson's sections in step with its text, and placing questions
in them.

Sections are derived data: `sync_sections` rebuilds them from the lesson's
current blocks whenever its text is processed (upload and replace). Questions
are placed from their source quotes by `place_questions`, which runs after
every sync and whenever a question is saved.
"""

import uuid
from datetime import UTC, datetime
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.documents.diffing import match_by_hash
from app.documents.models import Document, DocumentVersion
from app.questions.models import Question
from app.sections.derive import block_of_quotes, derive_sections, span_of_block
from app.sections.models import Section


def _current_blocks(db: Session, document_id: uuid.UUID) -> list[dict[str, Any]] | None:
    """The lesson's blocks, or None when it has no ready text."""
    document = db.get(Document, document_id)
    # By id rather than through `current_version`, a view-only relationship
    # that is stale in the moment a text replace has just moved the pointer.
    version = (
        db.get(DocumentVersion, document.current_version_id)
        if document is not None and document.current_version_id is not None
        else None
    )
    if version is None or version.status != "ready":
        return None
    blocks: list[dict[str, Any]] = (version.extracted_content or {}).get("blocks", [])
    return blocks


def active_sections(db: Session, document_id: uuid.UUID) -> list[Section]:
    """The lesson's sections in reading order, retired ones left out."""
    return list(
        db.scalars(
            select(Section)
            .where(Section.document_id == document_id, Section.retired_at.is_(None))
            .order_by(Section.position)
        )
    )


def sync_sections(
    db: Session, document_id: uuid.UUID, blocks: list[dict[str, Any]], *, now: datetime
) -> list[Section]:
    """Brings the lesson's sections in line with `blocks`.

    Existing sections are matched to the new ones by heading, with the same
    shift-tolerant matching annotations use across a text replace
    (`match_by_hash`): a section whose heading is still there keeps its id
    even if it moved, new headings get new sections, and sections whose
    heading is gone are retired. Doesn't commit."""
    spans = derive_sections(blocks)
    existing = active_sections(db, document_id)
    pairs = dict(
        (new_i, old_i)
        for old_i, new_i in match_by_hash(
            [section.key for section in existing], [span.key for span in spans]
        )
    )
    kept = {existing[old_i].id for old_i in pairs.values()}
    result: list[Section] = []
    for position, span in enumerate(spans):
        old_i = pairs.get(position)
        section = existing[old_i] if old_i is not None else Section(document_id=document_id)
        if old_i is None:
            db.add(section)
        section.position = position
        section.title = span.title
        section.key = span.key
        section.start_block = span.start_block
        section.end_block = span.end_block
        result.append(section)
    for section in existing:
        if section.id not in kept:
            section.retired_at = now
            section.start_block = None
            section.end_block = None
    db.flush()
    return result


def section_for_quotes(
    db: Session, document_id: uuid.UUID | None, quotes: list[str]
) -> uuid.UUID | None:
    """The section the first findable quote sits in, or None (no lesson, no
    ready text, no quotes, or none of them found)."""
    if document_id is None or not quotes:
        return None
    blocks = _current_blocks(db, document_id)
    if blocks is None:
        return None
    block = block_of_quotes(blocks, quotes)
    if block is None:
        return None
    return _section_of_block(db, document_id, blocks, block)


def section_for_block(db: Session, document_id: uuid.UUID, block_index: int) -> uuid.UUID | None:
    """The section that block `block_index` of the lesson's text sits in."""
    blocks = _current_blocks(db, document_id)
    if blocks is None:
        return None
    return _section_of_block(db, document_id, blocks, block_index)


def _section_of_block(
    db: Session, document_id: uuid.UUID, blocks: list[dict[str, Any]], block: int
) -> uuid.UUID | None:
    spans = derive_sections(blocks)
    sections = active_sections(db, document_id)
    if len(sections) != len(spans):
        # A lesson whose sections were never built (or are out of step):
        # build them now rather than leave the question unplaced.
        sections = sync_sections(db, document_id, blocks, now=datetime.now(UTC))
    position = span_of_block(spans, block)
    if position is None or position >= len(sections):
        return None
    return sections[position].id


def place_question(db: Session, question: Question) -> None:
    """Sets `question.section_id` from its source quotes. Doesn't commit."""
    question.section_id = section_for_quotes(db, question.document_id, question.source_quotes)


def place_questions(db: Session, document_id: uuid.UUID) -> None:
    """Re-places every question of a lesson, after its sections changed.
    Doesn't commit."""
    for question in db.scalars(select(Question).where(Question.document_id == document_id)):
        place_question(db, question)
    db.flush()


def refresh_lesson_sections(db: Session, document_id: uuid.UUID) -> None:
    """Rebuilds the sections from the lesson's current text and re-places its
    questions. A lesson whose text isn't ready is left as it is. Doesn't
    commit."""
    blocks = _current_blocks(db, document_id)
    if blocks is None:
        return
    sync_sections(db, document_id, blocks, now=datetime.now(UTC))
    place_questions(db, document_id)
