from uuid import UUID

from fastapi import APIRouter, Depends
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.daily.dependencies import Clock, get_clock
from app.db.session import get_db
from app.learning_plans.schemas import (
    ActiveLearningPlanResponse,
    LearningPlanCreateRequest,
    LearningPlanPreviewResponse,
    LearningPlanRequest,
    LearningPlanResponse,
    LearningPlanSummaryResponse,
    LearningPlanUpdateRequest,
    PlanTodayResponse,
)
from app.learning_plans.service import (
    abandon_plan,
    create_plan,
    get_active_plan,
    list_plans,
    preview_plan,
    set_lesson_done,
    update_plan,
)
from app.learning_plans.today import get_today
from app.users.service import get_or_create_profile

# Days are the institution's, through the question of the day's clock, so
# "today" in a plan and "today's question" always agree.
router = APIRouter(prefix="/v1/learning-plans", tags=["learning-plans"])


@router.post("/preview", response_model=LearningPlanPreviewResponse)
def preview(
    data: LearningPlanRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> LearningPlanPreviewResponse:
    """The schedule these choices would make, without saving anything."""
    return preview_plan(db, user.id, data, clock.today)


@router.post("", response_model=LearningPlanResponse)
def create(
    data: LearningPlanCreateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> LearningPlanResponse:
    profile = get_or_create_profile(db, user)
    return create_plan(db, profile.id, data, now=clock.now, today=clock.today)


@router.get("/active", response_model=ActiveLearningPlanResponse)
def read_active(
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> ActiveLearningPlanResponse:
    """Today, and the active plan or null, caught up with the calendar first.
    The day comes along even without a plan: a new one starts from it."""
    return ActiveLearningPlanResponse(
        today=clock.today, plan=get_active_plan(db, user.id, now=clock.now, today=clock.today)
    )


@router.get("/active/today", response_model=PlanTodayResponse)
def read_today(
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> PlanTodayResponse:
    """What to study today: review (the question of the day, due flashcards
    and review words, questions to repeat, a short quiz on recent lessons),
    then the active plan's lessons for today. Review is listed without a
    plan too."""
    return get_today(db, user.id, now=clock.now, today=clock.today)


@router.get("", response_model=list[LearningPlanSummaryResponse])
def read_history(
    user: AuthenticatedUser = Depends(get_current_user),
    db: Session = Depends(get_db),
) -> list[LearningPlanSummaryResponse]:
    """Every plan, newest first, the active one included."""
    return list_plans(db, user.id)


@router.patch("/{plan_id}", response_model=LearningPlanResponse)
def update(
    plan_id: UUID,
    data: LearningPlanUpdateRequest,
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> LearningPlanResponse:
    return update_plan(db, plan_id, user.id, data, today=clock.today)


@router.post("/{plan_id}/abandon", response_model=LearningPlanSummaryResponse)
def abandon(
    plan_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> LearningPlanSummaryResponse:
    return abandon_plan(db, plan_id, user.id, now=clock.now)


@router.put("/{plan_id}/lessons/{document_id}/done", response_model=LearningPlanResponse)
def tick(
    plan_id: UUID,
    document_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> LearningPlanResponse:
    return set_lesson_done(
        db, plan_id, document_id, user.id, done=True, now=clock.now, today=clock.today
    )


@router.delete("/{plan_id}/lessons/{document_id}/done", response_model=LearningPlanResponse)
def untick(
    plan_id: UUID,
    document_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> LearningPlanResponse:
    return set_lesson_done(
        db, plan_id, document_id, user.id, done=False, now=clock.now, today=clock.today
    )
