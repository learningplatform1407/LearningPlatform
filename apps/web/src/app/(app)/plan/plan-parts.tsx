"use client";

import type { LearningPlan, LearningPlanDay, LearningPlanLesson } from "@lp/contracts";
import {
  formatPlanDate,
  formatPlanDay,
  groupByWeek,
  weekdayLabels,
  weekDates,
  weekdayOf,
} from "@lp/ui";
import Link from "next/link";

import { CheckIcon } from "@/components/icons";
import { useI18n } from "@/lib/i18n";
import { useFormatMinutes, useSetLessonDone } from "@/lib/use-learning-plan";

/** Whether the lessons come from more than one book, so each says which. */
export function spansBooks(days: LearningPlanDay[]): boolean {
  return new Set(days.flatMap((day) => day.lessons.map((lesson) => lesson.book_id))).size > 1;
}

/** One lesson of the plan: a tick, the lesson as a link, and its time. A
 * lesson ticked by passing its questions says so. */
export function PlanLessonRow({
  planId,
  lesson,
  showBook = false,
  extra = null,
}: {
  planId: string;
  lesson: LearningPlanLesson;
  showBook?: boolean;
  /** One more fact for the caption, such as questions answered. */
  extra?: string | null;
}) {
  const { t } = useI18n();
  const formatMinutes = useFormatMinutes();
  const setDone = useSetLessonDone();

  return (
    <li className="flex items-start gap-sm border-t border-border py-sm first:border-t-0">
      <input
        type="checkbox"
        checked={lesson.done}
        onChange={(event) =>
          setDone.mutate({ planId, documentId: lesson.document_id, done: event.target.checked })
        }
        aria-label={t("plan.markStudied", { title: lesson.title })}
        className="mt-1 size-[18px] shrink-0 accent-[var(--good)]"
      />
      <div className="min-w-0 flex-1">
        <Link
          href={`/learn/${lesson.document_id}`}
          className={`text-ui font-bold action-link ${
            lesson.done ? "text-muted-foreground line-through" : "text-foreground"
          }`}
        >
          {lesson.title}
        </Link>
        <p className="m-0 text-caption text-muted-foreground">
          {[
            showBook ? lesson.book_title : null,
            lesson.chapter_title,
            t("plan.dayMinutes", { time: formatMinutes(lesson.estimated_minutes) }),
            lesson.done_source === "passed" ? t("plan.passed") : null,
            extra,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
    </li>
  );
}

function DayBlock({
  planId,
  day,
  today,
  showBook,
}: {
  planId: string;
  day: LearningPlanDay;
  today: string;
  showBook: boolean;
}) {
  const { t, language } = useI18n();
  const formatMinutes = useFormatMinutes();
  const isToday = day.date === today;
  return (
    <section aria-label={formatPlanDay(day.date, language)} className="mt-md">
      <h4 className="m-0 flex items-baseline justify-between gap-sm text-toc font-extrabold text-foreground">
        <span>
          {formatPlanDay(day.date, language)}
          {isToday && <span className="ml-sm text-caption text-accent">{t("plan.today")}</span>}
        </span>
        <span className="text-caption font-semibold text-muted-foreground">
          {t("plan.dayMinutes", { time: formatMinutes(day.minutes) })}
        </span>
      </h4>
      <ul className="m-0 list-none p-0">
        {day.lessons.map((lesson) => (
          <PlanLessonRow
            key={lesson.document_id}
            planId={planId}
            lesson={lesson}
            showBook={showBook}
          />
        ))}
      </ul>
    </section>
  );
}

/** The whole plan, a week at a time. Weeks already behind are folded under
 * "Earlier"; this week and the ones ahead stay open. With no `planId` it's a
 * preview: the same layout, without the ticks. */
export function PlanSchedule({
  days,
  today,
  planId,
}: {
  days: LearningPlanDay[];
  today: string;
  planId?: string;
}) {
  const { t, language } = useI18n();
  const formatMinutes = useFormatMinutes();
  const thisWeek = weekDates(today)[0]!;
  const showBook = spansBooks(days);
  const weeks = groupByWeek(days);
  const earlier = weeks.filter((week) => week.weekStart < thisWeek);
  const ahead = weeks.filter((week) => week.weekStart >= thisWeek);

  function week(group: (typeof weeks)[number]) {
    return (
      <section key={group.weekStart} className="mt-lg">
        <h3 className="label-caps m-0">
          {t("plan.weekOf", { date: formatPlanDate(group.weekStart, language) })}
        </h3>
        {group.items.map((day) =>
          planId ? (
            <DayBlock key={day.date} planId={planId} day={day} today={today} showBook={showBook} />
          ) : (
            <section key={day.date} className="mt-md">
              <h4 className="m-0 flex items-baseline justify-between gap-sm text-toc font-extrabold text-foreground">
                <span>{formatPlanDay(day.date, language)}</span>
                <span className="text-caption font-semibold text-muted-foreground">
                  {t("plan.dayMinutes", { time: formatMinutes(day.minutes) })}
                </span>
              </h4>
              <ul className="m-0 list-none p-0">
                {day.lessons.map((lesson) => (
                  <li
                    key={lesson.document_id}
                    className="border-t border-border py-xs text-ui text-foreground first:border-t-0"
                  >
                    {lesson.title}
                    <span className="ml-sm text-caption text-muted-foreground">
                      {showBook && lesson.book_title ? `${lesson.book_title} · ` : ""}
                      {formatMinutes(lesson.estimated_minutes)}
                    </span>
                  </li>
                ))}
              </ul>
            </section>
          ),
        )}
      </section>
    );
  }

  return (
    <div>
      {earlier.length > 0 && (
        <details className="mt-md">
          <summary className="cursor-pointer text-toc font-bold text-muted-foreground">
            {t("plan.earlier")}
          </summary>
          {earlier.map(week)}
        </details>
      )}
      {ahead.map(week)}
    </div>
  );
}

type DotState = "done" | "planned" | "rest" | "free";

/** Seven dots for this week: done, planned, a rest day, or a study day with
 * nothing on it. */
export function WeekStrip({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const labels = weekdayLabels(language);
  const byDate = new Map(plan.days.map((day) => [day.date, day]));

  function stateOf(date: string): DotState {
    const day = byDate.get(date);
    if (day) return day.lessons.every((lesson) => lesson.done) ? "done" : "planned";
    return plan.weekdays.includes(weekdayOf(date)) ? "free" : "rest";
  }

  return (
    <ol aria-label={t("plan.thisWeek")} className="m-0 mt-sm flex list-none gap-sm p-0">
      {weekDates(plan.today).map((date, index) => {
        const state = stateOf(date);
        const isToday = date === plan.today;
        return (
          <li
            key={date}
            aria-label={t(`plan.weekState.${state}`, { day: formatPlanDay(date, language) })}
            aria-current={isToday ? "date" : undefined}
            className="flex flex-1 flex-col items-center gap-1"
          >
            <span
              aria-hidden
              className={`text-caption font-bold ${isToday ? "text-accent" : "text-muted-foreground"}`}
            >
              {labels[index]}
            </span>
            <span
              aria-hidden
              className={`flex size-[22px] items-center justify-center rounded-full border ${
                state === "done"
                  ? "border-transparent bg-good text-white"
                  : state === "planned"
                    ? "border-accent bg-cloze-bg"
                    : state === "free"
                      ? "border-border"
                      : "border-dashed border-border opacity-50"
              } ${isToday ? "ring-2 ring-accent ring-offset-2 ring-offset-background" : ""}`}
            >
              {state === "done" && <CheckIcon size={12} />}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
