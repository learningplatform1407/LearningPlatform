from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, Path, Query, Request, Response
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.db.session import get_db
from app.ink.schemas import LessonPageInkResponse, LessonPageInkUpdateRequest, PageWordsResponse
from app.ink.service import (
    PAGE_IMAGE_MEDIA_TYPE,
    get_ink,
    get_page_image,
    get_page_words,
    upsert_ink,
)

router = APIRouter(prefix="/v1/documents/{document_id}/pages/{page_number}/ink", tags=["ink"])
words_router = APIRouter(
    prefix="/v1/documents/{document_id}/pages/{page_number}/words", tags=["ink"]
)
image_router = APIRouter(
    prefix="/v1/documents/{document_id}/pages/{page_number}/image", tags=["ink"]
)

# 1-based, matching how both clients label pages. Annotated rather than a
# `= Path(...)` default so it stays a required parameter and can keep sitting
# ahead of `data` in update_ink's signature.
#
# Only the lower bound lives here: the upper bound needs the PDF's
# page_count, so it's enforced in app/ink/service.py::upsert_ink -- on write
# only, for the reason documented there.
PageNumber = Annotated[int, Path(ge=1)]


@router.get("", response_model=LessonPageInkResponse)
def read_ink(
    document_id: UUID,
    page_number: PageNumber,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LessonPageInkResponse:
    strokes, highlights = get_ink(db, document_id, page_number, user.id)
    return LessonPageInkResponse(strokes=strokes, highlights=highlights)


@router.put("", response_model=LessonPageInkResponse)
def update_ink(
    document_id: UUID,
    page_number: PageNumber,
    data: LessonPageInkUpdateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> LessonPageInkResponse:
    strokes, highlights = upsert_ink(
        db, document_id, page_number, user, data.strokes, data.highlights
    )
    return LessonPageInkResponse(strokes=strokes, highlights=highlights)


@words_router.get("", response_model=PageWordsResponse)
def read_page_words(
    document_id: UUID,
    page_number: PageNumber,
    _user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> PageWordsResponse:
    return PageWordsResponse(words=get_page_words(db, document_id, page_number))


# One of app/ink/service.py::PAGE_IMAGE_WIDTHS, checked there rather than
# declared as a Literal here: a query parameter arrives as a string, and
# pydantic will not coerce "640" into the literal 640, so every real request
# would have been a 422. The default is the phone's fit-width step, so a URL
# with no width is still a sensible request.
PageImageWidth = Annotated[int, Query()]

# A year, immutable, private. Immutable because a storage path's bytes never
# change and the width is in the URL, so there is nothing to revalidate;
# private because the response is behind a user's token and must not sit in
# a shared cache.
_PAGE_IMAGE_CACHE_CONTROL = "private, max-age=31536000, immutable"


# Spelled out so the OpenAPI document says "this returns an image", which it
# cannot infer from a bare Response.
_IMAGE_RESPONSE: dict[int | str, dict[str, Any]] = {
    200: {"content": {PAGE_IMAGE_MEDIA_TYPE: {"schema": {"type": "string", "format": "binary"}}}}
}


@image_router.get("", response_class=Response, responses=_IMAGE_RESPONSE)
def read_page_image(
    request: Request,
    document_id: UUID,
    page_number: PageNumber,
    width: PageImageWidth = 1280,
    _user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> Response:
    """One page of the lesson's lecture PDF, rendered as an image.

    How mobile draws a lecture page (docs/architecture/mobile-pdf-canvas.md):
    it composites this image with the ink and highlights it already stores in
    page coordinates, exactly as the web composites pdf.js output with SVG.
    """
    image, etag = get_page_image(db, document_id, page_number, width)
    headers = {"Cache-Control": _PAGE_IMAGE_CACHE_CONTROL, "ETag": etag}
    # A client that revalidates anyway is answered without re-encoding.
    if request.headers.get("if-none-match") == etag:
        return Response(status_code=304, headers=headers)
    return Response(content=image, media_type=PAGE_IMAGE_MEDIA_TYPE, headers=headers)
