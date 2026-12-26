import type {
  ActiveLearningPlan,
  LearningPlan,
  LearningPlanDay,
  LearningPlanLesson,
} from "@lp/contracts";
import {
  formatPlanDate,
  formatPlanTitle,
  formatPlanDay,
  groupByWeek,
  splitMinutes,
  weekDates,
  weekdayLabels,
  weekdayOf,
} from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useCallback, useState } from "react";
import { Pressable, Text, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { useI18n } from "@/lib/i18n";
import { fontSizes, fontWeights, spacing } from "@/lib/theme";
import { makeStyles } from "@/lib/theme-context";
import { TodaySummary } from "@/lib/plan-today";
import { LabelCaps } from "@/lib/ui/primitives";

// The mobile side of learning plans: the shared query, ticking, and the
// pieces the Plan screen, the Learn hub and the lesson reader all show.
// Mirrors apps/web/src/lib/use-learning-plan.ts and
// apps/web/src/app/(app)/plan/plan-parts.tsx.

export const ACTIVE_PLAN_KEY = ["learning-plan", "active"] as const;
export const PLAN_HISTORY_KEY = ["learning-plans"] as const;
export const PLAN_TODAY_KEY = ["learning-plan", "today"] as const;

/** Today's checklist: review, then the plan's lessons for today. */
export function usePlanToday() {
  return useQuery({
    queryKey: PLAN_TODAY_KEY,
    queryFn: () => getApiClient().getPlanToday(),
  });
}

type Translate = ReturnType<typeof useI18n>["t"];

const PLAN_ERROR_CODES = [
  "no_study_days",
  "no_lessons",
  "plan_too_long",
  "start_in_past",
  "end_before_start",
  "invalid_chapters",
  "book_not_found",
] as const;

/** What went wrong, in the reader's language when it's one of the plan's own
 * refusals (given `t`), else the API's message. */
export function planErrorMessage(error: unknown, t?: Translate): string {
  const body = (error as { body?: { code?: string; message?: string } } | null)?.body;
  const code = PLAN_ERROR_CODES.find((known) => known === body?.code);
  if (t && code) return t(`plan.wizard.errors.${code}`);
  return body?.message ?? (error as Error).message;
}

export function useActivePlan() {
  return useQuery({
    queryKey: ACTIVE_PLAN_KEY,
    queryFn: () => getApiClient().getActiveLearningPlan(),
  });
}

function withLessonDone(plan: LearningPlan, documentId: string, done: boolean): LearningPlan {
  let delta = 0;
  const days = plan.days.map((day) => ({
    ...day,
    lessons: day.lessons.map((lesson) => {
      if (lesson.document_id !== documentId || lesson.done === done) return lesson;
      delta += done ? 1 : -1;
      return { ...lesson, done, done_source: done ? ("manual" as const) : null };
    }),
  }));
  return { ...plan, days, done_count: plan.done_count + delta };
}

/** Ticks or unticks a lesson, showing it at once and settling on what the
 * server says -- on the last tick, a plan that is no longer the active one. */
export function useSetLessonDone() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: ({
      planId,
      documentId,
      done,
    }: {
      planId: string;
      documentId: string;
      done: boolean;
    }) => getApiClient().setPlanLessonDone(planId, documentId, done),
    onMutate: async ({ documentId, done }) => {
      await queryClient.cancelQueries({ queryKey: ACTIVE_PLAN_KEY });
      const previous = queryClient.getQueryData<ActiveLearningPlan>(ACTIVE_PLAN_KEY);
      if (previous?.plan) {
        queryClient.setQueryData<ActiveLearningPlan>(ACTIVE_PLAN_KEY, {
          ...previous,
          plan: withLessonDone(previous.plan, documentId, done),
        });
      }
      return { previous };
    },
    onError: (_error, _variables, context) => {
      if (context?.previous) queryClient.setQueryData(ACTIVE_PLAN_KEY, context.previous);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: PLAN_TODAY_KEY });
    },
    onSuccess: (plan) => {
      queryClient.setQueryData<ActiveLearningPlan>(ACTIVE_PLAN_KEY, (current) => ({
        today: current?.today ?? plan.today,
        plan: plan.status === "active" ? plan : null,
      }));
      if (plan.status !== "active") {
        void queryClient.invalidateQueries({ queryKey: PLAN_HISTORY_KEY });
      }
    },
  });
}

