import uuid

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.schemas import AuthenticatedUser
from app.common.errors import ApiError
from app.documents.models import Document
from app.text_ink.models import LessonTextInk
from app.text_ink.schemas import TextStroke
from app.users.service import get_or_create_profile


def _require_document(db: Session, document_id: uuid.UUID) -> None:
    if db.get(Document, document_id) is None:
        raise ApiError(404, "not_found", "Lesson not found")


def get_text_ink(db: Session, document_id: uuid.UUID, user_id: uuid.UUID) -> list[TextStroke]:
    _require_document(db, document_id)
    ink = db.scalar(
        select(LessonTextInk).where(
            LessonTextInk.document_id == document_id, LessonTextInk.user_id == user_id
        )
    )
    if ink is None:
        return []
    return [TextStroke.model_validate(stroke) for stroke in ink.strokes]


def upsert_text_ink(
    db: Session, document_id: uuid.UUID, user: AuthenticatedUser, strokes: list[TextStroke]
) -> list[TextStroke]:
    _require_document(db, document_id)
    # The ink row FKs to profiles, and a user can draw before ever calling
    # GET /v1/me (the same guard as page ink).
    profile = get_or_create_profile(db, user)
    ink = db.scalar(
        select(LessonTextInk).where(
            LessonTextInk.document_id == document_id, LessonTextInk.user_id == profile.id
        )
    )
    data = [stroke.model_dump() for stroke in strokes]
    if ink is None:
        db.add(LessonTextInk(document_id=document_id, user_id=profile.id, strokes=data))
    else:
        ink.strokes = data
    db.commit()
    return strokes


def repoint_text_ink(db: Session, document_id: uuid.UUID, moved: dict[int, int]) -> None:
    """After a text replace: each stroke follows its block to the block's new
    index (`moved`, old -> new, unchanged text blocks only); strokes on a
    block that changed or went away are dropped, as annotations are. Not
    committed here -- part of the replace's transaction."""
    for ink in db.scalars(select(LessonTextInk).where(LessonTextInk.document_id == document_id)):
        kept = []
        for stroke in ink.strokes:
            new_index = moved.get(int(stroke.get("block_index", -1)))
            if new_index is not None:
                kept.append({**stroke, "block_index": new_index})
        ink.strokes = kept
