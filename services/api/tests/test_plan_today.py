# ruff: noqa: F811 -- the fixtures imported from test_learning_plans are parameters here.
"""The plan's "Today" list, and the questions-to-repeat quiz behind it."""

import uuid
from datetime import UTC, datetime, timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.auth.schemas import AuthenticatedUser
from app.cloze.models import ClozeCard, ClozeReviewState
from app.flashcards.models import Flashcard, FlashcardReviewState
from app.learning_plans.models import LearningPlan, LearningPlanLesson
from app.progress.models import QuestionProgress
from app.quizzes.models import QuizSession, QuizSessionQuestion
from tests.test_learning_plans import (  # noqa: F401
    TODAY,
    ActAs,
    Library,
    _create,
    _pass,
    _pinned_clock,
    _question,
    _set_today,
    learner,
    library,
)


def _today(client: object) -> dict:
    response = client.get("/v1/learning-plans/active/today")  # type: ignore[attr-defined]
    assert response.status_code == 200, response.text
    return response.json()


def _kinds(body: dict) -> list[str]:
    return [item["kind"] for item in body["items"]]


def _miss(client: object, question_id: object) -> None:
    response = client.post(  # type: ignore[attr-defined]
        f"/v1/question-bank/{question_id}/answers", json={"selected_option_ids": ["b"]}
    )
    assert response.status_code == 200, response.text


