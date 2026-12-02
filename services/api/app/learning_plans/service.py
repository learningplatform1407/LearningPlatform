import math
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.books.models import Book
from app.chapters.models import Chapter
from app.common.errors import ApiError
from app.documents.models import Document, DocumentVersion
from app.learning_plans.constants import (
    HEAVY_LOAD_FACTOR,
    MAX_PLAN_DAYS,
    MAX_PLANS_LISTED,
    DoneSource,
    PlanStatus,
    ScheduleStatus,
)
from app.learning_plans.models import LearningPlan, LearningPlanLesson
from app.learning_plans.recording import complete_if_finished
from app.learning_plans.schedule import (
    estimate_minutes,
    extend_for_load,
    mask_weekdays,
    spread,
    study_days,
    weekdays_mask,
)
from app.learning_plans.schemas import (
    LearningPlanCreateRequest,
    LearningPlanPreviewResponse,
    LearningPlanRequest,
    LearningPlanResponse,
    LearningPlanSummaryResponse,
    LearningPlanUpdateRequest,
    PlanDayResponse,
    PlanLessonResponse,
)
from app.progress.service import get_lesson_pass_state
from app.sub_chapters.models import SubChapter


@dataclass
class _Lesson:
    document_id: uuid.UUID
    title: str
    sub_chapter_id: uuid.UUID | None
    sub_chapter_title: str | None
    minutes: int


def _plan_not_found() -> ApiError:
    return ApiError(404, "plan_not_found", "Learning plan not found")


def _no_study_days() -> ApiError:
    return ApiError(
        422, "no_study_days", "There is no study day between those dates on the days chosen"
    )


# --- choosing lessons -------------------------------------------------------


def _resolve_lessons(
    db: Session, user_id: uuid.UUID, request: LearningPlanRequest
) -> tuple[list[_Lesson], int]:
    """The lessons of the chosen sub-chapters, in book order, each with its
    time estimate; and how many were left out for being passed already."""
    if db.get(Book, request.book_id) is None:
        raise ApiError(404, "book_not_found", "Book not found")
    wanted = set(request.sub_chapter_ids)
    sub_chapters = db.execute(
        select(SubChapter.id, SubChapter.title)
        .join(Chapter, Chapter.id == SubChapter.chapter_id)
        .where(SubChapter.id.in_(wanted), Chapter.book_id == request.book_id)
        .order_by(Chapter.order_index, Chapter.created_at, SubChapter.order_index)
    ).all()
    if len(sub_chapters) != len(wanted):
        raise ApiError(
            422, "invalid_sub_chapters", "Every sub-chapter must belong to the chosen book"
        )
    sub_chapter_order = {row.id: index for index, row in enumerate(sub_chapters)}
    sub_chapter_titles = {row.id: row.title for row in sub_chapters}

    rows = db.execute(
        select(
            Document.id, Document.title, Document.sub_chapter_id, DocumentVersion.extracted_content
        )
        .outerjoin(DocumentVersion, DocumentVersion.id == Document.current_version_id)
        .where(Document.sub_chapter_id.in_(wanted))
        .order_by(Document.order_index, Document.created_at.desc())
    ).all()
    rows = sorted(rows, key=lambda row: sub_chapter_order[row.sub_chapter_id])  # stable

    question_counts, passed = get_lesson_pass_state(db, user_id)
    lessons: list[_Lesson] = []
    skipped = 0
    for row in rows:
        if request.skip_passed and row.id in passed:
            skipped += 1
            continue
        lessons.append(
            _Lesson(
                document_id=row.id,
                title=row.title,
                sub_chapter_id=row.sub_chapter_id,
                sub_chapter_title=sub_chapter_titles[row.sub_chapter_id],
                minutes=estimate_minutes(
                    _as_dict(row.extracted_content), question_counts.get(row.id, 0)
                ),
            )
        )
    if not lessons:
        raise ApiError(422, "no_lessons", "There are no lessons left to plan in that choice")
    return lessons, skipped


def _as_dict(content: Any) -> dict[str, Any] | None:
    return content if isinstance(content, dict) else None


def _check_dates(start: date, end: date, today: date) -> None:
    if start < today:
        raise ApiError(422, "start_in_past", "A plan can't start before today")
    if end < start:
        raise ApiError(422, "end_before_start", "The end date must be on or after the start")
    if (end - start).days >= MAX_PLAN_DAYS:
        raise ApiError(422, "plan_too_long", "A plan can span at most a year")


def _build(
    db: Session, user_id: uuid.UUID, request: LearningPlanRequest, today: date
) -> tuple[list[_Lesson], list[date], int, int]:
    """(lessons, the day of each, study days in range, lessons skipped)."""
    _check_dates(request.start_date, request.end_date, today)
    days = study_days(request.start_date, request.end_date, weekdays_mask(request.weekdays))
    if not days:
        raise _no_study_days()
    lessons, skipped = _resolve_lessons(db, user_id, request)
    return lessons, spread([lesson.minutes for lesson in lessons], days), len(days), skipped