/** "40 min", "1 h 20 min", "2 h". */
export function useFormatMinutes(): (minutes: number) => string {
  const { t } = useI18n();
  return useCallback(
    (total: number) => {
      const { hours, minutes } = splitMinutes(total);
      if (hours === 0) return t("plan.minutes", { minutes });
      if (minutes === 0) return t("plan.hours", { hours });
      return t("plan.hoursMinutes", { hours, minutes });
    },
    [t],
  );
}

export function todayOf(plan: LearningPlan): LearningPlanLesson[] {
  return plan.days.find((day) => day.date === plan.today)?.lessons ?? [];
}

/** Whether the lessons come from more than one book, so each says which. */
export function spansBooks(days: LearningPlanDay[]): boolean {
  return new Set(days.flatMap((day) => day.lessons.map((lesson) => lesson.book_id))).size > 1;
}

/** What a plan is called: its name, or else its books. */
export function usePlanTitle(): (plan: Parameters<typeof formatPlanTitle>[0]) => string {
  const { t } = useI18n();
  return useCallback((plan) => formatPlanTitle(plan, t), [t]);
}

/** A tick, the lesson (opening it), and its time. */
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
  const styles = useStyles();
  const formatMinutes = useFormatMinutes();
  const setDone = useSetLessonDone();

  return (
    <View style={styles.lessonRow}>
      <Pressable
        onPress={() =>
          setDone.mutate({ planId, documentId: lesson.document_id, done: !lesson.done })
        }
        accessibilityRole="checkbox"
        accessibilityState={{ checked: lesson.done }}
        accessibilityLabel={t("plan.markStudied", { title: lesson.title })}
        hitSlop={8}
        style={[styles.tick, lesson.done && styles.tickDone]}
      >
        {lesson.done && <Text style={styles.tickMark}>✓</Text>}
      </Pressable>
      <Pressable
        style={styles.lessonText}
        accessibilityRole="link"
        onPress={() => router.push(`/learn/${lesson.document_id}`)}
      >
        <Text style={[styles.lessonTitle, lesson.done && styles.lessonTitleDone]}>
          {lesson.title}
        </Text>
        <Text style={styles.meta}>
          {[
            showBook ? lesson.book_title : null,
            lesson.chapter_title,
            t("plan.dayMinutes", { time: formatMinutes(lesson.estimated_minutes) }),
            lesson.done_source === "passed" ? t("plan.passed") : null,
            extra,
          ]
            .filter(Boolean)
            .join(" · ")}
        </Text>
      </Pressable>
    </View>
  );
}

/** The plan a week at a time; weeks behind fold under "Earlier". Without a
 * `planId` it is a preview, with no ticks. */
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
  const styles = useStyles();
  const formatMinutes = useFormatMinutes();
  const [showEarlier, setShowEarlier] = useState(false);
  const thisWeek = weekDates(today)[0]!;
  const showBook = spansBooks(days);
  const weeks = groupByWeek(days);
  const earlier = weeks.filter((week) => week.weekStart < thisWeek);
  const ahead = weeks.filter((week) => week.weekStart >= thisWeek);

  function week(group: (typeof weeks)[number]) {
    return (
      <View key={group.weekStart} style={styles.week}>
        <LabelCaps>
          {t("plan.weekOf", { date: formatPlanDate(group.weekStart, language) })}
        </LabelCaps>
        {group.items.map((day) => (
          <View key={day.date} style={styles.day}>
            <View style={styles.dayHeader}>
              <Text style={styles.dayTitle}>
                {formatPlanDay(day.date, language)}
                {day.date === today ? (
                  <Text style={styles.todayMark}>{`  ${t("plan.today")}`}</Text>
                ) : null}
              </Text>
              <Text style={styles.meta}>
                {t("plan.dayMinutes", { time: formatMinutes(day.minutes) })}
              </Text>
            </View>
            {day.lessons.map((lesson) =>
              planId ? (
                <PlanLessonRow
                  key={lesson.document_id}
                  planId={planId}
                  lesson={lesson}
                  showBook={showBook}
                />
              ) : (
                <Text key={lesson.document_id} style={styles.previewLesson}>
                  {lesson.title}
                  <Text style={styles.meta}>
                    {`  ${showBook && lesson.book_title ? `${lesson.book_title} · ` : ""}${formatMinutes(lesson.estimated_minutes)}`}
                  </Text>
                </Text>
              ),
            )}
          </View>
        ))}
      </View>
    );
  }

  return (
    <View>
      {earlier.length > 0 && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showEarlier }}
          onPress={() => setShowEarlier((open) => !open)}
        >
          <Text style={styles.earlier}>
            {showEarlier ? "▾ " : "▸ "}
            {t("plan.earlier")}
          </Text>
        </Pressable>
      )}
      {showEarlier && earlier.map(week)}
      {ahead.map(week)}
    </View>
  );
}

