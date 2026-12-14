import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import JSON, DateTime, ForeignKey, Index, String
from sqlalchemy.orm import Mapped, mapped_column

from app.db.base import Base


class Notification(Base):
    """One item in a learner's bell: a challenge came in, someone followed
    them, an announcement went up, today's question or plan is waiting.

    Two ways in. Things another person does (a challenge, a follow) are
    written when they happen, by app/notifications/writer.py. Things the
    calendar does (a new day's question, today's plan lessons, a re-plan) and
    announcements, which go to everyone, are written lazily when the learner
    reads the bell -- there is no scheduler, the same reason the question of
    the day is drawn on first read.

    `subject` is what the notification is about (a challenge id, a follower
    id, a date), so the unique index records each one once: a learner who
    closes today's question isn't shown it again on the next read.

    Closing sets `dismissed_at` rather than deleting, for that same reason.
    """

    __tablename__ = "notifications"
    __table_args__ = (
        Index("ix_notifications_user_id_created_at", "user_id", "created_at"),
        Index(
            "uq_notifications_user_id_kind_subject",
            "user_id",
            "kind",
            "subject",
            unique=True,
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(primary_key=True, default=uuid.uuid4)
    user_id: Mapped[uuid.UUID] = mapped_column(ForeignKey("profiles.id", ondelete="CASCADE"))
    kind: Mapped[str] = mapped_column(String)
    subject: Mapped[str] = mapped_column(String)
    payload: Mapped[dict[str, Any]] = mapped_column(JSON, default=dict)
    created_at: Mapped[datetime] = mapped_column(DateTime(timezone=True))
    dismissed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True), default=None)
