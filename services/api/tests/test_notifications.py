import uuid
from collections.abc import Callable, Iterator
from datetime import UTC, date, datetime, timedelta

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from app.auth.schemas import AuthenticatedUser
from app.daily.dependencies import Clock, get_clock
from app.feed.models import FeedPost
from app.main import app
from app.notifications.models import Notification
from app.users.models import Profile
from tests.conftest import MakeUser
from tests.test_challenges import _question, _take_exam
from tests.test_learning_plans import WEEKDAYS, _library

ActAs = Callable[[AuthenticatedUser], TestClient]

# A Monday.
TODAY = date(2026, 10, 12)
NOW = datetime(2026, 10, 12, 9, 0, tzinfo=UTC)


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


def _bell(client: TestClient) -> list[dict]:
    response = client.get("/v1/me/notifications")
    assert response.status_code == 200, response.text
    return response.json()


def _kinds(client: TestClient) -> list[str]:
    return [item["kind"] for item in _bell(client)]


@pytest.fixture
def ana(make_user: MakeUser) -> AuthenticatedUser:
    return make_user("Ana")


@pytest.fixture
def bea(make_user: MakeUser) -> AuthenticatedUser:
    return make_user("Bea")


# --- the question of the day ------------------------------------------------


def test_an_empty_bell(ana: AuthenticatedUser, act_as: ActAs) -> None:
    assert _bell(act_as(ana)) == []


def test_todays_question_waits_until_closed(
    ana: AuthenticatedUser, act_as: ActAs, db_session: Session
) -> None:
    _question(db_session, ana.id, "Today's")

    [item] = _bell(act_as(ana))
    assert item["kind"] == "daily_question"
    assert item["for_date"] == TODAY.isoformat()

    assert act_as(ana).post(f"/v1/me/notifications/{item['id']}/dismiss").status_code == 204
    # Closed for good: the next read doesn't bring today's back.
    assert _bell(act_as(ana)) == []


def test_yesterdays_question_gives_way_to_todays(
    ana: AuthenticatedUser, act_as: ActAs, db_session: Session
) -> None:
    _question(db_session, ana.id, "One")
    _bell(act_as(ana))

    _set_today(TODAY + timedelta(days=1))
    [item] = _bell(act_as(ana))

    assert item["for_date"] == (TODAY + timedelta(days=1)).isoformat()


def test_an_answered_question_leaves_the_bell(
    ana: AuthenticatedUser, act_as: ActAs, db_session: Session
) -> None:
    question = _question(db_session, ana.id, "Today's")
    assert _kinds(act_as(ana)) == ["daily_question"]

    response = act_as(ana).post(
        "/v1/daily-question/answer",
        json={"question_id": str(question.id), "selected_option_ids": ["a"]},
    )
    assert response.status_code == 200, response.text

    assert _bell(act_as(ana)) == []


# --- other people -----------------------------------------------------------


def test_a_new_follower_rings_once(
    ana: AuthenticatedUser, bea: AuthenticatedUser, act_as: ActAs
) -> None:
    act_as(ana).post(f"/v1/users/{bea.id}/follow")
    act_as(ana).delete(f"/v1/users/{bea.id}/follow")
    act_as(ana).post(f"/v1/users/{bea.id}/follow")

    [item] = _bell(act_as(bea))
    assert item["kind"] == "new_follower"
    assert item["actor"]["display_name"] == "Ana"


def test_a_private_follower_isnt_named(
    make_user: MakeUser, bea: AuthenticatedUser, act_as: ActAs, db_session: Session
) -> None:
    ghost = make_user("Ghost")
    act_as(ghost).post(f"/v1/users/{bea.id}/follow")
    profile = db_session.get(Profile, ghost.id)
    assert profile is not None
    profile.settings.profile_public = False
    db_session.commit()

    assert _bell(act_as(bea)) == []


