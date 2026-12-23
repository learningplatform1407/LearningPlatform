import re
import uuid
from typing import Any

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.common.errors import ApiError
from app.documents.models import Document, DocumentVersion
from app.documents.storage import create_signed_upload_url
from app.explanations.models import LessonExplanation
from app.explanations.schemas import (
    ExplanationCreateRequest,
    ExplanationImageUploadRequest,
    ExplanationUpdateRequest,
)
from app.sections.service import section_for_block

# Images live in the private `documents` bucket, next to the images the
# extractor pulled out of the PDF, and are read the same way (signed URLs).
IMAGE_MIME_TYPES = {"image/jpeg": "jpg", "image/png": "png", "image/webp": "webp"}
MAX_IMAGE_BYTES = 5 * 1024 * 1024
IMAGE_LINE = re.compile(r"^!\[[^\]]*\]\(([^)\s]+)\)\s*$")


def image_prefix(document_id: uuid.UUID) -> str:
    return f"explanations/{document_id}/"


def _document_blocks(db: Session, document_id: uuid.UUID) -> list[dict[str, Any]]:
    document = db.get(Document, document_id)
    if document is None:
        raise ApiError(404, "not_found", "Lesson not found")
    version = (
        db.get(DocumentVersion, document.current_version_id)
        if document.current_version_id is not None
        else None
    )
    if version is None or version.status != "ready":
        return []
    return list((version.extracted_content or {}).get("blocks", []))


def _check_anchor(blocks: list[dict[str, Any]], block_index: int, char_offset: int) -> None:
    """An explanation opens under a line of text, so it hangs off a
    paragraph, and off a character that is in it."""
    if block_index >= len(blocks) or blocks[block_index].get("type") != "paragraph":
        raise ApiError(422, "invalid_anchor", "An explanation goes after a line of a paragraph")
    if char_offset > len(blocks[block_index].get("text") or ""):
        raise ApiError(422, "invalid_anchor", "That character isn't in the paragraph")


def _check_images(document_id: uuid.UUID, body: str) -> None:
    """Only images uploaded for this lesson's explanations may be shown."""
    prefix = image_prefix(document_id)
    for line in body.splitlines():
        match = IMAGE_LINE.match(line.strip())
        if match and not match.group(1).startswith(prefix):
            raise ApiError(422, "invalid_image", "That image wasn't uploaded for this lesson")


def list_explanations(
    db: Session, document_id: uuid.UUID, include_orphaned: bool
) -> list[LessonExplanation]:
    _document_blocks(db, document_id)
    query = select(LessonExplanation).where(LessonExplanation.document_id == document_id)
    if not include_orphaned:
        query = query.where(LessonExplanation.orphaned.is_(False))
    query = query.order_by(
        LessonExplanation.block_index, LessonExplanation.char_offset, LessonExplanation.created_at
    )
    return list(db.scalars(query))


def create_explanation(
    db: Session, document_id: uuid.UUID, author: uuid.UUID, data: ExplanationCreateRequest
) -> LessonExplanation:
    blocks = _document_blocks(db, document_id)
    _check_anchor(blocks, data.block_index, data.char_offset)
    _check_images(document_id, data.body)
    explanation = LessonExplanation(
        document_id=document_id,
        section_id=section_for_block(db, document_id, data.block_index),
        block_index=data.block_index,
        char_offset=data.char_offset,
        body=data.body,
        created_by=author,
        updated_by=author,
    )
    db.add(explanation)
    db.commit()
    db.refresh(explanation)
    return explanation


def _get(db: Session, document_id: uuid.UUID, explanation_id: uuid.UUID) -> LessonExplanation:
    explanation = db.get(LessonExplanation, explanation_id)
    if explanation is None or explanation.document_id != document_id:
        raise ApiError(404, "not_found", "Explanation not found")
    return explanation


def update_explanation(
    db: Session,
    document_id: uuid.UUID,
    explanation_id: uuid.UUID,
    author: uuid.UUID,
    data: ExplanationUpdateRequest,
) -> LessonExplanation:
    explanation = _get(db, document_id, explanation_id)
    if data.block_index is not None or data.char_offset is not None:
        block_index = data.block_index if data.block_index is not None else explanation.block_index
        char_offset = data.char_offset if data.char_offset is not None else explanation.char_offset
        _check_anchor(_document_blocks(db, document_id), block_index, char_offset)
        explanation.block_index = block_index
        explanation.char_offset = char_offset
        explanation.section_id = section_for_block(db, document_id, block_index)
        explanation.orphaned = False
    if data.body is not None:
        _check_images(document_id, data.body)
        explanation.body = data.body
    explanation.updated_by = author
    db.commit()
    db.refresh(explanation)
    return explanation


def delete_explanation(db: Session, document_id: uuid.UUID, explanation_id: uuid.UUID) -> None:
    db.delete(_get(db, document_id, explanation_id))
    db.commit()


def create_image_upload_url(
    db: Session, document_id: uuid.UUID, data: ExplanationImageUploadRequest
) -> tuple[str, str]:
    _document_blocks(db, document_id)
    extension = IMAGE_MIME_TYPES.get(data.mime_type)
    if extension is None:
        raise ApiError(
            422, "unsupported_media_type", "Only JPEG, PNG and WebP images are supported"
        )
    if data.size_bytes > MAX_IMAGE_BYTES:
        raise ApiError(422, "file_too_large", "Image exceeds the 5MB upload limit")
    storage_path = f"{image_prefix(document_id)}{uuid.uuid4()}.{extension}"
    return storage_path, create_signed_upload_url(storage_path)


def follow_text_replace(db: Session, document_id: uuid.UUID, moved: dict[int, int]) -> None:
    """After a text replace (and the sections' refresh): each explanation
    follows its paragraph to its new index, or is orphaned when the paragraph
    changed or went away. Doesn't commit."""
    for explanation in db.scalars(
        select(LessonExplanation).where(LessonExplanation.document_id == document_id)
    ):
        if explanation.orphaned:
            continue
        new_index = moved.get(explanation.block_index)
        if new_index is None:
            explanation.orphaned = True
            explanation.section_id = None
            continue
        explanation.block_index = new_index
        explanation.section_id = section_for_block(db, document_id, new_index)
    db.flush()
