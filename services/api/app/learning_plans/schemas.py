from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from app.learning_plans.constants import (
    MAX_PLAN_BOOKS,
    MAX_PLAN_NAME_LENGTH,
    BookOrder,
    DoneSource,
    PlanStatus,
    ScheduleStatus,
    TodayKind,
)


def _clean_weekdays(value: list[int]) -> list[int]:
    if any(day < 0 or day > 6 for day in value):
        raise ValueError("weekdays run from 0 (Monday) to 6 (Sunday)")
    return sorted(set(value))


def _clean_name(value: str | None) -> str | None:
    """Trimmed, and blank means no name."""
    return (value or "").strip() or None


class LearningPlanRequest(BaseModel):
    """What a learner chooses in the plan wizard. `book_ids` are in the order
    chosen, and every one needs at least one of `chapter_ids`; `weekdays`
    are 0 (Monday) to 6 (Sunday)."""

    book_ids: list[UUID] = Field(min_length=1, max_length=MAX_PLAN_BOOKS)
    book_order: BookOrder = BookOrder.PARALLEL
    chapter_ids: list[UUID] = Field(min_length=1)
    start_date: date
    end_date: date
    weekdays: list[int] = Field(min_length=1)
    skip_passed: bool = True
    name: str | None = Field(default=None, max_length=MAX_PLAN_NAME_LENGTH)

    _weekdays = field_validator("weekdays")(_clean_weekdays)
    _name = field_validator("name")(_clean_name)

    @field_validator("book_ids")
    @classmethod
    def _distinct_books(cls, value: list[UUID]) -> list[UUID]:
        if len(set(value)) != len(value):
            raise ValueError("a book can be chosen only once")
        return value


class LearningPlanCreateRequest(LearningPlanRequest):
    # Abandon the active plan, if any, rather than refusing.
    replace: bool = False


class LearningPlanUpdateRequest(BaseModel):
    """Only what's sent changes. A new end date or new days re-spread the
    plan; a name alone doesn't, and a blank one clears it."""

    name: str | None = Field(default=None, max_length=MAX_PLAN_NAME_LENGTH)
    end_date: date | None = None
    weekdays: list[int] | None = Field(default=None, min_length=1)

    @field_validator("weekdays")
    @classmethod
    def _weekdays(cls, value: list[int] | None) -> list[int] | None:
        return None if value is None else _clean_weekdays(value)

    _name = field_validator("name")(_clean_name)


class PlanBookResponse(BaseModel):
    id: UUID
    title: str


class PlanLessonResponse(BaseModel):
    document_id: UUID
    title: str
    book_id: UUID | None
    book_title: str | None
    chapter_id: UUID | None
    chapter_title: str | None
    estimated_minutes: int
    done: bool
    done_source: DoneSource | None


class PlanDayResponse(BaseModel):
    date: date
    minutes: int
    lessons: list[PlanLessonResponse]


class LearningPlanPreviewResponse(BaseModel):
    """The schedule a request would make, not saved. `days` lists only the
    days that got lessons; `study_day_count` is every study day in range, so
    `finish_date` before `end_date` means the plan finishes early."""

    lesson_count: int
    skipped_passed_count: int
    total_minutes: int
    study_day_count: int
    daily_minutes: float
    finish_date: date
    days: list[PlanDayResponse]


class LearningPlanResponse(BaseModel):
    id: UUID
    name: str | None
    # The plan's books still in the library, in the order chosen.
    books: list[PlanBookResponse]
    book_order: BookOrder
    chapter_ids: list[UUID]
    start_date: date
    end_date: date
    weekdays: list[int]
    skip_passed: bool
    status: PlanStatus
    # Only for an active plan: how it's going, and what to suggest.
    schedule_status: ScheduleStatus | None
    replanned_lessons: int
    suggested_end_date: date | None
    today: date
    lesson_count: int
    done_count: int
    total_minutes: int
    remaining_minutes: int
    created_at: datetime
    finished_at: datetime | None
    days: list[PlanDayResponse]


class PlanTodayItem(BaseModel):
    """One thing to do today. `count` is cards, questions or 1; `minutes`
    is what it takes (0 for a review list already worked through). A
    lesson carries its plan row and question progress; a quiz carries the
    lessons it draws from (`document_ids`)."""

    kind: TodayKind
    key: str
    title: str | None = None
    document_id: UUID | None = None
    document_ids: list[UUID] = Field(default_factory=list)
    count: int
    minutes: int
    done: bool
    lesson: PlanLessonResponse | None = None
    question_count: int = 0
    answered_count: int = 0


class PlanTodayResponse(BaseModel):
    """Today's checklist: review first, then the plan's lessons. Without an
    active plan it still lists review (`plan_id` null)."""

    today: date
    plan_id: UUID | None
    is_study_day: bool
    items: list[PlanTodayItem]


class ActiveLearningPlanResponse(BaseModel):
    """The institution's today, which the plan wizard starts from, and the
    active plan if there is one."""

    today: date
    plan: LearningPlanResponse | None


class LearningPlanSummaryResponse(BaseModel):
    id: UUID
    name: str | None
    books: list[PlanBookResponse]
    start_date: date
    end_date: date
    status: PlanStatus
    lesson_count: int
    done_count: int
    created_at: datetime
    finished_at: datetime | None
