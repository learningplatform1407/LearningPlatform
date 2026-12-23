# Architecture

The authoritative source for architecture decisions, repository structure, data
model, and the staged build order is [`/PLAN.md`](../../PLAN.md).

Architecture decision records (ADRs) and diagrams land in this directory as
the system grows.

- [`quizzes.md`](./quizzes.md) — question bank, tag filtering, and timed/pausable
  quiz sessions. Settles the question shape and grading model that
  `TASKS_SPLIT.md` deferred, and records the seam a future global exam fits
  through.
- [`flashcards.md`](./flashcards.md) — per-lesson spaced-repetition cards, the
  official/personal provenance axis, and why a flashcard owns its own text
  rather than pointing at a question from the exam pool.
- [`feed.md`](./feed.md) — admin-authored announcements. Records the two places
  the feed deliberately diverges from flashcards (edit/delete is role-based,
  not ownership-based; `author_id` is `SET NULL`, not `CASCADE`), why there is
  no `link_url` column, and the public-read/no-client-write shape of the
  `feed-images` bucket.
- [`daily-question.md`](./daily-question.md) — one question per calendar day,
  drawn lazily by the day's first reader. Settles the institution-timezone
  model and why not per-user, why `attempt`-is-null-or-reveal is the whole
  privacy story, why the answer endpoint carries no date, and why a daily
  answer stays out of `question_progress`.
- [`i18n.md`](./i18n.md) — the English and Romanian interface: one shared,
  type-checked catalogue in `@lp/ui`, how each app picks the language (saved
  setting, cookie / `Accept-Language` on web, device language on mobile), and
  how to add a string.
- [`social.md`](./social.md) — following other learners: the opt-in
  `profile_public` rule that decides who can be found, followed and seen, why
  following is one-way with no requests, and why private and unknown users get
  the same 404.
- [`learning-plans.md`](./learning-plans.md) — a learner's schedule through
  part of a book: what counts as done, why days are stored rather than
  computed, how falling behind re-spreads the lessons left (lazily, on read),
  and why the module is not `app/plans` (that is subscriptions).
- [`notifications.md`](./notifications.md) — the bell: which events ring it,
  why people's actions are written when they happen but calendar events and
  announcements are written lazily on read, and why closing keeps the row.
- [`sections.md`](./sections.md) — the parts of a lesson's text (one per
  heading) as database rows: how they are derived, why a section keeps its id
  across a text replace and is retired rather than deleted, and how a
  question's section comes from its source quotes while the question stays
  listed per lesson.
- [`explanations.md`](./explanations.md) — admin explanations under a line of
  the Text view: data, the API, orphaning on text replace, and the panel split.
- [`text-sheet.md`](./text-sheet.md) — the Text view as a fixed sheet: one
  width and type on every device, scaled to the screen, so ink drawn on it
  (stored per block) lands on the same words everywhere.
- [`lecture-pdf-ink.md`](./lecture-pdf-ink.md) — the official reference PDF a
  lesson carries alongside its lecture text, and per-learner freehand ink on
  it. Records why it is a separate table rather than a `DocumentVersion`
  variant, why replacing the PDF wipes all ink while replacing the lecture
  text carries annotations forward, why the `page_number` bound is enforced on
  write but not on read, why mobile has separate read and draw modes when web
  does not, why a mobile page is an image from this API rather than something
  rendered on the device, and what a dev client is still needed for.
- [`review-words.md`](./review-words.md) — which words the Review tab hides,
  now marked by an admin from inside the lesson rather than guessed from the
  text. Records why the longest-non-stopword heuristic was removed rather than
  tuned, why the request carries offsets and the server slices the answer, why
  overlapping gaps are refused, what unmarking a word takes with it, and why
  the existing generated cards were left in place.
- [`mobile-pdf-canvas.md`](./mobile-pdf-canvas.md) — replacing the mobile
  lecture-PDF reader with page and ink in one coordinate space under one
  transform; **phases 0–3 of it are built**. Records why `react-native-pdf`
  could not get there (no pan offset, a bitmap page, and a `recycle()` that
  races its own render thread), what reader-and-annotate apps do instead, why
  server-rendered page images reuse pymupdf and delete a native dependency,
  why Skia and Reanimated turned out not to be needed, and why none of it
  needs a migration.
- [`password-reset.md`](./password-reset.md) — email recovery and
  change-password, both pure Supabase Auth with no backend involvement.
  Records why the form deliberately cannot say whether an address is
  registered, why `/reset-password` is **not** a public path while
  `/auth/confirm` is, why mobile needs a third `Stack.Protected` branch, and
  what has to be configured in the Supabase dashboard for any of it to work.

## Where admin authoring lives

Admin content tools are **contextual-inline**, next to the content they
create — the feed composer above the list it writes into, on both platforms.
That was once the rule for everything, including library authoring; library
authoring has since moved out of the pages learners browse on both platforms
(see the fourth exception below), so on mobile the feed composer is now the
only inline admin form there is.

The two exceptions are the bulk JSON importers (`/question-bank/manage`,
`/learn/flashcards/manage`), because a dry-run-then-commit workflow does not
fit inline, and they are web-only by design.

The question-of-the-day schedule (`/admin/question-of-the-day`) is the **third
exception**, and it is worth recording as one rather than leaving it to look
like drift. A per-day assignment could have gone inline in the `/learn`
overlay, next to the day it changes. It did not, because planning a fortnight
ahead wants every day in one view, and an overlay scoped to a single day cannot
give that. The consequence is the same trade the importers make: **mobile
admins cannot override.** Learners get the full feature on both platforms.

The feed composer on `/feed` **is** the contextual-inline rule rather than a
third exception: it sits directly above the list it writes into, on both
platforms, and is gated on `me.data?.role === "admin"` like every other inline
admin form.

Library authoring (books, chapters, lecture uploads) is the
**fourth exception, and web-only**: the four inline forms that used to live on
`/learn/library` and `/learn/library/[bookId]` (gated on
`me.data?.role === "admin"`) moved to new `/admin/library` and
`/admin/library/[bookId]` routes instead, because having those forms render
for an admin browsing the same pages every learner uses put create/upload
controls in front of people they were never meant for. The regular Library
pages now hide them unconditionally — admin or not. The browsing components
(book grid, chapter list, lesson list) are reused as-is via
a `showAdminTools` prop rather than duplicated, so there is still exactly one
copy of each form; it is just reached from `/admin/library` instead of
rendered inline.

Mobile has since had the same treatment, with one difference: there is no
`/admin/library` on the phone, so the forms were **removed** rather than
moved. A phone is not where anyone uploads a lecture PDF or plans a chapter
tree, and the inline forms were the only reason the Library screens knew
anyone's role at all. This is the same trade the importers and
question-of-the-day make: **library authoring happens on the web**, and from
the phone an admin posts announcements and nothing else. Learners get the
full Library on both platforms, as always.

Marking a lesson's **review words** (see
[`review-words.md`](./review-words.md)) is the **fifth exception**, and the
mildest: the tool _is_ contextual-inline — it sits in the lesson's own tool
notch, gated on `me.data?.role === "admin"` like the feed composer — it is
just web-only. Choosing which word in a paragraph is worth recalling is
authoring, and wants the same keyboard and screen that library authoring does.
Learners get Review in full on both platforms.

`/admin` is a directory for the importers and question-of-the-day, and now
also hosts library authoring itself at `/admin/library` — which still
re-implements nothing, since it renders the same book-grid/chapter-tree
component the regular Library pages use, just with `showAdminTools` forced on
after its own role gate.
