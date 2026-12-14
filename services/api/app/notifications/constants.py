from datetime import timedelta
from enum import StrEnum


class NotificationKind(StrEnum):
    DAILY_QUESTION = "daily_question"
    CHALLENGE_RECEIVED = "challenge_received"
    NEW_FOLLOWER = "new_follower"
    ANNOUNCEMENT = "announcement"
    PLAN_TODAY = "plan_today"
    PLAN_REPLANNED = "plan_replanned"


# The bell shows at most this many, newest first.
MAX_NOTIFICATIONS = 50

# A brand-new account isn't greeted with the whole announcement archive: only
# posts published after it joined, and only recent ones.
ANNOUNCEMENT_LOOKBACK = timedelta(days=14)
