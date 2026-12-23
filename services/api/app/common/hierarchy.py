"""The Book -> Chapter -> Lesson tree, loaded in three queries.

Every dashboard that overlays per-lesson data on the course structure needs
this walk: the cloze Review summary, the Flashcards hub, and the Question
Bank tree. Each one rebuilt it with nested loops -- `list_chapters` per book,
`list_documents` per chapter -- which is `1 + B + B*C` queries, growing with
the content.

This loads each level once and assembles the tree in Python, so the cost is
three queries no matter how big the course gets.

Deliberately returns ORM rows rather than response schemas: the callers build
different shapes over the same structure (one counts due cloze words, another
due and new flashcards), and the walk has no opinion about what is layered on
top of it.

Ordering matches the per-level helpers it replaces exactly -- `order_index` at
every level, with documents additionally tie-broken by `created_at`
descending -- so a dashboard's rows do not silently reshuffle.
"""

import uuid
from dataclasses import dataclass

from sqlalchemy import select
from sqlalchemy.orm import Session

from app.books.models import Book
from app.chapters.models import Chapter
from app.documents.models import Document


@dataclass(frozen=True)
class ChapterNode:
    chapter: Chapter
    documents: list[Document]


@dataclass(frozen=True)
class BookNode:
    book: Book
    chapters: list[ChapterNode]


@dataclass(frozen=True)
class ContentTree:
    books: list[BookNode]
    # Lessons with `chapter_id IS NULL` -- the same Uncategorized bucket
    # the Library page shows, which sits outside the book tree entirely.
    uncategorized_documents: list[Document]


def load_content_tree(db: Session) -> ContentTree:
    """Three queries: all books, all chapters, all lessons.

    Children are grouped onto their parents by id in Python. An orphan -- a
    chapter whose book was deleted concurrently, say -- is simply absent from
    the tree rather than crashing the walk.
    """
    books = list(db.scalars(select(Book).order_by(Book.order_index)))
    chapters = list(db.scalars(select(Chapter).order_by(Chapter.order_index)))
    documents = list(
        db.scalars(select(Document).order_by(Document.order_index, Document.created_at.desc()))
    )

    documents_by_chapter: dict[uuid.UUID, list[Document]] = {}
    uncategorized: list[Document] = []
    for document in documents:
        if document.chapter_id is None:
            uncategorized.append(document)
        else:
            documents_by_chapter.setdefault(document.chapter_id, []).append(document)

    chapters_by_book: dict[uuid.UUID, list[ChapterNode]] = {}
    for chapter in chapters:
        chapters_by_book.setdefault(chapter.book_id, []).append(
            ChapterNode(
                chapter=chapter,
                documents=documents_by_chapter.get(chapter.id, []),
            )
        )

    return ContentTree(
        books=[BookNode(book=book, chapters=chapters_by_book.get(book.id, [])) for book in books],
        uncategorized_documents=uncategorized,
    )
