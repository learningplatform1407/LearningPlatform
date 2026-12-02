import { describe, expect, test } from "vitest";

import {
  daysBetween,
  formatPlanDay,
  groupByWeek,
  planEndDate,
  splitMinutes,
  weekDates,
  weekdayOf,
  weekStart,
} from "./index";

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
