"use client";

import type { BankTreeBook, BankTreeChapter } from "@lp/api-client";
import { computeLessonCompletionPercent } from "@lp/api-client";
import type { LearningPlanRequest, PlanBookOrder } from "@lp/contracts";
import {
  addDays,
  formatBookList,
  formatPlanDate,
  HEAVY_DAILY_MINUTES,
  MAX_PLAN_DAYS,
  MAX_PLAN_NAME_LENGTH,
  PLAN_DURATION_WEEKS,
  planEndDate,
  weekdayLabels,
  WEEKDAY_PRESETS,
} from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

import { Button } from "@/components/button";
import { Card } from "@/components/card";
import { Chip, Tag } from "@/components/chip";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { PageHeader } from "@/components/page-header";
import { PageMain } from "@/components/page-main";
import { ProgressBar } from "@/components/progress-bar";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";
import {
  ACTIVE_PLAN_KEY,
  PLAN_HISTORY_KEY,
  planErrorMessage,
  useActivePlan,
  useFormatMinutes,
} from "@/lib/use-learning-plan";

import { PlanSchedule } from "../plan-parts";

// Topic, chapters, sub-chapters, duration, days; then the preview.
const STEP_COUNT = 5;
const PREVIEW_STEP = STEP_COUNT;
const PREVIEW_DEBOUNCE_MS = 300;

function useDebounced<T>(value: T): T {
  const [debounced, setDebounced] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setDebounced(value), PREVIEW_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [value]);
  return debounced;
}

function toggled<T>(list: T[], item: T): T[] {
  return list.includes(item) ? list.filter((value) => value !== item) : [...list, item];
}

function chapterLessons(chapter: BankTreeChapter): number {
  return chapter.sub_chapters.reduce((sum, sub) => sum + sub.lessons.length, 0);
}

function bookLessons(book: BankTreeBook): number {
  return book.chapters.reduce((sum, chapter) => sum + chapterLessons(chapter), 0);
}

function subChaptersOf(book: BankTreeBook): string[] {
  return book.chapters.flatMap((chapter) => chapter.sub_chapters.map((sub) => sub.id));
}

/** A row with a checkbox: a chapter or a sub-chapter. */
function CheckRow({
  checked,
  onChange,
  title,
  detail,
  extra,
}: {
  checked: boolean;
  onChange: () => void;
  title: string;
  detail: string;
  extra?: React.ReactNode;
}) {
  return (
    <li className="border-t border-border first:border-t-0">
      <label className="flex cursor-pointer items-start gap-sm py-sm">
        <input
          type="checkbox"
          checked={checked}
          onChange={onChange}
          className="mt-1 size-[18px] shrink-0 accent-[var(--accent)]"
        />
        <span className="min-w-0 flex-1">
          <span className="block text-ui font-bold text-foreground">{title}</span>
          <span className="flex flex-wrap items-center gap-sm text-caption text-muted-foreground">
            {detail}
            {extra}
          </span>
        </span>
      </label>
    </li>
  );
}

