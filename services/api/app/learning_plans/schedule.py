"""Which day each lesson of a plan falls on.

Pure functions over dates and minutes, with no database: the service decides
which lessons and which days, this decides how they meet. Deterministic, so
the preview a learner approves is exactly the plan they get.
"""

from collections.abc import Iterable
from datetime import date, timedelta
from typing import Any

from app.learning_plans.constants import (
    MIN_LESSON_MINUTES,
    MINUTES_PER_PDF_PAGE,
    MINUTES_PER_QUESTION,
    WORDS_PER_MINUTE,
)


def weekdays_mask(weekdays: Iterable[int]) -> int:
    """Monday 0 .. Sunday 6 as a bitmask, Monday bit 0."""
    mask = 0
    for day in weekdays:
        mask |= 1 << day
    return mask


def mask_weekdays(mask: int) -> list[int]:
    return [day for day in range(7) if mask & (1 << day)]


def study_days(start: date, end: date, mask: int) -> list[date]:
    """Every date from `start` to `end`, both included, whose weekday is in
    the mask."""
    days: list[date] = []
    day = start
    while day <= end:
        if mask & (1 << day.weekday()):
            days.append(day)
        day += timedelta(days=1)
    return days


def spread(minutes: list[int], days: list[date]) -> list[date]:
    """The day for each lesson, in order: lessons stay in the order given and
    are never split, and each day carries about its share of what is left.

    Day by day, the target is the minutes still unplaced over the days still
    unused, and the day keeps taking the next lesson while doing so lands
    nearer that target than stopping would. A day always takes at least one
    lesson, so with fewer lessons than days the plan simply finishes early --
    the days after are slack for falling behind. The last day takes whatever
    remains.
    """
    if not days:
        raise ValueError("spread needs at least one day")
    placed: list[date] = []
    index = 0
    for day_index, day in enumerate(days):
        if index >= len(minutes):
            break
        days_left = len(days) - day_index
        target = sum(minutes[index:]) / days_left
        load = 0
        while index < len(minutes):
            weight = minutes[index]
            if load > 0 and days_left > 1 and abs(load + weight - target) > abs(load - target):
                break
            load += weight
            placed.append(day)
            index += 1
    return placed


def interleave(groups: list[list[int]]) -> list[tuple[int, int]]:
    """One order for several ordered lists of lesson minutes, as (group,
    index) pairs, mixing them so each advances at the same pace.

    Each lesson sits at the middle of its stretch of its own group's minutes,
    as a fraction of that group's total, and the lessons are taken in that
    order -- earlier groups first on a tie. A group's own order is kept, and
    a long book and a short one finish together instead of the short one
    first.
    """
    keyed: list[tuple[float, int, int]] = []
    for group, minutes in enumerate(groups):
        total = sum(minutes)
        before = 0
        for index, weight in enumerate(minutes):
            keyed.append(((before + weight / 2) / total, group, index))
            before += weight
    return [(group, index) for _, group, index in sorted(keyed)]


def _words(node: Any) -> int:
    """Words in every `text` string of an extracted-content tree."""
    if isinstance(node, dict):
        count = 0
        for key, value in node.items():
            if key == "text" and isinstance(value, str):
                count += len(value.split())
            else:
                count += _words(value)
        return count
    if isinstance(node, list):
        return sum(_words(item) for item in node)
    return 0


def estimate_minutes(
    extracted_content: dict[str, Any] | None, question_count: int, pdf_pages: int = 0
) -> int:
    """About how long studying a lesson takes: its text at study pace, or
    its PDF's pages if that comes to more, then its questions."""
    reading = _words(extracted_content) / WORDS_PER_MINUTE if extracted_content else 0
    reading = max(reading, pdf_pages * MINUTES_PER_PDF_PAGE)
    return max(MIN_LESSON_MINUTES, round(reading + question_count * MINUTES_PER_QUESTION))


def extend_for_load(end: date, mask: int, study_days_needed: int) -> date:
    """The end date that adds `study_days_needed` more study days after `end`."""
    day = end
    added = 0
    while added < study_days_needed:
        day += timedelta(days=1)
        if mask & (1 << day.weekday()):
            added += 1
    return day
