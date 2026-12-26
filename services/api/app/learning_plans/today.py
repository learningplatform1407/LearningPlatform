"""The plan's "Today": one checklist of what to study today.

New material (the plan's lessons for today) and review: the question of the
day, flashcards and review words that are due, questions to repeat, and a
short quiz on the lessons done most recently. Review comes first -- it is
short and keeps what was learned fresh -- then the lessons.

Everything here is read from the features that own it; nothing is stored.
An item is `done` when the learner did it today: a lesson ticked, a deck or
review list worked through today, a quiz from this list finished today, the
question of the day answered. Review counts aren't remembered from the
morning, so a deck that has been worked through reports 0 and done.
"""

import math
import uuid
from datetime import UTC, date, datetime

from sqlalchemy import and_, func, select
from sqlalchemy.orm import Session

from app.cloze.models import ClozeCard, ClozeReviewState
from app.core.clock import institution_today
from app.daily.service import ensure_today, get_attempt
from app.documents.models import Document
from app.flashcards.models import Flashcard, FlashcardReviewState
from app.flashcards.service import apply_visible_filter
from app.learning_plans.constants import (
    DAILY_QUESTION_MINUTES,
    MAX_REVIEW_LESSONS,
    MAX_REVIEW_NEW_CARDS,
    MINUTES_PER_QUESTION,
    QUICK_QUIZ_LESSONS,
    QUICK_QUIZ_QUESTIONS,
    REPEAT_QUESTIONS,
    SECONDS_PER_FLASHCARD,
    SECONDS_PER_REVIEW_WORD,
    TodayKind,
)
from app.learning_plans.models import LearningPlanLesson
from app.learning_plans.schemas import PlanTodayItem, PlanTodayResponse
from app.learning_plans.service import get_active_plan
from app.progress.models import QuestionProgress
from app.progress.service import get_lesson_question_progress
from app.questions.models import Question
from app.questions.service import apply_published_filter
from app.quizzes.constants import SessionStatus
from app.quizzes.models import QuizSession


def _minutes(seconds: float) -> int:
    return max(1, math.ceil(seconds / 60))


def _on(day: date, moment: datetime | None) -> bool:
    """Whether an instant falls on the institution's `day`."""
    if moment is None:
        return False
    if moment.tzinfo is None:  # SQLite hands back naive UTC
        moment = moment.replace(tzinfo=UTC)
    return institution_today(moment) == day


def _card_counts(
    rows: list[tuple[uuid.UUID, datetime | None, datetime | None, bool]],
    *,
    now: datetime,
    today: date,
    studied: set[uuid.UUID],
) -> dict[uuid.UUID, tuple[int, bool]]:
    """document -> (cards to do now, reviewed some today), from rows of
    (document, due_at, last_reviewed_at, suspended) -- a card never reviewed
    has neither. New cards count only in lessons the learner has studied,
    and only so many of them: a lesson not yet read has nothing to review."""
    due: dict[uuid.UUID, int] = {}
    fresh: dict[uuid.UUID, int] = {}
    reviewed: set[uuid.UUID] = set()
    naive_now = now.replace(tzinfo=None)
    for document_id, due_at, last_reviewed_at, suspended in rows:
        if suspended:
            continue
        if _on(today, last_reviewed_at):
            reviewed.add(document_id)
        if last_reviewed_at is None:
            if document_id in studied:
                fresh[document_id] = fresh.get(document_id, 0) + 1
        elif due_at is not None and due_at.replace(tzinfo=None) <= naive_now:
            due[document_id] = due.get(document_id, 0) + 1
    counts: dict[uuid.UUID, tuple[int, bool]] = {}
    for document_id in set(due) | set(fresh) | reviewed:
        count = due.get(document_id, 0) + min(fresh.get(document_id, 0), MAX_REVIEW_NEW_CARDS)
        counts[document_id] = (count, document_id in reviewed)
    return counts


