import math
import uuid
from dataclasses import dataclass
from datetime import date, datetime, timedelta
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.books.models import Book
from app.chapters.models import Chapter
from app.common.errors import ApiError
from app.documents.models import Document, DocumentVersion, LecturePdf
from app.learning_plans.constants import (
    ESTIMATE_VERSION,
    HEAVY_LOAD_FACTOR,
    MAX_PLAN_DAYS,
    MAX_PLANS_LISTED,
    BookOrder,
    DoneSource,
    PlanStatus,
    ScheduleStatus,
)
from app.learning_plans.models import LearningPlan, LearningPlanLesson
from app.learning_plans.recording import complete_if_finished
from app.learning_plans.schedule import (
    estimate_minutes,
    extend_for_load,
    interleave,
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
    PlanBookResponse,
    PlanDayResponse,
    PlanLessonResponse,
)
from app.progress.service import get_lesson_pass_state


@dataclass
class _Lesson:
    document_id: uuid.UUID
    title: str
    book_id: uuid.UUID | None
    book_title: str | None
    chapter_id: uuid.UUID | None
    chapter_title: str | None
    minutes: int


def _plan_not_found() -> ApiError:
    return ApiError(404, "plan_not_found", "Learning plan not found")


def _no_study_days() -> ApiError:
    return ApiError(
        422, "no_study_days", "There is no study day between those dates on the days chosen"
    )


# --- choosing lessons -------------------------------------------------------


def _pdf_pages(db: Session, document_ids: list[uuid.UUID]) -> dict[uuid.UUID, int]:
    """Each lesson's ready lecture PDF's page count, for the estimate."""
    if not document_ids:
        return {}
    rows = db.execute(
        select(LecturePdf.document_id, func.max(LecturePdf.page_count))
        .where(LecturePdf.document_id.in_(document_ids), LecturePdf.status == "ready")
        .group_by(LecturePdf.document_id)
    ).tuples()
    return {document_id: pages or 0 for document_id, pages in rows}


def _estimates(
    db: Session, rows: list[Any], question_counts: dict[uuid.UUID, int]
) -> dict[uuid.UUID, int]:
    """Minutes per lesson, from rows carrying `id` and `extracted_content`."""
    pages = _pdf_pages(db, [row.id for row in rows])
    return {
        row.id: estimate_minutes(
            _as_dict(row.extracted_content), question_counts.get(row.id, 0), pages.get(row.id, 0)
        )
        for row in rows
    }


def _reestimate(db: Session, user_id: uuid.UUID, plan: LearningPlan) -> None:
    """A plan made under an older estimate takes the current one. Its days
    stay as they are; its own pace is scaled by the same factor, so the
    status ("heavy" and so on) still compares like with like."""
    lessons = _plan_lessons(db, plan.id)
    rows = db.execute(
        select(Document.id, DocumentVersion.extracted_content)
        .outerjoin(DocumentVersion, DocumentVersion.id == Document.current_version_id)
        .where(Document.id.in_([lesson.document_id for lesson in lessons]))
    ).all()
    question_counts, _ = get_lesson_pass_state(db, user_id)
    minutes = _estimates(db, list(rows), question_counts)
    before = sum(lesson.estimated_minutes for lesson in lessons)
    for lesson in lessons:
        lesson.estimated_minutes = minutes.get(lesson.document_id, lesson.estimated_minutes)
    after = sum(lesson.estimated_minutes for lesson in lessons)
    if before:
        plan.base_daily_minutes = plan.base_daily_minutes * after / before
    plan.estimate_version = ESTIMATE_VERSION


