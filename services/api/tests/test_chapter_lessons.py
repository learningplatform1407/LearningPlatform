"""Lessons sit directly in a chapter (the sub-chapter level is gone)."""

import hashlib
from unittest.mock import patch
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.main import app
from app.users.models import AccountSettings, Profile


@pytest.fixture
def admin_user() -> AuthenticatedUser:
    return AuthenticatedUser(id=UUID(int=1), email="admin@example.com")


@pytest.fixture
def admin_client(
    client: TestClient, admin_user: AuthenticatedUser, db_session: Session
) -> TestClient:
    db_session.add(
        Profile(id=admin_user.id, role="admin", settings=AccountSettings(user_id=admin_user.id))
    )
    db_session.commit()

    app.dependency_overrides[get_current_user] = lambda: admin_user
    yield client
    app.dependency_overrides.pop(get_current_user, None)


@pytest.fixture
def chapter_id(client: TestClient, admin_user: AuthenticatedUser, db_session: Session) -> str:
    # Deliberately does *not* depend on `admin_client` — that fixture only
    # pops its `get_current_user` override at test teardown, which would
    # leak admin auth into any later request in the same test (including
    # ones made via the plain `client`/`authed_client` fixtures) that's
    # meant to exercise the unauthenticated/non-admin path.
    # Idempotent — a test combining this with `admin_client` (which inserts
    # the same profile) would otherwise hit a UNIQUE constraint violation.
    if db_session.get(Profile, admin_user.id) is None:
        db_session.add(
            Profile(id=admin_user.id, role="admin", settings=AccountSettings(user_id=admin_user.id))
        )
        db_session.commit()
    previous_override = app.dependency_overrides.get(get_current_user)
    app.dependency_overrides[get_current_user] = lambda: admin_user
    book_id = client.post("/v1/books", json={"title": "Book One"}).json()["id"]
    response = client.post(f"/v1/books/{book_id}/chapters", json={"title": "Chapter One"})
    if previous_override is not None:
        app.dependency_overrides[get_current_user] = previous_override
    else:
        app.dependency_overrides.pop(get_current_user, None)
    return response.json()["id"]  # type: ignore[no-any-return]


def _create_document(admin_client: TestClient, title: str, chapter_id: str | None = None) -> str:
    fake_pdf_bytes = b"%PDF-1.4 fake"
    checksum = hashlib.sha256(fake_pdf_bytes).hexdigest()
    payload = {
        "title": title,
        "storage_path": f"{title}.pdf",
        "mime_type": "application/pdf",
        "size_bytes": len(fake_pdf_bytes),
        "checksum": checksum,
    }
    if chapter_id is not None:
        payload["chapter_id"] = chapter_id

    with (
        patch("app.documents.service.download_object", return_value=fake_pdf_bytes),
        patch("app.documents.service.extract_pdf", return_value=[]),
    ):
        response = admin_client.post("/v1/documents", json=payload)
    assert response.status_code == 200
    return response.json()["id"]  # type: ignore[no-any-return]


def _other_chapter(admin_client: TestClient) -> str:
    """A second chapter in the same book as the `chapter_id` fixture's."""
    books = admin_client.get("/v1/books").json()
    return admin_client.post(  # type: ignore[no-any-return]
        f"/v1/books/{books[0]['id']}/chapters", json={"title": "Chapter Two"}
    ).json()["id"]


def test_chapter_lesson_count_reflects_assigned_documents(
    admin_client: TestClient, chapter_id: str
) -> None:
    _create_document(admin_client, "Lesson 1", chapter_id=chapter_id)
    _create_document(admin_client, "Lesson 2", chapter_id=chapter_id)
    _create_document(admin_client, "Uncategorized lesson")

    books = admin_client.get("/v1/books").json()
    chapters = admin_client.get(f"/v1/books/{books[0]['id']}/chapters").json()
    assert chapters[0]["lesson_count"] == 2


def test_new_lessons_go_to_the_end_of_their_chapter(
    admin_client: TestClient, chapter_id: str
) -> None:
    first = _create_document(admin_client, "First", chapter_id=chapter_id)
    second = _create_document(admin_client, "Second", chapter_id=chapter_id)

    ids = [doc["id"] for doc in admin_client.get(f"/v1/documents?chapter_id={chapter_id}").json()]
    assert ids == [first, second]


def test_list_documents_filtered_by_chapter(admin_client: TestClient, chapter_id: str) -> None:
    other_chapter_id = _other_chapter(admin_client)
    lesson_here = _create_document(admin_client, "Here", chapter_id=chapter_id)
    _create_document(admin_client, "Elsewhere", chapter_id=other_chapter_id)

    response = admin_client.get(f"/v1/documents?chapter_id={chapter_id}")
    assert response.status_code == 200
    assert [doc["id"] for doc in response.json()] == [lesson_here]


def test_list_documents_uncategorized_bucket(admin_client: TestClient, chapter_id: str) -> None:
    _create_document(admin_client, "In a chapter", chapter_id=chapter_id)
    uncategorized_lesson = _create_document(admin_client, "No chapter yet")

    response = admin_client.get("/v1/documents?chapter_id=none")
    assert response.status_code == 200
    assert [doc["id"] for doc in response.json()] == [uncategorized_lesson]


def test_list_documents_invalid_chapter_id_rejected(admin_client: TestClient) -> None:
    response = admin_client.get("/v1/documents?chapter_id=not-a-uuid")
    assert response.status_code == 422


def test_document_response_includes_the_chapter_breadcrumb(
    admin_client: TestClient, chapter_id: str
) -> None:
    document_id = _create_document(admin_client, "Lesson 1", chapter_id=chapter_id)

    response = admin_client.get(f"/v1/documents/{document_id}")
    assert response.status_code == 200
    chapter = response.json()["chapter"]
    assert chapter["id"] == chapter_id
    assert chapter["title"] == "Chapter One"
    assert "sub_chapter" not in response.json()


def test_document_response_chapter_is_null_when_uncategorized(admin_client: TestClient) -> None:
    document_id = _create_document(admin_client, "Loose lesson")

    response = admin_client.get(f"/v1/documents/{document_id}")
    assert response.status_code == 200
    assert response.json()["chapter"] is None


def test_the_sub_chapter_endpoints_are_gone(admin_client: TestClient, chapter_id: str) -> None:
    response = admin_client.get(f"/v1/chapters/{chapter_id}/sub-chapters")
    assert response.status_code == 404
