"use client";

import { formatPlanDay, formatPlanTitle, weekdayOf } from "@lp/ui";
import Link from "next/link";

import { useI18n } from "@/lib/i18n";
import { todayOf, useActivePlan, usePlanToday } from "@/lib/use-learning-plan";

import { PlanLessonRow } from "./plan-parts";
import { TodaySummary } from "./today-list";

/** The Learn hub's "Today's plan": the day's lessons with their ticks, or
 * when the next study day is. Nothing at all without an active plan -- the
 * hub doesn't advertise the feature; the Plan page does. */
export function TodaysPlanCard() {
  const { t, language } = useI18n();
  const active = useActivePlan();
  const today = usePlanToday();
  const plan = active.data?.plan;
  if (!plan) return null;

  const { lessons } = todayOf(plan);
  const next = plan.days.find((day) => day.date > plan.today);
  const isStudyDay = plan.weekdays.includes(weekdayOf(plan.today));

  return (
    <section aria-labelledby="todays-plan" className="mt-lg border-t border-border pt-md">
      <div className="flex items-baseline justify-between gap-sm">
        <h2 id="todays-plan" className="label-caps m-0">
          {t("plan.hubTitle")} · {formatPlanTitle(plan, t)}
        </h2>
        <Link href="/plan" className="shrink-0 text-toc font-bold text-accent action-link">
          {t("plan.hubOpen")}
        </Link>
      </div>
      {today.data?.plan_id === plan.id && <TodaySummary today={today.data} />}
      {lessons.length > 0 ? (
        <ul className="m-0 mt-xs list-none p-0">
          {lessons.map((lesson) => (
            <PlanLessonRow
              key={lesson.document_id}
              planId={plan.id}
              lesson={lesson}
              showBook={plan.books.length > 1}
            />
          ))}
        </ul>
      ) : (
        <p className="mt-xs text-toc text-muted-foreground">
          {isStudyDay ? t("plan.noMoreLessons") : t("plan.restDay")}{" "}
          {next && t("plan.nextStudyDay", { date: formatPlanDay(next.date, language) })}
        </p>
      )}
    </section>
  );
}
