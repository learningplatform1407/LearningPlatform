import uuid
from datetime import datetime

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from app.activity.constants import ActivityKind
from app.activity.recording import record_event
from app.learning_plans.constants import DoneSource, PlanStatus
from app.learning_plans.models import LearningPlan, LearningPlanLesson

# Imported by app.progress to tick a lesson the moment it's passed, so like
# app/activity/recording.py it depends on nothing but its own models and the
# activity log: the rest of the plan service reads progress, and importing
# that from here would be a cycle.


def complete_if_finished(db: Session, plan: LearningPlan, *, now: datetime) -> None:
    """Marks an active plan completed once every lesson in it is done, and
    tells the people following the learner. Never commits."""
    if plan.status != PlanStatus.ACTIVE:
        return
    total, done = db.execute(
        select(func.count(), func.count(LearningPlanLesson.done_at)).where(
            LearningPlanLesson.plan_id == plan.id
        )
    ).one()
    if total == 0 or done < total:
        return
    plan.status = PlanStatus.COMPLETED
    plan.finished_at = now
    record_event(
        db,
        user_id=plan.user_id,
        kind=ActivityKind.PLAN_COMPLETED,
        now=now,
        subject_id=plan.id,
        payload={"book_ids": list(plan.book_ids), "lesson_count": total},
    )


def tick_passed_lesson(
    db: Session, *, user_id: uuid.UUID, document_id: uuid.UUID, now: datetime
) -> None:
    """Passing a lesson's questions ticks it in the learner's active plan, if
    it's there and not ticked yet. Never commits: the answer's transaction
    owns that."""
    row = db.execute(
        select(LearningPlan, LearningPlanLesson)
        .join(LearningPlanLesson, LearningPlanLesson.plan_id == LearningPlan.id)
        .where(
            LearningPlan.user_id == user_id,
            LearningPlan.status == PlanStatus.ACTIVE,
            LearningPlanLesson.document_id == document_id,
            LearningPlanLesson.done_at.is_(None),
        )
    ).first()
    if row is None:
        return
    plan, lesson = row
    lesson.done_at = now
    lesson.done_source = DoneSource.PASSED
    db.flush()
    complete_if_finished(db, plan, now=now)