def test_a_challenge_rings_until_answered(
    ana: AuthenticatedUser, bea: AuthenticatedUser, act_as: ActAs, db_session: Session
) -> None:
    act_as(ana).post(f"/v1/users/{bea.id}/follow")
    act_as(bea).post(f"/v1/users/{ana.id}/follow")
    for index in range(2):
        _question(db_session, ana.id, f"Question {index}")
    # Ana's own follow of Bea, and the questions' daily draw, aren't the point.
    act_as(bea).post("/v1/me/notifications/dismiss-all")
    session = _take_exam(act_as(ana), ["a", "b"])
    challenge = (
        act_as(ana)
        .post("/v1/challenges", json={"session_id": session["id"], "user_id": str(bea.id)})
        .json()
    )

    items = [item for item in _bell(act_as(bea)) if item["kind"] == "challenge_received"]
    assert [(item["challenge_id"], item["actor"]["display_name"]) for item in items] == [
        (challenge["id"], "Ana")
    ]

    act_as(bea).post(f"/v1/challenges/{challenge['id']}/decline")
    assert "challenge_received" not in _kinds(act_as(bea))


# --- announcements ----------------------------------------------------------


def _post(db: Session, title: str, published_at: datetime) -> FeedPost:
    post = FeedPost(title=title, body="Body", published_at=published_at)
    db.add(post)
    db.commit()
    return post


def test_announcements_since_joining(
    ana: AuthenticatedUser, act_as: ActAs, db_session: Session
) -> None:
    profile = db_session.get(Profile, ana.id)
    assert profile is not None
    profile.created_at = NOW - timedelta(days=3)
    db_session.commit()
    _post(db_session, "Before you joined", NOW - timedelta(days=5))
    _post(db_session, "Exams next week", NOW - timedelta(days=1))
    gone = _post(db_session, "Pulled", NOW - timedelta(hours=2))

    titles = [item["post_title"] for item in _bell(act_as(ana))]
    assert titles == ["Pulled", "Exams next week"]

    db_session.execute(delete(FeedPost).where(FeedPost.id == gone.id))
    db_session.commit()
    assert [item["post_title"] for item in _bell(act_as(ana))] == ["Exams next week"]


# --- the plan ---------------------------------------------------------------


def test_todays_plan_and_a_replan(
    ana: AuthenticatedUser, act_as: ActAs, db_session: Session
) -> None:
    library = _library(db_session, ana.id)
    response = act_as(ana).post(
        "/v1/learning-plans",
        json={
            "book_ids": [str(library.book.id)],
            "chapter_ids": [str(library.chapter_a.id), str(library.chapter_b.id)],
            "start_date": TODAY.isoformat(),
            "end_date": (TODAY + timedelta(days=4)).isoformat(),
            "weekdays": WEEKDAYS,
        },
    )
    assert response.status_code == 200, response.text

    [today] = _bell(act_as(ana))
    assert today["kind"] == "plan_today"
    assert today["for_date"] == TODAY.isoformat()
    assert today["lesson_count"] == 1

    # Monday's lesson left undone: on Tuesday it's moved, and the bell says so.
    _set_today(TODAY + timedelta(days=1))
    items = {item["kind"]: item for item in _bell(act_as(ana))}
    assert set(items) == {"plan_today", "plan_replanned"}
    assert items["plan_today"]["for_date"] == (TODAY + timedelta(days=1)).isoformat()
    assert items["plan_replanned"]["lesson_count"] >= 1


# --- closing ----------------------------------------------------------------


def test_newest_first_and_clear_all(
    ana: AuthenticatedUser, bea: AuthenticatedUser, make_user: MakeUser, act_as: ActAs
) -> None:
    cat = make_user("Cat")
    act_as(bea).post(f"/v1/users/{ana.id}/follow")
    act_as(cat).post(f"/v1/users/{ana.id}/follow")

    items = _bell(act_as(ana))
    assert [item["actor"]["display_name"] for item in items] == ["Cat", "Bea"]

    assert act_as(ana).post("/v1/me/notifications/dismiss-all").status_code == 204
    assert _bell(act_as(ana)) == []


def test_only_your_own_can_be_closed(
    ana: AuthenticatedUser, bea: AuthenticatedUser, act_as: ActAs, db_session: Session
) -> None:
    act_as(ana).post(f"/v1/users/{bea.id}/follow")
    [item] = _bell(act_as(bea))

    response = act_as(ana).post(f"/v1/me/notifications/{item['id']}/dismiss")
    assert response.status_code == 404
    assert act_as(ana).post(f"/v1/me/notifications/{uuid.uuid4()}/dismiss").status_code == 404
    assert db_session.scalar(select(Notification.dismissed_at)) is None
