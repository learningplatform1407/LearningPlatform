import { ApiClientError } from "@lp/api-client";
import type { PlanToday, PlanTodayItem } from "@lp/contracts";
import { formatPlanDay, nextTodayItem, todayAction, todayProgress, todayQuizRequest } from "@lp/ui";
import { useMutation } from "@tanstack/react-query";
import { router } from "expo-router";
import type { ReactNode } from "react";
import { Pressable, Text, View } from "react-native";
import Svg, { Circle } from "react-native-svg";

import { getApiClient } from "@/lib/api-client";
import { useOptionalDailyQuestionContext } from "@/lib/daily-question-overlay";
import { useI18n } from "@/lib/i18n";
import { PlanLessonRow, planErrorMessage, useFormatMinutes } from "@/lib/learning-plan";
import { fontSizes, fontWeights, spacing } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import {
  BookIcon,
  CardsIcon,
  CheckIcon,
  ClozeIcon,
  ExamIcon,
  HistoryIcon,
  SparkleIcon,
} from "@/lib/ui/icons";
import { LabelCaps } from "@/lib/ui/primitives";

// The plan's "Today" checklist on mobile. Mirrors
// apps/web/src/app/(app)/plan/today-list.tsx: review first, then the plan's
// lessons, with one "Start" for the next item not done.

type Translate = ReturnType<typeof useI18n>["t"];

