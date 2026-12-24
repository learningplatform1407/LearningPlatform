import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, ForeignKey, UniqueConstraint, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class LessonTextInk(Base):
    """One user's freehand ink on one lesson's Text view.

    The Text view is a fixed sheet (docs/architecture/text-sheet.md): the
    text is laid out at one width and font on every device and scaled to
    the screen, so a stroke can be stored in sheet units and land on the
    same words everywhere.

    Each stroke in `strokes` carries the `block_index` of the paragraph (or
    heading, or image) it was drawn on, and its points are relative to that
    block's top-left corner, in fractions of the sheet's width. Anchoring
    per block means a stroke rides with its paragraph: a small difference in
    line breaks between two devices can't add up down the page, and an
    explanation panel opened above it just moves it down.

    Like page ink, a PUT replaces the whole array. When an admin replaces
    the lesson's text, strokes on unchanged blocks are re-pointed to the
    blocks' new indices and the rest are dropped (app/documents/service.py).
    """

    __tablename__ = "lesson_text_ink"
    __table_args__ = (
        UniqueConstraint("document_id", "user_id", name="uq_lesson_text_ink_document_user"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("documents.id", ondelete="CASCADE"))
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"))
    strokes: Mapped[list[dict[str, Any]]] = mapped_column(JSON, default=list)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
