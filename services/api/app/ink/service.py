import threading
import uuid
from functools import lru_cache

import pymupdf
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.schemas import AuthenticatedUser
from app.common.errors import ApiError
from app.common.mupdf import mupdf_lock
from app.documents.models import LecturePdf
from app.documents.storage import download_object
from app.ink.models import LessonPageInk
from app.ink.schemas import PageHighlight, PageWord
from app.notebook.schemas import Stroke
from app.users.service import get_or_create_profile


def _get_lecture_pdf(db: Session, document_id: uuid.UUID) -> LecturePdf:
    lecture_pdf = db.scalar(select(LecturePdf).where(LecturePdf.document_id == document_id))
    if lecture_pdf is None:
        raise ApiError(404, "not_found", "This lesson has no lecture PDF")
    return lecture_pdf


def get_ink(
    db: Session, document_id: uuid.UUID, page_number: int, user_id: uuid.UUID
) -> tuple[list[Stroke], list[PageHighlight]]:
    lecture_pdf = _get_lecture_pdf(db, document_id)
    ink = db.scalar(
        select(LessonPageInk).where(
            LessonPageInk.lecture_pdf_id == lecture_pdf.id,
            LessonPageInk.page_number == page_number,
            LessonPageInk.user_id == user_id,
        )
    )
    if ink is None:
        return [], []
    return (
        [Stroke.model_validate(stroke) for stroke in ink.strokes],
        [PageHighlight.model_validate(h) for h in ink.highlights or []],
    )


def upsert_ink(
    db: Session,
    document_id: uuid.UUID,
    page_number: int,
    user: AuthenticatedUser,
    strokes: list[Stroke],
    highlights: list[PageHighlight] | None = None,
) -> tuple[list[Stroke], list[PageHighlight]]:
    """Replaces the page's strokes, and its highlights when given -- `None`
    leaves the stored highlights untouched (see LessonPageInkUpdateRequest)."""
    lecture_pdf = _get_lecture_pdf(db, document_id)
    # Bounded only on write. The router already rejects page_number < 1, so
    # this is the half that keeps a client from creating a row per integer it
    # feels like; a read of an out-of-range page just returns [] and costs
    # nothing. Deliberately asymmetric: pymupdf counted this page_count and
    # pdf.js counts its own, and if the two ever disagreed on a real
    # document, refusing the *read* would blank a page the user can see,
    # whereas refusing the write only fails the save.
    if page_number > lecture_pdf.page_count:
        raise ApiError(
            422,
            "page_out_of_range",
            f"This lecture PDF has {lecture_pdf.page_count} pages",
        )
    # A profile row must exist before we can FK ink to it -- same ordering
    # concern app/annotations/service.py::create_annotation already guards
    # against (a user could reach this endpoint before ever calling GET
    # /v1/me, which is what normally creates the profile row).
    profile = get_or_create_profile(db, user)
    ink = db.scalar(
        select(LessonPageInk).where(
            LessonPageInk.lecture_pdf_id == lecture_pdf.id,
            LessonPageInk.page_number == page_number,
            LessonPageInk.user_id == profile.id,
        )
    )
    strokes_data = [stroke.model_dump() for stroke in strokes]
    if ink is None:
        ink = LessonPageInk(
            lecture_pdf_id=lecture_pdf.id,
            page_number=page_number,
            user_id=profile.id,
            strokes=strokes_data,
            highlights=[],
        )
        db.add(ink)
    else:
        ink.strokes = strokes_data
    if highlights is not None:
        ink.highlights = [h.model_dump(mode="json") for h in highlights]
    db.commit()
    return strokes, [PageHighlight.model_validate(h) for h in ink.highlights]


# A lecture PDF never changes under its storage path (a replacement is
# uploaded under a new one), so its bytes can be kept between the page-by-page
# requests of one reading session instead of downloaded for each page.
@lru_cache(maxsize=4)
def _download_lecture_pdf(storage_path: str) -> bytes:
    return download_object(storage_path)


# The cache alone does not stop a stampede. These endpoints are sync, so
# FastAPI runs them in a threadpool, and one screenful of pages arrives as
# several concurrent requests that all miss together: the logs showed the
# same 476KB file being downloaded twice in the same millisecond, and a
# five-page window is five downloads.
#
# One lock for all paths, held across the download. A hit costs an uncontended
# acquire; a miss makes the others wait for the one download and then hit.
# Nothing here is hot enough to want a lock per path.
_download_lock = threading.Lock()


def _lecture_pdf_bytes(storage_path: str) -> bytes:
    with _download_lock:
        return _download_lecture_pdf(storage_path)


def get_page_words(db: Session, document_id: uuid.UUID, page_number: int) -> list[PageWord]:
    """The words on one page of the lesson's lecture PDF, with boxes in page
    units -- what the mobile app marks highlights against, since the page
    image it draws carries no text (the web reads the same from pdf.js). A
    page past the end is empty, for the same reason a read of its ink is."""
    lecture_pdf = _get_lecture_pdf(db, document_id)
    if page_number > lecture_pdf.page_count:
        return []
    # The bytes first, then MuPDF -- in that order, and never both locks at
    # once (app/common/mupdf.py).
    data = _lecture_pdf_bytes(lecture_pdf.storage_path)
    with mupdf_lock, pymupdf.open(stream=data, filetype="pdf") as doc:
        if page_number > doc.page_count:
            return []
        page = doc[page_number - 1]
        # Word boxes come in the unrotated page's space; the rotation matrix
        # turns them into the page as displayed, which `page.rect` measures.
        width, height = page.rect.width, page.rect.height
        words: list[PageWord] = []
        for x0, y0, x1, y1, text, block, line, _ in page.get_text("words", sort=True):
            box = pymupdf.Rect(x0, y0, x1, y1) * page.rotation_matrix
            words.append(
                PageWord(
                    text=text,
                    box=(
                        min(max(box.x0 / width, 0.0), 1.0),
                        min(max(box.y0 / height, 0.0), 1.0),
                        min(max(box.x1 / width, 0.0), 1.0),
                        min(max(box.y1 / height, 0.0), 1.0),
                    ),
                    line=block * 1000 + line,
                )
            )
        return words


