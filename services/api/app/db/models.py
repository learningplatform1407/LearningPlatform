"""Imports every domain's models so they register on Base.metadata.

Alembic's env.py and the test suite import this module (rather than each
domain's models module individually) before calling anything that relies on
Base.metadata being complete.
"""

from app.activity.models import ActivityEvent
from app.annotations.models import DocumentAnnotation
from app.books.models import Book
from app.challenges.models import Challenge
from app.chapters.models import Chapter
from app.cloze.models import ClozeCard, ClozeReviewState
from app.daily.models import DailyQuestion, DailyQuestionAttempt
from app.db.external import auth_users
from app.documents.models import Document, DocumentVersion, LecturePdf, LessonView
from app.explanations.models import LessonExplanation
from app.feed.models import FeedPost
from app.flashcards.models import Flashcard, FlashcardReviewState
from app.ink.models import LessonPageInk
from app.learning_plans.models import LearningPlan, LearningPlanLesson
from app.notebook.models import NotebookEntry
from app.plans.models import Subscription
from app.progress.models import QuestionProgress
from app.questions.models import Question, QuestionTag, Tag
from app.quizzes.models import QuizSession, QuizSessionQuestion
from app.sections.models import Section
from app.social.models import Follow
from app.text_ink.models import LessonTextInk
from app.users.models import AccountSettings, Consent, Profile

__all__ = [
    "AccountSettings",
    "ActivityEvent",
    "Book",
    "Challenge",
    "Chapter",
    "ClozeCard",
    "ClozeReviewState",
    "Consent",
    "DailyQuestion",
    "DailyQuestionAttempt",
    "Document",
    "DocumentAnnotation",
    "DocumentVersion",
    "FeedPost",
    "Flashcard",
    "FlashcardReviewState",
    "Follow",
    "LearningPlan",
    "LearningPlanLesson",
    "LecturePdf",
    "LessonPageInk",
    "LessonExplanation",
    "LessonTextInk",
    "LessonView",
    "NotebookEntry",
    "Profile",
    "Question",
    "QuestionProgress",
    "QuestionTag",
    "QuizSession",
    "QuizSessionQuestion",
    "Section",
    "Subscription",
    "Tag",
    "auth_users",
]