const ICONS: Record<PlanTodayItem["kind"], (props: { size?: number; color: string }) => ReactNode> =
  {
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

/** Does an item: opens its screen, the question of the day, or starts its
 * quiz and opens it on Exams. A quiz already open is just opened. */
function useDoItem() {
  const daily = useOptionalDailyQuestionContext();
  const start = useMutation({
    mutationFn: (item: PlanTodayItem) => {
      const action = todayAction(item);
      if (action.type !== "quiz") throw new Error("not a quiz");
      return getApiClient().startQuizSession(todayQuizRequest(action, item.count));
    },
    onSuccess: () => router.push("/exams"),
    onError: (error) => {
      const body = error instanceof ApiClientError ? (error.body as { code?: string }) : null;
      if (body?.code === "session_already_open") router.push("/exams");
    },
  });
  const run = (item: PlanTodayItem, today: string) => {
    const action = todayAction(item);
    // The hrefs are built at run time, so expo-router's typed routes can't
    // check them; they are the lesson screen with its `tab` param.
    if (action.type === "open") router.push(action.href as never);
    else if (action.type === "daily_question") daily?.open(today);
    else start.mutate(item);
  };
  return { run, start };
}

function Ring({ percent, done, label }: { percent: number; done: boolean; label: string }) {
  const colors = useThemeColors();
  const radius = 22;
  const circumference = 2 * Math.PI * radius;
  return (
    <View accessible accessibilityRole="image" accessibilityLabel={label}>
      <Svg width={52} height={52} viewBox="0 0 52 52">
        <Circle cx={26} cy={26} r={radius} fill="none" strokeWidth={5} stroke={colors.muted} />
        <Circle
          cx={26}
          cy={26}
          r={radius}
          fill="none"
          strokeWidth={5}
          strokeLinecap="round"
          stroke={done ? colors.good : colors.accent}
          strokeDasharray={`${circumference}`}
          strokeDashoffset={circumference * (1 - percent / 100)}
          transform="rotate(-90 26 26)"
        />
      </Svg>
    </View>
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
  const styles = useStyles();
  const colors = useThemeColors();
  const formatMinutes = useFormatMinutes();
  const Icon = ICONS[item.kind];
  return (
    <View style={styles.row}>
      <View style={[styles.icon, item.done && styles.iconDone]}>
        {item.done ? (
          <CheckIcon size={16} color={colors.good} />
        ) : (
          <Icon size={16} color={colors.mutedForeground} />
        )}
      </View>
      <Pressable
        accessibilityRole="button"
        disabled={pending}
        onPress={onDo}
        style={styles.rowText}
      >
        <Text style={[styles.title, item.done && styles.titleDone]}>{todayItemTitle(item, t)}</Text>
      </Pressable>
      <Text style={styles.time}>
        {item.done ? t("plan.todayList.done") : formatMinutes(item.minutes)}
      </Text>
    </View>
  );
}

/** The whole of today: review first, then the plan's new lessons. */
export function TodayList({
  today,
  planId,
  showBook,
  empty,
}: {
  today: PlanToday;
  planId: string | null;
  showBook: boolean;
  /** Shown when there are no lessons today: rest day, next study day. */
  empty?: ReactNode;
}) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const formatMinutes = useFormatMinutes();
  const { run, start } = useDoItem();
  const progress = todayProgress(today.items);
  const next = nextTodayItem(today.items);
  const review = today.items.filter((item) => item.kind !== "lesson");
  const lessons = today.items.filter((item) => item.kind === "lesson");

  return (
    <View style={styles.section}>
      <View style={styles.header}>
        <Ring
          percent={progress.percent}
          done={progress.left === 0}
          label={t("plan.todayList.doneCount", { done: progress.done, count: progress.total })}
        />
        <View style={styles.headerText}>
          <LabelCaps>{`${t("plan.today")} · ${formatPlanDay(today.today, language)}`}</LabelCaps>
          <Text style={styles.summary}>
            {progress.left === 0
              ? t("plan.todayList.allDone")
              : t("plan.todayList.summary", {
                  count: progress.left,
                  time: formatMinutes(progress.minutesLeft),
                })}
          </Text>
        </View>
        {next && (
          <Pressable
            accessibilityRole="button"
            disabled={start.isPending}
            onPress={() => run(next, today.today)}
            style={[styles.start, start.isPending && styles.disabled]}
          >
            <Text style={styles.startText}>
              {progress.done === 0 ? t("plan.todayList.start") : t("plan.todayList.continue")}
            </Text>
          </Pressable>
        )}
      </View>
      {start.isError && !(start.error instanceof ApiClientError && start.error.status === 409) && (
        <Text style={styles.error}>
          {t("plan.todayList.startFailed", { message: planErrorMessage(start.error) })}
        </Text>
      )}
      {review.length > 0 && (
        <>
          <View style={styles.groupLabel}>
            <LabelCaps>{t("plan.todayList.review")}</LabelCaps>
          </View>
          {review.map((item) => (
            <ReviewRow
              key={item.key}
              item={item}
              pending={start.isPending}
              onDo={() => run(item, today.today)}
            />
          ))}
        </>
      )}
      <View style={styles.groupLabel}>
        <LabelCaps>{t("plan.todayList.newLessons")}</LabelCaps>
      </View>
      {lessons.length > 0 && planId ? (
        lessons.map(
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
        )
      ) : (
        <View>{empty}</View>
      )}
    </View>
  );
}

/** "3 tasks · about 45 min", or "All done for today." -- the hub's line. */
export function TodaySummary({ today }: { today: PlanToday }) {
  const { t } = useI18n();
  const styles = useStyles();
  const formatMinutes = useFormatMinutes();
  const progress = todayProgress(today.items);
  if (progress.total === 0) return null;
  return (
    <Text style={styles.summary}>
      {progress.left === 0
        ? t("plan.todayList.allDone")
        : t("plan.todayList.summary", {
            count: progress.left,
            time: formatMinutes(progress.minutesLeft),
          })}
    </Text>
  );
}

const useStyles = makeStyles((colors) => ({
  section: {
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.md,
  },
  header: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.md,
  },
  headerText: {
    flex: 1,
    gap: 2,
  },
  summary: {
    fontSize: fontSizes.base,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
  },
  start: {
    borderRadius: 10,
    backgroundColor: colors.primary,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.lg,
  },
  startText: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.primaryForeground,
  },
  disabled: {
    opacity: 0.5,
  },
  error: {
    fontSize: fontSizes.sm,
    color: colors.danger,
  },
  groupLabel: {
    marginTop: spacing.md,
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  icon: {
    width: 28,
    height: 28,
    borderRadius: 8,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.muted,
  },
  iconDone: {
    backgroundColor: colors.goodTint,
  },
  rowText: {
    flex: 1,
  },
  title: {
    fontSize: fontSizes.base,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  titleDone: {
    color: colors.mutedForeground,
    textDecorationLine: "line-through",
  },
  time: {
    fontSize: fontSizes.xs,
    color: colors.mutedForeground,
  },
}));
