"use client";

import type { LearningPlan, LearningPlanSummary, LearningPlanUpdateRequest } from "@lp/contracts";
import {
  formatBookList,
  formatPlanDate,
  formatPlanDay,
  formatPlanTitle,
  MAX_PLAN_NAME_LENGTH,
  PLAN_HISTORY_PREVIEW,
  weekdayLabels,
  weekdayOf,
} from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useState } from "react";

import { Button } from "@/components/button";
import { Chip, Tag } from "@/components/chip";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Modal } from "@/components/modal";
import { PageHeader } from "@/components/page-header";
import { PageMain } from "@/components/page-main";
import { ProgressBar } from "@/components/progress-bar";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";
import {
  ACTIVE_PLAN_KEY,
  PLAN_HISTORY_KEY,
  planErrorMessage,
  todayOf,
  useActivePlan,
  useFormatMinutes,
  usePlanToday,
} from "@/lib/use-learning-plan";

import { PlanLessonRow, PlanSchedule, WeekStrip } from "./plan-parts";
import { TodayList } from "./today-list";

/** Saves an edit or an extension and puts the result in the cache. */
function useUpdatePlan(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: LearningPlanUpdateRequest) =>
      getBrowserApiClient().updateLearningPlan(planId, data),
    onSuccess: (plan) => {
      queryClient.setQueryData(ACTIVE_PLAN_KEY, { today: plan.today, plan });
      void queryClient.invalidateQueries({ queryKey: PLAN_HISTORY_KEY });
    },
  });
}

