"""The bell: catching it up with the calendar, listing it, closing it."""

import uuid
from datetime import UTC, date, datetime
from typing import Any

from sqlalchemy import select, update
from sqlalchemy.orm import Session

from app.activity.schemas import ActivityActorResponse
from app.challenges.models import Challenge
from app.common.errors import ApiError
from app.daily.service import ensure_today, get_attempt
from app.feed.models import FeedPost
from app.learning_plans.service import get_active_plan
from app.notifications.constants import (
    ANNOUNCEMENT_LOOKBACK,
    MAX_NOTIFICATIONS,
    NotificationKind,
)
from app.notifications.models import Notification
from app.notifications.schemas import NotificationResponse
from app.notifications.writer import notify
from app.social.visibility import is_public
from app.users.models import Profile


def _dismiss_other_subjects(
    db: Session,
    user_id: uuid.UUID,
    kind: NotificationKind,
    keep: str | None,
    now: datetime,
) -> None:
    """Closes this kind's open notifications other than `keep` (all of them
    when `keep` is None): yesterday's question once today's is in, today's
    plan once its lessons are done."""
    statement = update(Notification).where(
        Notification.user_id == user_id,
        Notification.kind == kind,
        Notification.dismissed_at.is_(None),
    )
    if keep is not None:
        statement = statement.where(Notification.subject != keep)
    db.execute(statement.values(dismissed_at=now))


def _sync_daily_question(db: Session, user_id: uuid.UUID, now: datetime, today: date) -> None:
    day = ensure_today(db, today=today)
    waiting = day is not None and get_attempt(db, user_id=user_id, for_date=today) is None
    subject = today.isoformat()
    if waiting:
        notify(db, user_id, NotificationKind.DAILY_QUESTION, subject, now=now)
    _dismiss_other_subjects(
        db, user_id, NotificationKind.DAILY_QUESTION, subject if waiting else None, now
    )


def _sync_plan(db: Session, user_id: uuid.UUID, now: datetime, today: date) -> None:
    # The plan's own read: it re-plans an overdue plan first, which is what
    # makes a re-plan something to tell the learner about.
    plan = get_active_plan(db, user_id, now=now, today=today)
    today_subject: str | None = None
    replan_subject: str | None = None
    if plan is not None:
        left = sum(
            1 for day in plan.days if day.date == today for lesson in day.lessons if not lesson.done
        )
        if left:
            today_subject = f"{plan.id}:{today.isoformat()}"
            notify(
                db,
                user_id,
                NotificationKind.PLAN_TODAY,
                today_subject,
                now=now,
                payload={"plan_id": str(plan.id), "lesson_count": left},
            )
        if plan.replanned_lessons:
            replan_subject = f"{plan.id}:{today.isoformat()}"
            notify(
                db,
                user_id,
                NotificationKind.PLAN_REPLANNED,
                replan_subject,
                now=now,
                payload={"plan_id": str(plan.id), "lesson_count": plan.replanned_lessons},
            )
    _dismiss_other_subjects(db, user_id, NotificationKind.PLAN_TODAY, today_subject, now)
    _dismiss_other_subjects(db, user_id, NotificationKind.PLAN_REPLANNED, replan_subject, now)


def _sync_announcements(db: Session, profile: Profile, now: datetime) -> None:
    """Announcements go to everyone, so they're handed out on read rather
    than written once per learner when posted."""
    since = now - ANNOUNCEMENT_LOOKBACK
    joined = profile.created_at
    if joined is not None:
        # SQLite (the test suite) hands back naive datetimes; Postgres doesn't.
        joined = joined if joined.tzinfo else joined.replace(tzinfo=UTC)
        since = max(since, joined)
    posts = db.scalars(
        select(FeedPost)
        .where(FeedPost.published_at >= since)
        .order_by(FeedPost.published_at.desc())
        .limit(MAX_NOTIFICATIONS)
    ).all()
    seen = set(
        db.scalars(
            select(Notification.subject).where(
                Notification.user_id == profile.id,
                Notification.kind == NotificationKind.ANNOUNCEMENT,
                Notification.subject.in_([str(post.id) for post in posts]),
            )
        )
    )
    for post in posts:
        if str(post.id) in seen:
            continue
        notify(
            db,
            profile.id,
            NotificationKind.ANNOUNCEMENT,
            str(post.id),
            # The post's own time, so the bell's order is the order things
            # happened in, not the order the learner happened to look.
            now=post.published_at,
        )


