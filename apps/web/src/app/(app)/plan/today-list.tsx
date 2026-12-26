"use client";

import { ApiClientError } from "@lp/api-client";
import type { PlanToday, PlanTodayItem } from "@lp/contracts";
import { formatPlanDay, nextTodayItem, todayAction, todayProgress, todayQuizRequest } from "@lp/ui";
import { useMutation } from "@tanstack/react-query";
import { useRouter } from "next/navigation";
import type { ReactNode } from "react";

import { Button } from "@/components/button";
import { useOptionalDailyQuestionContext } from "@/components/daily-question-overlay";
import {
  BookIcon,
  CardsIcon,
  CheckIcon,
  ClozeIcon,
  ExamIcon,
  HistoryIcon,
  SparkleIcon,
} from "@/components/icons";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";
import { planErrorMessage, useFormatMinutes } from "@/lib/use-learning-plan";

import { PlanLessonRow } from "./plan-parts";

type Translate = ReturnType<typeof useI18n>["t"];

const ICONS: Record<PlanTodayItem["kind"], (props: { size?: number }) => ReactNode> = {
  daily_question: SparkleIcon,
  flashcards: CardsIcon,
  review_words: ClozeIcon,
  repeat_questions: HistoryIcon,
  quiz: ExamIcon,
  lesson: BookIcon,
};

/** What a review item is called: what it holds and where from. */
export function todayItemTitle(item: PlanTodayItem, t: Translate): string {
  const title = item.title ?? "";
  if (item.kind === "daily_question") return t("plan.todayList.kind.daily_question");
  if (item.kind === "lesson") return title;
  if (item.count === 0 && item.done) {
    return item.kind === "repeat_questions"
      ? t("plan.todayList.kind.repeatedToday")
      : t("plan.todayList.kind.reviewedToday", { title });
  }
  return t(`plan.todayList.kind.${item.kind}`, { count: item.count, title });
}

/** Does an item: opens its page, the question of the day, or starts its
 * quiz and opens it on the Exams page. A quiz already open is just opened. */
function useDoItem() {
  const router = useRouter();
  const daily = useOptionalDailyQuestionContext();
  const start = useMutation({
    mutationFn: (item: PlanTodayItem) => {
      const action = todayAction(item);
      if (action.type !== "quiz") throw new Error("not a quiz");
      return getBrowserApiClient().startQuizSession(todayQuizRequest(action, item.count));
    },
    onSuccess: () => router.push("/exams"),
    onError: (error) => {
      const body = error instanceof ApiClientError ? (error.body as { code?: string }) : null;
      if (body?.code === "session_already_open") router.push("/exams");
    },
  });
  const run = (item: PlanTodayItem, today: string) => {
    const action = todayAction(item);
    if (action.type === "open") router.push(action.href);
    else if (action.type === "daily_question") daily?.open(today);
    else start.mutate(item);
  };
  return { run, start };
}

/** Today's time, a ring for what's done, and one "Start" for the next item. */
function TodayHeader({
  today,
  onStart,
  pending,
}: {
  today: PlanToday;
  onStart: (item: PlanTodayItem) => void;
  pending: boolean;
}) {
  const { t, language } = useI18n();
  const formatMinutes = useFormatMinutes();
  const progress = todayProgress(today.items);
  const next = nextTodayItem(today.items);
  const radius = 22;
  const circumference = 2 * Math.PI * radius;

  return (
    <div className="flex items-center gap-md">
      <svg
        viewBox="0 0 52 52"
        width={52}
        height={52}
        role="img"
        aria-label={t("plan.todayList.doneCount", {
          done: progress.done,
          count: progress.total,
        })}
        className="shrink-0 -rotate-90"
      >
        <circle cx={26} cy={26} r={radius} fill="none" strokeWidth={5} className="stroke-muted" />
        <circle
          cx={26}
          cy={26}
          r={radius}
          fill="none"
          strokeWidth={5}
          strokeLinecap="round"
          strokeDasharray={circumference}
          strokeDashoffset={circumference * (1 - progress.percent / 100)}
          className={progress.left === 0 ? "stroke-[var(--good)]" : "stroke-[var(--accent)]"}
        />
      </svg>
      <div className="min-w-0 flex-1">
        <h2 id="plan-today" className="label-caps m-0">
          {t("plan.today")} · {formatPlanDay(today.today, language)}
        </h2>
        <p className="m-0 text-ui font-extrabold text-foreground">
          {progress.left === 0
            ? t("plan.todayList.allDone")
            : t("plan.todayList.summary", {
                count: progress.left,
                time: formatMinutes(progress.minutesLeft),
              })}
        </p>
      </div>
      {next && (
        <Button disabled={pending} onClick={() => onStart(next)}>
          {progress.done === 0 ? t("plan.todayList.start") : t("plan.todayList.continue")}
        </Button>
      )}
    </div>
  );
}

