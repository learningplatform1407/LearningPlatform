"""Sections: the parts of a lesson's text, one per heading, and the section
each question's answer comes from."""

import hashlib
from unittest.mock import patch
from uuid import UUID

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.documents.models import Document, DocumentVersion
from app.main import app
from app.questions.models import Question
from app.sections.derive import (
    OPENING_SECTION_KEY,
    block_of_quotes,
    derive_sections,
    span_of_block,
)
from app.sections.models import Section
from app.users.models import AccountSettings, Profile
from tests.test_questions import _as_student, _single_payload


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


def _heading(text: str) -> dict:
    return {"type": "heading", "text": text, "page": 1}


def _para(text: str) -> dict:
    return {"type": "paragraph", "text": text, "page": 1}


BLOCKS = [
    _para("A word before any heading."),
    _heading("Preload"),
    _para("Nitrates cause venodilation."),
    _para("This lowers preload."),
    _heading("Afterload"),
    _para("Hydralazine dilates arterioles."),
]


# --- deriving -------------------------------------------------------------


def test_each_heading_starts_a_section_and_the_text_before_it_is_one_too() -> None:
    spans = derive_sections(BLOCKS)
    assert [(s.title, s.start_block, s.end_block) for s in spans] == [
        (None, 0, 1),
        ("Preload", 1, 4),
        ("Afterload", 4, 6),
    ]
    assert spans[0].key == OPENING_SECTION_KEY


def test_text_with_no_headings_is_one_untitled_section() -> None:
    spans = derive_sections([_para("One."), _para("Two.")])
    assert [(s.title, s.start_block, s.end_block) for s in spans] == [(None, 0, 2)]


def test_a_lesson_that_opens_with_a_heading_has_no_untitled_section() -> None:
    assert [s.title for s in derive_sections(BLOCKS[1:])] == ["Preload", "Afterload"]


def test_empty_text_has_no_sections() -> None:
    assert derive_sections([]) == []


def test_a_quote_is_found_in_its_block_whatever_the_whitespace() -> None:
    blocks = [_para("First."), _para("Nitrates cause\nvenodilation.")]
    assert block_of_quotes(blocks, ["Missing", "Nitrates   cause venodilation"]) == 1
    assert block_of_quotes(blocks, ["Missing"]) is None
    spans = derive_sections(BLOCKS)
    assert span_of_block(spans, 3) == 1
    assert span_of_block(spans, 99) is None


# --- through the API ------------------------------------------------------


def _upload(admin_client: TestClient, blocks: list[dict]) -> dict:
    pdf = b"%PDF-1.4 sections"
    with (
        patch("app.documents.service.download_object", return_value=pdf),
        patch("app.documents.service.extract_pdf", return_value=blocks),
    ):
        response = admin_client.post(
            "/v1/documents",
            json={
                "title": "Cardiology",
                "storage_path": "c.pdf",
                "mime_type": "application/pdf",
                "size_bytes": len(pdf),
                "checksum": hashlib.sha256(pdf).hexdigest(),
            },
        )
    assert response.status_code == 200, response.text
    return response.json()


def _replace(admin_client: TestClient, document_id: str, blocks: list[dict]) -> dict:
    pdf = b"%PDF-1.4 replaced"
    with (
        patch("app.documents.service.download_object", return_value=pdf),
        patch("app.documents.service.extract_pdf", return_value=blocks),
    ):
        response = admin_client.post(
            f"/v1/documents/{document_id}/replace",
            json={
                "storage_path": "r.pdf",
                "mime_type": "application/pdf",
                "size_bytes": len(pdf),
                "checksum": hashlib.sha256(pdf).hexdigest(),
            },
        )
    assert response.status_code == 200, response.text
    return response.json()


def test_an_uploaded_lesson_comes_back_with_its_sections(admin_client: TestClient) -> None:
    body = _upload(admin_client, BLOCKS)
    assert [
        (s["position"], s["title"], s["start_block"], s["end_block"]) for s in body["sections"]
    ] == [
        (0, None, 0, 1),
        (1, "Preload", 1, 4),
        (2, "Afterload", 4, 6),
    ]
    again = admin_client.get(f"/v1/documents/{body['id']}").json()
    assert again["sections"] == body["sections"]


def test_replacing_the_text_keeps_sections_whose_heading_survives(
    admin_client: TestClient, db_session: Session
) -> None:
    body = _upload(admin_client, BLOCKS)
    ids = {s["title"]: s["id"] for s in body["sections"]}

    replaced = _replace(
        admin_client,
        body["id"],
        [
            _heading("Contractility"),  # new, and first: the others move down
            _para("Inotropes."),
            _heading("Afterload"),
            _para("Hydralazine dilates arterioles."),
        ],
    )

    after = {s["title"]: s for s in replaced["sections"]}
    assert list(after) == ["Contractility", "Afterload"]
    assert after["Afterload"]["id"] == ids["Afterload"]  # same section, moved
    assert after["Afterload"]["start_block"] == 2
    assert after["Contractility"]["id"] not in ids.values()

    # The opening section and "Preload" lost their place in the text but are
    # kept, retired, rather than deleted.
    retired = db_session.scalars(
        select(Section).where(Section.id.in_([UUID(ids[None]), UUID(ids["Preload"])]))
    ).all()
    assert len(retired) == 2
    assert all(s.retired_at is not None and s.start_block is None for s in retired)