def _actor(profile: Profile) -> ActivityActorResponse:
    return ActivityActorResponse(
        id=profile.id, display_name=profile.display_name, avatar_url=profile.avatar_url
    )


def _uuid(value: Any) -> uuid.UUID | None:
    try:
        return uuid.UUID(str(value))
    except ValueError:
        return None


def _responses(db: Session, rows: list[Notification]) -> list[NotificationResponse]:
    """Each row with what it's about read now. A row whose subject is gone --
    a deleted post, a challenge removed with its sender, a follower who went
    private -- is left out rather than shown half-empty."""
    by_kind: dict[str, set[uuid.UUID]] = {}
    for row in rows:
        subject = _uuid(row.subject)
        if subject is not None:
            by_kind.setdefault(row.kind, set()).add(subject)

    challenges = {
        challenge.id: challenge
        for challenge in db.scalars(
            select(Challenge).where(
                Challenge.id.in_(by_kind.get(NotificationKind.CHALLENGE_RECEIVED, set()))
            )
        )
    }
    actor_ids = {challenge.challenger_id for challenge in challenges.values()} | by_kind.get(
        NotificationKind.NEW_FOLLOWER, set()
    )
    actors = {
        profile.id: profile
        for profile in db.scalars(
            select(Profile).where(Profile.id.in_(actor_ids), is_public(Profile.id))
        )
    }
    posts = {
        post.id: post
        for post in db.scalars(
            select(FeedPost).where(
                FeedPost.id.in_(by_kind.get(NotificationKind.ANNOUNCEMENT, set()))
            )
        )
    }

    responses: list[NotificationResponse] = []
    for row in rows:
        base = {"id": row.id, "kind": row.kind, "created_at": row.created_at}
        subject = _uuid(row.subject)
        if row.kind == NotificationKind.CHALLENGE_RECEIVED:
            challenge = challenges.get(subject) if subject else None
            sender = actors.get(challenge.challenger_id) if challenge else None
            if challenge is None or sender is None:
                continue
            responses.append(
                NotificationResponse(**base, actor=_actor(sender), challenge_id=challenge.id)
            )
        elif row.kind == NotificationKind.NEW_FOLLOWER:
            follower = actors.get(subject) if subject else None
            if follower is None:
                continue
            responses.append(NotificationResponse(**base, actor=_actor(follower)))
        elif row.kind == NotificationKind.ANNOUNCEMENT:
            post = posts.get(subject) if subject else None
            if post is None:
                continue
            responses.append(NotificationResponse(**base, post_id=post.id, post_title=post.title))
        elif row.kind == NotificationKind.DAILY_QUESTION:
            responses.append(NotificationResponse(**base, for_date=date.fromisoformat(row.subject)))
        elif row.kind in (NotificationKind.PLAN_TODAY, NotificationKind.PLAN_REPLANNED):
            plan_id, _, day = row.subject.partition(":")
            responses.append(
                NotificationResponse(
                    **base,
                    plan_id=_uuid(plan_id),
                    for_date=date.fromisoformat(day),
                    lesson_count=row.payload.get("lesson_count"),
                )
            )
    return responses


def list_notifications(
    db: Session, profile: Profile, *, now: datetime, today: date
) -> list[NotificationResponse]:
    """The open notifications, newest first, after catching the bell up with
    today: a write on a read path, like the question of the day's draw."""
    _sync_daily_question(db, profile.id, now, today)
    _sync_plan(db, profile.id, now, today)
    _sync_announcements(db, profile, now)
    db.commit()
    rows = db.scalars(
        select(Notification)
        .where(Notification.user_id == profile.id, Notification.dismissed_at.is_(None))
        .order_by(Notification.created_at.desc(), Notification.id)
        .limit(MAX_NOTIFICATIONS)
    ).all()
    return _responses(db, list(rows))


def dismiss_notification(
    db: Session, user_id: uuid.UUID, notification_id: uuid.UUID, *, now: datetime
) -> None:
    notification = db.get(Notification, notification_id)
    if notification is None or notification.user_id != user_id:
        raise ApiError(404, "not_found", "Notification not found")
    if notification.dismissed_at is None:
        notification.dismissed_at = now
    db.commit()


def dismiss_all(db: Session, user_id: uuid.UUID, *, now: datetime) -> None:
    db.execute(
        update(Notification)
        .where(Notification.user_id == user_id, Notification.dismissed_at.is_(None))
        .values(dismissed_at=now)
    )
    db.commit()
