/** Calendar arithmetic for learning plans, shared by both apps.
 *
 * Like ../calendar, everything speaks `YYYY-MM-DD` strings: a plan's days are
 * calendar dates in the institution's zone, never instants, and `today` always
 * comes from the server (`ActiveLearningPlan.today`), not the device.
 * Weekdays are numbered as the API numbers them: 0 Monday to 6 Sunday.
 */

import { addDays } from "../calendar";
import { LOCALE_TAGS, type Language } from "../i18n/languages";
import type { Translator } from "../i18n/translate";

/** Quick picks for "how many days a week". */
export const WEEKDAY_PRESETS = {
  3: [0, 2, 4],
  5: [0, 1, 2, 3, 4],
  7: [0, 1, 2, 3, 4, 5, 6],
} as const satisfies Record<number, readonly number[]>;

export const PLAN_DURATION_WEEKS = [1, 2, 4, 8] as const;

/** A plan spans at most this many days (the API's own limit). */
export const MAX_PLAN_DAYS = 366;

/** Earlier plans shown before "Show all". */
export const PLAN_HISTORY_PREVIEW = 3;

/** The longest plan name (the API's own limit). */
export const MAX_PLAN_NAME_LENGTH = 80;

/** Daily load past which the wizard asks whether that's really the plan. */
export const HEAVY_DAILY_MINUTES = 120;

function utc(date: string): Date {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error(`Expected a YYYY-MM-DD date, got "${date}"`);
  }
  return new Date(`${date}T00:00:00Z`);
}

/** 0 for Monday to 6 for Sunday. */
export function weekdayOf(date: string): number {
  return (utc(date).getUTCDay() + 6) % 7;
}

/** The last day of a plan `weeks` long that starts on `start`. */
export function planEndDate(start: string, weeks: number): string {
  return addDays(start, weeks * 7 - 1);
}

/** Whole days from `start` to `end`, both included. */
export function daysBetween(start: string, end: string): number {
  return Math.round((utc(end).getTime() - utc(start).getTime()) / 86_400_000) + 1;
}

/** The Monday on or before a date. */
export function weekStart(date: string): string {
  return addDays(date, -weekdayOf(date));
}

/** The seven dates of the week containing `date`, Monday first. */
export function weekDates(date: string): string[] {
  const monday = weekStart(date);
  return Array.from({ length: 7 }, (_, index) => addDays(monday, index));
}

/** Groups dated items into weeks, Monday first, keeping their order. */
export function groupByWeek<T extends { date: string }>(
  items: readonly T[],
): { weekStart: string; items: T[] }[] {
  const weeks: { weekStart: string; items: T[] }[] = [];
  for (const item of items) {
    const start = weekStart(item.date);
    const last = weeks.at(-1);
    if (last?.weekStart === start) last.items.push(item);
    else weeks.push({ weekStart: start, items: [item] });
  }
  return weeks;
}

const formatters = new Map<Language, { day: Intl.DateTimeFormat; date: Intl.DateTimeFormat }>();

function formattersFor(language: Language) {
  let set = formatters.get(language);
  if (!set) {
    const locale = LOCALE_TAGS[language];
    // timeZone UTC for the same reason as ../calendar: a calendar date has no
    // zone, and the host's would print the day before west of UTC.
    set = {
      day: new Intl.DateTimeFormat(locale, {
        weekday: "short",
        day: "numeric",
        month: "short",
        timeZone: "UTC",
      }),
      date: new Intl.DateTimeFormat(locale, { day: "numeric", month: "short", timeZone: "UTC" }),
    };
    formatters.set(language, set);
  }
  return set;
}

function capitalized(text: string): string {
  return text.charAt(0).toLocaleUpperCase() + text.slice(1);
}

/** "Mon, 12 Oct" ("Lun, 12 oct.") — a day in the schedule. */
export function formatPlanDay(date: string, language: Language = "en"): string {
  return capitalized(formattersFor(language).day.format(utc(date)));
}

/** "12 Oct" ("12 oct.") — a date in running text. */
export function formatPlanDate(date: string, language: Language = "en"): string {
  return formattersFor(language).date.format(utc(date));
}