type DotState = "done" | "planned" | "rest" | "free";

/** Seven dots for this week: done, planned, rest day, or nothing planned. */
export function WeekStrip({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const labels = weekdayLabels(language);
  const byDate = new Map(plan.days.map((day) => [day.date, day]));

  function stateOf(date: string): DotState {
    const day = byDate.get(date);
    if (day) return day.lessons.every((lesson) => lesson.done) ? "done" : "planned";
    return plan.weekdays.includes(weekdayOf(date)) ? "free" : "rest";
  }

  return (
    <View style={styles.strip} accessibilityLabel={t("plan.thisWeek")}>
      {weekDates(plan.today).map((date, index) => {
        const state = stateOf(date);
        const isToday = date === plan.today;
        return (
          <View
            key={date}
            style={styles.stripDay}
            accessible
            accessibilityLabel={t(`plan.weekState.${state}`, {
              day: formatPlanDay(date, language),
            })}
            accessibilityState={{ selected: isToday }}
          >
            <Text style={[styles.stripLabel, isToday && styles.stripLabelToday]}>
              {labels[index]}
            </Text>
            <View
              style={[
                styles.dot,
                state === "done" && styles.dotDone,
                state === "planned" && styles.dotPlanned,
                state === "rest" && styles.dotRest,
                isToday && styles.dotToday,
              ]}
            >
              {state === "done" && <Text style={styles.dotCheck}>✓</Text>}
            </View>
          </View>
        );
      })}
    </View>
  );
}

/** The Learn hub's "Today's plan". Nothing without an active plan. */
export function TodaysPlanCard() {
  const { t, language } = useI18n();
  const styles = useStyles();
  const planTitle = usePlanTitle();
  const active = useActivePlan();
  const today = usePlanToday();
  const plan = active.data?.plan;
  if (!plan) return null;

  const lessons = todayOf(plan);
  const next = plan.days.find((day) => day.date > plan.today);
  const isStudyDay = plan.weekdays.includes(weekdayOf(plan.today));

  return (
    <View style={styles.section}>
      <View style={styles.sectionHeader}>
        <LabelCaps>{`${t("plan.hubTitle")} · ${planTitle(plan)}`}</LabelCaps>
        <Pressable accessibilityRole="link" onPress={() => router.push("/plan")}>
          <Text style={styles.link}>{t("plan.hubOpen")}</Text>
        </Pressable>
      </View>
      {today.data?.plan_id === plan.id && <TodaySummary today={today.data} />}
      {lessons.length > 0 ? (
        lessons.map((lesson) => (
          <PlanLessonRow
            key={lesson.document_id}
            planId={plan.id}
            lesson={lesson}
            showBook={plan.books.length > 1}
          />
        ))
      ) : (
        <Text style={styles.hint}>
          {isStudyDay ? t("plan.noMoreLessons") : t("plan.restDay")}{" "}
          {next ? t("plan.nextStudyDay", { date: formatPlanDay(next.date, language) }) : ""}
        </Text>
      )}
    </View>
  );
}

/** Under a lesson that's in the active plan: tick it off from there. */
export function LessonPlanFooter({ documentId }: { documentId: string }) {
  const { t } = useI18n();
  const styles = useStyles();
  const active = useActivePlan();
  const setDone = useSetLessonDone();
  const plan = active.data?.plan;
  const lesson = plan?.days
    .flatMap((day) => day.lessons)
    .find((candidate) => candidate.document_id === documentId);
  if (!plan || !lesson) return null;

  return (
    <View style={styles.footer}>
      <Pressable accessibilityRole="link" onPress={() => router.push("/plan")}>
        <Text style={styles.hint}>
          <Text style={styles.link}>{t("plan.inPlan")}</Text>
          {lesson.book_title ? ` · ${lesson.book_title}` : ""}
        </Text>
      </Pressable>
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ selected: lesson.done }}
        onPress={() => setDone.mutate({ planId: plan.id, documentId, done: !lesson.done })}
        style={[styles.studiedButton, lesson.done && styles.studiedButtonDone]}
      >
        <Text style={[styles.studiedText, lesson.done && styles.studiedTextDone]}>
          {lesson.done ? `✓ ${t("plan.lessonStudied")}` : t("plan.markLessonStudied")}
        </Text>
      </Pressable>
    </View>
  );
}

