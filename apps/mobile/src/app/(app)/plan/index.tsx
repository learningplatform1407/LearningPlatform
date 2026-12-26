import type { LearningPlan, LearningPlanSummary, LearningPlanUpdateRequest } from "@lp/contracts";
import {
  addDays,
  formatBookList,
  formatPlanDate,
  formatPlanDay,
  MAX_PLAN_NAME_LENGTH,
  PLAN_HISTORY_PREVIEW,
  weekdayLabels,
  weekdayOf,
} from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router } from "expo-router";
import { useState } from "react";
import { Pressable, ScrollView, Text, TextInput, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { useI18n } from "@/lib/i18n";
import {
  ACTIVE_PLAN_KEY,
  PLAN_HISTORY_KEY,
  PlanLessonRow,
  PlanSchedule,
  planErrorMessage,
  todayOf,
  useActivePlan,
  useFormatMinutes,
  usePlanToday,
  usePlanTitle,
  WeekStrip,
} from "@/lib/learning-plan";
import { TodayList } from "@/lib/plan-today";
import { Overlay } from "@/lib/overlay";
import { ProgressBar } from "@/lib/progress-bar";
import { fontSizes, fontWeights, spacing } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import { ConfirmDialog } from "@/lib/ui/confirm-dialog";
import { Chip, LabelCaps, ScreenHeader, Tag } from "@/lib/ui/primitives";
import { useTabBarSpace } from "@/lib/ui/layout";

function useUpdatePlan(planId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (data: LearningPlanUpdateRequest) =>
      getApiClient().updateLearningPlan(planId, data),
    onSuccess: (plan) => {
      queryClient.setQueryData(ACTIVE_PLAN_KEY, { today: plan.today, plan });
      void queryClient.invalidateQueries({ queryKey: PLAN_HISTORY_KEY });
    },
  });
}

function StatusNote({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const styles = useStyles();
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
    <View style={styles.note} accessibilityRole="summary">
      <Text style={styles.noteText}>{note}</Text>
      {extend && (
        <Pressable
          accessibilityRole="button"
          disabled={update.isPending}
          onPress={() => update.mutate({ end_date: extend })}
          style={styles.secondaryButton}
        >
          <Text style={styles.secondaryButtonText}>
            {t("plan.extendTo", { date: formatPlanDate(extend, language) })}
          </Text>
        </Pressable>
      )}
      {update.isError && (
        <Text style={styles.error}>
          {t("plan.actionFailed", { message: planErrorMessage(update.error) })}
        </Text>
      )}
    </View>
  );
}

/** Today's checklist, from `/active/today`; until it arrives (or if it
 * fails) the plan's own lessons for today. */
