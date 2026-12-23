from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field


class DocumentVersionResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    status: str
    error_message: str | None
    extracted_content: dict[str, Any] | None
    created_at: datetime


class ChapterSummary(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    book_id: UUID
    title: str


class LecturePdfResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    status: str
    error_message: str | None
    storage_path: str
    page_count: int


class SectionResponse(BaseModel):
    """One part of the lesson's text (app/sections): a heading and the blocks
    up to the next one. `title` is None for the untitled opening section."""

    model_config = ConfigDict(from_attributes=True)

    id: UUID
    position: int
    title: str | None
    start_block: int
    end_block: int


class DocumentResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    title: str
    created_by: UUID
    created_at: datetime
    updated_at: datetime
    current_version: DocumentVersionResponse | None
    # Where the lesson sits in the library; None for an uncategorized lesson.
    chapter: ChapterSummary | None = None
    lecture_pdf: LecturePdfResponse | None = None
    # The lesson's sections in reading order; empty until its text is ready.
    sections: list[SectionResponse] = Field(default_factory=list)


class DocumentSummaryResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    title: str
    created_at: datetime
    status: str | None


class UploadUrlRequest(BaseModel):
    filename: str
    mime_type: Literal["application/pdf"]
    size_bytes: int


class UploadUrlResponse(BaseModel):
    storage_path: str
    token: str


class DocumentCreateRequest(BaseModel):
    title: str
    storage_path: str
    mime_type: Literal["application/pdf"]
    size_bytes: int
    checksum: str
    chapter_id: UUID | None = None


class ReplaceLectureTextRequest(BaseModel):
    storage_path: str
    mime_type: Literal["application/pdf"]
    size_bytes: int
    checksum: str


class UpsertLecturePdfRequest(BaseModel):
    storage_path: str
    mime_type: Literal["application/pdf"]
    size_bytes: int
    checksum: str


class RecentLessonResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    title: str
    created_at: datetime
    status: str | None
    last_viewed_at: datetime


# QuizResponse is gone with the `quizzes` table. FlashcardResponse moved to
# app/flashcards/schemas.py, where it carries the scope/status/is_mine fields
# the real feature needs.