def _resolve_lessons(
    db: Session, user_id: uuid.UUID, request: LearningPlanRequest
) -> tuple[list[_Lesson], int]:
    """The lessons of the chosen chapters, each with its time estimate,
    in the plan's order -- each book in its own order, the books one after
    another or mixed, as asked; and how many were left out for being passed
    already."""
    book_ids = request.book_ids
    book_titles = dict(
        db.execute(select(Book.id, Book.title).where(Book.id.in_(book_ids))).tuples().all()
    )
    if len(book_titles) != len(book_ids):
        raise ApiError(404, "book_not_found", "Book not found")
    book_position = {book_id: index for index, book_id in enumerate(book_ids)}
    wanted = set(request.chapter_ids)
    chapters = db.execute(
        select(Chapter.id, Chapter.title, Chapter.book_id)
        .where(Chapter.id.in_(wanted), Chapter.book_id.in_(book_ids))
        .order_by(Chapter.order_index, Chapter.created_at)
    ).all()
    if len(chapters) != len(wanted):
        raise ApiError(422, "invalid_chapters", "Every chapter must belong to a chosen book")
    if {row.book_id for row in chapters} != set(book_ids):
        raise ApiError(422, "empty_book", "Choose at least one chapter from every book")
    chapters = sorted(chapters, key=lambda row: book_position[row.book_id])  # stable
    chapter_order = {row.id: index for index, row in enumerate(chapters)}
    chapter_info = {row.id: row for row in chapters}

    rows = db.execute(
        select(Document.id, Document.title, Document.chapter_id, DocumentVersion.extracted_content)
        .outerjoin(DocumentVersion, DocumentVersion.id == Document.current_version_id)
        .where(Document.chapter_id.in_(wanted))
        .order_by(Document.order_index, Document.created_at.desc())
    ).all()
    rows = sorted(rows, key=lambda row: chapter_order[row.chapter_id])  # stable

    question_counts, passed = get_lesson_pass_state(db, user_id)
    minutes = _estimates(db, list(rows), question_counts)
    by_book: list[list[_Lesson]] = [[] for _ in book_ids]
    skipped = 0
    for row in rows:
        if request.skip_passed and row.id in passed:
            skipped += 1
            continue
        chapter = chapter_info[row.chapter_id]
        by_book[book_position[chapter.book_id]].append(
            _Lesson(
                document_id=row.id,
                title=row.title,
                book_id=chapter.book_id,
                book_title=book_titles[chapter.book_id],
                chapter_id=row.chapter_id,
                chapter_title=chapter.title,
                minutes=minutes[row.id],
            )
        )
    if request.book_order == BookOrder.PARALLEL:
        groups = [group for group in by_book if group]
        lessons = [
            groups[group][index]
            for group, index in interleave(
                [[lesson.minutes for lesson in group] for group in groups]
            )
        ]
    else:
        lessons = [lesson for group in by_book for lesson in group]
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
                book_id=lesson.book_id,
                book_title=lesson.book_title,
                chapter_id=lesson.chapter_id,
                chapter_title=lesson.chapter_title,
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
        name=request.name,
        book_ids=[str(book_id) for book_id in request.book_ids],
        book_order=request.book_order,
        chapter_ids=[str(chapter_id) for chapter_id in request.chapter_ids],
        start_date=request.start_date,
        end_date=request.end_date,
        weekdays=weekdays_mask(request.weekdays),
        skip_passed=request.skip_passed,
        base_daily_minutes=sum(lesson.minutes for lesson in lessons) / len(set(dates)),
        estimate_version=ESTIMATE_VERSION,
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


def get_active_plan(
    db: Session, user_id: uuid.UUID, *, now: datetime, today: date
) -> LearningPlanResponse | None:
    """The active plan, first catching it up with the calendar: unfinished
    lessons whose day has passed are spread over the days left.

    A write on a read path, like the question of the day's lazy draw -- there
    is no scheduler to do it overnight. It runs at most once a day in
    practice: once nothing is overdue, a read changes nothing.
    """
    plan = _active(db, user_id)
    if plan is None:
        return None
    if plan.estimate_version < ESTIMATE_VERSION:
        _reestimate(db, user_id, plan)
        db.commit()
    lessons = _plan_lessons(db, plan.id)
    if not lessons:
        # Every lesson's gone from the library, books and all: nothing to follow.
        plan.status = PlanStatus.ABANDONED
        plan.finished_at = now
        db.commit()
        return None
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