# The widths, in pixels, one page of a lecture PDF may be rendered at.
#
# Discrete steps rather than whatever zoom the reader happens to be at, so a
# page image is immutable for a given (lecture PDF, page, width): the client
# can cache it as long as it likes and this process can keep a few in memory.
# A client asks for the smallest step that covers the device pixels it is
# about to fill -- apps/mobile/src/lib/pdf-zoom.ts::pageImageWidth.
#
# The steps are close together on purpose. Overshooting costs the client
# twice -- in bytes and, worse, in the decoded bitmap it holds for every
# mounted page -- and a coarse ladder overshoots badly: a phone that needs
# about 800 pixels across took the 1280 step, which is 324KB and 8MB decoded,
# where the 960 step is 222KB and 4MB and still has a pixel for every pixel
# on screen. Measured on a dense page of text (KB / ms to render):
# 640: 119/18, 960: 222/31, 1280: 324/51, 1600: 447/76, 1920: 578/105.
#
# 1920 is the top step because past it the bytes stop being worth the
# sharpness -- 2560 measured 938KB, and the reader cannot zoom past 3x.
PAGE_IMAGE_WIDTHS = (640, 960, 1280, 1600, 1920)

# JPEG, one format for both kinds of page. PNG is smaller and lossless on a
# page of type (438KB against 578KB at 1920px) but ruinous on a scanned one,
# where the same page measured 2.0MB against 1.3MB -- and a lecture PDF is as
# likely to be scans as type. Quality 80 keeps glyph edges clean at every
# step we serve.
PAGE_IMAGE_MEDIA_TYPE = "image/jpeg"
_PAGE_IMAGE_QUALITY = 80


# Keyed by storage path rather than document, for the same reason
# _lecture_pdf_bytes is: the bytes under a path never change. Twenty-four
# images is the handful a reader has on screen at a time, at a couple of the
# widths -- about 8MB at the sizes actually asked for -- which serves
# scrolling back and forth over a few pages without re-rendering, and is
# small enough not to matter.
@lru_cache(maxsize=24)
def _render_page_image(storage_path: str, page_number: int, width: int) -> bytes | None:
    """One page as JPEG bytes, or None when the file has no such page."""
    # The download first and MuPDF second, each under its own lock and never
    # both at once (app/common/mupdf.py).
    data = _lecture_pdf_bytes(storage_path)
    with mupdf_lock, pymupdf.open(stream=data, filetype="pdf") as doc:
        if page_number > doc.page_count:
            return None
        page = doc[page_number - 1]
        # get_pixmap renders the page as displayed -- rotation included --
        # so the image's aspect is page.rect's, which is also what
        # get_page_words normalises its boxes by. The two therefore agree,
        # and a highlight drawn on the image lands on the words.
        scale = width / page.rect.width
        pixmap = page.get_pixmap(matrix=pymupdf.Matrix(scale, scale))
        image: bytes = pixmap.tobytes("jpg", jpg_quality=_PAGE_IMAGE_QUALITY)
        return image


def page_image_etag(checksum: str, page_number: int, width: int) -> str:
    """Immutable per (file, page, width), so a client that does revalidate
    gets a 304 instead of a re-render."""
    return f'"{checksum}-{page_number}-{width}"'


def get_page_image(
    db: Session, document_id: uuid.UUID, page_number: int, width: int
) -> tuple[bytes, str]:
    """One page of the lesson's lecture PDF as an image, with its ETag.

    This is how mobile draws a page: there is no native PDF renderer on that
    side any more, so the page arrives as an image and the ink and highlights
    are laid over it in the same page coordinates the web uses
    (docs/architecture/mobile-pdf-canvas.md).

    A page past the end is a 404 here, where a read of its words or its ink
    is an empty answer -- there is no empty image to return, and a client
    asking for one is asking for a page that does not exist.
    """
    if width not in PAGE_IMAGE_WIDTHS:
        # Refused rather than snapped to the nearest step: snapping would
        # answer two URLs with the same bytes, and the whole point of a
        # ladder is that one URL means one image, cacheable forever.
        raise ApiError(
            422,
            "unsupported_width",
            f"A page image comes at one of these widths: {', '.join(map(str, PAGE_IMAGE_WIDTHS))}",
        )
    lecture_pdf = _get_lecture_pdf(db, document_id)
    image = (
        _render_page_image(lecture_pdf.storage_path, page_number, width)
        if page_number <= lecture_pdf.page_count
        else None
    )
    if image is None:
        raise ApiError(404, "not_found", f"This lecture PDF has no page {page_number}")
    return image, page_image_etag(lecture_pdf.checksum, page_number, width)