export default function NewPlanPage() {
  const { t, language } = useI18n();
  const router = useRouter();
  const queryClient = useQueryClient();
  const formatMinutes = useFormatMinutes();
  const active = useActivePlan();
  const tree = useQuery({
    queryKey: ["question-bank-tree"],
    queryFn: () => getBrowserApiClient().getQuestionBankTree(),
  });

  const [step, setStep] = useState(0);
  // In the order picked, which is the order "one after another" follows.
  const [bookIds, setBookIds] = useState<string[]>([]);
  const [bookOrder, setBookOrder] = useState<PlanBookOrder>("parallel");
  const [chapterIds, setChapterIds] = useState<string[]>([]);
  const [subChapterIds, setSubChapterIds] = useState<string[]>([]);
  const [skipPassed, setSkipPassed] = useState(true);
  const [startTomorrow, setStartTomorrow] = useState(false);
  const [weeks, setWeeks] = useState<number | null>(2);
  const [customEnd, setCustomEnd] = useState<string | null>(null);
  const [weekdays, setWeekdays] = useState<number[]>([...WEEKDAY_PRESETS[5]]);
  const [name, setName] = useState("");
  const [confirmReplace, setConfirmReplace] = useState(false);

  const today = active.data?.today ?? null;
  const books = bookIds.flatMap((id) => tree.data?.books.find((node) => node.id === id) ?? []);
  const severalBooks = books.length > 1;
  const everyBookHasChapter = books.every((book) =>
    book.chapters.some((chapter) => chapterIds.includes(chapter.id)),
  );
  const everyBookHasSubChapter = books.every((book) =>
    subChaptersOf(book).some((id) => subChapterIds.includes(id)),
  );
  const startDate = today ? (startTomorrow ? addDays(today, 1) : today) : null;
  const endDate = startDate ? (customEnd ?? planEndDate(startDate, weeks ?? 2)) : null;

  const request: LearningPlanRequest | null =
    books.length > 0 && everyBookHasSubChapter && startDate && endDate && weekdays.length > 0
      ? {
          book_ids: bookIds,
          book_order: bookOrder,
          sub_chapter_ids: subChapterIds,
          start_date: startDate,
          end_date: endDate,
          weekdays: [...weekdays].sort(),
          skip_passed: skipPassed,
        }
      : null;
  const debouncedRequest = useDebounced(request);
  const preview = useQuery({
    queryKey: ["learning-plan-preview", debouncedRequest],
    queryFn: () => getBrowserApiClient().previewLearningPlan(debouncedRequest!),
    enabled: debouncedRequest !== null && step >= 2,
    retry: false,
  });

  const create = useMutation({
    mutationFn: (replace: boolean) =>
      // The name stays out of `request`: typing it shouldn't re-run the preview.
      getBrowserApiClient().createLearningPlan({ ...request!, name: name.trim() || null, replace }),
    onSuccess: (plan) => {
      queryClient.setQueryData(ACTIVE_PLAN_KEY, { today: plan.today, plan });
      void queryClient.invalidateQueries({ queryKey: PLAN_HISTORY_KEY });
      router.push("/plan");
    },
  });

  function toggleBook(book: BankTreeBook) {
    if (!bookIds.includes(book.id)) {
      setBookIds([...bookIds, book.id]);
      return;
    }
    // Dropping a book drops what was chosen in it.
    const chapters = book.chapters.map((chapter) => chapter.id);
    const subs = subChaptersOf(book);
    setBookIds(bookIds.filter((id) => id !== book.id));
    setChapterIds(chapterIds.filter((id) => !chapters.includes(id)));
    setSubChapterIds(subChapterIds.filter((id) => !subs.includes(id)));
  }

  function setChapters(ids: string[]) {
    setChapterIds(ids);
    // Every sub-chapter of the chosen chapters starts ticked.
    setSubChapterIds(
      books
        .flatMap((book) => book.chapters)
        .filter((chapter) => ids.includes(chapter.id))
        .flatMap((chapter) => chapter.sub_chapters.map((sub) => sub.id)),
    );
  }

  function submit() {
    if (active.data?.plan) setConfirmReplace(true);
    else create.mutate(false);
  }

  const canContinue =
    (step === 0 && books.length > 0) ||
    (step === 1 && everyBookHasChapter) ||
    (step === 2 && everyBookHasSubChapter) ||
    (step === 3 && endDate !== null) ||
    (step === 4 && weekdays.length > 0);

  let body: React.ReactNode;
  if (tree.isPending || active.isPending) {
    body = <p className="text-sm text-muted-foreground">{t("common.loading")}</p>;
  } else if (tree.isError || active.isError) {
    body = (
      <p role="alert" className="text-sm text-danger">
        {t("plan.loadFailed", { message: planErrorMessage(tree.error ?? active.error) })}
      </p>
    );
  } else if (step === 0) {
    body = (
      <>
        <h2 className="m-0 text-heading font-extrabold text-foreground">
          {t("plan.wizard.topicTitle")}
        </h2>
        <p className="mt-xs text-toc text-muted-foreground">{t("plan.wizard.topicHint")}</p>
        {tree.data.books.length === 0 && (
          <p className="mt-md text-sm text-muted-foreground">{t("plan.wizard.noBooks")}</p>
        )}
        <ul className="m-0 mt-md grid list-none gap-sm p-0 sm:grid-cols-2">
          {tree.data.books.map((node) => {
            const position = bookIds.indexOf(node.id) + 1;
            const numbered = position > 0 && severalBooks && bookOrder === "sequential";
            return (
              <li key={node.id}>
                <Card
                  as="button"
                  type="button"
                  interactive
                  aria-pressed={position > 0}
                  aria-label={
                    numbered
                      ? t("plan.wizard.orderNumber", { title: node.title, position })
                      : undefined
                  }
                  onClick={() => toggleBook(node)}
                  className="w-full p-md text-left aria-pressed:border-accent"
                >
                  <span className="flex items-baseline justify-between gap-sm">
                    <span className="text-ui font-extrabold text-foreground">{node.title}</span>
                    {numbered && (
                      <span className="text-caption font-extrabold text-accent">{position}</span>
                    )}
                  </span>
                  <span className="block text-caption text-muted-foreground">
                    {t("plan.wizard.lessonCount", { count: bookLessons(node) })}
                  </span>
                  <ProgressBar percent={computeLessonCompletionPercent(node)} />
                </Card>
              </li>
            );
          })}
        </ul>
        {severalBooks && (
          <fieldset className="mt-lg border-0 p-0">
            <legend className="mb-xs text-sm font-bold text-foreground">
              {t("plan.wizard.orderTitle")}
            </legend>
            <div className="flex flex-wrap gap-xs">
              <Chip
                aria-pressed={bookOrder === "parallel"}
                onClick={() => setBookOrder("parallel")}
              >
                {t("plan.wizard.orderParallel")}
              </Chip>
              <Chip
                aria-pressed={bookOrder === "sequential"}
                onClick={() => setBookOrder("sequential")}
              >
                {t("plan.wizard.orderSequential")}
              </Chip>
            </div>
            <p className="mt-xs text-toc text-muted-foreground">
              {bookOrder === "parallel"
                ? t("plan.wizard.orderParallelHint")
                : t("plan.wizard.orderSequentialHint")}
            </p>
          </fieldset>
        )}
      </>
    );
  } else if (step === 1) {
    const allIds = books.flatMap((book) => book.chapters.map((chapter) => chapter.id));
    body = (
      <>
        <div className="flex flex-wrap items-baseline justify-between gap-sm">
          <h2 className="m-0 text-heading font-extrabold text-foreground">
            {t("plan.wizard.chaptersTitle")}
          </h2>
          <Button
            variant="ghost"
            onClick={() => setChapters(chapterIds.length === allIds.length ? [] : allIds)}
          >
            {chapterIds.length === allIds.length
              ? t("plan.wizard.selectNone")
              : t("plan.wizard.selectAll")}
          </Button>
        </div>
        {books.map((book) => (
          <section key={book.id} className="mt-sm">
            {severalBooks && <h3 className="label-caps m-0 mt-md">{book.title}</h3>}
            <ul className="m-0 list-none p-0">
              {book.chapters.map((chapter) => (
                <CheckRow
                  key={chapter.id}
                  checked={chapterIds.includes(chapter.id)}
                  onChange={() => setChapters(toggled(chapterIds, chapter.id))}
                  title={chapter.title}
                  detail={t("plan.wizard.lessonCount", { count: chapterLessons(chapter) })}
                />
              ))}
            </ul>
          </section>
        ))}
        {severalBooks && chapterIds.length > 0 && !everyBookHasChapter && (
          <p className="mt-md text-toc text-hard">{t("plan.wizard.eachBookChapters")}</p>
        )}
      </>
    );
  } else if (step === 2) {
    body = (
      <>
        <h2 className="m-0 text-heading font-extrabold text-foreground">
          {t("plan.wizard.subChaptersTitle")}
        </h2>
        <p className="mt-xs text-toc text-muted-foreground">{t("plan.wizard.subChaptersHint")}</p>
        {books.flatMap((book) =>
          book.chapters
            .filter((chapter) => chapterIds.includes(chapter.id))
            .map((chapter) => (
              <section key={chapter.id} className="mt-md">
                <h3 className="label-caps m-0">
                  {severalBooks ? `${book.title} · ${chapter.title}` : chapter.title}
                </h3>
                <ul className="m-0 list-none p-0">
                  {chapter.sub_chapters.map((sub) => {
                    const passed = sub.lessons.filter(
                      (lesson) => lesson.completed_lesson_count > 0,
                    ).length;
                    return (
                      <CheckRow
                        key={sub.id}
                        checked={subChapterIds.includes(sub.id)}
                        onChange={() => setSubChapterIds(toggled(subChapterIds, sub.id))}
                        title={sub.title}
                        detail={t("plan.wizard.lessonCount", { count: sub.lessons.length })}
                        extra={
                          passed > 0 && <Tag>{t("plan.wizard.passedCount", { count: passed })}</Tag>
                        }
                      />
                    );
                  })}
                </ul>
              </section>
            )),
        )}
        {severalBooks && !everyBookHasSubChapter && (
          <p className="mt-md text-toc text-hard">{t("plan.wizard.eachBookSubChapters")}</p>
        )}
        <label className="mt-md flex items-center gap-sm text-toc font-bold text-foreground">
          <input
            type="checkbox"
            checked={skipPassed}
            onChange={(event) => setSkipPassed(event.target.checked)}
            className="size-[18px] accent-[var(--accent)]"
          />
          {t("plan.wizard.skipPassed")}
        </label>
      </>
    );
  } else if (step === 3 && startDate) {
    body = (
      <>
        <h2 className="m-0 text-heading font-extrabold text-foreground">
          {t("plan.wizard.durationTitle")}
        </h2>
        <fieldset className="mt-md border-0 p-0">
          <legend className="mb-xs text-sm font-bold text-foreground">
            {t("plan.wizard.start")}
          </legend>
          <div className="flex flex-wrap gap-xs">
            <Chip aria-pressed={!startTomorrow} onClick={() => setStartTomorrow(false)}>
              {t("plan.wizard.startToday")}
            </Chip>
            <Chip aria-pressed={startTomorrow} onClick={() => setStartTomorrow(true)}>
              {t("plan.wizard.startTomorrow")}
            </Chip>
          </div>
        </fieldset>
        <fieldset className="mt-md border-0 p-0">
          <legend className="mb-xs text-sm font-bold text-foreground">
            {t("plan.wizard.durationTitle")}
          </legend>
          <div className="flex flex-wrap gap-xs">
            {PLAN_DURATION_WEEKS.map((count) => (
              <Chip
                key={count}
                aria-pressed={customEnd === null && weeks === count}
                onClick={() => {
                  setWeeks(count);
                  setCustomEnd(null);
                }}
              >
                {t("plan.weeks", { count })}
              </Chip>
            ))}
            <Chip
              aria-pressed={customEnd !== null}
              onClick={() => setCustomEnd(endDate ?? planEndDate(startDate, 2))}
            >
              {t("plan.wizard.custom")}
            </Chip>
          </div>
        </fieldset>
        {customEnd !== null && (
          <label className="mt-md flex max-w-[16rem] flex-col gap-xs text-sm font-bold text-foreground">
            {t("plan.wizard.endDate")}
            <input
              type="date"
              value={customEnd}
              min={startDate}
              max={addDays(startDate, MAX_PLAN_DAYS - 1)}
              onChange={(event) => event.target.value && setCustomEnd(event.target.value)}
              className="rounded-md border border-border bg-background px-sm py-xs font-normal"
            />
          </label>
        )}
        {endDate && (
          <p className="mt-md text-toc text-muted-foreground">
            {t("plan.wizard.endsOn", { date: formatPlanDate(endDate, language) })}
          </p>
        )}
      </>
    );
  } else if (step === 4) {
    const labels = weekdayLabels(language);
    body = (
      <>
        <h2 className="m-0 text-heading font-extrabold text-foreground">
          {t("plan.wizard.daysTitle")}
        </h2>
        <p className="mt-xs text-toc text-muted-foreground">{t("plan.wizard.daysHint")}</p>
        <div className="mt-md flex flex-wrap gap-xs">
          {([3, 5, 7] as const).map((count) => (
            <Chip
              key={count}
              aria-pressed={
                weekdays.length === count &&
                WEEKDAY_PRESETS[count].every((day) => weekdays.includes(day))
              }
              onClick={() => setWeekdays([...WEEKDAY_PRESETS[count]])}
            >
              {t("plan.daysAWeek", { count })}
            </Chip>
          ))}
        </div>
        <fieldset className="mt-md border-0 p-0">
          <legend className="sr-only">{t("plan.wizard.daysTitle")}</legend>
          <div className="flex flex-wrap gap-xs">
            {labels.map((label, day) => (
              <Chip
                key={label}
                aria-pressed={weekdays.includes(day)}
                onClick={() => setWeekdays(toggled(weekdays, day))}
              >
                {label}
              </Chip>
            ))}
          </div>
        </fieldset>
      </>
    );
  } else if (step === PREVIEW_STEP && today) {
    const data = preview.data;
    const finishedEarlyBy = data ? data.study_day_count - data.days.length : 0;
    body = (
      <>
        <h2 className="m-0 text-heading font-extrabold text-foreground">
          {t("plan.wizard.previewTitle")}
        </h2>
        {data && startDate && endDate && (
          <>
            <p className="mt-xs text-toc text-muted-foreground">
              {t("plan.wizard.previewIntro", {
                lessons: data.lesson_count,
                days: data.study_day_count,
                start: formatPlanDate(startDate, language),
                end: formatPlanDate(endDate, language),
              })}
            </p>
            {finishedEarlyBy > 0 && (
              <p className="mt-xs text-toc text-good">
                {t("plan.wizard.finishEarly", {
                  date: formatPlanDate(data.finish_date, language),
                  count: finishedEarlyBy,
                })}
              </p>
            )}
            <label className="mt-md flex max-w-[24rem] flex-col gap-xs text-sm font-bold text-foreground">
              {t("plan.nameLabel")}
              <input
                type="text"
                value={name}
                maxLength={MAX_PLAN_NAME_LENGTH}
                placeholder={formatBookList(
                  books.map((book) => book.title),
                  t,
                )}
                onChange={(event) => setName(event.target.value)}
                className="rounded-md border border-border bg-background px-sm py-xs font-normal"
              />
              <span className="text-caption font-normal text-muted-foreground">
                {t("plan.nameHint")}
              </span>
            </label>
            <PlanSchedule days={data.days} today={today} />
          </>
        )}
      </>
    );
  }

  const summary = preview.data;
  return (
    <PageMain width="reading" className="pb-0">
      <PageHeader
        kicker={
          <Link href="/plan" className="hover:underline">
            {t("plan.title")}
          </Link>
        }
        title={t("plan.wizard.title")}
      >
        {step < PREVIEW_STEP && (
          <p className="m-0 text-caption font-bold text-muted-foreground">
            {t("plan.wizard.step", { step: step + 1, count: STEP_COUNT })}
          </p>
        )}
      </PageHeader>

      <div className="mt-md min-h-[40vh]">{body}</div>

      {/* The summary and the way forward stay in view while the choices
          above scroll. */}
      <div className="sticky bottom-0 mt-lg border-t border-border bg-background py-md">
        {step >= 2 && (
          <div aria-live="polite" className="mb-sm text-sm">
            {preview.isFetching && !summary && (
              <p className="m-0 text-muted-foreground">{t("plan.wizard.summaryLoading")}</p>
            )}
            {preview.isError && (
              <p role="alert" className="m-0 text-danger">
                {planErrorMessage(preview.error, t)}
              </p>
            )}
            {summary && !preview.isError && (
              <>
                <p className="m-0 font-bold text-foreground">
                  {t("plan.wizard.summary", {
                    lessons: t("plan.wizard.summaryLessons", { count: summary.lesson_count }),
                    days: t("plan.wizard.summaryDays", { count: summary.study_day_count }),
                    time: formatMinutes(summary.daily_minutes),
                  })}
                </p>
                {summary.daily_minutes > HEAVY_DAILY_MINUTES && (
                  <p className="m-0 text-hard">{t("plan.wizard.heavyWarning")}</p>
                )}
              </>
            )}
          </div>
        )}
        {create.isError && (
          <p role="alert" className="mb-sm text-sm text-danger">
            {t("plan.actionFailed", { message: planErrorMessage(create.error, t) })}
          </p>
        )}
        <div className="flex justify-between gap-sm">
          <Button
            variant="secondary"
            onClick={() => (step === 0 ? router.push("/plan") : setStep(step - 1))}
          >
            {t("plan.wizard.back")}
          </Button>
          {step === PREVIEW_STEP ? (
            <Button
              disabled={!preview.data || preview.isError || create.isPending}
              onClick={submit}
            >
              {create.isPending ? t("plan.wizard.creating") : t("plan.wizard.create")}
            </Button>
          ) : (
            <Button disabled={!canContinue} onClick={() => setStep(step + 1)}>
              {t("plan.wizard.next")}
            </Button>
          )}
        </div>
      </div>

      <ConfirmDialog
        open={confirmReplace}
        title={t("plan.wizard.replaceTitle")}
        message={t("plan.wizard.replaceBody")}
        confirmLabel={t("plan.wizard.replace")}
        onCancel={() => setConfirmReplace(false)}
        onConfirm={() => {
          setConfirmReplace(false);
          create.mutate(true);
        }}
      />
    </PageMain>
  );
}
