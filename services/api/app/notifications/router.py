from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy.orm import Session

from app.auth.dependencies import get_current_user
from app.auth.schemas import AuthenticatedUser
from app.daily.dependencies import Clock, get_clock
from app.db.session import get_db
from app.notifications.schemas import NotificationResponse
from app.notifications.service import dismiss_all, dismiss_notification, list_notifications
from app.users.service import get_or_create_profile

router = APIRouter(prefix="/v1/me/notifications", tags=["notifications"])


@router.get("", response_model=list[NotificationResponse])
def read_notifications(
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> list[NotificationResponse]:
    """The bell: open notifications, newest first."""
    profile = get_or_create_profile(db, user)
    return list_notifications(db, profile, now=clock.now, today=clock.today)


# Declared before /{notification_id}/dismiss so "dismiss-all" never reads as an id.
@router.post("/dismiss-all", status_code=204)
def clear_notifications(
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> Response:
    dismiss_all(db, user.id, now=clock.now)
    return Response(status_code=204)


@router.post("/{notification_id}/dismiss", status_code=204)
def close_notification(
    notification_id: UUID,
    user: AuthenticatedUser = Depends(get_current_user),
    clock: Clock = Depends(get_clock),
    db: Session = Depends(get_db),
) -> Response:
    dismiss_notification(db, user.id, notification_id, now=clock.now)
    return Response(status_code=204)