def _days(
    lessons: list[_Lesson], dates: list[date], done: dict[uuid.UUID, str | None] | None = None
) -> list[PlanDayResponse]:
    by_day: dict[date, list[PlanLessonResponse]] = {}
    for lesson, day in zip(lessons, dates, strict=True):
        source = (done or {}).get(lesson.document_id)
        by_day.setdefault(day, []).append(
            PlanLessonResponse(
                document_id=lesson.document_id,
                title=lesson.title,
                sub_chapter_id=lesson.sub_chapter_id,
                sub_chapter_title=lesson.sub_chapter_title,
                estimated_minutes=lesson.minutes,
                done=source is not None,
                done_source=DoneSource(source) if source is not None else None,
            )
        )
    return [
        PlanDayResponse(
            date=day,
            minutes=sum(lesson.estimated_minutes for lesson in day_lessons),
            lessons=day_lessons,
        )
        for day, day_lessons in sorted(by_day.items())
    ]


def preview_plan(
    db: Session, user_id: uuid.UUID, request: LearningPlanRequest, today: date
) -> LearningPlanPreviewResponse:
    lessons, dates, study_day_count, skipped = _build(db, user_id, request, today)
    total = sum(lesson.minutes for lesson in lessons)
    return LearningPlanPreviewResponse(
        lesson_count=len(lessons),
        skipped_passed_count=skipped,
        total_minutes=total,
        study_day_count=study_day_count,
        daily_minutes=total / len(set(dates)),
        finish_date=dates[-1],
        days=_days(lessons, dates),
    )


# --- the plan itself ----------------------------------------------------------


def _active(db: Session, user_id: uuid.UUID) -> LearningPlan | None:
    return db.scalar(
        select(LearningPlan).where(
            LearningPlan.user_id == user_id, LearningPlan.status == PlanStatus.ACTIVE
        )
    )


def _owned(db: Session, plan_id: uuid.UUID, user_id: uuid.UUID) -> LearningPlan:
    plan = db.get(LearningPlan, plan_id)
    if plan is None or plan.user_id != user_id:
        raise _plan_not_found()
    return plan


def _owned_active(db: Session, plan_id: uuid.UUID, user_id: uuid.UUID) -> LearningPlan:
    plan = _owned(db, plan_id, user_id)
    if plan.status != PlanStatus.ACTIVE:
        raise ApiError(409, "plan_not_active", "This plan has already ended")
    return plan


def _plan_lessons(db: Session, plan_id: uuid.UUID) -> list[LearningPlanLesson]:
    return list(
        db.scalars(
            select(LearningPlanLesson)
            .where(LearningPlanLesson.plan_id == plan_id)
            .order_by(LearningPlanLesson.position)
        )
    )


def _base_load(lessons: list[LearningPlanLesson]) -> float:
    """The minutes per study day of the days that have lessons."""
    undone = [lesson for lesson in lessons if lesson.done_at is None] or lessons
    days = {lesson.scheduled_date for lesson in undone}
    return sum(lesson.estimated_minutes for lesson in undone) / len(days)


def create_plan(
    db: Session,
    user_id: uuid.UUID,
    request: LearningPlanCreateRequest,
    *,
    now: datetime,
    today: date,
) -> LearningPlanResponse:
    lessons, dates, _, _ = _build(db, user_id, request, today)

    current = _active(db, user_id)
    if current is not None:
        if not request.replace:
            raise ApiError(409, "active_plan_exists", "You already have an active plan")
        current.status = PlanStatus.ABANDONED
        current.finished_at = now
        db.flush()

    plan = LearningPlan(
        user_id=user_id,
        book_id=request.book_id,
        sub_chapter_ids=[str(sub_chapter_id) for sub_chapter_id in request.sub_chapter_ids],
        start_date=request.start_date,
        end_date=request.end_date,
        weekdays=weekdays_mask(request.weekdays),
        skip_passed=request.skip_passed,
        base_daily_minutes=sum(lesson.minutes for lesson in lessons) / len(set(dates)),
        status=PlanStatus.ACTIVE,
        created_at=now,
    )
    db.add(plan)
    try:
        db.flush()
    except IntegrityError as exc:
        # Two creates at once: the other one is the active plan now.
        db.rollback()
        raise ApiError(409, "active_plan_exists", "You already have an active plan") from exc
    for position, (lesson, day) in enumerate(zip(lessons, dates, strict=True)):
        db.add(
            LearningPlanLesson(
                plan_id=plan.id,
                document_id=lesson.document_id,
                position=position,
                estimated_minutes=lesson.minutes,
                scheduled_date=day,
            )
        )
    db.commit()
    return _response(db, plan, today)