function Today({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const today = usePlanToday();
  if (today.data && today.data.plan_id === plan.id) {
    const lessons = todayOf(plan);
    const isStudyDay = plan.weekdays.includes(weekdayOf(plan.today));
    const next = plan.days.find((day) => day.date > plan.today);
    const ahead = plan.days
      .filter((day) => day.date > plan.today)
      .flatMap((day) => day.lessons)
      .find((lesson) => !lesson.done);
    return (
      <TodayList
        today={today.data}
        planId={plan.id}
        showBook={plan.books.length > 1}
        empty={
          <>
            <Text style={styles.hint}>
              {isStudyDay ? t("plan.noMoreLessons") : t("plan.restDay")}{" "}
              {next ? t("plan.nextStudyDay", { date: formatPlanDay(next.date, language) }) : ""}
            </Text>
            {ahead && lessons.every((lesson) => lesson.done) && (
              <Pressable
                accessibilityRole="link"
                onPress={() => router.push(`/learn/${ahead.document_id}`)}
              >
                <Text style={styles.link}>{t("plan.studyAhead", { title: ahead.title })}</Text>
              </Pressable>
            )}
          </>
        }
      />
    );
  }
  return <PlainToday plan={plan} />;
}

function PlainToday({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const lessons = todayOf(plan);
  const isStudyDay = plan.weekdays.includes(weekdayOf(plan.today));
  const next = plan.days.find((day) => day.date > plan.today);
  const allDone = lessons.length > 0 && lessons.every((lesson) => lesson.done);
  const ahead = plan.days
    .filter((day) => day.date > plan.today)
    .flatMap((day) => day.lessons)
    .find((lesson) => !lesson.done);

  return (
    <View style={styles.section}>
      <LabelCaps>{`${t("plan.today")} · ${formatPlanDay(plan.today, language)}`}</LabelCaps>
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
      {allDone && <Text style={styles.good}>{t("plan.todayDone")}</Text>}
      {ahead && (lessons.length === 0 || allDone) && (
        <Pressable
          accessibilityRole="link"
          onPress={() => router.push(`/learn/${ahead.document_id}`)}
        >
          <Text style={styles.link}>{t("plan.studyAhead", { title: ahead.title })}</Text>
        </Pressable>
      )}
    </View>
  );
}

function EditPlan({ plan, onClose }: { plan: LearningPlan; onClose: () => void }) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const [name, setName] = useState(plan.name ?? "");
  const [endDate, setEndDate] = useState(plan.end_date);
  const [weekdays, setWeekdays] = useState<number[]>(plan.weekdays);
  const update = useUpdatePlan(plan.id);
  const earliest = plan.today > plan.start_date ? plan.today : plan.start_date;

  return (
    <Overlay
      visible
      title={t("plan.editTitle")}
      onClose={onClose}
      footer={
        <Pressable
          accessibilityRole="button"
          disabled={weekdays.length === 0 || update.isPending}
          onPress={() => {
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
          style={[styles.primaryButton, weekdays.length === 0 && styles.disabled]}
        >
          <Text style={styles.primaryButtonText}>{t("plan.save")}</Text>
        </Pressable>
      }
    >
      <LabelCaps>{t("plan.nameLabel")}</LabelCaps>
      <TextInput
        value={name}
        onChangeText={setName}
        accessibilityLabel={t("plan.nameLabel")}
        placeholder={formatBookList(
          plan.books.map((book) => book.title),
          t,
        )}
        placeholderTextColor={colors.mutedForeground}
        maxLength={MAX_PLAN_NAME_LENGTH}
        style={styles.input}
      />
      <Text style={styles.hint}>{t("plan.editHint")}</Text>
      <LabelCaps>{t("plan.wizard.endDate")}</LabelCaps>
      <Text style={styles.body}>{formatPlanDay(endDate, language)}</Text>
      <View style={styles.chips}>
        <Chip disabled={endDate <= earliest} onPress={() => setEndDate(addDays(endDate, -1))}>
          {t("plan.wizard.dayEarlier")}
        </Chip>
        <Chip onPress={() => setEndDate(addDays(endDate, 1))}>{t("plan.wizard.dayLater")}</Chip>
        <Chip onPress={() => setEndDate(addDays(endDate, 7))}>
          {t("plan.weeks", { count: 1 })} +
        </Chip>
      </View>
      <LabelCaps>{t("plan.wizard.daysTitle")}</LabelCaps>
      <View style={styles.chips}>
        {weekdayLabels(language).map((label, day) => (
          <Chip
            key={label}
            selected={weekdays.includes(day)}
            onPress={() =>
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
      </View>
      {update.isError && <Text style={styles.error}>{planErrorMessage(update.error, t)}</Text>}
    </Overlay>
  );
}

function ActivePlan({ plan }: { plan: LearningPlan }) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const planTitle = usePlanTitle();
  const formatMinutes = useFormatMinutes();
  const queryClient = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [confirmAbandon, setConfirmAbandon] = useState(false);
  // The whole schedule waits behind a button: the week and today come first.
  const [showSchedule, setShowSchedule] = useState(false);
  const abandon = useMutation({
    mutationFn: () => getApiClient().abandonLearningPlan(plan.id),
    onSuccess: () => {
      queryClient.setQueryData(ACTIVE_PLAN_KEY, { today: plan.today, plan: null });
      void queryClient.invalidateQueries({ queryKey: PLAN_HISTORY_KEY });
    },
  });

  return (
    <>
      <ScreenHeader kicker={t("plan.title")} title={planTitle(plan)}>
        <View style={styles.headerLine}>
          <Text style={styles.hint}>
            {t("plan.range", {
              start: formatPlanDate(plan.start_date, language),
              end: formatPlanDate(plan.end_date, language),
            })}
          </Text>
          {plan.schedule_status && (
            <Tag active={plan.schedule_status !== "on_track"}>
              {t(`plan.status.${plan.schedule_status}`)}
            </Tag>
          )}
        </View>
      </ScreenHeader>

      <View style={styles.actions}>
        <Chip onPress={() => setEditing(true)}>{t("plan.edit")}</Chip>
        <Chip onPress={() => setConfirmAbandon(true)}>{t("plan.abandon")}</Chip>
      </View>

      <View>
        <Text style={styles.progressText}>
          {t("plan.progress", { done: plan.done_count, count: plan.lesson_count })}
          {plan.remaining_minutes > 0 ? (
            <Text style={styles.hint}>
              {` · ${t("plan.timeLeft", { time: formatMinutes(plan.remaining_minutes) })}`}
            </Text>
          ) : null}
        </Text>
        <ProgressBar
          percent={plan.lesson_count ? (plan.done_count / plan.lesson_count) * 100 : 0}
        />
      </View>

      <StatusNote plan={plan} />
      <WeekStrip plan={plan} />
      <Today plan={plan} />

      <View style={styles.section}>
        <View style={styles.headerLine}>
          <View style={styles.historyText}>
            <LabelCaps>{t("plan.schedule")}</LabelCaps>
          </View>
          <Pressable
            accessibilityRole="button"
            accessibilityState={{ expanded: showSchedule }}
            onPress={() => setShowSchedule(!showSchedule)}
            hitSlop={8}
          >
            <Text style={styles.link}>
              {showSchedule ? t("plan.todayList.hideSchedule") : t("plan.todayList.showSchedule")}
            </Text>
          </Pressable>
        </View>
        {showSchedule && <PlanSchedule days={plan.days} today={plan.today} planId={plan.id} />}
      </View>

      {editing && <EditPlan plan={plan} onClose={() => setEditing(false)} />}
      <ConfirmDialog
        visible={confirmAbandon}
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
  const styles = useStyles();
  const planTitle = usePlanTitle();
  const [showAll, setShowAll] = useState(false);
  if (plans.length === 0) return null;
  const shown = showAll ? plans : plans.slice(0, PLAN_HISTORY_PREVIEW);
  return (
    <View style={styles.section}>
      <LabelCaps>{t("plan.history")}</LabelCaps>
      {shown.map((plan) => (
        <View key={plan.id} style={styles.historyRow}>
          <View style={styles.historyText}>
            <Text style={styles.body}>{planTitle(plan)}</Text>
            <Text style={styles.hint}>
              {t("plan.historyLine", {
                start: formatPlanDate(plan.start_date, language),
                end: formatPlanDate(plan.end_date, language),
                done: plan.done_count,
                count: plan.lesson_count,
              })}
            </Text>
          </View>
          <Tag>{t(`plan.outcome.${plan.status}`)}</Tag>
        </View>
      ))}
      {plans.length > PLAN_HISTORY_PREVIEW && (
        <Pressable
          accessibilityRole="button"
          accessibilityState={{ expanded: showAll }}
          onPress={() => setShowAll(!showAll)}
          style={styles.showAll}
        >
          <Text style={styles.link}>
            {showAll
              ? t("plan.historyShowFewer")
              : t("plan.historyShowAll", { count: plans.length })}
          </Text>
        </Pressable>
      )}
    </View>
  );
}

export default function PlanScreen() {
  const { t } = useI18n();
  const styles = useStyles();
  const tabBarSpace = useTabBarSpace();
  const planTitle = usePlanTitle();
  const active = useActivePlan();
  const history = useQuery({
    queryKey: PLAN_HISTORY_KEY,
    queryFn: () => getApiClient().listLearningPlans(),
  });

  let body: React.ReactNode;
  if (active.isPending) body = <Text style={styles.hint}>{t("common.loading")}</Text>;
  else if (active.isError) {
    body = (
      <Text style={styles.error}>
        {t("plan.loadFailed", { message: planErrorMessage(active.error) })}
      </Text>
    );
  } else if (active.data.plan) {
    body = (
      <>
        <ActivePlan plan={active.data.plan} />
        <Pressable accessibilityRole="link" onPress={() => router.push("/plan/new")}>
          <Text style={styles.link}>{t("plan.createAnother")}</Text>
        </Pressable>
      </>
    );
  } else {
    const past = (history.data ?? []).filter((summary) => summary.status !== "active");
    const justCompleted = past[0]?.status === "completed" ? past[0] : null;
    body = (
      <>
        <ScreenHeader title={t("plan.title")} />
        {justCompleted && (
          <View style={styles.celebration} accessibilityRole="summary">
            <Text style={styles.celebrationTitle}>{t("plan.completedTitle")}</Text>
            <Text style={styles.body}>
              {t("plan.completedBody", {
                book: planTitle(justCompleted),
                count: justCompleted.lesson_count,
              })}
            </Text>
          </View>
        )}
        <View style={styles.section}>
          <Text style={styles.emptyTitle} accessibilityRole="header">
            {t("plan.emptyTitle")}
          </Text>
          <Text style={styles.hint}>{t("plan.emptyBody")}</Text>
          <Pressable
            accessibilityRole="button"
            onPress={() => router.push("/plan/new")}
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>
              {justCompleted ? t("plan.createAnother") : t("plan.create")}
            </Text>
          </Pressable>
        </View>
      </>
    );
  }

  const past = (history.data ?? []).filter((summary) => summary.status !== "active");
  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingBottom: spacing.xl + tabBarSpace }]}
    >
      {body}
      <History plans={past} />
    </ScrollView>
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
  headerLine: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.sm,
  },
  actions: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.sm,
  },
  progressText: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  section: {
    gap: spacing.xs,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingTop: spacing.md,
  },
  note: {
    gap: spacing.sm,
    borderRadius: 10,
    backgroundColor: colors.hardTint,
    padding: spacing.md,
  },
  noteText: {
    fontSize: fontSizes.sm,
    color: colors.foreground,
  },
  celebration: {
    gap: spacing.xs,
    borderRadius: 10,
    backgroundColor: colors.goodTint,
    padding: spacing.md,
  },
  celebrationTitle: {
    fontSize: fontSizes.base,
    fontWeight: fontWeights.extrabold,
    color: colors.good,
  },
  emptyTitle: {
    fontSize: fontSizes.lg,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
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
    fontWeight: fontWeights.bold,
    color: colors.good,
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
  chips: {
    flexDirection: "row",
    flexWrap: "wrap",
    gap: spacing.xs,
  },
  historyRow: {
    flexDirection: "row",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: spacing.sm,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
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
  showAll: {
    paddingVertical: spacing.sm,
  },
  historyText: {
    flex: 1,
  },
  primaryButton: {
    alignSelf: "flex-start",
    marginTop: spacing.sm,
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
    alignSelf: "flex-start",
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    backgroundColor: colors.background,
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
