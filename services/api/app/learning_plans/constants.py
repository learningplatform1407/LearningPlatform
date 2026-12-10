from enum import StrEnum


class PlanStatus(StrEnum):
    ACTIVE = "active"
    COMPLETED = "completed"
    ABANDONED = "abandoned"


class DoneSource(StrEnum):
    # The learner ticked "Studied".
    MANUAL = "manual"
    # Passing the lesson's questions ticked it (the 80% rule).
    PASSED = "passed"


class BookOrder(StrEnum):
    """How a plan with several books orders them across its days."""

    # Mixed so every book advances at the same pace and they finish together.
    PARALLEL = "parallel"
    # The first book chosen, then the next.
    SEQUENTIAL = "sequential"


class ScheduleStatus(StrEnum):
    """How an active plan is going, most urgent first."""

    # Lessons left, but no study day left before the end date.
    OVERDUE = "overdue"
    # The days left carry well over the load the plan started with.
    HEAVY = "heavy"
    # Unfinished lessons were moved forward today.
    REPLANNED = "replanned"
    # A lesson was done before its day.
    AHEAD = "ahead"
    ON_TRACK = "on_track"


# A plan spans at most a year, over at most this many books.
MAX_PLAN_DAYS = 366
MAX_PLAN_BOOKS = 10
MAX_PLAN_NAME_LENGTH = 80

# Reading speed for the time estimate, and what each published question adds.
WORDS_PER_MINUTE = 200
MINUTES_PER_QUESTION = 1
# Even a near-empty lesson takes a few minutes to open and go through.
MIN_LESSON_MINUTES = 5

# The days left are "heavy" once their load is this much over the plan's own.
HEAVY_LOAD_FACTOR = 1.5

MAX_PLANS_LISTED = 50
