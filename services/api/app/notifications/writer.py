"""Writing and closing notifications, for the features that cause them.

Its own module, with only the model behind it, so challenges and social can
call it without importing the bell's read path (which reaches into daily,
learning plans and feed).
"""

import uuid
from datetime import datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from app.notifications.constants import NotificationKind
from app.notifications.models import Notification


def notify(
    db: Session,
    user_id: uuid.UUID,
    kind: NotificationKind,
    subject: str,
    *,
    now: datetime,
    payload: dict[str, Any] | None = None,
) -> None:
    """Adds a notification, once per (user, kind, subject). Doesn't commit.

    Checked first and then guarded by a savepoint, so two requests racing to
    write the same one leave a single row and neither fails.
    """
    exists = db.scalar(
        select(Notification.id).where(
            Notification.user_id == user_id,
            Notification.kind == kind,
            Notification.subject == subject,
        )
    )
    if exists is not None:
        return
    savepoint = db.begin_nested()
    try:
        db.add(
            Notification(
                user_id=user_id,
                kind=kind,
                subject=subject,
                payload=payload or {},
                created_at=now,
            )
        )
        db.flush()
    except IntegrityError:
        savepoint.rollback()
        return
    savepoint.commit()


def dismiss_subject(
    db: Session, user_id: uuid.UUID, kind: NotificationKind, subject: str, *, now: datetime
) -> None:
    """Closes a notification that has been dealt with elsewhere -- a challenge
    accepted from its page, say. Doesn't commit."""
    db.execute(
        update(Notification)
        .where(
            Notification.user_id == user_id,
            Notification.kind == kind,
            Notification.subject == subject,
            Notification.dismissed_at.is_(None),
        )
        .values(dismissed_at=now)
    )
