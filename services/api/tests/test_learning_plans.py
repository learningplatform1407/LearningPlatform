import uuid
from collections.abc import Callable, Iterator
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.activity.models import ActivityEvent
from app.auth.schemas import AuthenticatedUser
from app.books.models import Book
from app.chapters.models import Chapter
from app.daily.dependencies import Clock, get_clock
from app.documents.models import Document, DocumentVersion
from app.learning_plans.models import LearningPlan, LearningPlanLesson
from app.learning_plans.schedule import (
    estimate_minutes,
    extend_for_load,
    interleave,
    spread,
    study_days,
    weekdays_mask,
)
from app.main import app
from app.questions.models import Question
from tests.conftest import MakeUser

ActAs = Callable[[AuthenticatedUser], TestClient]

# A Monday, so weekday arithmetic reads plainly.
TODAY = date(2026, 10, 12)
WEEKDAYS = [0, 1, 2, 3, 4]


@pytest.fixture(autouse=True)
def _pinned_clock() -> Iterator[None]:
    _set_today(TODAY)
    try:
        yield
    finally:
        app.dependency_overrides.pop(get_clock, None)


def _set_today(day: date) -> None:
    app.dependency_overrides[get_clock] = lambda: Clock(
        now=datetime(day.year, day.month, day.day, 9, 0, tzinfo=UTC), today=day
    )


# --- the schedule, on its own ----------------------------------------------


def test_assumption_today_is_a_monday() -> None:
    assert TODAY.weekday() == 0


def test_study_days_follow_the_chosen_weekdays() -> None:
    days = study_days(TODAY, TODAY + timedelta(days=13), weekdays_mask([0, 2, 4]))
    assert [day.weekday() for day in days] == [0, 2, 4, 0, 2, 4]


def test_spread_keeps_order_and_balances_the_days() -> None:
    days = study_days(TODAY, TODAY + timedelta(days=4), weekdays_mask(WEEKDAYS))
    placed = spread([5] * 10, days)
    assert placed == sorted(placed)  # book order never goes backwards
    assert [placed.count(day) for day in days] == [2, 2, 2, 2, 2]


def test_spread_weighs_long_lessons() -> None:
    days = [TODAY, TODAY + timedelta(days=1)]
    # One long lesson, then three short ones: the long one gets a day alone.
    assert spread([60, 20, 20, 20], days) == [days[0], days[1], days[1], days[1]]


def test_fewer_lessons_than_days_finishes_early() -> None:
    days = study_days(TODAY, TODAY + timedelta(days=13), weekdays_mask(WEEKDAYS))
    placed = spread([5, 5, 5], days)
    assert placed == days[:3]


def test_a_single_day_takes_everything() -> None:
    assert spread([5, 50, 5], [TODAY]) == [TODAY, TODAY, TODAY]


def test_the_estimate_is_study_time_for_the_text_and_questions() -> None:
    # 2000 words at 70 a minute, and five questions at a minute and a half.
    content = {"blocks": [{"type": "paragraph", "text": "word " * 2000}]}
    assert estimate_minutes(content, question_count=5) == 36
    assert estimate_minutes(None, question_count=0) == 5


def test_a_pdf_counts_its_pages_when_they_come_to_more_than_its_words() -> None:
    # Slides: little text once extracted, so 12 pages at 2 minutes each.
    slides = {"blocks": [{"type": "paragraph", "text": "word " * 140}]}
    assert estimate_minutes(slides, question_count=0, pdf_pages=12) == 24
    # A dense text with a short PDF: the words win.
    dense = {"blocks": [{"type": "paragraph", "text": "word " * 2100}]}
    assert estimate_minutes(dense, question_count=0, pdf_pages=3) == 30


def test_interleaving_keeps_each_books_order_and_pace() -> None:
    # Three 5-minute lessons against two: each lesson sits at the middle of
    # its book's minutes -- 1/6, 1/2, 5/6 against 1/4, 3/4.
    assert interleave([[5, 5, 5], [5, 5]]) == [(0, 0), (1, 0), (0, 1), (1, 1), (0, 2)]
    # One long lesson against many short: the short book doesn't race ahead.
    assert interleave([[60], [10, 10, 10, 10]]) == [(1, 0), (1, 1), (0, 0), (1, 2), (1, 3)]


