# Notifications (the bell)

A bell in the top-right corner of every screen, on web and mobile. Each open
notification shows under it as a bubble, newest on top. A learner closes one
with its ×, by following its action, or all at once with **Clear all**.
Backend: `services/api/app/notifications/`, API `/v1/me/notifications`.

## What rings it

| Kind                 | When                                               | Action             |
| -------------------- | -------------------------------------------------- | ------------------ |
| `daily_question`     | Today's question exists and is unanswered          | Opens the question |
| `challenge_received` | Someone sends you an exam challenge                | Exams              |
| `new_follower`       | Someone (with a public profile) follows you        | Their profile      |
| `announcement`       | An admin posts to the Feed                         | Feed               |
| `plan_today`         | Your active plan has lessons left today            | Plan               |
| `plan_replanned`     | Your plan moved overdue lessons to the coming days | Plan               |

## Decisions

1. **Server-side, not per device.** Closing a notification on the web closes
   it on the phone. It replaced the question of the day's client-side
   "dismissed today" marker.
2. **Two ways in.**
   - Things **another person** does (a challenge, a follow) are written when
     they happen, through `app/notifications/writer.py`. That module imports
     only the model, so challenges and social can call it without pulling in
     the bell's read path.
   - Things **the calendar** does (a new day's question, today's plan
     lessons, a re-plan), and **announcements**, are written lazily when the
     bell is read. There is no scheduler, the same reason the question of the
     day is drawn on first read and plans re-plan on read. Announcements go to
     everyone, so handing them out on read avoids writing one row per learner
     per post.
3. **Once per (user, kind, subject).** `subject` is what the notification is
   about: a challenge id, a follower id, a post id, a date, or a plan and a
   date. A unique index enforces it, so a closed notification is not brought
   back by the next read, and following, unfollowing and following again does
   not ring twice.
4. **Closing keeps the row** (`dismissed_at`), which is what makes rule 3
   work.
5. **Stale ones close themselves.** Yesterday's question and plan
   notifications close when the day changes. Today's question closes once it
   is answered or opened. A challenge closes when it is accepted or declined.
6. **Read now, not stored.** Names and titles are read when the bell is
   listed, so a renamed learner or an edited post shows its current text. A
   notification whose subject is gone (a deleted post, a follower who went
   private) is left out.
7. **Announcements since joining, up to 14 days back.** A new account isn't
   greeted with the whole archive.
8. **The Notifications setting controls pop-ups.** With it off, the bell still
   counts and lists, but the bubbles don't open on their own.
9. **No push yet.** The clients refetch every minute and on focus. Push
   notifications are a later step.
10. **Not over the lesson reader**, whose top edge belongs to its own notch.
11. **A notification's destination must clear the phone's tab bar.** Acting on
    one lands on Feed, Exams, Plan or a profile, and on a phone `NotchTabBar`
    floats over the content with no height in the layout — so a screen that
    does not leave room for it hides the end of its own list behind the bar,
    unreachable, because a scroll view cannot scroll past its content. Every
    scrolling screen in the tab navigator takes the allowance from
    `useTabBarSpace()` (`lib/ui/layout.ts`), which is zero on a tablet, where
    the sidebar replaces the bar. (This was first written down here as the
    explanation for "notifications don't appear in full when you open them".
    It was not that. It is a real bug of its own, found while looking for
    that one, which is 12.)
12. **A bubble is given its width, not a share of one.** `corner` aligns its
    children to its end, so the stack it holds is sized by what is inside it —
    and a bubble asking for `width: "100%"` of that was asking for a share of
    a width that was waiting on the answer. Yoga resolves that to `auto`, the
    row shrinks to its longest word, and each notification arrives as a column
    of one-word lines. That is what the report was. Both halves now compute
    the width — `min(380, viewport − margins)`, already the shape of web's
    `w-[min(380px,calc(100vw-48px))]` — and on mobile the stack stretches
    across `corner` so there is a definite width to take a share of in the
    first place. A test pins it, because `width: "100%"` reads as perfectly
    reasonable and the failure looks like a styling whim rather than a layout
    rule.
13. **An empty bell answers, instead of doing nothing.** Pressing it with
    nothing waiting shows one bubble — `notifications.empty`, "You're all
    caught up." — which the same press folds away again; it carries no × and
    no action, since there is nothing to close or go to. It opens on a press
    only, never on its own, so nobody is interrupted to be told there is
    nothing to tell them (rule 8 governs the ones that _do_ pop). Before this
    the bell took the press and did nothing at all, there being no empty state
    to show — while the string for one sat written and translated in both
    locales, read by neither platform.
