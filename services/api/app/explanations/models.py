import uuid
from datetime import datetime

from sqlalchemy import Boolean, DateTime, ForeignKey, Integer, Text, func
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class LessonExplanation(Base):
    """An admin's explanation of one line of a lesson's text
    (docs/architecture/explanations.md).

    Anchored to a paragraph (`block_index`) and a character in it
    (`char_offset`): the explanation opens under the line that holds that
    character. A character rather than a line number, because each app lays
    the paragraph out itself and finds "the line with this letter" in its
    own layout -- the same line on the fixed Text sheet.

    `section_id` is the section the paragraph is in, kept in step with the
    text (SET NULL, since sections are retired rather than deleted). When an
    admin replaces the text, an explanation on an unchanged paragraph follows
    it; one whose paragraph changed or went away is `orphaned`: kept, shown
    only to admins, until one of them places it again.
    """

    __tablename__ = "lesson_explanations"

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), index=True
    )
    section_id: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("sections.id", ondelete="SET NULL")
    )
    block_index: Mapped[int] = mapped_column(Integer)
    char_offset: Mapped[int] = mapped_column(Integer)
    # Paragraphs, **bold**, "- " bullets and ![](path) images, one per line
    # (parseExplanation in @lp/ui renders it on both apps).
    body: Mapped[str] = mapped_column(Text)
    orphaned: Mapped[bool] = mapped_column(Boolean, default=False, server_default="false")
    created_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("profiles.id", ondelete="SET NULL")
    )
    updated_by: Mapped[uuid.UUID | None] = mapped_column(
        ForeignKey("profiles.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True), server_default=func.now())
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now()
    )