def _books(db: Session, plans: list[LearningPlan]) -> dict[uuid.UUID, list[PlanBookResponse]]:
    """Each plan's books still in the library, in the order chosen."""
    ids = {uuid.UUID(book_id) for plan in plans for book_id in plan.book_ids}
    titles = (
        dict(db.execute(select(Book.id, Book.title).where(Book.id.in_(ids))).tuples().all())
        if ids
        else {}
    )
    return {
        plan.id: [
            PlanBookResponse(id=book_id, title=titles[book_id])
            for book_id in map(uuid.UUID, plan.book_ids)
            if book_id in titles
        ]
        for plan in plans
    }


def list_plans(db: Session, user_id: uuid.UUID) -> list[LearningPlanSummaryResponse]:
    plans = list(
        db.scalars(
            select(LearningPlan)
            .where(LearningPlan.user_id == user_id)
            .order_by(LearningPlan.created_at.desc())
            .limit(MAX_PLANS_LISTED)
        )
    )
    books = _books(db, plans)
    counts: dict[uuid.UUID, tuple[int, int]] = {}
    if plans:
        for plan_id, done_at in db.execute(
            select(LearningPlanLesson.plan_id, LearningPlanLesson.done_at).where(
                LearningPlanLesson.plan_id.in_([plan.id for plan in plans])
            )
        ).tuples():
            total, done = counts.get(plan_id, (0, 0))
            counts[plan_id] = (total + 1, done + (done_at is not None))
    return [
        LearningPlanSummaryResponse(
            id=plan.id,
            name=plan.name,
            books=books[plan.id],
            start_date=plan.start_date,
            end_date=plan.end_date,
            status=PlanStatus(plan.status),
            lesson_count=counts.get(plan.id, (0, 0))[0],
            done_count=counts.get(plan.id, (0, 0))[1],
            created_at=plan.created_at,
            finished_at=plan.finished_at,
        )
        for plan in plans
    ]


def update_plan(
    db: Session,
    plan_id: uuid.UUID,
    user_id: uuid.UUID,
    request: LearningPlanUpdateRequest,
    *,
    today: date,
) -> LearningPlanResponse:
    """A new name, end date or study days. New dates or days spread the
    unfinished lessons again over what that leaves, and the new spread becomes
    the plan's own load."""
    plan = _owned_active(db, plan_id, user_id)
    if "name" in request.model_fields_set:
        plan.name = request.name
    if request.end_date is None and request.weekdays is None:
        db.commit()
        return _response(db, plan, today)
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
                Document.chapter_id,
                Chapter.title.label("chapter_title"),
                Book.id.label("book_id"),
                Book.title.label("book_title"),
            )
            .outerjoin(Chapter, Chapter.id == Document.chapter_id)
            .outerjoin(Book, Book.id == Chapter.book_id)
            .where(Document.id.in_([lesson.document_id for lesson in lessons]))
        ).all()
    }
    described = [
        _Lesson(
            document_id=lesson.document_id,
            title=details[lesson.document_id].title,
            book_id=details[lesson.document_id].book_id,
            book_title=details[lesson.document_id].book_title,
            chapter_id=details[lesson.document_id].chapter_id,
            chapter_title=details[lesson.document_id].chapter_title,
            minutes=lesson.estimated_minutes,
        )
        for lesson in lessons
    ]
    active = plan.status == PlanStatus.ACTIVE
    schedule_status, suggested_end = _status(plan, lessons, today) if active else (None, None)
    return LearningPlanResponse(
        id=plan.id,
        name=plan.name,
        books=_books(db, [plan])[plan.id],
        book_order=BookOrder(plan.book_order),
        chapter_ids=[uuid.UUID(value) for value in plan.chapter_ids],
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