def test_a_question_is_placed_in_the_section_its_quote_comes_from(
    admin_client: TestClient,
) -> None:
    body = _upload(admin_client, BLOCKS)
    sections = {s["title"]: s["id"] for s in body["sections"]}

    created = admin_client.post(
        "/v1/questions",
        json=_single_payload(document_id=body["id"], source_quotes=["This lowers preload."]),
    )
    assert created.status_code == 200, created.text
    assert created.json()["section_id"] == sections["Preload"]
    # Still the lesson's question: that is how everything lists it.
    assert created.json()["document_id"] == body["id"]

    moved = admin_client.patch(
        f"/v1/questions/{created.json()['id']}",
        json={"source_quotes": ["Hydralazine dilates arterioles."]},
    )
    assert moved.json()["section_id"] == sections["Afterload"]

    unquoted = admin_client.post(
        "/v1/questions",
        json=_single_payload(external_id="cardio-002", document_id=body["id"]),
    )
    assert unquoted.json()["section_id"] is None


def test_imported_questions_are_placed_too(admin_client: TestClient) -> None:
    body = _upload(admin_client, BLOCKS)
    sections = {s["title"]: s["id"] for s in body["sections"]}
    result = admin_client.post(
        "/v1/questions/import",
        json={
            "questions": [
                _single_payload(
                    document_id=body["id"], source_quotes=["Hydralazine dilates arterioles."]
                )
            ]
        },
    ).json()
    assert result["created"] == 1, result
    listed = admin_client.get("/v1/questions").json()
    assert listed[0]["section_id"] == sections["Afterload"]


def test_a_text_replace_places_questions_again(
    admin_client: TestClient, db_session: Session
) -> None:
    body = _upload(admin_client, BLOCKS)
    question_id = admin_client.post(
        "/v1/questions",
        json=_single_payload(document_id=body["id"], source_quotes=["This lowers preload."]),
    ).json()["id"]

    replaced = _replace(
        admin_client,
        body["id"],
        [
            _heading("Haemodynamics"),
            _para("Nitrates cause venodilation. This lowers preload."),
        ],
    )
    question = db_session.get(Question, UUID(question_id))
    db_session.refresh(question)
    assert str(question.section_id) == replaced["sections"][0]["id"]


def test_the_section_is_revealed_only_with_the_quotes(admin_client: TestClient) -> None:
    body = _upload(admin_client, BLOCKS)
    question_id = admin_client.post(
        "/v1/questions",
        json=_single_payload(
            document_id=body["id"], status="published", source_quotes=["This lowers preload."]
        ),
    ).json()["id"]
    preload = next(s["id"] for s in body["sections"] if s["title"] == "Preload")
    student = _as_student(admin_client)

    assert "section_id" not in student.get("/v1/question-bank").json()[0]
    reveal = student.post(
        f"/v1/question-bank/{question_id}/answers", json={"selected_option_ids": ["a"]}
    ).json()
    assert reveal["section_id"] == preload


def test_a_lesson_from_before_sections_gets_them_when_a_question_needs_one(
    admin_client: TestClient, admin_user: AuthenticatedUser, db_session: Session
) -> None:
    # Seeded straight into the database, as every lesson that predates
    # sections was: text, but no sections yet.
    document = Document(title="Old lesson", created_by=admin_user.id)
    db_session.add(document)
    db_session.flush()
    version = DocumentVersion(
        document_id=document.id,
        storage_path="o.pdf",
        mime_type="application/pdf",
        size_bytes=1,
        checksum="x",
        status="ready",
        extracted_content={"blocks": BLOCKS},
    )
    db_session.add(version)
    db_session.flush()
    document.current_version_id = version.id
    db_session.commit()

    created = admin_client.post(
        "/v1/questions",
        json=_single_payload(document_id=str(document.id), source_quotes=["This lowers preload."]),
    ).json()
    sections = db_session.scalars(
        select(Section).where(Section.document_id == document.id).order_by(Section.position)
    ).all()
    assert [s.title for s in sections] == [None, "Preload", "Afterload"]
    assert created["section_id"] == str(sections[1].id)


def test_deleting_a_lesson_takes_its_sections_with_it(
    admin_client: TestClient, db_session: Session
) -> None:
    body = _upload(admin_client, BLOCKS)
    db_session.delete(db_session.get(Document, UUID(body["id"])))
    db_session.commit()
    assert db_session.scalars(select(Section)).all() == []


@pytest.mark.parametrize("status", ["processing", "failed"])
def test_a_lesson_without_ready_text_has_no_sections(admin_client: TestClient, status: str) -> None:
    with patch("app.documents.service._process_version") as process:
        process.side_effect = lambda db, version: setattr(version, "status", status)
        pdf = b"%PDF"
        response = admin_client.post(
            "/v1/documents",
            json={
                "title": "Pending",
                "storage_path": "p.pdf",
                "mime_type": "application/pdf",
                "size_bytes": len(pdf),
                "checksum": hashlib.sha256(pdf).hexdigest(),
            },
        )
    assert response.json()["sections"] == []
