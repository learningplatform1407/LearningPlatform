import type { BankTreeBook, BankTreeChapter } from "@lp/api-client";
import { computeLessonCompletionPercent } from "@lp/api-client";
import type { LearningPlanRequest, PlanBookOrder } from "@lp/contracts";
import {
  addDays,
  formatBookList,
  formatPlanDate,
  formatPlanDay,
  HEAVY_DAILY_MINUTES,
  MAX_PLAN_DAYS,
  MAX_PLAN_NAME_LENGTH,
  PLAN_DURATION_WEEKS,
  planEndDate,
  weekdayLabels,
  WEEKDAY_PRESETS,
} from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useEffect, useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { useI18n } from "@/lib/i18n";
import {
  ACTIVE_PLAN_KEY,
  PLAN_HISTORY_KEY,
  PlanSchedule,
  planErrorMessage,
  useActivePlan,
  useFormatMinutes,
} from "@/lib/learning-plan";
import { ProgressBar } from "@/lib/progress-bar";
import { fontSizes, fontWeights, spacing } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import { ConfirmDialog } from "@/lib/ui/confirm-dialog";
import { Chip, LabelCaps, ScreenHeader, Tag } from "@/lib/ui/primitives";
import { useTabBarSpace } from "@/lib/ui/layout";

// Topic, chapters, sub-chapters, duration, days; then the preview. Mirrors
// apps/web/src/app/(app)/plan/new/page.tsx, except the custom end date: no
// date picker ships with the app, so it steps a day at a time.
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

function CheckRow({
  checked,
  onToggle,
  title,
  detail,
  extra,
}: {
  checked: boolean;
  onToggle: () => void;
  title: string;
  detail: string;
  extra?: React.ReactNode;
}) {
  const styles = useStyles();
  return (
    <Pressable
      style={styles.checkRow}
      onPress={onToggle}
      accessibilityRole="checkbox"
      accessibilityState={{ checked }}
      accessibilityLabel={title}
    >
      <View style={[styles.box, checked && styles.boxChecked]}>
        {checked && <Text style={styles.boxMark}>✓</Text>}
      </View>
      <View style={styles.checkText}>
        <Text style={styles.rowTitle}>{title}</Text>
        <View style={styles.inline}>
          <Text style={styles.hint}>{detail}</Text>
          {extra}
        </View>
      </View>
    </Pressable>
  );
}

