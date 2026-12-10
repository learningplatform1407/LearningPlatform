# Learning plans

A learner picks one or more books, the chapters and sub-chapters they want, an end date
and the weekdays they study, and gets a day-by-day schedule of lessons. They
tick lessons off as they go; falling behind re-spreads what is left. The UI
calls it **Plan** and it takes the old "Roadmap" slot in the navigation.

The backend module is `app/learning_plans` and the API is
`/v1/learning-plans`. It is not `app/plans`: that name was already taken by
subscriptions (`Subscription.plan_code`), and the two have nothing in common.

## 1. Decisions

1. **A lesson is done when the learner ticks it, or passes it.** Ticking
   ("Studied") works for every lesson, including the ones with no questions,
   which the 80% rule can never complete. Passing ticks it automatically
   (`done_source = passed`), from the same place that already writes the
   `lesson_completed` activity event (`progress/service.py::grade_and_record`).
2. **Falling behind re-spreads the lessons left over the days left.** The end
   date stays put. When that makes the days left much denser than the plan
   started out (`HEAVY_LOAD_FACTOR`, 1.5×), the plan says so and suggests an
   end date that brings the load back to its own pace.
3. **One active plan per learner**, enforced by a partial unique index.
   Finished and abandoned plans stay as history; the Plan page lists the
   latest three (`PLAN_HISTORY_PREVIEW`) and the rest behind "Show all".
   Creating a plan while one is
   active is a 409 unless the client says `replace`, which abandons the old
   one.
4. **Weekdays, not a count.** "5 days a week" is Monday to Friday chosen as
   chips, so the schedule lands on real days. Stored as a bitmask, Monday
   bit 0.
5. **Several books in one plan**, chosen in order, each with at least one
   sub-chapter (`empty_book` otherwise). The learner chooses how they share
   the days: **side by side** (`book_order = parallel`, the default) or **one
   after another** in the order picked (`sequential`). The books are stored as
   plain ids (`book_ids`), not foreign keys: deleting a book leaves its
   lessons in the library, uncategorised, and so in the plan; the plan just
   stops naming that book. A plan whose lessons are all gone ends (abandoned)
   the next time it's read.
6. **A plan can have a name** (`name`, up to 80 characters, optional). Without
   one the apps call it by its books ("Psychology and Biology"); with one, the
   header still lists the books under it. Renaming through `PATCH` changes
   only the name: the days are re-spread only when the end date or the
   weekdays are sent.
7. **Dates are the institution's** (`core/clock.py`, through the question of
   the day's `get_clock`), so "today" in a plan and "today's question" agree.

## 2. How the schedule is built

`schedule.py` is pure: dates and minutes in, a date per lesson out.

- Lessons stay in **book order** (chapter, sub-chapter, lesson), whatever
  order the request listed the sub-chapters in, and are never split.
- With several books, `sequential` puts each book's lessons after the
  previous book's; `parallel` mixes them with `interleave()`: each lesson sits
  at the middle of its stretch of its own book's minutes, as a fraction of
  that book's total, and lessons are taken in that order. Each book keeps its
  own order, and a long book and a short one finish together. The resulting
  order is stored as each lesson's `position`, so re-planning keeps it.
- Each lesson carries an **estimate in minutes**, taken once at creation:
  the words of its lecture text at 200 a minute, plus a minute per published
  question, with a floor of 5.
- **Spreading:** day by day, the target is the minutes still unplaced over the
  days still unused, and the day keeps taking the next lesson while that
  lands nearer the target than stopping. Every day takes at least one, so
  with fewer lessons than days the plan finishes early and the days after are
  slack. The preview says so (`finish_date` before `end_date`).
- The preview and the created plan run the same code, so what the learner
  approves is what they get.

## 3. Why days are stored, and re-planned lazily

Each lesson's `scheduled_date` is a column rather than something computed on
every read. Computed, the list for today would shift as the learner ticked
lessons off: finishing today's two early would pull tomorrow's in.

Re-planning happens **on read** of the active plan, like the question of the
day's lazy draw, because there is no scheduler to do it overnight. If any
unfinished lesson's day has passed, every unfinished lesson is spread again
over the study days from today to the end date; done lessons keep the day
they were done on. Once nothing is overdue a read changes nothing, so in
practice it runs once a day at most. The number moved is kept for that day
only (`last_replan_date`, `last_replan_moved`) for a one-day "lessons were
moved" note.

Editing the end date or the weekdays re-spreads too, and the new spread
becomes the plan's own pace (`base_daily_minutes`), since the learner chose
it.

## 4. Status

An active plan reports one `schedule_status`, most urgent first:

| Status      | When                                                    |
| ----------- | ------------------------------------------------------- |
| `overdue`   | Lessons left, no study day left before the end date.    |
| `heavy`     | The days left carry more than 1.5× the plan's own pace. |
| `replanned` | Lessons were moved forward today.                       |
| `ahead`     | A lesson was done before its day.                       |
| `on_track`  | Otherwise.                                              |

`overdue` and `heavy` come with `suggested_end_date`: the end date that gives
the remaining lessons enough study days at the plan's own pace.

## 5. Completion and the activity feed

Ticking the last lesson, by hand or by passing it, completes the plan and
writes a `plan_completed` activity event, so the people following the
learner see "finished a study plan for Psychology: 24 lessons". Like every
event it shows only while the learner's profile is public, and the feed
names only the plan's books still in the library, dropping the line when
none are left.

## 6. Not here yet

Reminders (there is no push or email infrastructure), a final exam built from
the plan's lessons, offering lessons added later to the chosen sub-chapters
(`sub_chapter_ids` is stored for that), several plans at once, and per-user
time zones.