def test_extending_adds_study_days_not_calendar_days() -> None:
    friday = TODAY + timedelta(days=4)
    # Two more weekday study days after a Friday: Monday and Tuesday.
    assert extend_for_load(friday, weekdays_mask(WEEKDAYS), 2) == friday + timedelta(days=4)


# --- fixtures ---------------------------------------------------------------


@dataclass
class Library:
    book: Book
    other: Book
    chapter_a: Chapter
    chapter_b: Chapter
    chapter_c: Chapter
    lessons: list[Document]
    other_chapter: Chapter
    other_lessons: list[Document]


def _library(db: Session, author: uuid.UUID) -> Library:
    """Book "Psychology" has chapters A (3 lessons), B (1) and C (1). Book
    "Biology" has chapter X (2 lessons)."""
    book = Book(title="Psychology", created_by=author)
    other = Book(title="Biology", created_by=author)
    db.add_all([book, other])
    db.flush()
    chapter_a = Chapter(book_id=book.id, title="A", order_index=0, created_by=author)
    chapter_b = Chapter(book_id=book.id, title="B", order_index=1, created_by=author)
    chapter_c = Chapter(book_id=book.id, title="C", order_index=2, created_by=author)
    other_chapter = Chapter(book_id=other.id, title="X", order_index=0, created_by=author)
    db.add_all([chapter_a, chapter_b, chapter_c, other_chapter])
    db.flush()
    lessons = [
        Document(title=title, chapter_id=chapter.id, order_index=index, created_by=author)
        for title, chapter, index in [
            ("A1", chapter_a, 0),
            ("A2", chapter_a, 1),
            ("A3", chapter_a, 2),
            ("B1", chapter_b, 0),
            ("C1", chapter_c, 0),
        ]
    ]
    other_lessons = [
        Document(title=title, chapter_id=other_chapter.id, order_index=index, created_by=author)
        for index, title in enumerate(["X1", "X2"])
    ]
    db.add_all(lessons + other_lessons)
    db.commit()
    return Library(
        book, other, chapter_a, chapter_b, chapter_c, lessons, other_chapter, other_lessons
    )


@pytest.fixture
def learner(make_user: MakeUser) -> AuthenticatedUser:
    return make_user("Ana")


@pytest.fixture
def library(db_session: Session, learner: AuthenticatedUser) -> Library:
    return _library(db_session, learner.id)


def _body(library: Library, **overrides: object) -> dict:
    body: dict = {
        "book_ids": [str(library.book.id)],
        # C before A on purpose: the plan follows the book, not the request.
        "chapter_ids": [
            str(library.chapter_c.id),
            str(library.chapter_a.id),
            str(library.chapter_b.id),
        ],
        "start_date": TODAY.isoformat(),
        "end_date": (TODAY + timedelta(days=4)).isoformat(),
        "weekdays": WEEKDAYS,
    }
    body.update(overrides)
    return body


def _create(client: TestClient, library: Library, **overrides: object) -> dict:
    return _create_from(client, _body(library, **overrides))


def _create_from(client: TestClient, body: dict) -> dict:
    response = client.post("/v1/learning-plans", json=body)
    assert response.status_code == 200, response.text
    return response.json()


def _titles(plan: dict) -> list[str]:
    return [lesson["title"] for day in plan["days"] for lesson in day["lessons"]]


def _question(db: Session, author: uuid.UUID, document_id: uuid.UUID) -> Question:
    question = Question(
        external_id=str(uuid.uuid4()),
        document_id=document_id,
        prompt="Q",
        kind="single",
        scoring_scheme="single_4",
        options=[{"id": "a", "text": "Right"}, {"id": "b", "text": "Wrong"}],
        correct_option_ids=["a"],
        rationales={},
        explanation="Because.",
        status="published",
        created_by=author,
    )
    db.add(question)
    db.commit()
    return question


def _pass(client: TestClient, question: Question) -> None:
    response = client.post(
        f"/v1/question-bank/{question.id}/answers", json={"selected_option_ids": ["a"]}
    )
    assert response.status_code == 200, response.text


