from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.db.session import get_db
from app.documents.dependencies import require_admin
from app.explanations.schemas import (
    ExplanationCreateRequest,
    ExplanationImageUploadRequest,
    ExplanationImageUploadResponse,
    ExplanationResponse,
    ExplanationUpdateRequest,
)
from app.explanations.service import (
    create_explanation,
    create_image_upload_url,
    delete_explanation,
    list_explanations,
    update_explanation,
)
from app.users.constants import Role
from app.users.service import get_or_create_profile

router = APIRouter(prefix="/v1/documents/{document_id}/explanations", tags=["explanations"])


@router.get("", response_model=list[ExplanationResponse])
def read_explanations(
    document_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[ExplanationResponse]:
    # Orphaned explanations wait for an admin to place them again; a learner
    # has nowhere to see them.
    is_admin = get_or_create_profile(db, user).role == Role.ADMIN
    return [
        ExplanationResponse.model_validate(e)
        for e in list_explanations(db, document_id, include_orphaned=is_admin)
    ]


# Before /{explanation_id}, so "image-upload-url" isn't read as an id.
@router.post("/image-upload-url", response_model=ExplanationImageUploadResponse)
def request_image_upload_url(
    document_id: UUID,
    data: ExplanationImageUploadRequest,
    _admin: AuthenticatedUser = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ExplanationImageUploadResponse:
    storage_path, token = create_image_upload_url(db, document_id, data)
    return ExplanationImageUploadResponse(storage_path=storage_path, token=token)


@router.post("", response_model=ExplanationResponse)
def add_explanation(
    document_id: UUID,
    data: ExplanationCreateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ExplanationResponse:
    return ExplanationResponse.model_validate(create_explanation(db, document_id, admin.id, data))


@router.patch("/{explanation_id}", response_model=ExplanationResponse)
def edit_explanation(
    document_id: UUID,
    explanation_id: UUID,
    data: ExplanationUpdateRequest,
    admin: AuthenticatedUser = Depends(require_admin),
    db: Session = Depends(get_db),
) -> ExplanationResponse:
    return ExplanationResponse.model_validate(
        update_explanation(db, document_id, explanation_id, admin.id, data)
    )


@router.delete("/{explanation_id}", status_code=204)
def remove_explanation(
    document_id: UUID,
    explanation_id: UUID,
    _admin: AuthenticatedUser = Depends(require_admin),
    db: Session = Depends(get_db),
) -> Response:
    delete_explanation(db, document_id, explanation_id)
    return Response(status_code=204)
