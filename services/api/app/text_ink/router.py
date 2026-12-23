from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.db.session import get_db
from app.text_ink.schemas import LessonTextInkResponse, LessonTextInkUpdateRequest
from app.text_ink.service import get_text_ink, upsert_text_ink

router = APIRouter(prefix="/v1/documents/{document_id}/text-ink", tags=["ink"])


@router.get("", response_model=LessonTextInkResponse)
def read_text_ink(
    document_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LessonTextInkResponse:
    return LessonTextInkResponse(strokes=get_text_ink(db, document_id, user.id))


@router.put("", response_model=LessonTextInkResponse)
def update_text_ink(
    document_id: UUID,
    data: LessonTextInkUpdateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LessonTextInkResponse:
    return LessonTextInkResponse(strokes=upsert_text_ink(db, document_id, user, data.strokes))
