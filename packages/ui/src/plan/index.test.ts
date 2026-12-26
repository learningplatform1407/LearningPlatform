import { describe, expect, it, test } from "vitest";

import {
  daysBetween,
  formatBookList,
  formatPlanTitle,
  formatPlanDay,
  groupByWeek,
  nextTodayItem,
  planEndDate,
  roundToFive,
  splitMinutes,
  todayAction,
  todayProgress,
  todayQuizRequest,
  type TodayItemLike,
  weekDates,
  weekdayOf,
  weekStart,
} from "./index";
import { getTranslator } from "../i18n";

// 2026-10-12 is a Monday.
describe("plan dates", () => {
  test("weekdays count from Monday", () => {
    expect(weekdayOf("2026-10-12")).toBe(0);
    expect(weekdayOf("2026-10-18")).toBe(6);
  });

  test("a two-week plan ends the Sunday after next", () => {
    expect(planEndDate("2026-10-12", 2)).toBe("2026-10-25");
    expect(daysBetween("2026-10-12", "2026-10-25")).toBe(14);
  });

  test("a week starts on its Monday, across a month end", () => {
    expect(weekStart("2026-11-01")).toBe("2026-10-26");
    expect(weekDates("2026-10-14")[0]).toBe("2026-10-12");
    expect(weekDates("2026-10-14")[6]).toBe("2026-10-18");
  });

  test("days group into weeks in order", () => {
    const groups = groupByWeek([
      { date: "2026-10-12" },
      { date: "2026-10-16" },
      { date: "2026-10-19" },
    ]);
    expect(groups.map((group) => [group.weekStart, group.items.length])).toEqual([
      ["2026-10-12", 2],
      ["2026-10-19", 1],
    ]);
  });

  test("a day reads the same in every timezone", () => {
    expect(formatPlanDay("2026-10-12", "en")).toBe("Mon, Oct 12");
  });

  test("minutes split into hours", () => {
    expect(splitMinutes(80)).toEqual({ hours: 1, minutes: 20 });
    expect(splitMinutes(39.6)).toEqual({ hours: 0, minutes: 40 });
  });
});

describe("formatBookList", () => {
  const { t } = getTranslator("en");

  test("names one or two books, then counts the rest", () => {
    expect(formatBookList(["Psychology"], t)).toBe("Psychology");
    expect(formatBookList(["Psychology", "Biology"], t)).toBe("Psychology and Biology");
    expect(formatBookList(["Psychology", "Biology", "Art", "Law"], t)).toBe(
      "Psychology, Biology and 2 more",
    );
  });

  test("says so when every book is gone", () => {
    expect(formatBookList([], t)).toBe("Removed books");
  });
});

describe("formatPlanTitle", () => {
  const { t } = getTranslator("en");
  const books = [{ title: "Psychology" }, { title: "Biology" }];

  test("is the learner's name for the plan, or else its books", () => {
    expect(formatPlanTitle({ name: "Exam prep", books }, t)).toBe("Exam prep");
    expect(formatPlanTitle({ name: null, books }, t)).toBe("Psychology and Biology");
  });
});

describe("today's list", () => {
  const item = (over: Partial<TodayItemLike>): TodayItemLike => ({
    kind: "lesson",
    document_id: "d1",
    document_ids: [],
    minutes: 10,
    done: false,
    ...over,
  });

  it("rounds a total to five minutes, five at the least", () => {
    expect(roundToFive(0)).toBe(0);
    expect(roundToFive(2)).toBe(5);
    expect(roundToFive(77)).toBe(75);
    expect(roundToFive(78)).toBe(80);
  });

  it("counts what is left, its time and the share done", () => {
    const progress = todayProgress([
      item({ minutes: 36 }),
      item({ minutes: 2, done: true }),
      item({ minutes: 8 }),
    ]);
    expect(progress).toEqual({ left: 2, done: 1, total: 3, minutesLeft: 45, percent: 33 });
    expect(todayProgress([]).percent).toBe(0);
  });

  it("opens each kind where it is done", () => {
    expect(todayAction(item({ kind: "flashcards" }))).toEqual({
      type: "open",
      href: "/learn/d1?tab=flashcards",
    });
    expect(todayAction(item({ kind: "review_words" }))).toEqual({
      type: "open",
      href: "/learn/d1?tab=review",
    });
    expect(todayAction(item({}))).toEqual({ type: "open", href: "/learn/d1" });
    expect(todayAction(item({ kind: "daily_question" }))).toEqual({ type: "daily_question" });
    const repeat = todayAction(item({ kind: "repeat_questions", document_ids: ["a"] }));
    expect(repeat).toEqual({ type: "quiz", focus: "repeat", documentIds: ["a"] });
    if (repeat.type !== "quiz") throw new Error("a quiz");
    expect(todayQuizRequest(repeat, 4)).toEqual({
      document_ids: ["a"],
      question_count: 4,
      reveal_mode: "immediate",
      focus: "repeat",
      source: "plan_today",
    });
  });

  it("starts with the first item not done", () => {
    const items = [item({ done: true, document_id: "a" }), item({ document_id: "b" })];
    expect(nextTodayItem(items)?.document_id).toBe("b");
    expect(nextTodayItem([items[0]!])).toBeUndefined();
  });
});