/** Overdue, heavy, re-planned: what happened, and the way out when there is one. */
function StatusNote({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const formatMinutes = useFormatMinutes();
  const update = useUpdatePlan(plan.id);
  const left = plan.lesson_count - plan.done_count;

  let note: string | null = null;
  if (plan.schedule_status === "overdue") note = t("plan.overdueNote", { count: left });
  else if (plan.schedule_status === "heavy") {
    const days = plan.days.filter((day) => day.date >= plan.today).length || 1;
    note = t("plan.heavyNote", { time: formatMinutes(plan.remaining_minutes / days) });
  } else if (plan.replanned_lessons > 0) {
    note = t("plan.replannedNote", { count: plan.replanned_lessons });
  }
  if (note === null) return null;

  const extend = plan.suggested_end_date;
  return (
    <div
      role="status"
      className="mt-md flex flex-wrap items-center justify-between gap-sm rounded-lg bg-hard-tint px-md py-sm text-sm text-foreground"
    >
      <span>{note}</span>
      {extend && (
        <Button
          variant="secondary"
          disabled={update.isPending}
          onClick={() => update.mutate({ end_date: extend })}
        >
          {t("plan.extendTo", { date: formatPlanDate(extend, language) })}
        </Button>
      )}
      {update.isError && (
        <p role="alert" className="m-0 w-full text-danger">
          {t("plan.actionFailed", { message: planErrorMessage(update.error) })}
        </p>
      )}
    </div>
  );
}

/** Today's checklist, from `/active/today`; until it arrives (or if it
 * fails) the plan's own lessons for today, so the page never goes blank. */
function Today({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const today = usePlanToday();
  const next = plan.days.find((day) => day.date > plan.today);
  const isStudyDay = plan.weekdays.includes(weekdayOf(plan.today));
  if (today.data && today.data.plan_id === plan.id) {
    return (
      <TodayList
        today={today.data}
        planId={plan.id}
        showBook={plan.books.length > 1}
        empty={
          <>
            {isStudyDay ? t("plan.noMoreLessons") : t("plan.restDay")}{" "}
            {next && t("plan.nextStudyDay", { date: formatPlanDay(next.date, language) })}
            <StudyAhead plan={plan} />
          </>
        }
      />
    );
  }
  return <PlainToday plan={plan} />;
}

/** The next lesson not done, once today's are. */
function StudyAhead({ plan }: { plan: LearningPlan }) {
  const { t } = useI18n();
  const { lessons } = todayOf(plan);
  const ahead = plan.days
    .filter((day) => day.date > plan.today)
    .flatMap((day) => day.lessons)
    .find((lesson) => !lesson.done);
  if (!ahead || !lessons.every((lesson) => lesson.done)) return null;
  return (
    <Link
      href={`/learn/${ahead.document_id}`}
      className="mt-xs block text-toc font-bold text-accent action-link"
    >
      {t("plan.studyAhead", { title: ahead.title })}
    </Link>
  );
}

function PlainToday({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const { lessons } = todayOf(plan);
  const isStudyDay = plan.weekdays.includes(weekdayOf(plan.today));
  const next = plan.days.find((day) => day.date > plan.today);
  const ahead = plan.days
    .filter((day) => day.date > plan.today)
    .flatMap((day) => day.lessons)
    .find((lesson) => !lesson.done);

  return (
    <section aria-labelledby="plan-today" className="mt-lg border-t border-border pt-md">
      <h2 id="plan-today" className="label-caps m-0">
        {t("plan.today")} · {formatPlanDay(plan.today, language)}
      </h2>
      {lessons.length > 0 ? (
        <ul className="m-0 mt-sm list-none p-0">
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
        <p className="mt-sm text-toc text-muted-foreground">
          {isStudyDay ? t("plan.noMoreLessons") : t("plan.restDay")}{" "}
          {next && t("plan.nextStudyDay", { date: formatPlanDay(next.date, language) })}
        </p>
      )}
      {lessons.length > 0 && lessons.every((lesson) => lesson.done) && (
        <p className="mt-sm text-toc font-bold text-good">{t("plan.todayDone")}</p>
      )}
      {ahead && (lessons.length === 0 || lessons.every((lesson) => lesson.done)) && (
        <Link
          href={`/learn/${ahead.document_id}`}
          className="mt-xs inline-block text-toc font-bold text-accent action-link"
        >
          {t("plan.studyAhead", { title: ahead.title })}
        </Link>
      )}
    </section>
  );
}

function EditPlan({
  plan,
  open,
  onClose,
}: {
  plan: LearningPlan;
  open: boolean;
  onClose: () => void;
}) {
  const { t, language } = useI18n();
  const [name, setName] = useState(plan.name ?? "");
  const [endDate, setEndDate] = useState(plan.end_date);
  const [weekdays, setWeekdays] = useState<number[]>(plan.weekdays);
  const update = useUpdatePlan(plan.id);
  const labels = weekdayLabels(language);

  return (
    <Modal open={open} onClose={onClose} title={t("plan.editTitle")} compact>
      <label className="flex flex-col gap-xs text-sm font-bold text-foreground">
        {t("plan.nameLabel")}
        <input
          type="text"
          value={name}
          maxLength={MAX_PLAN_NAME_LENGTH}
          placeholder={formatBookList(
            plan.books.map((book) => book.title),
            t,
          )}
          onChange={(event) => setName(event.target.value)}
          className="rounded-md border border-border bg-background px-sm py-xs font-normal"
        />
      </label>
      <p className="mt-md text-sm text-muted-foreground">{t("plan.editHint")}</p>
      <label className="mt-xs flex flex-col gap-xs text-sm font-bold text-foreground">
        {t("plan.wizard.endDate")}
        <input
          type="date"
          value={endDate}
          min={plan.today > plan.start_date ? plan.today : plan.start_date}
          onChange={(event) => setEndDate(event.target.value)}
          className="rounded-md border border-border bg-background px-sm py-xs font-normal"
        />
      </label>
      <fieldset className="mt-md border-0 p-0">
        <legend className="mb-xs text-sm font-bold text-foreground">
          {t("plan.wizard.daysTitle")}
        </legend>
        <div className="flex flex-wrap gap-xs">
          {labels.map((label, day) => (
            <Chip
              key={label}
              aria-pressed={weekdays.includes(day)}
              onClick={() =>
                setWeekdays((current) =>
                  current.includes(day)
                    ? current.filter((value) => value !== day)
                    : [...current, day].sort(),
                )
              }
            >
              {label}
            </Chip>
          ))}
        </div>
      </fieldset>
      {update.isError && (
        <p role="alert" className="mt-sm text-sm text-danger">
          {planErrorMessage(update.error, t)}
        </p>
      )}
      <div className="mt-lg flex justify-end gap-sm">
        <Button variant="secondary" onClick={onClose}>
          {t("common.cancel")}
        </Button>
        <Button
          disabled={weekdays.length === 0 || !endDate || update.isPending}
          onClick={() => {
            // Only what changed, so renaming alone leaves the days as they are.
            const sameDays =
              endDate === plan.end_date && weekdays.join() === [...plan.weekdays].sort().join();
            update.mutate(
              {
                ...(name.trim() !== (plan.name ?? "") && { name: name.trim() }),
                ...(!sameDays && { end_date: endDate, weekdays }),
              },
              { onSuccess: () => onClose() },
            );
          }}
        >
          {t("plan.save")}
        </Button>
      </div>
    </Modal>
  );
}

function ActivePlan({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const formatMinutes = useFormatMinutes();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  // The whole schedule waits behind a button: today and the week come first.
  const [showSchedule, setShowSchedule] = useState(false);
  const abandon = useMutation({
    mutationFn: () => getBrowserApiClient().abandonLearningPlan(plan.id),
    onSuccess: () => {
      queryClient.setQueryData(ACTIVE_PLAN_KEY, { today: plan.today, plan: null });
      void queryClient.invalidateQueries({ queryKey: PLAN_HISTORY_KEY });
    },
  });
  const percent = plan.lesson_count ? (plan.done_count / plan.lesson_count) * 100 : 0;

  return (
    <>
      <PageHeader
        kicker={t("plan.title")}
        title={formatPlanTitle(plan, t)}
        actions={
          <>
            <Button variant="secondary" onClick={() => setEditing(true)}>
              {t("plan.edit")}
            </Button>
            <Button variant="secondary" onClick={() => setConfirmAbandon(true)}>
              {t("plan.abandon")}
            </Button>
          </>
        }
      >
        <p className="m-0 flex flex-wrap items-center gap-sm text-toc text-muted-foreground">
          {t("plan.range", {
            start: formatPlanDate(plan.start_date, language),
            end: formatPlanDate(plan.end_date, language),
          })}
          {plan.schedule_status && (
            <Tag active={plan.schedule_status !== "on_track"}>
              {t(`plan.status.${plan.schedule_status}`)}
            </Tag>
          )}
        </p>
      </PageHeader>

      <div className="mt-sm">
        <p className="m-0 text-toc font-bold text-foreground">
          {t("plan.progress", { done: plan.done_count, count: plan.lesson_count })}
          {plan.remaining_minutes > 0 && (
            <span className="font-semibold text-muted-foreground">
              {" · "}
              {t("plan.timeLeft", { time: formatMinutes(plan.remaining_minutes) })}
            </span>
          )}
        </p>
        {/* The line above says it in words; the bar is the picture of it. */}
        <ProgressBar percent={percent} />
      </div>

      <StatusNote plan={plan} />
      <WeekStrip plan={plan} />
      <Today plan={plan} />

      <section aria-labelledby="plan-schedule" className="mt-xl border-t border-border pt-md">
        <div className="flex items-baseline justify-between gap-sm">
          <h2 id="plan-schedule" className="label-caps m-0">
            {t("plan.schedule")}
          </h2>
          <Button
            variant="ghost"
            aria-expanded={showSchedule}
            aria-controls="plan-schedule-days"
            onClick={() => setShowSchedule(!showSchedule)}
          >
            {showSchedule ? t("plan.todayList.hideSchedule") : t("plan.todayList.showSchedule")}
          </Button>
        </div>
        {showSchedule && (
          <div id="plan-schedule-days">
            <PlanSchedule days={plan.days} today={plan.today} planId={plan.id} />
          </div>
        )}
      </section>

      {editing && <EditPlan plan={plan} open onClose={() => setEditing(false)} />}
      <ConfirmDialog
        open={confirmAbandon}
        title={t("plan.abandonTitle")}
        message={t("plan.abandonBody")}
        confirmLabel={t("plan.abandon")}
        destructive
        onCancel={() => setConfirmAbandon(false)}
        onConfirm={() => {
          setConfirmAbandon(false);
          abandon.mutate();
        }}
      />
    </>
  );
}

/** The latest few earlier plans, and the rest behind "Show all". */
function History({ plans }: { plans: LearningPlanSummary[] }) {
  const { t, language } = useI18n();
  const [showAll, setShowAll] = useState(false);
  if (plans.length === 0) return null;
  const shown = showAll ? plans : plans.slice(0, PLAN_HISTORY_PREVIEW);
  return (
    <section aria-labelledby="plan-history" className="mt-xl border-t border-border pt-md">
      <h2 id="plan-history" className="label-caps m-0">
        {t("plan.history")}
      </h2>
      <ul className="m-0 mt-sm list-none p-0">
        {shown.map((plan) => (
          <li
            key={plan.id}
            className="flex items-start justify-between gap-sm border-t border-border py-sm first:border-t-0"
          >
            <div>
              <p className="m-0 text-ui font-bold text-foreground">{formatPlanTitle(plan, t)}</p>
              <p className="m-0 text-caption text-muted-foreground">
                {t("plan.historyLine", {
                  start: formatPlanDate(plan.start_date, language),
                  end: formatPlanDate(plan.end_date, language),
                  done: plan.done_count,
                  count: plan.lesson_count,
                })}
              </p>
            </div>
            <Tag>{t(`plan.outcome.${plan.status}`)}</Tag>
          </li>
        ))}
      </ul>
      {plans.length > PLAN_HISTORY_PREVIEW && (
        <Button variant="ghost" aria-expanded={showAll} onClick={() => setShowAll(!showAll)}>
          {showAll ? t("plan.historyShowFewer") : t("plan.historyShowAll", { count: plans.length })}
        </Button>
      )}
    </section>
  );
}

export default function PlanPage() {
  const { t } = useI18n();
  const active = useActivePlan();
  const history = useQuery({
    queryKey: PLAN_HISTORY_KEY,
    queryFn: () => getBrowserApiClient().listLearningPlans(),
  });

  if (active.isPending) {
    return (
      <PageMain width="reading">
        <p className="mt-xl text-sm text-muted-foreground">{t("common.loading")}</p>
      </PageMain>
    );
  }
  if (active.isError) {
    return (
      <PageMain width="reading">
        <p role="alert" className="mt-xl text-sm text-danger">
          {t("plan.loadFailed", { message: planErrorMessage(active.error) })}
        </p>
      </PageMain>
    );
  }

  const plan = active.data.plan;
  const past = (history.data ?? []).filter((summary) => summary.status !== "active");
  const justCompleted = !plan && past[0]?.status === "completed" ? past[0] : null;

  return (
    <PageMain width="reading">
      {plan ? (
        <ActivePlan plan={plan} />
      ) : (
        <>
          <PageHeader title={t("plan.title")} />
          {justCompleted && (
            <div role="status" className="mt-md rounded-lg bg-good-tint px-md py-sm">
              <p className="m-0 text-ui font-extrabold text-good">{t("plan.completedTitle")}</p>
              <p className="m-0 text-sm text-foreground">
                {t("plan.completedBody", {
                  book: formatPlanTitle(justCompleted, t),
                  count: justCompleted.lesson_count,
                })}
              </p>
            </div>
          )}
          <section className="mt-lg border-t border-border pt-md">
            <h2 className="m-0 text-heading font-extrabold text-foreground">
              {t("plan.emptyTitle")}
            </h2>
            <p className="mt-sm max-w-[34rem] text-toc text-muted-foreground">
              {t("plan.emptyBody")}
            </p>
            <Link
              href="/plan/new"
              className="mt-md inline-flex items-center justify-center rounded-md border border-transparent bg-primary px-4 py-[9px] text-sm font-bold text-primary-foreground hover:bg-primary/85"
            >
              {justCompleted ? t("plan.createAnother") : t("plan.create")}
            </Link>
          </section>
        </>
      )}
      {plan && (
        <p className="mt-xl">
          <Link href="/plan/new" className="text-toc font-bold text-accent action-link">
            {t("plan.createAnother")}
          </Link>
        </p>
      )}
      <History plans={past} />
    </PageMain>
  );
}
