import uuid
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.documents.models import Document, LecturePdf
from app.ink.models import LessonPageInk
from app.main import app
from app.users.models import AccountSettings, Profile


@pytest.fixture
def owner_user() -> AuthenticatedUser:
    return AuthenticatedUser(id=uuid.uuid4(), email="owner@example.com")


@pytest.fixture
def other_user() -> AuthenticatedUser:
    return AuthenticatedUser(id=uuid.uuid4(), email="other@example.com")


@pytest.fixture
def lesson_with_pdf(db_session: Session, owner_user: AuthenticatedUser) -> uuid.UUID:
    db_session.add(Profile(id=owner_user.id, settings=AccountSettings(user_id=owner_user.id)))
    db_session.flush()

    document = Document(title="Test Lecture", created_by=owner_user.id)
    db_session.add(document)
    db_session.flush()

    lecture_pdf = LecturePdf(
        document_id=document.id,
        storage_path="book.pdf",
        mime_type="application/pdf",
        size_bytes=10,
        checksum="abc",
        status="ready",
        # Explicit, because page_number is now bounded by it on write: left
        # to the column's server_default of 1, every test touching page 2+
        # would get a 422.
        page_count=5,
    )
    db_session.add(lecture_pdf)
    db_session.commit()
    return document.id


@pytest.fixture
def lesson_without_pdf(db_session: Session, owner_user: AuthenticatedUser) -> uuid.UUID:
    db_session.merge(Profile(id=owner_user.id, settings=AccountSettings(user_id=owner_user.id)))
    db_session.flush()
    document = Document(title="No PDF Lecture", created_by=owner_user.id)
    db_session.add(document)
    db_session.commit()
    return document.id


def _stroke() -> dict:
    # pressure round-trips through StrokePoint as an explicit None when
    # omitted, not an absent key -- include it so the response comparison
    # is exact.
    return {
        "color": "#1f2937",
        "width": 0.006,
        "points": [
            {"x": 0.1, "y": 0.2, "pressure": None},
            {"x": 0.3, "y": 0.4, "pressure": 0.5},
        ],
    }


def test_ink_requires_auth(client: TestClient, lesson_with_pdf: uuid.UUID) -> None:
    response = client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/ink")
    assert response.status_code == 401


@pytest.mark.parametrize("page_number", [0, -1])
def test_ink_rejects_a_page_below_one(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID, page_number: int
) -> None:
    """Pages are 1-based on both clients, so 0 and negatives are nonsense.

    Unbounded, `page_number` was any integer the client cared to send, each
    one eligible for its own row.
    """
    url = f"/v1/documents/{lesson_with_pdf}/pages/{page_number}/ink"
    assert authed_client.get(url).status_code == 422
    assert authed_client.put(url, json={"strokes": [_stroke()]}).status_code == 422


def test_put_ink_rejects_a_page_past_the_pdfs_page_count(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID, db_session: Session
) -> None:
    url = f"/v1/documents/{lesson_with_pdf}/pages/6/ink"  # fixture PDF has 5
    response = authed_client.put(url, json={"strokes": [_stroke()]})

    assert response.status_code == 422
    assert response.json()["code"] == "page_out_of_range"
    assert db_session.query(LessonPageInk).count() == 0

    # The last real page still works, i.e. the bound is inclusive.
    last_page = authed_client.put(
        f"/v1/documents/{lesson_with_pdf}/pages/5/ink", json={"strokes": [_stroke()]}
    )
    assert last_page.status_code == 200