export const useStyles = makeStyles((colors) => ({
  section: {
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.md,
  },
  sectionHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: spacing.sm,
  },
  lessonRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  tick: {
    width: 22,
    height: 22,
    marginTop: 1,
    borderRadius: 6,
    borderWidth: 1.5,
    borderColor: colors.mutedForeground,
    alignItems: "center",
    justifyContent: "center",
  },
  tickDone: {
    backgroundColor: colors.good,
    borderColor: colors.good,
  },
  tickMark: {
    color: colors.background,
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.extrabold,
  },
  lessonText: {
    flex: 1,
  },
  lessonTitle: {
    fontSize: fontSizes.base,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  lessonTitleDone: {
    color: colors.mutedForeground,
    textDecorationLine: "line-through",
  },
  meta: {
    fontSize: fontSizes.xs,
    color: colors.mutedForeground,
  },
  week: {
    marginTop: spacing.lg,
    gap: spacing.xs,
  },
  day: {
    marginTop: spacing.sm,
  },
  dayHeader: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "baseline",
    gap: spacing.sm,
  },
  dayTitle: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
  },
  todayMark: {
    fontSize: fontSizes.xs,
    color: colors.accent,
  },
  previewLesson: {
    paddingVertical: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    fontSize: fontSizes.base,
    color: colors.foreground,
  },
  earlier: {
    marginTop: spacing.md,
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.mutedForeground,
  },
  strip: {
    flexDirection: "row",
    gap: spacing.xs,
  },
  stripDay: {
    flex: 1,
    alignItems: "center",
    gap: 4,
  },
  stripLabel: {
    fontSize: fontSizes.xs,
    fontWeight: fontWeights.bold,
    color: colors.mutedForeground,
  },
  stripLabelToday: {
    color: colors.accent,
  },
  dot: {
    width: 22,
    height: 22,
    borderRadius: 11,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  dotDone: {
    backgroundColor: colors.good,
    borderColor: colors.good,
  },
  dotPlanned: {
    backgroundColor: colors.clozeBg,
    borderColor: colors.accent,
  },
  dotRest: {
    borderStyle: "dashed",
    opacity: 0.5,
  },
  dotToday: {
    borderWidth: 2,
    borderColor: colors.accent,
  },
  dotCheck: {
    color: colors.background,
    fontSize: 11,
    fontWeight: fontWeights.extrabold,
  },
  hint: {
    fontSize: fontSizes.sm,
    color: colors.mutedForeground,
  },
  link: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.accent,
  },
  footer: {
    marginTop: spacing.xl,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    gap: spacing.sm,
  },
  studiedButton: {
    alignSelf: "flex-start",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  studiedButtonDone: {
    backgroundColor: colors.goodTint,
    borderColor: "transparent",
  },
  studiedText: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  studiedTextDone: {
    color: colors.good,
  },
}));
