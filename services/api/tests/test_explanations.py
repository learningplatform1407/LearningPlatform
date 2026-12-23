"""Explanations: an admin's notes under a line of a lesson, read by everyone."""

from unittest.mock import patch
from uuid import UUID, uuid4

import pytest
from fastapi.testclient import TestClient
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.main import app
from app.sections.models import Section
from tests.test_sections import (  # noqa: F401
    _heading,
    _para,
    _replace,
    _upload,
    admin_client,
    admin_user,
)

BLOCKS = [_heading("Preload"), _para("Nitrates cause venodilation."), _para("This lowers preload.")]


@pytest.fixture
def lesson(admin_client: TestClient) -> str:  # noqa: F811
    return _upload(admin_client, BLOCKS)["id"]


def _as_learner() -> None:
    learner = AuthenticatedUser(id=uuid4(), email="learner@example.com")
    app.dependency_overrides[get_current_user] = lambda: learner


def _add(client: TestClient, lesson: str, **overrides: object) -> dict:
    body = {"block_index": 1, "char_offset": 8, "body": "**Venodilation** lowers preload."}
    response = client.post(f"/v1/documents/{lesson}/explanations", json={**body, **overrides})
    assert response.status_code == 200, response.text
    return response.json()


def test_an_admin_adds_one_and_a_learner_reads_it(admin_client: TestClient, lesson: str) -> None:  # noqa: F811
    added = _add(admin_client, lesson)
    assert added["block_index"] == 1 and added["char_offset"] == 8
    assert added["orphaned"] is False

    _as_learner()
    listed = admin_client.get(f"/v1/documents/{lesson}/explanations").json()
    assert [e["id"] for e in listed] == [added["id"]]


def test_it_belongs_to_the_section_its_paragraph_is_in(
    admin_client: TestClient,  # noqa: F811
    lesson: str,
    db_session: Session,
) -> None:
    added = _add(admin_client, lesson)
    section = db_session.get(Section, UUID(added["section_id"]))
    assert section is not None and section.title == "Preload"


def test_only_an_admin_writes(admin_client: TestClient, lesson: str) -> None:  # noqa: F811
    added = _add(admin_client, lesson)
    _as_learner()
    base = f"/v1/documents/{lesson}/explanations"
    assert (
        admin_client.post(base, json={"block_index": 1, "char_offset": 0, "body": "x"}).status_code
        == 403
    )
    assert admin_client.patch(f"{base}/{added['id']}", json={"body": "y"}).status_code == 403
    assert admin_client.delete(f"{base}/{added['id']}").status_code == 403
    assert (
        admin_client.post(
            f"{base}/image-upload-url", json={"mime_type": "image/png", "size_bytes": 10}
        ).status_code
        == 403
    )


@pytest.mark.parametrize(
    ("block_index", "char_offset"),
    [(0, 0), (9, 0), (1, 999)],
    ids=["a heading", "no such block", "past the paragraph's end"],
)
def test_it_must_hang_off_a_character_of_a_paragraph(
    admin_client: TestClient,  # noqa: F811
    lesson: str,
    block_index: int,
    char_offset: int,
) -> None:
    response = admin_client.post(
        f"/v1/documents/{lesson}/explanations",
        json={"block_index": block_index, "char_offset": char_offset, "body": "x"},
    )
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_anchor"


def test_images_must_be_this_lessons(admin_client: TestClient, lesson: str) -> None:  # noqa: F811
    ok = _add(admin_client, lesson, body=f"Look:\n![](explanations/{lesson}/a.png)")
    assert ok["body"].endswith(".png)")
    response = admin_client.post(
        f"/v1/documents/{lesson}/explanations",
        json={"block_index": 1, "char_offset": 0, "body": "![](someone-else.pdf)"},
    )
    assert response.status_code == 422
    assert response.json()["code"] == "invalid_image"


def test_an_admin_edits_and_deletes_it(admin_client: TestClient, lesson: str) -> None:  # noqa: F811
    added = _add(admin_client, lesson)
    base = f"/v1/documents/{lesson}/explanations/{added['id']}"
    edited = admin_client.patch(base, json={"body": "New words.", "char_offset": 2}).json()
    assert edited["body"] == "New words." and edited["char_offset"] == 2
    assert admin_client.delete(base).status_code == 204
    assert admin_client.get(f"/v1/documents/{lesson}/explanations").json() == []


def test_the_image_upload_url_is_under_the_lessons_folder(
    admin_client: TestClient,  # noqa: F811
    lesson: str,
) -> None:
    with patch("app.explanations.service.create_signed_upload_url", return_value="tok"):
        response = admin_client.post(
            f"/v1/documents/{lesson}/explanations/image-upload-url",
            json={"mime_type": "image/png", "size_bytes": 1000},
        )
    assert response.status_code == 200, response.text
    assert response.json()["storage_path"].startswith(f"explanations/{lesson}/")
    assert response.json()["storage_path"].endswith(".png")

    refused = admin_client.post(
        f"/v1/documents/{lesson}/explanations/image-upload-url",
        json={"mime_type": "image/heic", "size_bytes": 1000},
    )
    assert refused.json()["code"] == "unsupported_media_type"


def test_a_text_replace_moves_it_with_its_paragraph_or_orphans_it(
    admin_client: TestClient,  # noqa: F811
    lesson: str,
) -> None:
    kept = _add(admin_client, lesson, block_index=1)
    lost = _add(admin_client, lesson, block_index=2, char_offset=0)

    # A paragraph inserted before both; the second one rewritten.
    _replace(
        admin_client,
        lesson,
        [
            _heading("Preload"),
            _para("New."),
            _para("Nitrates cause venodilation."),
            _para("Other."),
        ],
    )

    listed = {e["id"]: e for e in admin_client.get(f"/v1/documents/{lesson}/explanations").json()}
    assert listed[kept["id"]]["block_index"] == 2
    assert listed[kept["id"]]["orphaned"] is False
    assert listed[lost["id"]]["orphaned"] is True

    # A learner doesn't see the orphan.
    _as_learner()
    learner_view = admin_client.get(f"/v1/documents/{lesson}/explanations").json()
    assert [e["id"] for e in learner_view] == [kept["id"]]


def test_placing_an_orphan_again_brings_it_back(admin_client: TestClient, lesson: str) -> None:  # noqa: F811
    added = _add(admin_client, lesson, block_index=2, char_offset=0)
    _replace(admin_client, lesson, [_heading("Preload"), _para("Nitrates cause venodilation.")])
    base = f"/v1/documents/{lesson}/explanations/{added['id']}"
    placed = admin_client.patch(base, json={"block_index": 1, "char_offset": 3}).json()
    assert placed["orphaned"] is False and placed["block_index"] == 1


def test_an_unknown_lesson_is_404(admin_client: TestClient) -> None:  # noqa: F811
    assert admin_client.get(f"/v1/documents/{uuid4()}/explanations").status_code == 404
