from datetime import date, datetime
from uuid import UUID

from pydantic import BaseModel

from app.activity.schemas import ActivityActorResponse
from app.notifications.constants import NotificationKind


class NotificationResponse(BaseModel):
    """One bubble under the bell. Flat, like an activity line: each kind
    fills what it needs, and the clients switch on `kind` to word it in the
    reader's language and decide where it leads."""

    id: UUID
    kind: NotificationKind
    created_at: datetime
    # challenge_received, new_follower. Read now, so a renamed learner shows
    # their current name.
    actor: ActivityActorResponse | None = None
    # challenge_received
    challenge_id: UUID | None = None
    # announcement. The title is read now, so an edited post shows its new one.
    post_id: UUID | None = None
    post_title: str | None = None
    # daily_question, plan_today
    for_date: date | None = None
    # plan_today (lessons left today), plan_replanned (lessons moved)
    plan_id: UUID | None = None
    lesson_count: int | None = None
