import uuid
from datetime import datetime

from sqlalchemy import DateTime, ForeignKey, Index, Integer, String, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Section(Base):
    """One part of a lesson's text: a heading and everything up to the next
    one (see app/sections/derive.py). A smaller unit than the lesson for
    things that belong to a place in it -- which part a question's answer
    comes from, and later the explanations admins add.

    Built from the lesson's current text whenever it is processed, never
    written by hand. A section keeps its id across a text replace as long as
    its heading survives; one whose heading is gone is *retired* rather than
    deleted, so nothing that pointed at it disappears with it.

    Everything that is displayed per lesson (questions, flashcards, notes,
    progress, plans) still belongs to the lesson; a section is an addition.
    """

    __tablename__ = "sections"
    __table_args__ = (Index("ix_sections_document_id_position", "document_id", "position"),)

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("documents.id", ondelete="CASCADE"))
    # Order within the lesson's current text; meaningless once retired.
    position: Mapped[int] = mapped_column(Integer)
    # The heading's text; None for the untitled opening section.
    title: Mapped[str | None] = mapped_column(String, default=None)
    # Matches the section to the same heading in a replaced text.
    key: Mapped[str] = mapped_column(String)
    # The blocks it covers in the current version, end exclusive. None once
    # retired: a retired section has no place in the text any more.
    start_block: Mapped[int | None] = mapped_column(Integer, default=None)
    end_block: Mapped[int | None] = mapped_column(Integer, default=None)
    retired_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
