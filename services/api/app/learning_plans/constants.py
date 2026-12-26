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


class TodayKind(StrEnum):
    """The kinds of thing on the plan's "Today" list, in the order shown."""

    DAILY_QUESTION = "daily_question"
    FLASHCARDS = "flashcards"
    REVIEW_WORDS = "review_words"
    REPEAT_QUESTIONS = "repeat_questions"
    QUIZ = "quiz"
    LESSON = "lesson"


# "Today": what each kind of review takes, and how much of it is listed.
SECONDS_PER_FLASHCARD = 10
SECONDS_PER_REVIEW_WORD = 10
DAILY_QUESTION_MINUTES = 2
# Lessons listed for flashcards, and again for review words.
MAX_REVIEW_LESSONS = 4
# New (never reviewed) cards taken per lesson, on top of the due ones.
MAX_REVIEW_NEW_CARDS = 10
# The questions-to-repeat quiz, and the short quiz on recent lessons.
REPEAT_QUESTIONS = 10
QUICK_QUIZ_QUESTIONS = 5
QUICK_QUIZ_LESSONS = 3


# A plan spans at most a year, over at most this many books.
MAX_PLAN_DAYS = 366
MAX_PLAN_BOOKS = 10
MAX_PLAN_NAME_LENGTH = 80

# The time estimate is study time, not reading time: dense lecture text read
# with highlighting and notes goes at about 70 words a minute, not the 200 of
# a novel. A lesson with a PDF takes at least its pages at 2 minutes each --
# slides carry little text once extracted, so the words alone undercount
# them. Each published question adds answering it and reading why.
WORDS_PER_MINUTE = 70
MINUTES_PER_PDF_PAGE = 2
MINUTES_PER_QUESTION = 1.5
# Even a near-empty lesson takes a few minutes to open and go through.
MIN_LESSON_MINUTES = 5
# Bumped whenever the estimate changes: an active plan made under an older
# one is re-estimated the next time it's read (its days are left as they are).
ESTIMATE_VERSION = 2

# The days left are "heavy" once their load is this much over the plan's own.
HEAVY_LOAD_FACTOR = 1.5

MAX_PLANS_LISTED = 50
