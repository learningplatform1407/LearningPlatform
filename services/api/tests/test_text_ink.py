"""Ink on the Text view's fixed sheet: per user, per lesson, each stroke
anchored to a block and following it across a text replace."""

from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.documents.models import Document
from app.main import app
from app.text_ink.models import LessonTextInk
from tests.test_sections import _para, _replace, _upload, admin_client, admin_user  # noqa: F401


def _stroke(block_index: int, x: float = 0.1) -> dict:
    return {
        "block_index": block_index,
        "color": "#1f2937",
        "width": 0.004,
        "points": [{"x": x, "y": 0.01, "pressure": None}, {"x": 0.5, "y": 0.2, "pressure": 0.4}],
    }


@pytest.fixture
def lesson(admin_client: TestClient) -> str:  # noqa: F811
    return _upload(admin_client, [_para("One."), _para("Two."), _para("Three.")])["id"]


def test_ink_starts_empty_and_a_put_replaces_it(admin_client: TestClient, lesson: str) -> None:  # noqa: F811
    assert admin_client.get(f"/v1/documents/{lesson}/text-ink").json() == {"strokes": []}

    saved = admin_client.put(
        f"/v1/documents/{lesson}/text-ink", json={"strokes": [_stroke(0), _stroke(2)]}
    )
    assert saved.status_code == 200, saved.text
    assert admin_client.get(f"/v1/documents/{lesson}/text-ink").json()["strokes"] == [
        _stroke(0),
        _stroke(2),
    ]

    admin_client.put(f"/v1/documents/{lesson}/text-ink", json={"strokes": [_stroke(1)]})
    assert admin_client.get(f"/v1/documents/{lesson}/text-ink").json()["strokes"] == [_stroke(1)]


def test_ink_is_private_to_whoever_drew_it(
    admin_client: TestClient,  # noqa: F811
    lesson: str,
) -> None:
    admin_client.put(f"/v1/documents/{lesson}/text-ink", json={"strokes": [_stroke(0)]})
    other = AuthenticatedUser(id=uuid4(), email="other@example.com")
    app.dependency_overrides[get_current_user] = lambda: other
    assert admin_client.get(f"/v1/documents/{lesson}/text-ink").json() == {"strokes": []}


def test_an_unknown_lesson_is_404(admin_client: TestClient) -> None:  # noqa: F811
    missing = uuid4()
    assert admin_client.get(f"/v1/documents/{missing}/text-ink").status_code == 404
    assert (
        admin_client.put(f"/v1/documents/{missing}/text-ink", json={"strokes": []}).status_code
        == 404
    )


@pytest.mark.parametrize(
    "bad",
    [
        {**_stroke(0), "block_index": -1},
        {**_stroke(0), "points": []},
        {**_stroke(0), "width": 0},
    ],
)
def test_a_malformed_stroke_is_refused(
    admin_client: TestClient,  # noqa: F811
    lesson: str,
    bad: dict,
) -> None:
    response = admin_client.put(f"/v1/documents/{lesson}/text-ink", json={"strokes": [bad]})
    assert response.status_code == 422


def test_ink_needs_a_signed_in_user(client: TestClient, lesson: str) -> None:
    app.dependency_overrides.pop(get_current_user, None)
    assert client.get(f"/v1/documents/{lesson}/text-ink").status_code == 401


def test_a_text_replace_moves_strokes_with_their_block_and_drops_the_rest(
    admin_client: TestClient,  # noqa: F811
    lesson: str,
    db_session: Session,
) -> None:
    admin_client.put(
        f"/v1/documents/{lesson}/text-ink",
        json={"strokes": [_stroke(0, 0.1), _stroke(1, 0.2), _stroke(2, 0.3)]},
    )
    # A paragraph inserted at the top, "Two." rewritten.
    _replace(admin_client, lesson, [_para("New."), _para("One."), _para("2."), _para("Three.")])

    strokes = admin_client.get(f"/v1/documents/{lesson}/text-ink").json()["strokes"]
    assert [(s["block_index"], s["points"][0]["x"]) for s in strokes] == [(1, 0.1), (3, 0.3)]


def test_deleting_a_lesson_takes_its_ink_with_it(
    admin_client: TestClient,  # noqa: F811
    lesson: str,
    db_session: Session,
) -> None:
    admin_client.put(f"/v1/documents/{lesson}/text-ink", json={"strokes": [_stroke(0)]})
    db_session.delete(db_session.get(Document, UUID(lesson)))
    db_session.commit()
    assert db_session.scalars(select(LessonTextInk)).all() == []