function ReviewRow({
  item,
  onDo,
  pending,
}: {
  item: PlanTodayItem;
  onDo: () => void;
  pending: boolean;
}) {
  const { t } = useI18n();
  const formatMinutes = useFormatMinutes();
  const Icon = ICONS[item.kind];
  return (
    <li className="flex items-center gap-sm border-t border-border py-sm first:border-t-0">
      <span
        className={`flex size-[28px] shrink-0 items-center justify-center rounded-md ${
          item.done ? "bg-good-tint text-good" : "bg-muted text-muted-foreground"
        }`}
      >
        {item.done ? <CheckIcon size={16} /> : <Icon size={16} />}
      </span>
      <button
        type="button"
        disabled={pending}
        onClick={onDo}
        className={`min-w-0 flex-1 cursor-pointer border-0 bg-transparent p-0 text-left text-ui font-bold action-link ${
          item.done ? "text-muted-foreground line-through" : "text-foreground"
        }`}
      >
        {todayItemTitle(item, t)}
      </button>
      <span className="shrink-0 text-caption text-muted-foreground tabular-nums">
        {item.done ? t("plan.todayList.done") : formatMinutes(item.minutes)}
      </span>
    </li>
  );
}

/** The whole of today: review first (short, keeps what was learned fresh),
 * then the plan's new lessons. Lessons tick as before; review items tick
 * themselves as the learner works through them. */
export function TodayList({
  today,
  planId,
  showBook,
  empty,
}: {
  today: PlanToday;
  planId: string | null;
  showBook: boolean;
  /** Said when there are no lessons today: rest day, next study day. */
  empty?: ReactNode;
}) {
  const { t } = useI18n();
  const { run, start } = useDoItem();
  const review = today.items.filter((item) => item.kind !== "lesson");
  const lessons = today.items.filter((item) => item.kind === "lesson");

  return (
    <section aria-labelledby="plan-today" className="mt-lg border-t border-border pt-md">
      <TodayHeader
        today={today}
        pending={start.isPending}
        onStart={(item) => run(item, today.today)}
      />
      {start.isError && !(start.error instanceof ApiClientError && start.error.status === 409) && (
        <p role="alert" className="mt-sm text-sm text-danger">
          {t("plan.todayList.startFailed", { message: planErrorMessage(start.error) })}
        </p>
      )}
      {review.length > 0 && (
        <>
          <h3 className="label-caps m-0 mt-md">{t("plan.todayList.review")}</h3>
          <ul className="m-0 mt-xs list-none p-0">
            {review.map((item) => (
              <ReviewRow
                key={item.key}
                item={item}
                pending={start.isPending}
                onDo={() => run(item, today.today)}
              />
            ))}
          </ul>
        </>
      )}
      <h3 className="label-caps m-0 mt-md">{t("plan.todayList.newLessons")}</h3>
      {lessons.length > 0 && planId ? (
        <ul className="m-0 mt-xs list-none p-0">
          {lessons.map(
            (item) =>
              item.lesson && (
                <PlanLessonRow
                  key={item.key}
                  planId={planId}
                  lesson={item.lesson}
                  showBook={showBook}
                  extra={
                    item.question_count > 0
                      ? t("plan.todayList.answered", {
                          answered: item.answered_count,
                          count: item.question_count,
                        })
                      : null
                  }
                />
              ),
          )}
        </ul>
      ) : (
        <div className="mt-xs text-toc text-muted-foreground">{empty}</div>
      )}
    </section>
  );
}

/** "3 tasks · about 45 min", or "All done for today." -- the hub's line. */
export function TodaySummary({ today }: { today: PlanToday }) {
  const { t } = useI18n();
  const formatMinutes = useFormatMinutes();
  const progress = todayProgress(today.items);
  if (progress.total === 0) return null;
  return (
    <p className="m-0 mt-xs text-toc font-bold text-foreground">
      {progress.left === 0
        ? t("plan.todayList.allDone")
        : t("plan.todayList.summary", {
            count: progress.left,
            time: formatMinutes(progress.minutesLeft),
          })}
    </p>
  );
}
