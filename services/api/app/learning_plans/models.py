import uuid
from datetime import date, datetime

from sqlalchemy import (
    JSON,
    CheckConstraint,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Index,
    Integer,
    SmallInteger,
    String,
    text,
)
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base
from app.learning_plans.constants import BookOrder, PlanStatus


class LearningPlan(Base):
    """A learner's schedule for working through parts of one or more books:
    the lessons of the chapters they chose, spread over the weekdays they
    study between two dates (docs/architecture/learning-plans.md).

    One active plan per learner -- the partial unique index -- with finished
    and abandoned ones kept as history. `weekdays` is a bitmask, Monday bit 0.
    `base_daily_minutes` is the load per study day the plan started with, the
    yardstick for calling the days left "heavy" after falling behind.
    `book_ids` (in the order chosen) and `chapter_ids` record the choice
    itself, beyond the lessons it resolved to then; they are plain ids, not
    foreign keys, so deleting a book takes its lessons out of the plan (they
    cascade) but leaves the plan. `book_order` says how the books were laid
    out across the days; the lessons' `position` already carries the result.
    `name` is the learner's own title; without one, the apps name the plan by
    its books.
    """

    __tablename__ = "learning_plans"
    __table_args__ = (
        CheckConstraint(
            "status IN ('active', 'completed', 'abandoned')", name="ck_learning_plans_status"
        ),
        CheckConstraint(
            "book_order IN ('parallel', 'sequential')", name="ck_learning_plans_book_order"
        ),
        CheckConstraint("end_date >= start_date", name="ck_learning_plans_dates"),
        CheckConstraint("weekdays > 0 AND weekdays < 128", name="ck_learning_plans_weekdays"),
        Index(
            "uq_learning_plans_one_active",
            "user_id",
            unique=True,
            postgresql_where=text("status = 'active'"),
            sqlite_where=text("status = 'active'"),
        ),
        Index("ix_learning_plans_user_id_created_at", "user_id", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"))
    name: Mapped[str | None] = mapped_column(String, default=None)
    book_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    book_order: Mapped[str] = mapped_column(String, default=BookOrder.PARALLEL)
    chapter_ids: Mapped[list[str]] = mapped_column(JSON, default=list)
    start_date: Mapped[date] = mapped_column(Date)
    end_date: Mapped[date] = mapped_column(Date)
    weekdays: Mapped[int] = mapped_column(SmallInteger)
    skip_passed: Mapped[bool] = mapped_column(default=True)
    base_daily_minutes: Mapped[float] = mapped_column(Float)
    # Which time estimate the lessons were measured with (ESTIMATE_VERSION).
    estimate_version: Mapped[int] = mapped_column(Integer, default=1, server_default="1")
    status: Mapped[str] = mapped_column(String, default=PlanStatus.ACTIVE)
    # The latest re-plan, for the one-day "lessons were moved" note.
    last_replan_date: Mapped[date | None] = mapped_column(Date, default=None)
    last_replan_moved: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)


class LearningPlanLesson(Base):
    """One lesson in a plan: its place in the plan's order, its time estimate (taken
    once, when the plan was made), the day it's planned for and whether it's
    done.

    `scheduled_date` is stored rather than computed on every read so a day's
    list holds still while the learner works through it; it moves only when
    the plan is re-spread (falling behind, or an edit).
    """

    __tablename__ = "learning_plan_lessons"
    __table_args__ = (
        CheckConstraint(
            "done_source IS NULL OR done_source IN ('manual', 'passed')",
            name="ck_learning_plan_lessons_done_source",
        ),
        Index("ix_learning_plan_lessons_document_id", "document_id"),
    )

    plan_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("learning_plans.id", ondelete="CASCADE"), primary_key=True
    )
    document_id: Mapped[uuid.UUID] = mapped_column(
        ForeignKey("documents.id", ondelete="CASCADE"), primary_key=True
    )
    position: Mapped[int] = mapped_column(Integer)
    estimated_minutes: Mapped[int] = mapped_column(Integer)
    scheduled_date: Mapped[date] = mapped_column(Date)
    done_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
    done_source: Mapped[str | None] = mapped_column(String, default=None)