/** Minutes as whole hours and the minutes left over, for "1 h 20 min". */
export function splitMinutes(minutes: number): { hours: number; minutes: number } {
  const rounded = Math.max(0, Math.round(minutes));
  return { hours: Math.floor(rounded / 60), minutes: rounded % 60 };
}

/** A total time as people say it: to the nearest 5 minutes, never less
 * than 5 when there is anything at all. Estimates aren't exact, so "about
 * 1 h 20 min" rather than "1 h 17 min". */
export function roundToFive(minutes: number): number {
  if (minutes <= 0) return 0;
  return Math.max(5, Math.round(minutes / 5) * 5);
}

/** The shape of one "Today" item that these helpers read (the API's
 * `PlanTodayItem`, without depending on @lp/contracts). */
export interface TodayItemLike {
  kind: "daily_question" | "flashcards" | "review_words" | "repeat_questions" | "quiz" | "lesson";
  document_id: string | null;
  document_ids: readonly string[];
  minutes: number;
  done: boolean;
}

/** How far today has got: items left and done, the time left (rounded
 * for saying), and the share done for a ring. */
export function todayProgress(items: readonly TodayItemLike[]): {
  left: number;
  done: number;
  total: number;
  minutesLeft: number;
  percent: number;
} {
  const open = items.filter((item) => !item.done);
  const done = items.length - open.length;
  return {
    left: open.length,
    done,
    total: items.length,
    minutesLeft: roundToFive(open.reduce((sum, item) => sum + item.minutes, 0)),
    percent: items.length ? Math.round((done / items.length) * 100) : 0,
  };
}

/** What doing an item means: a page to open, the question of the day's
 * overlay, or a quiz to start (then opened on the Exams page). Routes are
 * the same on web and mobile. */
export type TodayAction =
  | { type: "open"; href: string }
  | { type: "daily_question" }
  | { type: "quiz"; focus: "all" | "repeat"; documentIds: string[] };

export function todayAction(item: TodayItemLike): TodayAction {
  switch (item.kind) {
    case "daily_question":
      return { type: "daily_question" };
    case "flashcards":
      return { type: "open", href: `/learn/${item.document_id}?tab=flashcards` };
    case "review_words":
      return { type: "open", href: `/learn/${item.document_id}?tab=review` };
    case "repeat_questions":
      return { type: "quiz", focus: "repeat", documentIds: [...item.document_ids] };
    case "quiz":
      return { type: "quiz", focus: "all", documentIds: [...item.document_ids] };
    case "lesson":
      return { type: "open", href: `/learn/${item.document_id}` };
  }
}

/** The quiz a "Today" quiz item starts. */
export function todayQuizRequest(
  action: Extract<TodayAction, { type: "quiz" }>,
  count: number,
): {
  document_ids: string[];
  question_count: number;
  reveal_mode: "immediate";
  focus: "all" | "repeat";
  source: "plan_today";
} {
  return {
    document_ids: action.documentIds,
    question_count: Math.max(1, count),
    reveal_mode: "immediate",
    focus: action.focus,
    source: "plan_today",
  };
}

/** The item "Start" opens: the first one not done. */
export function nextTodayItem<T extends TodayItemLike>(items: readonly T[]): T | undefined {
  return items.find((item) => !item.done);
}

/** A plan's books as one title: "Psychology", "Psychology and Biology",
 * "Psychology, Biology and 2 more". */
export function formatBookList(titles: readonly string[], t: Translator["t"]): string {
  const [first = t("plan.removedBooks"), second] = titles;
  if (second === undefined) return first;
  if (titles.length === 2) return t("plan.bookPair", { first, second });
  return t("plan.bookMore", { first, second, count: titles.length - 2 });
}

/** What a plan is called: the learner's name for it, or else its books. */
export function formatPlanTitle(
  plan: { name: string | null; books: readonly { title: string }[] },
  t: Translator["t"],
): string {
  return (
    plan.name ??
    formatBookList(
      plan.books.map((book) => book.title),
      t,
    )
  );
}