def _replan(plan: LearningPlan, lessons: list[LearningPlanLesson], today: date) -> int | None:
    """Re-spreads the unfinished lessons over the study days from today (or
    the start, if later) to the end; done ones keep their day. Returns how
    many moved, or None when no study day is left to move them to."""
    undone = [lesson for lesson in lessons if lesson.done_at is None]
    if not undone:
        return 0
    days = study_days(max(today, plan.start_date), plan.end_date, plan.weekdays)
    if not days:
        return None
    moved = 0
    for lesson, day in zip(
        undone, spread([lesson.estimated_minutes for lesson in undone], days), strict=True
    ):
        if lesson.scheduled_date != day:
            lesson.scheduled_date = day
            moved += 1
    return moved


def get_active_plan(db: Session, user_id: uuid.UUID, *, today: date) -> LearningPlanResponse | None:
    """The active plan, first catching it up with the calendar: unfinished
    lessons whose day has passed are spread over the days left.

    A write on a read path, like the question of the day's lazy draw -- there
    is no scheduler to do it overnight. It runs at most once a day in
    practice: once nothing is overdue, a read changes nothing.
    """
    plan = _active(db, user_id)
    if plan is None:
        return None
    lessons = _plan_lessons(db, plan.id)
    overdue = any(lesson.done_at is None and lesson.scheduled_date < today for lesson in lessons)
    if overdue:
        moved = _replan(plan, lessons, today)
        if moved:
            plan.last_replan_moved = (
                plan.last_replan_moved + moved if plan.last_replan_date == today else moved
            )
            plan.last_replan_date = today
        db.commit()
    return _response(db, plan, today, lessons)


def list_plans(db: Session, user_id: uuid.UUID) -> list[LearningPlanSummaryResponse]:
    plans = list(
        db.execute(
            select(LearningPlan, Book.title)
            .join(Book, Book.id == LearningPlan.book_id)
            .where(LearningPlan.user_id == user_id)
            .order_by(LearningPlan.created_at.desc())
            .limit(MAX_PLANS_LISTED)
        ).tuples()
    )
    counts: dict[uuid.UUID, tuple[int, int]] = {}
    if plans:
        for plan_id, done_at in db.execute(
            select(LearningPlanLesson.plan_id, LearningPlanLesson.done_at).where(
                LearningPlanLesson.plan_id.in_([plan.id for plan, _ in plans])
            )
        ).tuples():
            total, done = counts.get(plan_id, (0, 0))
            counts[plan_id] = (total + 1, done + (done_at is not None))
    return [
        LearningPlanSummaryResponse(
            id=plan.id,
            book_id=plan.book_id,
            book_title=book_title,
            start_date=plan.start_date,
            end_date=plan.end_date,
            status=PlanStatus(plan.status),
            lesson_count=counts.get(plan.id, (0, 0))[0],
            done_count=counts.get(plan.id, (0, 0))[1],
            created_at=plan.created_at,
            finished_at=plan.finished_at,
        )
        for plan, book_title in plans
    ]


def update_plan(
    db: Session,
    plan_id: uuid.UUID,
    user_id: uuid.UUID,
    request: LearningPlanUpdateRequest,
    *,
    today: date,
) -> LearningPlanResponse:
    """New end date or study days: the unfinished lessons are spread again
    over what that leaves, and the new spread becomes the plan's own load."""
    plan = _owned_active(db, plan_id, user_id)
    end = request.end_date or plan.end_date
    mask = weekdays_mask(request.weekdays) if request.weekdays is not None else plan.weekdays
    if end < max(today, plan.start_date):
        raise ApiError(422, "end_before_start", "The end date can't be before today")
    if (end - plan.start_date).days >= MAX_PLAN_DAYS:
        raise ApiError(422, "plan_too_long", "A plan can span at most a year")
    if not study_days(max(today, plan.start_date), end, mask):
        raise _no_study_days()
    plan.end_date = end
    plan.weekdays = mask
    lessons = _plan_lessons(db, plan.id)
    _replan(plan, lessons, today)
    plan.base_daily_minutes = _base_load(lessons)
    # The learner asked for this spread; it isn't news to tell them.
    plan.last_replan_date = None
    plan.last_replan_moved = 0
    db.commit()
    return _response(db, plan, today, lessons)


def abandon_plan(
    db: Session, plan_id: uuid.UUID, user_id: uuid.UUID, *, now: datetime
) -> LearningPlanSummaryResponse:
    plan = _owned_active(db, plan_id, user_id)
    plan.status = PlanStatus.ABANDONED
    plan.finished_at = now
    db.commit()
    return next(summary for summary in list_plans(db, user_id) if summary.id == plan.id)


