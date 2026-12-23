from datetime import datetime
from uuid import UUID

from pydantic import BaseModel, ConfigDict, Field

MAX_BODY = 10_000


class ExplanationResponse(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: UUID
    document_id: UUID
    section_id: UUID | None
    block_index: int
    char_offset: int
    body: str
    orphaned: bool
    created_at: datetime
    updated_at: datetime


class ExplanationCreateRequest(BaseModel):
    block_index: int = Field(ge=0)
    char_offset: int = Field(ge=0)
    body: str = Field(min_length=1, max_length=MAX_BODY)


class ExplanationUpdateRequest(BaseModel):
    """Any of the three. Sending `block_index` (with `char_offset`) moves the
    explanation, which is how an orphaned one is placed again."""

    block_index: int | None = Field(default=None, ge=0)
    char_offset: int | None = Field(default=None, ge=0)
    body: str | None = Field(default=None, min_length=1, max_length=MAX_BODY)


class ExplanationImageUploadRequest(BaseModel):
    # A plain str, checked in the service, as the feed's image upload does:
    # a Literal would turn "HEIC isn't supported" into a generic 422.
    mime_type: str
    size_bytes: int = Field(ge=1)


class ExplanationImageUploadResponse(BaseModel):
    storage_path: str
    token: str