def _flashcard_rows(
    db: Session, user_id: uuid.UUID
) -> list[tuple[uuid.UUID, datetime | None, datetime | None, bool]]:
    query = apply_visible_filter(
        select(
            Flashcard.document_id,
            FlashcardReviewState.due_at,
            FlashcardReviewState.last_reviewed_at,
            func.coalesce(FlashcardReviewState.suspended, False),
        ).outerjoin(
            FlashcardReviewState,
            and_(
                FlashcardReviewState.flashcard_id == Flashcard.id,
                FlashcardReviewState.user_id == user_id,
            ),
        ),
        user_id=user_id,
    )
    return [(row[0], row[1], row[2], bool(row[3])) for row in db.execute(query).all()]


def _review_word_rows(
    db: Session, user_id: uuid.UUID
) -> list[tuple[uuid.UUID, datetime | None, datetime | None, bool]]:
    query = select(
        ClozeCard.document_id,
        ClozeReviewState.due_at,
        ClozeReviewState.last_reviewed_at,
    ).outerjoin(
        ClozeReviewState,
        and_(
            ClozeReviewState.cloze_card_id == ClozeCard.id,
            ClozeReviewState.user_id == user_id,
        ),
    )
    return [(row[0], row[1], row[2], False) for row in db.execute(query).all()]


def _review_items(
    kind: TodayKind,
    counts: dict[uuid.UUID, tuple[int, bool]],
    titles: dict[uuid.UUID, str],
    seconds_each: int,
    plan_order: dict[uuid.UUID, int],
) -> list[PlanTodayItem]:
    """One item per lesson with cards to do (or done today): the plan's own
    lessons first, then the most cards, up to `MAX_REVIEW_LESSONS`."""
    ranked = sorted(
        (doc for doc in counts if doc in titles),
        key=lambda doc: (doc not in plan_order, -counts[doc][0], plan_order.get(doc, 0)),
    )
    items = []
    for document_id in ranked[:MAX_REVIEW_LESSONS]:
        count, reviewed_today = counts[document_id]
        items.append(
            PlanTodayItem(
                kind=kind,
                key=f"{kind}:{document_id}",
                title=titles[document_id],
                document_id=document_id,
                count=count,
                minutes=_minutes(count * seconds_each) if count else 0,
                done=count == 0 and reviewed_today,
            )
        )
    return items


def _quizzes_today(db: Session, user_id: uuid.UUID, today: date) -> tuple[bool, bool]:
    """(a repeat quiz from this list was finished today, a short quiz was)."""
    repeat = quick = False
    for session in db.scalars(
        select(QuizSession)
        .where(
            QuizSession.user_id == user_id,
            QuizSession.status.in_([SessionStatus.COMPLETED, SessionStatus.EXPIRED]),
            QuizSession.finished_at.is_not(None),
        )
        .order_by(QuizSession.finished_at.desc())
        .limit(20)
    ):
        spec = session.filter_spec or {}
        if spec.get("source") != "plan_today" or not _on(today, session.finished_at):
            continue
        if spec.get("focus") == "repeat":
            repeat = True
        else:
            quick = True
    return repeat, quick