# --- preview and create -----------------------------------------------------


def test_preview_spreads_the_book_in_order_without_saving(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    response = act_as(learner).post("/v1/learning-plans/preview", json=_body(library))

    assert response.status_code == 200, response.text
    body = response.json()
    assert body["lesson_count"] == 5
    assert body["study_day_count"] == 5
    assert [lesson["title"] for day in body["days"] for lesson in day["lessons"]] == [
        "A1",
        "A2",
        "A3",
        "B1",
        "C1",
    ]
    assert len(body["days"]) == 5
    assert body["finish_date"] == (TODAY + timedelta(days=4)).isoformat()
    assert db_session.scalar(select(LearningPlan.id)) is None


def test_creating_a_plan_stores_its_days(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    plan = _create(act_as(learner), library)

    assert plan["status"] == "active"
    assert plan["books"] == [{"id": str(library.book.id), "title": "Psychology"}]
    assert plan["book_order"] == "parallel"
    assert plan["days"][0]["lessons"][0]["book_title"] == "Psychology"
    assert plan["schedule_status"] == "on_track"
    assert plan["lesson_count"] == 5
    assert plan["done_count"] == 0
    assert plan["weekdays"] == WEEKDAYS
    assert plan["days"][0]["date"] == TODAY.isoformat()
    assert _titles(plan) == ["A1", "A2", "A3", "B1", "C1"]
    assert act_as(learner).get("/v1/learning-plans/active").json()["plan"]["id"] == plan["id"]


def test_lessons_already_passed_are_skipped_unless_asked(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    _pass(act_as(learner), _question(db_session, learner.id, library.lessons[0].id))

    skipping = act_as(learner).post("/v1/learning-plans/preview", json=_body(library)).json()
    keeping = (
        act_as(learner)
        .post("/v1/learning-plans/preview", json=_body(library, skip_passed=False))
        .json()
    )

    assert skipping["lesson_count"] == 4
    assert skipping["skipped_passed_count"] == 1
    assert keeping["lesson_count"] == 5


def test_estimates_come_from_the_lesson_text(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    version = DocumentVersion(
        document_id=library.lessons[0].id,
        storage_path="x",
        mime_type="application/pdf",
        size_bytes=1,
        checksum="c",
        status="ready",
        extracted_content={"blocks": [{"type": "paragraph", "text": "word " * 4000}]},
    )
    db_session.add(version)
    db_session.flush()
    library.lessons[0].current_version_id = version.id
    db_session.commit()

    body = act_as(learner).post("/v1/learning-plans/preview", json=_body(library)).json()

    # 4000 words at 70 a minute.
    assert body["days"][0]["lessons"][0]["estimated_minutes"] == 57


@pytest.mark.parametrize(
    ("overrides", "status", "code"),
    [
        ({"start_date": (TODAY - timedelta(days=1)).isoformat()}, 422, "start_in_past"),
        ({"end_date": (TODAY - timedelta(days=1)).isoformat()}, 422, "end_before_start"),
        ({"end_date": (TODAY + timedelta(days=400)).isoformat()}, 422, "plan_too_long"),
        # A Monday-to-Friday range studied only at weekends.
        ({"weekdays": [5, 6]}, 422, "no_study_days"),
        ({"book_ids": [str(uuid.uuid4())]}, 404, "book_not_found"),
    ],
)
def test_choices_that_cannot_make_a_plan_are_refused(
    act_as: ActAs,
    learner: AuthenticatedUser,
    library: Library,
    overrides: dict,
    status: int,
    code: str,
) -> None:
    response = act_as(learner).post("/v1/learning-plans/preview", json=_body(library, **overrides))

    assert response.status_code == status, response.text
    assert response.json()["code"] == code


def test_chapters_from_another_book_are_refused(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    response = act_as(learner).post(
        "/v1/learning-plans/preview",
        json=_body(library, chapter_ids=[str(library.other_chapter.id)]),
    )

    assert response.status_code == 422
    assert response.json()["code"] == "invalid_chapters"


def _two_books(library: Library, *books: Book, **overrides: object) -> dict:
    return _body(
        library,
        book_ids=[str(book.id) for book in books],
        chapter_ids=[str(library.chapter_a.id), str(library.other_chapter.id)],
        **overrides,
    )


def test_two_books_advance_together_by_default(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    plan = _create_from(act_as(learner), _two_books(library, library.book, library.other))

    assert [book["title"] for book in plan["books"]] == ["Psychology", "Biology"]
    assert _titles(plan) == ["A1", "X1", "A2", "X2", "A3"]
    assert [lesson["book_title"] for day in plan["days"] for lesson in day["lessons"]] == [
        "Psychology",
        "Biology",
        "Psychology",
        "Biology",
        "Psychology",
    ]


def test_books_can_follow_one_another_in_the_order_chosen(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    body = _two_books(library, library.other, library.book, book_order="sequential")

    plan = _create_from(act_as(learner), body)

    assert plan["book_order"] == "sequential"
    assert [book["title"] for book in plan["books"]] == ["Biology", "Psychology"]
    assert _titles(plan) == ["X1", "X2", "A1", "A2", "A3"]


@pytest.mark.parametrize(
    ("overrides", "code"),
    [
        # Biology chosen, but none of its chapters.
        ({"chapter_ids": ["CHAPTER_A"]}, "empty_book"),
        ({"book_ids": ["BOOK", "BOOK"]}, "validation_error"),
    ],
)
def test_every_book_needs_chapters_and_comes_once(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, overrides: dict, code: str
) -> None:
    names = {"CHAPTER_A": str(library.chapter_a.id), "BOOK": str(library.book.id)}
    body = _two_books(library, library.book, library.other)
    body.update({key: [names[value] for value in values] for key, values in overrides.items()})

    response = act_as(learner).post("/v1/learning-plans/preview", json=body)

    assert response.status_code == 422, response.text
    assert response.json()["code"] == code


def test_deleting_a_book_leaves_the_rest_of_the_plan(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    _create_from(act_as(learner), _two_books(library, library.book, library.other))

    db_session.execute(delete(Book).where(Book.id == library.other.id))
    db_session.commit()

    # Its lessons stay in the library, uncategorised, and so in the plan.
    plan = act_as(learner).get("/v1/learning-plans/active").json()["plan"]
    assert [book["title"] for book in plan["books"]] == ["Psychology"]
    assert _titles(plan) == ["A1", "X1", "A2", "X2", "A3"]
    assert [lesson["book_title"] for day in plan["days"] for lesson in day["lessons"]] == [
        "Psychology",
        None,
        "Psychology",
        None,
        "Psychology",
    ]


def test_a_plan_whose_lessons_are_all_gone_ends(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    _create(act_as(learner), library, chapter_ids=[str(library.chapter_b.id)])

    db_session.execute(delete(Book).where(Book.id == library.book.id))
    db_session.execute(delete(Document).where(Document.id == library.lessons[3].id))
    db_session.commit()

    assert act_as(learner).get("/v1/learning-plans/active").json()["plan"] is None
    [summary] = act_as(learner).get("/v1/learning-plans").json()
    assert (summary["status"], summary["books"], summary["lesson_count"]) == ("abandoned", [], 0)


def test_a_choice_with_every_lesson_passed_has_nothing_to_plan(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    _pass(act_as(learner), _question(db_session, learner.id, library.lessons[3].id))

    response = act_as(learner).post(
        "/v1/learning-plans/preview", json=_body(library, chapter_ids=[str(library.chapter_b.id)])
    )

    assert response.status_code == 422
    assert response.json()["code"] == "no_lessons"


def test_one_active_plan_and_replacing_it_keeps_the_old_in_history(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    first = _create(act_as(learner), library)

    refused = act_as(learner).post("/v1/learning-plans", json=_body(library))
    second = _create(act_as(learner), library, replace=True)

    assert refused.status_code == 409
    assert refused.json()["code"] == "active_plan_exists"
    history = act_as(learner).get("/v1/learning-plans").json()
    assert [(plan["id"], plan["status"]) for plan in history] == [
        (second["id"], "active"),
        (first["id"], "abandoned"),
    ]


def test_plans_are_private_to_their_learner(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, make_user: MakeUser
) -> None:
    plan = _create(act_as(learner), library)
    other = make_user("Bea")

    assert act_as(other).get("/v1/learning-plans/active").json()["plan"] is None
    response = act_as(other).put(
        f"/v1/learning-plans/{plan['id']}/lessons/{library.lessons[0].id}/done"
    )
    assert response.status_code == 404


# --- following it -----------------------------------------------------------


def test_ticking_lessons_and_the_last_tick_completes_the_plan(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    plan = _create(
        act_as(learner), library, chapter_ids=[str(library.chapter_b.id), str(library.chapter_c.id)]
    )
    client = act_as(learner)
    b1, c1 = library.lessons[3].id, library.lessons[4].id

    ticked = client.put(f"/v1/learning-plans/{plan['id']}/lessons/{b1}/done").json()
    unticked = client.delete(f"/v1/learning-plans/{plan['id']}/lessons/{b1}/done").json()
    client.put(f"/v1/learning-plans/{plan['id']}/lessons/{b1}/done")
    finished = client.put(f"/v1/learning-plans/{plan['id']}/lessons/{c1}/done").json()

    assert ticked["done_count"] == 1
    assert ticked["days"][0]["lessons"][0]["done_source"] == "manual"
    assert unticked["done_count"] == 0
    assert finished["status"] == "completed"
    assert finished["finished_at"] is not None
    assert client.get("/v1/learning-plans/active").json()["plan"] is None
    event = db_session.scalar(select(ActivityEvent).where(ActivityEvent.kind == "plan_completed"))
    assert event is not None
    assert event.payload["lesson_count"] == 2
    # An ended plan takes no more ticks.
    late = client.delete(f"/v1/learning-plans/{plan['id']}/lessons/{c1}/done")
    assert late.status_code == 409


def test_a_lesson_done_before_its_day_puts_the_plan_ahead(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    plan = _create(act_as(learner), library)

    body = (
        act_as(learner)
        .put(f"/v1/learning-plans/{plan['id']}/lessons/{library.lessons[4].id}/done")
        .json()
    )

    assert body["schedule_status"] == "ahead"


def test_passing_a_lessons_questions_ticks_it(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    question = _question(db_session, learner.id, library.lessons[0].id)
    _create(act_as(learner), library)

    _pass(act_as(learner), question)

    plan = act_as(learner).get("/v1/learning-plans/active").json()["plan"]
    first = plan["days"][0]["lessons"][0]
    assert (first["title"], first["done"], first["done_source"]) == ("A1", True, "passed")


def test_missed_days_are_spread_over_the_days_left(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    plan = _create(act_as(learner), library)
    client = act_as(learner)
    # Monday's lesson done, Tuesday missed entirely.
    client.put(f"/v1/learning-plans/{plan['id']}/lessons/{library.lessons[0].id}/done")
    wednesday = TODAY + timedelta(days=2)
    _set_today(wednesday)

    body = client.get("/v1/learning-plans/active").json()["plan"]

    assert body["schedule_status"] == "replanned"
    assert body["replanned_lessons"] > 0
    by_day = {day["date"]: [lesson["title"] for lesson in day["lessons"]] for day in body["days"]}
    assert by_day[TODAY.isoformat()] == ["A1"]  # done keeps its day
    assert all(day["date"] >= wednesday.isoformat() for day in body["days"][1:])
    assert _titles(body) == ["A1", "A2", "A3", "B1", "C1"]
    # Read again the same day: nothing moves.
    again = client.get("/v1/learning-plans/active").json()["plan"]
    assert again["days"] == body["days"]
    # And the note is only for that day: with Wednesday's lessons done, Thursday
    # has nothing to move.
    for lesson in body["days"][1]["lessons"]:
        client.put(f"/v1/learning-plans/{plan['id']}/lessons/{lesson['document_id']}/done")
    _set_today(wednesday + timedelta(days=1))
    assert client.get("/v1/learning-plans/active").json()["plan"]["replanned_lessons"] == 0


def test_too_much_left_for_the_days_left_suggests_extending(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    plan = _create(act_as(learner), library)
    friday = TODAY + timedelta(days=4)
    _set_today(friday)

    body = act_as(learner).get("/v1/learning-plans/active").json()["plan"]

    # All five lessons on the last day, five times the plan's own pace.
    assert body["schedule_status"] == "heavy"
    assert date.fromisoformat(body["suggested_end_date"]) > friday
    _ = plan


def test_past_the_end_date_the_plan_is_overdue(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    _create(act_as(learner), library)
    _set_today(TODAY + timedelta(days=7))

    body = act_as(learner).get("/v1/learning-plans/active").json()["plan"]

    assert body["schedule_status"] == "overdue"
    assert date.fromisoformat(body["suggested_end_date"]) >= TODAY + timedelta(days=7)


def test_editing_the_end_date_and_days_spreads_again(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    plan = _create(act_as(learner), library)
    _set_today(TODAY + timedelta(days=7))

    body = (
        act_as(learner)
        .patch(
            f"/v1/learning-plans/{plan['id']}",
            json={"end_date": (TODAY + timedelta(days=11)).isoformat(), "weekdays": [0, 2, 4]},
        )
        .json()
    )

    assert body["schedule_status"] == "on_track"
    assert body["weekdays"] == [0, 2, 4]
    assert {date.fromisoformat(day["date"]).weekday() for day in body["days"]} <= {0, 2, 4}
    assert all(day["date"] >= (TODAY + timedelta(days=7)).isoformat() for day in body["days"])


def test_abandoning_moves_the_plan_to_history(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    plan = _create(act_as(learner), library)

    body = act_as(learner).post(f"/v1/learning-plans/{plan['id']}/abandon").json()

    assert body["status"] == "abandoned"
    assert act_as(learner).get("/v1/learning-plans/active").json()["plan"] is None


def test_deleting_a_lesson_drops_it_from_the_plan(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    _create(act_as(learner), library)

    db_session.delete(library.lessons[1])
    db_session.commit()

    body = act_as(learner).get("/v1/learning-plans/active").json()["plan"]
    assert "A2" not in _titles(body)
    assert (
        db_session.scalar(
            select(LearningPlanLesson).where(
                LearningPlanLesson.document_id == library.lessons[1].id
            )
        )
        is None
    )


def test_followers_see_a_finished_plan(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, make_user: MakeUser
) -> None:
    fan = make_user("Fan")
    act_as(fan).post(f"/v1/users/{learner.id}/follow")
    plan = _create(act_as(learner), library, chapter_ids=[str(library.chapter_b.id)])

    act_as(learner).put(f"/v1/learning-plans/{plan['id']}/lessons/{library.lessons[3].id}/done")

    feed = act_as(fan).get("/v1/me/activity").json()
    line = next(event for event in feed if event["kind"] == "plan_completed")
    assert (line["book_titles"], line["lesson_count"]) == (["Psychology"], 1)


def test_today_comes_back_even_without_a_plan(act_as: ActAs, learner: AuthenticatedUser) -> None:
    assert act_as(learner).get("/v1/learning-plans/active").json() == {
        "today": TODAY.isoformat(),
        "plan": None,
    }


def test_a_plan_can_be_named_and_renamed_without_moving_lessons(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    plan = _create(act_as(learner), library, name="  Exam prep  ")
    assert plan["name"] == "Exam prep"

    renamed = act_as(learner).patch(f"/v1/learning-plans/{plan['id']}", json={"name": "Finals"})

    assert renamed.status_code == 200, renamed.text
    assert renamed.json()["name"] == "Finals"
    assert renamed.json()["days"] == plan["days"]
    assert act_as(learner).get("/v1/learning-plans").json()[0]["name"] == "Finals"

    cleared = act_as(learner).patch(f"/v1/learning-plans/{plan['id']}", json={"name": " "})
    assert cleared.json()["name"] is None


def test_an_unnamed_plan_has_no_name_and_names_have_a_limit(
    act_as: ActAs, learner: AuthenticatedUser, library: Library
) -> None:
    assert _create(act_as(learner), library)["name"] is None

    too_long = act_as(learner).post(
        "/v1/learning-plans/preview", json=_body(library, name="x" * 81)
    )
    assert too_long.status_code == 422
