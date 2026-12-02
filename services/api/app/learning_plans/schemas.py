from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel, Field, field_validator

from app.learning_plans.constants import DoneSource, PlanStatus, ScheduleStatus


def _clean_weekdays(value: list[int]) -> list[int]:
    if any(day < 0 or day > 6 for day in value):
        raise ValueError("weekdays run from 0 (Monday) to 6 (Sunday)")
    return sorted(set(value))


class LearningPlanRequest(BaseModel):
    """What a learner chooses in the plan wizard. `weekdays` are 0 (Monday)
    to 6 (Sunday)."""

    book_id: UUID
    sub_chapter_ids: list[UUID] = Field(min_length=1)
    start_date: date
    end_date: date
    weekdays: list[int] = Field(min_length=1)
    skip_passed: bool = True

    _weekdays = field_validator("weekdays")(_clean_weekdays)


class LearningPlanCreateRequest(LearningPlanRequest):
    # Abandon the active plan, if any, rather than refusing.
    replace: bool = False


class LearningPlanUpdateRequest(BaseModel):
    end_date: date | None = None
    weekdays: list[int] | None = Field(default=None, min_length=1)

    @field_validator("weekdays")
    @classmethod
    def _weekdays(cls, value: list[int] | None) -> list[int] | None:
        return None if value is None else _clean_weekdays(value)


class PlanLessonResponse(BaseModel):
    document_id: UUID
    title: str
    sub_chapter_id: UUID | None
    sub_chapter_title: str | None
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
    book_id: UUID
    book_title: str
    sub_chapter_ids: list[UUID]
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


class ActiveLearningPlanResponse(BaseModel):
    """The institution's today, which the plan wizard starts from, and the
    active plan if there is one."""

    today: date
    plan: LearningPlanResponse | None


class LearningPlanSummaryResponse(BaseModel):
    id: UUID
    book_id: UUID
    book_title: str
    start_date: date
    end_date: date
    status: PlanStatus
    lesson_count: int
    done_count: int
    created_at: datetime
    finished_at: datetime | None