export default function NewPlanScreen() {
  const { t, language } = useI18n();
  const styles = useStyles();
  const tabBarSpace = useTabBarSpace();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const formatMinutes = useFormatMinutes();
  const active = useActivePlan();
  const tree = useQuery({
    queryKey: ["question-bank-tree"],
    queryFn: () => getApiClient().getQuestionBankTree(),
  });

  const [step, setStep] = useState(0);
  // In the order picked, which is the order "one after another" follows.
  const [bookIds, setBookIds] = useState<string[]>([]);
  const [bookOrder, setBookOrder] = useState<PlanBookOrder>("parallel");
  const [chapterIds, setChapterIds] = useState<string[]>([]);
  const [subChapterIds, setSubChapterIds] = useState<string[]>([]);
  const [skipPassed, setSkipPassed] = useState(true);
  const [startTomorrow, setStartTomorrow] = useState(false);
  const [weeks, setWeeks] = useState(2);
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
  const endDate = startDate ? (customEnd ?? planEndDate(startDate, weeks)) : null;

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
    queryFn: () => getApiClient().previewLearningPlan(debouncedRequest!),
    enabled: debouncedRequest !== null && step >= 2,
    retry: false,
  });

  const create = useMutation({
    // The name stays out of `request`: typing it shouldn't re-run the preview.
    mutationFn: (replace: boolean) =>
      getApiClient().createLearningPlan({ ...request!, name: name.trim() || null, replace }),
    onSuccess: (plan) => {
      queryClient.setQueryData(ACTIVE_PLAN_KEY, { today: plan.today, plan });
      void queryClient.invalidateQueries({ queryKey: PLAN_HISTORY_KEY });
      router.replace("/plan");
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

  const canContinue =
    (step === 0 && books.length > 0) ||
    (step === 1 && everyBookHasChapter) ||
    (step === 2 && everyBookHasSubChapter) ||
    (step === 3 && endDate !== null) ||
    (step === 4 && weekdays.length > 0);

  let body: React.ReactNode = null;
  if (tree.isPending || active.isPending) {
    body = <Text style={styles.hint}>{t("common.loading")}</Text>;
  } else if (tree.isError || active.isError) {
    body = (
      <Text style={styles.error}>
        {t("plan.loadFailed", { message: planErrorMessage(tree.error ?? active.error) })}
      </Text>
    );
  } else if (step === 0) {
    body = (
      <>
        <Text style={styles.stepTitle} accessibilityRole="header">
          {t("plan.wizard.topicTitle")}
        </Text>
        <Text style={styles.hint}>{t("plan.wizard.topicHint")}</Text>
        {tree.data.books.length === 0 && (
          <Text style={styles.hint}>{t("plan.wizard.noBooks")}</Text>
        )}
        {tree.data.books.map((node) => {
          const position = bookIds.indexOf(node.id) + 1;
          const numbered = position > 0 && severalBooks && bookOrder === "sequential";
          return (
            <Pressable
              key={node.id}
              accessibilityRole="button"
              accessibilityState={{ selected: position > 0 }}
              accessibilityLabel={
                numbered ? t("plan.wizard.orderNumber", { title: node.title, position }) : undefined
              }
              onPress={() => toggleBook(node)}
              style={[styles.card, position > 0 && styles.cardSelected]}
            >
              <View style={styles.titleRow}>
                <Text style={styles.rowTitle}>{node.title}</Text>
                {numbered && <Text style={styles.position}>{position}</Text>}
              </View>
              <Text style={styles.hint}>
                {t("plan.wizard.lessonCount", { count: bookLessons(node) })}
              </Text>
              <ProgressBar percent={computeLessonCompletionPercent(node)} />
            </Pressable>
          );
        })}
        {severalBooks && (
          <View style={styles.group}>
            <LabelCaps>{t("plan.wizard.orderTitle")}</LabelCaps>
            <View style={styles.chips}>
              <Chip selected={bookOrder === "parallel"} onPress={() => setBookOrder("parallel")}>
                {t("plan.wizard.orderParallel")}
              </Chip>
              <Chip
                selected={bookOrder === "sequential"}
                onPress={() => setBookOrder("sequential")}
              >
                {t("plan.wizard.orderSequential")}
              </Chip>
            </View>
            <Text style={styles.hint}>
              {bookOrder === "parallel"
                ? t("plan.wizard.orderParallelHint")
                : t("plan.wizard.orderSequentialHint")}
            </Text>
          </View>
        )}
      </>
    );
  } else if (step === 1) {
    const allIds = books.flatMap((book) => book.chapters.map((chapter) => chapter.id));
    const allChosen = chapterIds.length === allIds.length;
    body = (
      <>
        <View style={styles.titleRow}>
          <Text style={styles.stepTitle} accessibilityRole="header">
            {t("plan.wizard.chaptersTitle")}
          </Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => setChapters(allChosen ? [] : allIds)}
          >
            <Text style={styles.link}>
              {allChosen ? t("plan.wizard.selectNone") : t("plan.wizard.selectAll")}
            </Text>
          </Pressable>
        </View>
        {books.map((book) => (
          <View key={book.id} style={severalBooks ? styles.group : undefined}>
            {severalBooks && <LabelCaps>{book.title}</LabelCaps>}
            {book.chapters.map((chapter) => (
              <CheckRow
                key={chapter.id}
                checked={chapterIds.includes(chapter.id)}
                onToggle={() => setChapters(toggled(chapterIds, chapter.id))}
                title={chapter.title}
                detail={t("plan.wizard.lessonCount", { count: chapterLessons(chapter) })}
              />
            ))}
          </View>
        ))}
        {severalBooks && chapterIds.length > 0 && !everyBookHasChapter && (
          <Text style={styles.warning}>{t("plan.wizard.eachBookChapters")}</Text>
        )}
      </>
    );
  } else if (step === 2) {
    body = (
      <>
        <Text style={styles.stepTitle} accessibilityRole="header">
          {t("plan.wizard.subChaptersTitle")}
        </Text>
        <Text style={styles.hint}>{t("plan.wizard.subChaptersHint")}</Text>
        {books.flatMap((book) =>
          book.chapters
            .filter((chapter) => chapterIds.includes(chapter.id))
            .map((chapter) => (
              <View key={chapter.id} style={styles.group}>
                <LabelCaps>
                  {severalBooks ? `${book.title} · ${chapter.title}` : chapter.title}
                </LabelCaps>
                {chapter.sub_chapters.map((sub) => {
                  const passed = sub.lessons.filter(
                    (lesson) => lesson.completed_lesson_count > 0,
                  ).length;
                  return (
                    <CheckRow
                      key={sub.id}
                      checked={subChapterIds.includes(sub.id)}
                      onToggle={() => setSubChapterIds(toggled(subChapterIds, sub.id))}
                      title={sub.title}
                      detail={t("plan.wizard.lessonCount", { count: sub.lessons.length })}
                      extra={
                        passed > 0 ? (
                          <Tag>{t("plan.wizard.passedCount", { count: passed })}</Tag>
                        ) : null
                      }
                    />
                  );
                })}
              </View>
            )),
        )}
        {severalBooks && !everyBookHasSubChapter && (
          <Text style={styles.warning}>{t("plan.wizard.eachBookSubChapters")}</Text>
        )}
        <CheckRow
          checked={skipPassed}
          onToggle={() => setSkipPassed(!skipPassed)}
          title={t("plan.wizard.skipPassed")}
          detail=""
        />
      </>
    );
  } else if (step === 3 && startDate && endDate) {
    body = (
      <>
        <Text style={styles.stepTitle} accessibilityRole="header">
          {t("plan.wizard.durationTitle")}
        </Text>
        <LabelCaps>{t("plan.wizard.start")}</LabelCaps>
        <View style={styles.chips}>
          <Chip selected={!startTomorrow} onPress={() => setStartTomorrow(false)}>
            {t("plan.wizard.startToday")}
          </Chip>
          <Chip selected={startTomorrow} onPress={() => setStartTomorrow(true)}>
            {t("plan.wizard.startTomorrow")}
          </Chip>
        </View>
        <LabelCaps>{t("plan.wizard.durationTitle")}</LabelCaps>
        <View style={styles.chips}>
          {PLAN_DURATION_WEEKS.map((count) => (
            <Chip
              key={count}
              selected={customEnd === null && weeks === count}
              onPress={() => {
                setWeeks(count);
                setCustomEnd(null);
              }}
            >
              {t("plan.weeks", { count })}
            </Chip>
          ))}
          <Chip selected={customEnd !== null} onPress={() => setCustomEnd(endDate)}>
            {t("plan.wizard.custom")}
          </Chip>
        </View>
        {customEnd !== null && (
          <View style={styles.chips}>
            <Chip
              disabled={customEnd <= startDate}
              onPress={() => setCustomEnd(addDays(customEnd, -1))}
            >
              {t("plan.wizard.dayEarlier")}
            </Chip>
            <Chip
              disabled={customEnd >= addDays(startDate, MAX_PLAN_DAYS - 1)}
              onPress={() => setCustomEnd(addDays(customEnd, 1))}
            >
              {t("plan.wizard.dayLater")}
            </Chip>
          </View>
        )}
        <Text style={styles.body}>
          {t("plan.wizard.endsOn", { date: formatPlanDay(endDate, language) })}
        </Text>
      </>
    );
  } else if (step === 4) {
    body = (
      <>
        <Text style={styles.stepTitle} accessibilityRole="header">
          {t("plan.wizard.daysTitle")}
        </Text>
        <Text style={styles.hint}>{t("plan.wizard.daysHint")}</Text>
        <View style={styles.chips}>
          {([3, 5, 7] as const).map((count) => (
            <Chip
              key={count}
              selected={
                weekdays.length === count &&
                WEEKDAY_PRESETS[count].every((day) => weekdays.includes(day))
              }
              onPress={() => setWeekdays([...WEEKDAY_PRESETS[count]])}
            >
              {t("plan.daysAWeek", { count })}
            </Chip>
          ))}
        </View>
        <View style={styles.chips}>
          {weekdayLabels(language).map((label, day) => (
            <Chip
              key={label}
              selected={weekdays.includes(day)}
              onPress={() => setWeekdays(toggled(weekdays, day))}
            >
              {label}
            </Chip>
          ))}
        </View>
      </>
    );
  } else if (step === PREVIEW_STEP && today && startDate && endDate) {
    const data = preview.data;
    const finishedEarlyBy = data ? data.study_day_count - data.days.length : 0;
    body = (
      <>
        <Text style={styles.stepTitle} accessibilityRole="header">
          {t("plan.wizard.previewTitle")}
        </Text>
        {data && (
          <>
            <Text style={styles.hint}>
              {t("plan.wizard.previewIntro", {
                lessons: data.lesson_count,
                days: data.study_day_count,
                start: formatPlanDate(startDate, language),
                end: formatPlanDate(endDate, language),
              })}
            </Text>
            {finishedEarlyBy > 0 && (
              <Text style={styles.good}>
                {t("plan.wizard.finishEarly", {
                  date: formatPlanDate(data.finish_date, language),
                  count: finishedEarlyBy,
                })}
              </Text>
            )}
            <View style={styles.group}>
              <LabelCaps>{t("plan.nameLabel")}</LabelCaps>
              <TextInput
                value={name}
                onChangeText={setName}
                accessibilityLabel={t("plan.nameLabel")}
                placeholder={formatBookList(
                  books.map((book) => book.title),
                  t,
                )}
                placeholderTextColor={colors.mutedForeground}
                maxLength={MAX_PLAN_NAME_LENGTH}
                style={styles.input}
              />
              <Text style={styles.hint}>{t("plan.nameHint")}</Text>
            </View>
            <PlanSchedule days={data.days} today={today} />
          </>
        )}
      </>
    );
  }

  const summary = preview.data;
  return (
    <View style={styles.container}>
      <ScrollView
        contentContainerStyle={[styles.content, { paddingBottom: spacing.xl + tabBarSpace }]}
      >
        <ScreenHeader kicker={t("plan.title")} title={t("plan.wizard.title")}>
          {step < PREVIEW_STEP && (
            <Text style={styles.hint}>
              {t("plan.wizard.step", { step: step + 1, count: STEP_COUNT })}
            </Text>
          )}
        </ScreenHeader>
        {body}
      </ScrollView>

      {/* The summary and the way forward stay put while the choices scroll. */}
      <View style={styles.bar}>
        {step >= 2 && (
          <View accessibilityLiveRegion="polite">
            {preview.isFetching && !summary && (
              <Text style={styles.hint}>{t("plan.wizard.summaryLoading")}</Text>
            )}
            {preview.isError && (
              <Text style={styles.error}>{planErrorMessage(preview.error, t)}</Text>
            )}
            {summary && !preview.isError && (
              <>
                <Text style={styles.summary}>
                  {t("plan.wizard.summary", {
                    lessons: t("plan.wizard.summaryLessons", { count: summary.lesson_count }),
                    days: t("plan.wizard.summaryDays", { count: summary.study_day_count }),
                    time: formatMinutes(summary.daily_minutes),
                  })}
                </Text>
                {summary.daily_minutes > HEAVY_DAILY_MINUTES && (
                  <Text style={styles.warning}>{t("plan.wizard.heavyWarning")}</Text>
                )}
              </>
            )}
          </View>
        )}
        {create.isError && (
          <Text style={styles.error}>
            {t("plan.actionFailed", { message: planErrorMessage(create.error, t) })}
          </Text>
        )}
        <View style={styles.barButtons}>
          <Pressable
            accessibilityRole="button"
            onPress={() => (step === 0 ? router.back() : setStep(step - 1))}
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText}>{t("plan.wizard.back")}</Text>
          </Pressable>
          {step === PREVIEW_STEP ? (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !preview.data || create.isPending }}
              disabled={!preview.data || preview.isError || create.isPending}
              onPress={() => (active.data?.plan ? setConfirmReplace(true) : create.mutate(false))}
              style={[styles.primaryButton, !preview.data && styles.disabled]}
            >
              <Text style={styles.primaryButtonText}>
                {create.isPending ? t("plan.wizard.creating") : t("plan.wizard.create")}
              </Text>
            </Pressable>
          ) : (
            <Pressable
              accessibilityRole="button"
              accessibilityState={{ disabled: !canContinue }}
              disabled={!canContinue}
              onPress={() => setStep(step + 1)}
              style={[styles.primaryButton, !canContinue && styles.disabled]}
            >
              <Text style={styles.primaryButtonText}>{t("plan.wizard.next")}</Text>
            </Pressable>
          )}
        </View>
      </View>

      <ConfirmDialog
        visible={confirmReplace}
        title={t("plan.wizard.replaceTitle")}
        message={t("plan.wizard.replaceBody")}
        confirmLabel={t("plan.wizard.replace")}
        onCancel={() => setConfirmReplace(false)}
        onConfirm={() => {
          setConfirmReplace(false);
          create.mutate(true);
        }}
      />
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.xl,
    gap: spacing.md,
  },
  stepTitle: {
    fontSize: fontSizes.lg,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
  },
  titleRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: spacing.sm,
  },
  card: {
    gap: spacing.xs,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 12,
    padding: spacing.md,
  },
  cardSelected: {
    borderColor: colors.accent,
  },
  group: {
    gap: spacing.xs,
  },
  checkRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  box: {
    width: 22,
    height: 22,
    marginTop: 1,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.mutedForeground,
    alignItems: "center",
    justifyContent: "center",
  },
  boxChecked: {
    backgroundColor: colors.accent,
    borderColor: colors.accent,
  },
  boxMark: {
    color: colors.accentForeground,
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.extrabold,
  },
  checkText: {
    flex: 1,
    gap: 2,
  },
  inline: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.sm,
  },
  rowTitle: {
    fontSize: fontSizes.base,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  body: {
    fontSize: fontSizes.base,
    color: colors.foreground,
  },
  hint: {
    fontSize: fontSizes.sm,
    color: colors.mutedForeground,
  },
  good: {
    fontSize: fontSizes.sm,
    color: colors.good,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    fontSize: fontSizes.base,
    color: colors.foreground,
    backgroundColor: colors.background,
  },
  position: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.extrabold,
    color: colors.accent,
  },
  warning: {
    fontSize: fontSizes.sm,
    color: colors.hard,
  },
  link: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.accent,
  },
  error: {
    fontSize: fontSizes.sm,
    color: colors.danger,
  },
  bar: {
    gap: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    backgroundColor: colors.background,
    paddingHorizontal: spacing.xl,
    paddingVertical: spacing.md,
  },
  summary: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  barButtons: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: spacing.sm,
  },
  primaryButton: {
    borderRadius: 10,
    backgroundColor: colors.primary,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  primaryButtonText: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.primaryForeground,
  },
  secondaryButton: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  secondaryButtonText: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  disabled: {
    opacity: 0.5,
  },
}));