def test_get_ink_past_the_page_count_is_empty_rather_than_an_error(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    """Reads are deliberately not bounded -- see upsert_ink's comment.

    pymupdf counted `page_count` server-side and pdf.js counts its own; if
    the two ever disagreed on a real document, failing the read would blank a
    page the user can see, while failing the write only refuses the save.
    """
    response = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/99/ink")
    assert response.status_code == 200
    assert response.json() == {"strokes": [], "highlights": []}


def test_get_ink_defaults_to_empty(authed_client: TestClient, lesson_with_pdf: uuid.UUID) -> None:
    response = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/ink")
    assert response.status_code == 200
    assert response.json() == {"strokes": [], "highlights": []}


def test_put_ink_replaces_full_array(authed_client: TestClient, lesson_with_pdf: uuid.UUID) -> None:
    response = authed_client.put(
        f"/v1/documents/{lesson_with_pdf}/pages/1/ink", json={"strokes": [_stroke()]}
    )
    assert response.status_code == 200
    assert response.json()["strokes"] == [_stroke()]

    # A second PUT with fewer strokes fully replaces, it doesn't append.
    response = authed_client.put(
        f"/v1/documents/{lesson_with_pdf}/pages/1/ink", json={"strokes": []}
    )
    assert response.status_code == 200
    assert response.json()["strokes"] == []

    get_response = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/ink")
    assert get_response.json()["strokes"] == []


def test_ink_is_scoped_per_user(
    client: TestClient,
    lesson_with_pdf: uuid.UUID,
    owner_user: AuthenticatedUser,
    other_user: AuthenticatedUser,
) -> None:
    app.dependency_overrides[get_current_user] = lambda: owner_user
    put_response = client.put(
        f"/v1/documents/{lesson_with_pdf}/pages/1/ink", json={"strokes": [_stroke()]}
    )
    assert put_response.status_code == 200

    app.dependency_overrides[get_current_user] = lambda: other_user
    other_get = client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/ink")
    assert other_get.json()["strokes"] == []

    app.dependency_overrides.pop(get_current_user, None)


def test_ink_is_scoped_per_page(authed_client: TestClient, lesson_with_pdf: uuid.UUID) -> None:
    authed_client.put(f"/v1/documents/{lesson_with_pdf}/pages/1/ink", json={"strokes": [_stroke()]})
    page_two = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/2/ink")
    assert page_two.json()["strokes"] == []


def test_ink_404s_when_lesson_has_no_lecture_pdf(
    authed_client: TestClient, lesson_without_pdf: uuid.UUID
) -> None:
    get_response = authed_client.get(f"/v1/documents/{lesson_without_pdf}/pages/1/ink")
    assert get_response.status_code == 404

    put_response = authed_client.put(
        f"/v1/documents/{lesson_without_pdf}/pages/1/ink", json={"strokes": []}
    )
    assert put_response.status_code == 404


def _highlight(color: str = "yellow") -> dict[str, object]:
    return {"color": color, "rects": [[0.1, 0.2, 0.4, 0.23]]}


def test_highlights_round_trip(authed_client: TestClient, lesson_with_pdf: uuid.UUID) -> None:
    url = f"/v1/documents/{lesson_with_pdf}/pages/2/ink"
    response = authed_client.put(url, json={"strokes": [], "highlights": [_highlight("blue")]})
    assert response.status_code == 200
    assert response.json()["highlights"] == [_highlight("blue")]
    assert authed_client.get(url).json()["highlights"] == [_highlight("blue")]


def test_a_strokes_only_save_keeps_existing_highlights(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    """Mobile can't highlight a PDF and only ever sends strokes. Its saves
    must not wipe highlights made on the web."""
    url = f"/v1/documents/{lesson_with_pdf}/pages/1/ink"
    authed_client.put(url, json={"strokes": [], "highlights": [_highlight()]})

    response = authed_client.put(url, json={"strokes": [_stroke()]})

    assert response.json() == {"strokes": [_stroke()], "highlights": [_highlight()]}


def test_an_empty_highlights_list_clears_them(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    url = f"/v1/documents/{lesson_with_pdf}/pages/1/ink"
    authed_client.put(url, json={"strokes": [], "highlights": [_highlight()]})

    response = authed_client.put(url, json={"strokes": [], "highlights": []})

    assert response.json()["highlights"] == []


@pytest.mark.parametrize(
    "rects",
    [[[0.1, 0.2, 1.4, 0.3]], [[-0.1, 0.2, 0.4, 0.3]], [[0.1, 0.2, 0.3]], []],
)
def test_highlight_rects_must_be_on_the_page(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID, rects: list[list[float]]
) -> None:
    url = f"/v1/documents/{lesson_with_pdf}/pages/1/ink"
    response = authed_client.put(
        url, json={"strokes": [], "highlights": [{"color": "yellow", "rects": rects}]}
    )
    assert response.status_code == 422


def _two_line_pdf() -> bytes:
    import pymupdf

    doc = pymupdf.open()
    page = doc.new_page(width=200, height=100)
    page.insert_text((20, 30), "Hello world", fontsize=12)
    page.insert_text((20, 60), "Second line", fontsize=12)
    return doc.tobytes()


def test_page_words_come_with_boxes_in_page_units(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    from app.ink import service

    service._download_lecture_pdf.cache_clear()
    with patch("app.ink.service.download_object", return_value=_two_line_pdf()):
        response = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/words")

    assert response.status_code == 200
    words = response.json()["words"]
    assert [w["text"] for w in words] == ["Hello", "world", "Second", "line"]
    assert all(0 <= v <= 1 for w in words for v in w["box"])
    hello, world, second, _ = words
    # Same printed line, left to right; the next line starts lower down.
    assert hello["line"] == world["line"] != second["line"]
    assert hello["box"][0] < world["box"][0]
    assert second["box"][1] > hello["box"][3]
    # 20pt in on a 200pt page.
    assert hello["box"][0] == pytest.approx(0.1, abs=0.01)


def test_page_words_past_the_page_count_are_empty(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    response = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/6/words")
    assert response.status_code == 200
    assert response.json() == {"words": []}


def test_page_words_404_without_a_lecture_pdf(
    authed_client: TestClient, lesson_without_pdf: uuid.UUID
) -> None:
    response = authed_client.get(f"/v1/documents/{lesson_without_pdf}/pages/1/words")
    assert response.status_code == 404


def test_page_image_is_rendered_at_the_requested_width(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    import pymupdf

    from app.ink import service

    service._download_lecture_pdf.cache_clear()
    service._render_page_image.cache_clear()
    with patch("app.ink.service.download_object", return_value=_two_line_pdf()):
        response = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/image?width=640")

    assert response.status_code == 200
    assert response.headers["content-type"] == "image/jpeg"
    # Decoded rather than trusted: the page is 200x100pt, so 640 across must
    # come back 320 down -- which is what the client lays its ink out against.
    image = pymupdf.Pixmap(response.content)
    assert (image.width, image.height) == (640, 320)


def test_page_image_is_cached_hard_and_revalidates_to_304(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    from app.ink import service

    service._download_lecture_pdf.cache_clear()
    service._render_page_image.cache_clear()
    with patch("app.ink.service.download_object", return_value=_two_line_pdf()):
        first = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/image")
        assert first.status_code == 200
        assert "immutable" in first.headers["cache-control"]

        again = authed_client.get(
            f"/v1/documents/{lesson_with_pdf}/pages/1/image",
            headers={"If-None-Match": first.headers["etag"]},
        )

    assert again.status_code == 304
    assert not again.content


def test_page_image_etag_changes_with_the_width_but_not_the_request(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    from app.ink import service

    service._download_lecture_pdf.cache_clear()
    service._render_page_image.cache_clear()
    with patch("app.ink.service.download_object", return_value=_two_line_pdf()):
        small = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/image?width=640")
        again = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/image?width=640")
        large = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/image?width=1920")

    assert small.headers["etag"] == again.headers["etag"]
    assert small.headers["etag"] != large.headers["etag"]
    assert len(large.content) > len(small.content)


def test_page_image_rejects_a_width_off_the_ladder(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    # Off-ladder widths are refused rather than snapped, so a page image is
    # immutable for a given (file, page, width) and the cache stays small.
    response = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/image?width=1000")
    assert response.status_code == 422


def test_page_image_past_the_page_count_is_a_404(
    authed_client: TestClient, lesson_with_pdf: uuid.UUID
) -> None:
    # Unlike words and ink, which answer empty: there is no empty image.
    response = authed_client.get(f"/v1/documents/{lesson_with_pdf}/pages/6/image")
    assert response.status_code == 404


def test_page_image_404s_without_a_lecture_pdf(
    authed_client: TestClient, lesson_without_pdf: uuid.UUID
) -> None:
    response = authed_client.get(f"/v1/documents/{lesson_without_pdf}/pages/1/image")
    assert response.status_code == 404


def test_page_image_requires_auth(client: TestClient, lesson_with_pdf: uuid.UUID) -> None:
    assert client.get(f"/v1/documents/{lesson_with_pdf}/pages/1/image").status_code == 401


def test_the_pdf_is_downloaded_once_for_concurrent_page_requests() -> None:
    """A screenful of pages arrives as several concurrent requests.

    They are sync endpoints, so FastAPI runs them in a threadpool and they all
    miss the cache together -- which is how the same file came to be
    downloaded once per page.
    """
    import threading
    import time

    from app.ink import service

    service._download_lecture_pdf.cache_clear()
    downloads = 0
    counting = threading.Lock()

    def slow_download(_path: str) -> bytes:
        nonlocal downloads
        with counting:
            downloads += 1
        time.sleep(0.05)  # long enough that the others are certainly waiting
        return _two_line_pdf()

    with patch("app.ink.service.download_object", side_effect=slow_download):
        readers = [
            threading.Thread(target=service._lecture_pdf_bytes, args=("book.pdf",))
            for _ in range(5)
        ]
        for reader in readers:
            reader.start()
        for reader in readers:
            reader.join()

    assert downloads == 1


def test_two_page_renders_never_enter_mupdf_at_once() -> None:
    """PyMuPDF puts MuPDF in single-threaded mode when it is imported.

    These are sync endpoints, so FastAPI runs them in a threadpool and a
    screenful of page images arrives as several threads together; without the
    lock, that is several threads inside a library that has been told it is
    alone.
    """
    import threading
    import time

    import pymupdf

    from app.ink import service

    service._download_lecture_pdf.cache_clear()
    service._render_page_image.cache_clear()
    real_open = pymupdf.open
    counting = threading.Lock()
    inside = 0
    peak = 0

    def tracking_open(*args: object, **kwargs: object) -> object:
        nonlocal inside, peak
        with counting:
            inside += 1
            peak = max(peak, inside)
        # Long enough that an unlocked second thread would certainly overlap.
        time.sleep(0.03)
        try:
            return real_open(*args, **kwargs)
        finally:
            with counting:
                inside -= 1

    with (
        patch("app.ink.service.download_object", return_value=_two_line_pdf()),
        patch("app.ink.service.pymupdf.open", side_effect=tracking_open),
    ):
        renderers = [
            threading.Thread(target=service._render_page_image, args=("book.pdf", page, 640))
            for page in (1, 1, 1, 1)
        ]
        for renderer in renderers:
            renderer.start()
        for renderer in renderers:
            renderer.join()

    assert peak == 1