def test_review_is_listed_first_then_todays_lessons(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    question = _question(db_session, learner.id, library.lessons[0].id)
    client = act_as(learner)
    _create(client, library)
    _miss(client, question.id)

    body = _today(client)

    assert body["today"] == TODAY.isoformat()
    assert body["is_study_day"] is True
    # The question of the day (drawn from the one published question), the
    # one to repeat, then the plan's lesson for today.
    assert _kinds(body)[:2] == ["daily_question", "repeat_questions"]
    lessons = [item for item in body["items"] if item["kind"] == "lesson"]
    assert [item["title"] for item in lessons] == ["A1"]
    assert lessons[0]["question_count"] == 1 and lessons[0]["answered_count"] == 1
    assert lessons[0]["minutes"] == lessons[0]["lesson"]["estimated_minutes"]
    assert all(item["done"] is False for item in body["items"] if item["kind"] != "lesson")


def test_without_a_plan_review_is_still_listed(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    question = _question(db_session, learner.id, library.lessons[0].id)
    client = act_as(learner)
    _miss(client, question.id)

    body = _today(client)

    assert body["plan_id"] is None and body["is_study_day"] is False
    assert "lesson" not in _kinds(body)
    assert "repeat_questions" in _kinds(body)


def test_a_question_leaves_the_repeat_list_after_two_right_answers(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    question = _question(db_session, learner.id, library.lessons[0].id)
    client = act_as(learner)
    _miss(client, question.id)
    _pass(client, question)
    row = db_session.get(QuestionProgress, (learner.id, question.id))
    assert row is not None and (row.missed, row.correct_streak) == (True, 1)

    _pass(client, question)
    db_session.refresh(row)
    assert (row.missed, row.correct_streak) == (False, 2)
    assert "repeat_questions" not in _kinds(_today(client))


def test_a_repeat_quiz_draws_only_questions_to_repeat_oldest_first(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    older = _question(db_session, learner.id, library.lessons[0].id)
    newer = _question(db_session, learner.id, library.lessons[1].id)
    known = _question(db_session, learner.id, library.lessons[1].id)
    client = act_as(learner)
    _miss(client, older.id)
    _miss(client, newer.id)
    _pass(client, known)
    db_session.get(QuestionProgress, (learner.id, older.id)).last_answered_at = datetime(  # type: ignore[union-attr]
        2026, 1, 1, tzinfo=UTC
    )
    db_session.commit()

    count = client.get("/v1/quiz-sessions/available-count", params={"focus": "repeat"})
    assert count.json()["available"] == 2

    session = client.post(
        "/v1/quiz-sessions",
        json={
            "question_count": 10,
            "reveal_mode": "immediate",
            "focus": "repeat",
            "source": "plan_today",
        },
    ).json()
    # A session payload never names its questions; the draw is in the table.
    drawn = list(
        db_session.scalars(
            select(QuizSessionQuestion.question_id)
            .where(QuizSessionQuestion.session_id == uuid.UUID(session["id"]))
            .order_by(QuizSessionQuestion.position)
        )
    )
    assert drawn == [older.id, newer.id]

    for position in range(len(drawn)):
        client.put(
            f"/v1/quiz-sessions/{session['id']}/answers/{position}",
            json={"selected_option_ids": ["a"]},
        )
    assert client.post(f"/v1/quiz-sessions/{session['id']}/submit").status_code == 200
    # Finished "today" on the pinned clock (the session stamps the real one).
    finished = db_session.get(QuizSession, uuid.UUID(session["id"]))
    assert finished is not None and finished.finished_at is not None
    finished.finished_at = datetime(TODAY.year, TODAY.month, TODAY.day, 10, 0, tzinfo=UTC)
    db_session.commit()

    # Finishing the list's own quiz ticks its item off for the day.
    repeat = next(i for i in _today(client)["items"] if i["kind"] == "repeat_questions")
    assert repeat["done"] is True


def test_due_flashcards_and_review_words_are_listed_per_lesson(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    lesson = library.lessons[0]
    # The clock is pinned to TODAY, 09:00.
    past = datetime(TODAY.year, TODAY.month, TODAY.day, tzinfo=UTC) - timedelta(days=1)
    cards = [
        Flashcard(
            document_id=lesson.id,
            scope="official",
            front_text=f"F{i}",
            back_text="B",
            created_by=learner.id,
        )
        for i in range(3)
    ]
    db_session.add_all(cards)
    word = ClozeCard(
        document_id=lesson.id, block_index=0, start_offset=0, end_offset=3, answer_text="abc"
    )
    db_session.add(word)
    db_session.flush()
    # Two flashcards reviewed before and due again; the third never seen.
    for card in cards[:2]:
        db_session.add(
            FlashcardReviewState(
                user_id=learner.id, flashcard_id=card.id, due_at=past, last_reviewed_at=past
            )
        )
    db_session.add(
        ClozeReviewState(
            user_id=learner.id, cloze_card_id=word.id, due_at=past, last_reviewed_at=past
        )
    )
    db_session.commit()
    client = act_as(learner)

    body = _today(client)
    flashcards = next(i for i in body["items"] if i["kind"] == "flashcards")
    words = next(i for i in body["items"] if i["kind"] == "review_words")
    # A card never reviewed waits until its lesson is studied.
    assert (flashcards["document_id"], flashcards["count"]) == (str(lesson.id), 2)
    assert flashcards["minutes"] == 1 and flashcards["done"] is False
    assert (words["title"], words["count"]) == ("A1", 1)

    # Studied in the plan, the lesson's new card joins the due ones.
    plan = _create(client, library)
    client.put(f"/v1/learning-plans/{plan['id']}/lessons/{lesson.id}/done")
    flashcards = next(i for i in _today(client)["items"] if i["kind"] == "flashcards")
    assert flashcards["count"] == 3


def test_a_deck_worked_through_today_is_done(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    card = Flashcard(
        document_id=library.lessons[0].id,
        scope="official",
        front_text="F",
        back_text="B",
        created_by=learner.id,
    )
    db_session.add(card)
    db_session.flush()
    # Reviewed this morning; due again tomorrow.
    now = datetime(TODAY.year, TODAY.month, TODAY.day, 8, 0, tzinfo=UTC)
    db_session.add(
        FlashcardReviewState(
            user_id=learner.id,
            flashcard_id=card.id,
            due_at=now + timedelta(days=1),
            last_reviewed_at=now,
        )
    )
    db_session.commit()

    flashcards = next(i for i in _today(act_as(learner))["items"] if i["kind"] == "flashcards")
    assert (flashcards["count"], flashcards["minutes"], flashcards["done"]) == (0, 0, True)


def test_a_short_quiz_covers_the_lessons_done_before_today(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    _question(db_session, learner.id, library.lessons[0].id)
    client = act_as(learner)
    plan = _create(client, library)
    client.put(f"/v1/learning-plans/{plan['id']}/lessons/{library.lessons[0].id}/done")
    # Nothing done before today yet: no quiz.
    assert "quiz" not in _kinds(_today(client))

    _set_today(TODAY + timedelta(days=1))
    quiz = next(i for i in _today(client)["items"] if i["kind"] == "quiz")
    assert quiz["document_ids"] == [str(library.lessons[0].id)]
    assert (quiz["title"], quiz["count"]) == ("A1", 1)


def test_an_older_plan_is_re_estimated_when_read(
    act_as: ActAs, learner: AuthenticatedUser, library: Library, db_session: Session
) -> None:
    client = act_as(learner)
    created = _create(client, library)
    plan = db_session.get(LearningPlan, uuid.UUID(created["id"]))
    assert plan is not None and plan.estimate_version == 2
    plan.estimate_version = 1
    for row in db_session.scalars(
        select(LearningPlanLesson).where(LearningPlanLesson.plan_id == plan.id)
    ):
        row.estimated_minutes = 1
    db_session.commit()

    body = client.get("/v1/learning-plans/active").json()["plan"]

    assert {lesson["estimated_minutes"] for day in body["days"] for lesson in day["lessons"]} == {5}
    db_session.refresh(plan)
    assert plan.estimate_version == 2
