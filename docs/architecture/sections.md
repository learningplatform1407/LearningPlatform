# Lesson sections

A lesson (one uploaded PDF and the text extracted from it, the `documents`
table) is split into **sections**: a heading and everything up to the next
heading, the same parts the lesson's table of contents has always shown. Until
now they existed only in the clients, worked out from the text each time.
They are now rows in the database (`sections`), so that things which belong to
a _place_ in a lesson can point at it:

- **Questions** record which section their answer comes from
  (`questions.section_id`).
- **Explanations** that admins add to the text will hang off a section (next
  step, not built yet).

Nothing that is displayed per lesson moved. Questions, flashcards, cloze
cards, notes, progress and learning plans all still belong to the lesson
(`document_id`) and are listed exactly as before. A section is an addition,
a level below the lesson: the library is Book → Chapter → Lesson, with each
lesson's text split into sections.

## Where sections come from

`app/sections/derive.py` turns a lesson's blocks into sections:

- every `heading` block starts a section titled with the heading's text;
- text before the first heading forms an untitled opening section
  (`title` null), so every block belongs to exactly one section;
- a lesson with no headings is one untitled section; one with no text has none.

Sections are derived data, never written by hand. `refresh_lesson_sections`
rebuilds them whenever a lesson's text is processed: on upload
(`register_document`) and when an admin replaces the text
(`replace_lecture_text`). A lesson whose text failed or is still processing
keeps the sections it had.

## Staying the same section across a text replace

A section is identified across versions by its **key**, the hash of its
heading text (the opening section has a fixed key). On a replace, the old and
new keys are matched with the same shift-tolerant matching the annotations
use (`match_by_hash` in `app/documents/diffing.py`):

- a heading that is still there keeps its section id, even if it moved or the
  text under it changed;
- a new heading gets a new section;
- a section whose heading is gone is **retired** (`retired_at` set, its block
  range cleared), not deleted. Whatever pointed at it keeps resolving; the
  API lists only active sections.

Deleting the lesson deletes its sections (`ON DELETE CASCADE`).

## Which section a question comes from

A question's section is worked out from its `source_quotes`: the block
holding the first quote the text contains, then the section covering that
block. This is the same place "See in lesson" takes the learner. It is set
whenever a question is created, updated (quotes or lesson changed) or
imported, and again for every question of a lesson after its text is
replaced. A question with no quotes, or whose quotes are no longer in the
text, has no section. `section_id` is `ON DELETE SET NULL`.

`section_id` is part of the answer key in the same way the quotes are: the
admin question endpoints and the reveal after answering carry it, the
question bank before answering does not.

A lesson created before sections existed and missed by the backfill gets its
sections built the first time a question needs one.

## API

- `GET /v1/documents/{id}` (and the upload/replace responses) carry
  `sections`: `id`, `position`, `title`, `start_block`, `end_block`
  (exclusive), in reading order.
- Question responses for admins and every reveal carry `section_id`.

Both are additive; clients that ignore them behave as before.

## Migration

`22f720ee303f_add_sections` creates the table and the column, then backfills:
sections for every lesson with ready text, and `section_id` for every
question whose quotes are found. The backfill uses a frozen copy of the
derivation so it keeps producing the same result as the app code changes.

## The sub-chapter level is gone

In the same change the library lost a level: it was Book → Chapter →
Sub-chapter → Lesson and is now Book → Chapter → Lesson. Migration
`b8e3f1a6c2d9_remove_sub_chapters` moves every lesson into the chapter its
sub-chapter belonged to (`documents.chapter_id`, SET NULL as before), keeps
the reading order (sub-chapter by sub-chapter, then each lesson's own order),
turns each learning plan's `sub_chapter_ids` into the `chapter_ids` they were
in, and drops `sub_chapters`. The sub-chapters' titles are not kept anywhere;
the downgrade gives each chapter one sub-chapter named after it.

What changed for clients:

- `GET /v1/documents?chapter_id=<id|none>` replaces `?sub_chapter_id=`, and a
  new lesson is uploaded with `chapter_id`.
- A lesson's breadcrumb is `chapter` (id, book_id, title) instead of
  `sub_chapter.chapter`.
- Chapters report `lesson_count` instead of `sub_chapter_count`.
- The content trees (question bank, flashcards hub, Review hub) list
  `lessons` directly under each chapter.
- Quiz and question-bank topic filters take `chapter_ids` and `document_ids`
  only. Stored quiz sessions keep their old `sub_chapter_ids` key: it is a
  record of what was asked and is never read back.
- Plans choose `chapter_ids`; the plan wizard has four steps instead of five.
- `/v1/chapters/{id}/sub-chapters` no longer exists.