def set_lesson_done(
    db: Session,
    plan_id: uuid.UUID,
    document_id: uuid.UUID,
    user_id: uuid.UUID,
    *,
    done: bool,
    now: datetime,
    today: date,
) -> LearningPlanResponse:
    """Ticks or unticks a lesson. Ticking the last one completes the plan."""
    plan = _owned_active(db, plan_id, user_id)
    lesson = db.get(LearningPlanLesson, (plan.id, document_id))
    if lesson is None:
        raise ApiError(404, "lesson_not_in_plan", "That lesson isn't in this plan")
    if done and lesson.done_at is None:
        lesson.done_at = now
        lesson.done_source = DoneSource.MANUAL
    elif not done:
        lesson.done_at = None
        lesson.done_source = None
    db.flush()
    complete_if_finished(db, plan, now=now)
    db.commit()
    return _response(db, plan, today)


# --- reading it back ----------------------------------------------------------


def _status(
    plan: LearningPlan, lessons: list[LearningPlanLesson], today: date
) -> tuple[ScheduleStatus, date | None]:
    """How the plan is going, and the end date to suggest when the days left
    can't carry what's left at the plan's own pace."""
    undone = [lesson for lesson in lessons if lesson.done_at is None]
    remaining = sum(lesson.estimated_minutes for lesson in undone)
    days_left = study_days(max(today, plan.start_date), plan.end_date, plan.weekdays)
    needed = math.ceil(remaining / plan.base_daily_minutes) if plan.base_daily_minutes else 0
    if undone and not days_left:
        return ScheduleStatus.OVERDUE, extend_for_load(
            max(plan.end_date, today - timedelta(days=1)), plan.weekdays, max(1, needed)
        )
    if days_left and remaining / len(days_left) > plan.base_daily_minutes * HEAVY_LOAD_FACTOR:
        return ScheduleStatus.HEAVY, extend_for_load(
            plan.end_date, plan.weekdays, max(1, needed - len(days_left))
        )
    if plan.last_replan_date == today and plan.last_replan_moved > 0:
        return ScheduleStatus.REPLANNED, None
    if any(lesson.done_at is not None and lesson.scheduled_date > today for lesson in lessons):
        return ScheduleStatus.AHEAD, None
    return ScheduleStatus.ON_TRACK, None


def _response(
    db: Session,
    plan: LearningPlan,
    today: date,
    lessons: list[LearningPlanLesson] | None = None,
) -> LearningPlanResponse:
    if lessons is None:
        lessons = _plan_lessons(db, plan.id)
    details = {
        row.id: row
        for row in db.execute(
            select(
                Document.id,
                Document.title,
                Document.sub_chapter_id,
                SubChapter.title.label("sub_title"),
            )
            .outerjoin(SubChapter, SubChapter.id == Document.sub_chapter_id)
            .where(Document.id.in_([lesson.document_id for lesson in lessons]))
        ).all()
    }
    described = [
        _Lesson(
            document_id=lesson.document_id,
            title=details[lesson.document_id].title,
            sub_chapter_id=details[lesson.document_id].sub_chapter_id,
            sub_chapter_title=details[lesson.document_id].sub_title,
            minutes=lesson.estimated_minutes,
        )
        for lesson in lessons
    ]
    active = plan.status == PlanStatus.ACTIVE
    schedule_status, suggested_end = _status(plan, lessons, today) if active else (None, None)
    book_title = db.scalar(select(Book.title).where(Book.id == plan.book_id)) or ""
    return LearningPlanResponse(
        id=plan.id,
        book_id=plan.book_id,
        book_title=book_title,
        sub_chapter_ids=[uuid.UUID(value) for value in plan.sub_chapter_ids],
        start_date=plan.start_date,
        end_date=plan.end_date,
        weekdays=mask_weekdays(plan.weekdays),
        skip_passed=plan.skip_passed,
        status=PlanStatus(plan.status),
        schedule_status=schedule_status,
        replanned_lessons=plan.last_replan_moved if plan.last_replan_date == today else 0,
        suggested_end_date=suggested_end,
        today=today,
        lesson_count=len(lessons),
        done_count=sum(lesson.done_at is not None for lesson in lessons),
        total_minutes=sum(lesson.estimated_minutes for lesson in lessons),
        remaining_minutes=sum(
            lesson.estimated_minutes for lesson in lessons if lesson.done_at is None
        ),
        created_at=plan.created_at,
        finished_at=plan.finished_at,
        days=_days(
            described,
            [lesson.scheduled_date for lesson in lessons],
            {lesson.document_id: lesson.done_source for lesson in lessons if lesson.done_at},
        ),
    )
