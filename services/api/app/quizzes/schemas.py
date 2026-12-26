from datetime import datetime
from typing import Any, Literal
from uuid import UUID

from pydantic import BaseModel, Field

from app.questions.schemas import QuestionRevealResponse


class QuizSessionCreateRequest(BaseModel):
    # question_count and duration_seconds are deliberately NOT bounded with
    # Field(ge=..., le=...): that reports out-of-range as Pydantic's
    # automatic 422 validation_error, and §7.2/§7.4 pin it as a 400
    # invalid_request carrying the offending field in `details`. The bounds
    # are enforced in the service instead (`_validate_bounds`).
    # Topic axis: any mix of levels, all OR-ed together and expanded to
    # lessons server-side. Tag axis: AND-ed (see apply_published_filter).
    chapter_ids: list[UUID] = Field(default_factory=list)
    document_ids: list[UUID] = Field(default_factory=list)
    tag_ids: list[UUID] = Field(default_factory=list)
    question_count: int
    duration_seconds: int | None = None
    reveal_mode: Literal["immediate", "on_finish"]
    # "repeat": only the questions this learner has to repeat -- missed and
    # not since got right twice in a row -- the longest-ago answered first,
    # rather than a random draw (QUIZ-14).
    focus: Literal["all", "repeat"] = "all"
    # What started it, kept in the session's filter: the plan's "Today" list
    # ticks its quiz off by it.
    source: Literal["plan_today"] | None = None


class QuestionInSessionResponse(BaseModel):
    position: int
    prompt: str
    kind: Literal["single", "multi"]
    scoring_scheme: str
    points_possible: int
    options: list[dict[str, Any]]
    selected_option_ids: list[str] | None
    answered_at: datetime | None
    points_awarded: int | None
    outcome: Literal["correct", "partial", "incorrect"] | None


class QuizSessionResponse(BaseModel):
    id: UUID
    status: Literal["active", "paused", "completed", "expired", "cancelled"]
    reveal_mode: Literal["immediate", "on_finish"]
    question_count: int
    duration_seconds: int | None
    remaining_seconds: int | None
    server_time: datetime
    points_awarded: int | None
    points_possible: int | None
    finished_at: datetime | None
    questions: list[QuestionInSessionResponse]


class AnswerRequest(BaseModel):
    selected_option_ids: list[str] = Field(default_factory=list)


class AnswerSavedResponse(BaseModel):
    saved: bool = True


class QuestionResultResponse(QuestionRevealResponse):
    """The shared reveal plus the one thing only a session has: where the
    question sat in the frozen draw."""

    position: int


class QuizSessionResultsResponse(BaseModel):
    id: UUID
    status: Literal["completed", "expired", "cancelled"]
    reveal_mode: Literal["immediate", "on_finish"]
    points_awarded: int | None
    points_possible: int | None
    finished_at: datetime | None
    questions: list[QuestionResultResponse]


class QuizSessionHistoryItem(BaseModel):
    id: UUID
    status: Literal["active", "paused", "completed", "expired", "cancelled"]
    reveal_mode: Literal["immediate", "on_finish"]
    question_count: int
    points_awarded: int | None
    points_possible: int | None
    finished_at: datetime | None
    created_at: datetime


class AvailableCountResponse(BaseModel):
    available: int