def get_today(db: Session, user_id: uuid.UUID, *, now: datetime, today: date) -> PlanTodayResponse:
    plan = get_active_plan(db, user_id, now=now, today=today)
    items: list[PlanTodayItem] = []

    # The question of the day.
    day = ensure_today(db, today=today)
    if day is not None:
        items.append(
            PlanTodayItem(
                kind=TodayKind.DAILY_QUESTION,
                key=TodayKind.DAILY_QUESTION,
                count=1,
                minutes=DAILY_QUESTION_MINUTES,
                done=get_attempt(db, user_id=user_id, for_date=today) is not None,
            )
        )

    plan_rows: list[LearningPlanLesson] = []
    if plan is not None:
        plan_rows = list(
            db.scalars(
                select(LearningPlanLesson)
                .where(LearningPlanLesson.plan_id == plan.id)
                .order_by(LearningPlanLesson.position)
            )
        )
    plan_order = {row.document_id: row.position for row in plan_rows}
    # What the learner has studied: the plan's done lessons. New cards in
    # them are worth learning; new cards elsewhere wait for their lesson.
    studied = {row.document_id for row in plan_rows if row.done_at is not None}
    titles = dict(db.execute(select(Document.id, Document.title)).tuples().all())

    # Flashcards and review words that are due.
    items += _review_items(
        TodayKind.FLASHCARDS,
        _card_counts(_flashcard_rows(db, user_id), now=now, today=today, studied=studied),
        titles,
        SECONDS_PER_FLASHCARD,
        plan_order,
    )
    items += _review_items(
        TodayKind.REVIEW_WORDS,
        _card_counts(_review_word_rows(db, user_id), now=now, today=today, studied=studied),
        titles,
        SECONDS_PER_REVIEW_WORD,
        plan_order,
    )

    # Questions to repeat: in the plan's lessons when there is a plan.
    repeat_done, quick_done = _quizzes_today(db, user_id, today)
    scope = list(plan_order) if plan is not None else None
    to_repeat = (
        db.scalar(
            apply_published_filter(select(func.count(Question.id)), document_ids=scope, tag_ids=[])
            .join(
                QuestionProgress,
                and_(
                    QuestionProgress.question_id == Question.id,
                    QuestionProgress.user_id == user_id,
                ),
            )
            .where(QuestionProgress.missed.is_(True))
        )
        or 0
    )
    if to_repeat or repeat_done:
        count = min(to_repeat, REPEAT_QUESTIONS)
        items.append(
            PlanTodayItem(
                kind=TodayKind.REPEAT_QUESTIONS,
                key=TodayKind.REPEAT_QUESTIONS,
                document_ids=scope or [],
                count=count,
                minutes=_minutes(count * MINUTES_PER_QUESTION * 60) if count else 0,
                done=repeat_done,
            )
        )

    # A short quiz on the lessons done most recently, before today.
    recent = sorted(
        (row for row in plan_rows if row.done_at is not None and not _on(today, row.done_at)),
        key=lambda row: row.done_at or now,
        reverse=True,
    )[:QUICK_QUIZ_LESSONS]
    if recent:
        recent_ids = [row.document_id for row in recent]
        available = (
            db.scalar(
                apply_published_filter(
                    select(func.count(Question.id)), document_ids=recent_ids, tag_ids=[]
                )
            )
            or 0
        )
        if available:
            count = min(available, QUICK_QUIZ_QUESTIONS)
            items.append(
                PlanTodayItem(
                    kind=TodayKind.QUIZ,
                    key=TodayKind.QUIZ,
                    title=", ".join(titles.get(doc, "") for doc in recent_ids),
                    document_ids=recent_ids,
                    count=count,
                    minutes=_minutes(count * MINUTES_PER_QUESTION * 60),
                    done=quick_done,
                )
            )

    # Then today's lessons.
    is_study_day = False
    if plan is not None:
        todays = next((d for d in plan.days if d.date == today), None)
        is_study_day = today.weekday() in plan.weekdays
        lessons = todays.lessons if todays else []
        progress = get_lesson_question_progress(
            db, user_id, [lesson.document_id for lesson in lessons]
        )
        for lesson in lessons:
            question_count, answered = progress.get(lesson.document_id, (0, 0))
            items.append(
                PlanTodayItem(
                    kind=TodayKind.LESSON,
                    key=f"{TodayKind.LESSON}:{lesson.document_id}",
                    title=lesson.title,
                    document_id=lesson.document_id,
                    count=1,
                    minutes=lesson.estimated_minutes,
                    done=lesson.done,
                    lesson=lesson,
                    question_count=question_count,
                    answered_count=answered,
                )
            )

    return PlanTodayResponse(
        today=today,
        plan_id=plan.id if plan is not None else None,
        is_study_day=is_study_day,
        items=items,
    )
