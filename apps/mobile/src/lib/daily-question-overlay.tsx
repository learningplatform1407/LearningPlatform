import type { DailyQuestion, DailyQuestionDay } from "@lp/api-client";
import {
  buildMonthGrid,
  formatCalendarDate,
  monthOf,
  shiftMonth,
  weekdayLabels,
  type Translator,
} from "@lp/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { Pressable, Text, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { DailyQuestionBody } from "@/lib/daily-question-body";
import { Overlay } from "@/lib/overlay";
import { dismissDailyNotification } from "@/lib/notifications-data";
import { OUTCOME_MARKS } from "@/lib/question-reveal";
import { fontSizes, fontWeights, radii, spacing } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import { useI18n } from "@/lib/i18n";

/** Today's question, plus which day the sheet is showing.
 *
 * The mobile half of apps/web/src/components/daily-question-overlay.tsx, and
 * it keeps the one rule that matters: today is read through
 * `GET /v1/daily-question`, the **only** endpoint that draws the day when
 * nobody has opened it yet. `GET /{for_date}` reads an existing row and
 * deliberately never materialises one, so routing today through it would 404
 * until some other visitor happened to trigger the draw.
 *
 * Lives in the app layout (`DailyQuestionProvider`), because the bell opens it
 * from every screen, as does the Learn card.
 */
export function useDailyQuestion() {
  const queryClient = useQueryClient();

  const today = useQuery({
    queryKey: ["daily-question", "today"],
    queryFn: () => getApiClient().getDailyQuestion(),
  });

  const [openDate, setOpenDate] = useState<string | null>(null);
  const serverToday = today.data?.server_today;

  const open = useCallback(
    (forDate: string) => {
      // Opening today's question is what its bell notification asks for, so
      // however it was opened, that notification has done its job.
      if (forDate === serverToday) dismissDailyNotification(queryClient, forDate);
      setOpenDate(forDate);
    },
    [queryClient, serverToday],
  );

  const close = useCallback(() => setOpenDate(null), []);

  return { today, openDate, open, close };
}

type DailyQuestionState = ReturnType<typeof useDailyQuestion>;

const DailyQuestionContext = createContext<DailyQuestionState | null>(null);

/** The question of the day for the whole app: one fetch and one sheet. */
export function DailyQuestionProvider({ children }: { children: ReactNode }) {
  const state = useDailyQuestion();
  const day = state.today.data;
  return (
    <DailyQuestionContext.Provider value={state}>
      {children}
      {/* One sheet for every entry point, so the bell, the card and the
          calendar inside the sheet cannot each open their own. */}
      {day && (
        <DailyQuestionOverlay
          forDate={state.openDate}
          today={day}
          onSelectDay={state.open}
          onClose={state.close}
        />
      )}
    </DailyQuestionContext.Provider>
  );
}

export function useDailyQuestionContext(): DailyQuestionState {
  const state = useContext(DailyQuestionContext);
  if (!state) throw new Error("useDailyQuestionContext must be used inside DailyQuestionProvider");
  return state;
}

/** The same, or null outside the provider (a screen rendered on its own,
 * as in a test), for callers that can do without the sheet. */
export function useOptionalDailyQuestionContext(): DailyQuestionState | null {
  return useContext(DailyQuestionContext);
}

function dayAccessibilityLabel(
  { t, language }: Translator,
  date: string,
  row: DailyQuestionDay | undefined,
  isToday: boolean,
): string {
  const formatted = formatCalendarDate(date, language);
  const when = isToday ? t("daily.todayWithDate", { date: formatted }) : formatted;
  if (row?.answered && row.outcome) {
    return t("daily.dayOutcome", { when, outcome: t(`questions.answered.${row.outcome}`) });
  }
  return t("daily.dayNotAnswered", { when });
}

/** A month of days, each openable if it has a question.
 *
 * On web this is a rail beside the Learn hub; there is no room for that on a
 * phone, so it lives at the top of the sheet instead. Same shared month maths
 * either way, and `server_today` is still the only source of "what day is it".
 */
function MonthCalendar({
  serverToday,
  selected,
  onSelectDay,
}: {
  serverToday: string;
  selected: string | null;
  onSelectDay: (forDate: string) => void;
}) {
  const styles = useStyles();
  const i18n = useI18n();
  const { t } = i18n;
  const colors = useThemeColors();
  const currentMonth = monthOf(serverToday);
  const [month, setMonth] = useState(currentMonth);
  const atCurrentMonth = month >= currentMonth;

  // Built before the query, because the grid is what decides the range to
  // fetch: it renders six weeks, so it reaches into both neighbouring months,
  // and asking only for this month's own days would leave those padding cells
  // matching no row -- inert and unmarked even for a day you answered. The
  // server clamps `end` to its own today, so a range running into next month
  // is safe.
  const grid = buildMonthGrid(month, { today: serverToday, language: i18n.language });

  const calendar = useQuery({
    queryKey: ["daily-question", "calendar", month],
    queryFn: () => getApiClient().getDailyQuestionCalendar(grid.range),
  });
  const rows = new Map((calendar.data?.days ?? []).map((row) => [row.for_date, row]));

  return (
    <View style={styles.calendar}>
      <View style={styles.monthRow}>
        <Pressable
          onPress={() => setMonth(shiftMonth(month, -1))}
          accessibilityRole="button"
          accessibilityLabel={t("daily.previousMonth")}
          style={styles.monthButton}
        >
          <Text style={styles.monthButtonText}>«</Text>
        </Pressable>
        <Text style={styles.monthLabel}>{grid.label}</Text>
        <Pressable
          // Nothing exists past the current month: future days are never drawn
          // for a learner, so paging forward would only show an empty grid.
          onPress={() => setMonth(shiftMonth(month, 1))}
          disabled={atCurrentMonth}
          accessibilityRole="button"
          accessibilityLabel={t("daily.nextMonth")}
          accessibilityState={{ disabled: atCurrentMonth }}
          style={[styles.monthButton, atCurrentMonth && styles.monthButtonDisabled]}
        >
          <Text style={styles.monthButtonText}>»</Text>
        </Pressable>
      </View>

      <View style={styles.weekRow}>
        {weekdayLabels(i18n.language).map((label) => (
          <Text key={label} style={styles.weekdayLabel}>
            {label.slice(0, 1)}
          </Text>
        ))}
      </View>

      <View style={styles.weekRow}>
        {grid.weeks.flat().map((cell) => {
          const row = rows.get(cell.date);
          // Openable only where there is something to open. A past day with no
          // row never had a question -- days are drawn on demand and never
          // backfilled -- so asking for it would 404. Today is always openable,
          // because opening it is what draws it.
          const openable = cell.isToday || row !== undefined;
          const mark = row?.answered && row.outcome ? OUTCOME_MARKS[row.outcome] : null;

          if (!openable) {
            return (
              <View key={cell.date} style={styles.dayCell}>
                <Text
                  style={[
                    styles.dayCellText,
                    styles.dayCellMuted,
                    !cell.inMonth && styles.dayCellFaded,
                  ]}
                >
                  {cell.dayOfMonth}
                </Text>
              </View>
            );
          }

          return (
            <Pressable
              key={cell.date}
              onPress={() => onSelectDay(cell.date)}
              accessibilityRole="button"
              accessibilityLabel={dayAccessibilityLabel(i18n, cell.date, row, cell.isToday)}
              accessibilityState={{ selected: cell.date === selected }}
              style={[
                styles.dayCellPressable,
                cell.date === selected && styles.dayCellSelected,
                // After dayCellSelected, not before: today should always read
                // as today, even on the one day that's also the open one.
                cell.isToday && styles.dayCellToday,
              ]}
            >
              <Text
                style={[
                  styles.dayCellText,
                  mark && !cell.isToday ? { color: colors[mark.tone] } : null,
                  cell.isToday && { color: colors.primaryForeground },
                  !cell.inMonth && styles.dayCellFaded,
                ]}
              >
                {cell.dayOfMonth}
              </Text>
              {mark && (
                <Text
                  style={[
                    styles.dayMark,
                    { color: cell.isToday ? colors.primaryForeground : colors[mark.tone] },
                  ]}
                >
                  {mark.icon}
                </Text>
              )}
            </Pressable>
          );
        })}
      </View>

      {calendar.isError && <Text style={styles.error}>{t("daily.calendarFailed")}</Text>}
    </View>
  );
}

export function DailyQuestionOverlay({
  forDate,
  today,
  onSelectDay,
  onClose,
}: {
  /** `null` when the sheet is closed. */
  forDate: string | null;
  /** Already-loaded today, from `useDailyQuestion`. */
  today: DailyQuestion;
  onSelectDay: (forDate: string) => void;
  onClose: () => void;
}) {
  const styles = useStyles();
  const { t, language } = useI18n();
  const isToday = forDate === today.server_today;

  // Only past days need a fetch; today is already in hand, and is the one day
  // whose endpoint has a side effect.
  const past = useQuery({
    queryKey: ["daily-question", "day", forDate],
    queryFn: () => getApiClient().getDailyQuestionForDate(forDate as string),
    enabled: forDate !== null && !isToday,
  });

  const day: DailyQuestion | undefined = isToday ? today : past.data;

  return (
    <Overlay visible={forDate !== null} title={t("daily.title")} onClose={onClose}>
      <MonthCalendar
        serverToday={today.server_today}
        selected={forDate}
        onSelectDay={onSelectDay}
      />
      {forDate !== null && (
        <Text style={styles.dayHeading}>
          {isToday ? t("daily.today") : formatCalendarDate(forDate, language)}
        </Text>
      )}
      {day ? (
        <DailyQuestionBody day={day} />
      ) : past.isError ? (
        <Text style={styles.error}>{t("daily.dayFailed")}</Text>
      ) : (
        <Text style={styles.hint}>{t("common.loading")}</Text>
      )}
    </Overlay>
  );
}

const useStyles = makeStyles((colors) => ({
  calendar: {
    gap: spacing.sm,
  },
  monthRow: {
    flexDirection: "row",
    justifyContent: "space-between",
    alignItems: "center",
  },
  monthButton: {
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  monthButtonDisabled: {
    opacity: 0.4,
  },
  monthButtonText: {
    fontSize: fontSizes.base,
    color: colors.mutedForeground,
  },
  monthLabel: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.semibold,
    color: colors.foreground,
  },
  weekRow: {
    flexDirection: "row",
    flexWrap: "wrap",
  },
  // Seven to a row, so every cell is a seventh of the width. A percentage
  // rather than flex, because the grid wraps instead of nesting a View per
  // week -- six of those would be six more layout passes for no gain.
  weekdayLabel: {
    width: `${100 / 7}%`,
    textAlign: "center",
    fontSize: fontSizes.xs,
    fontWeight: fontWeights.semibold,
    letterSpacing: 0.5,
    textTransform: "uppercase",
    color: colors.mutedForeground,
  },
  // Same box as dayCellPressable (width/aspectRatio/centering) so inert days
  // line up with pressable ones instead of drifting out of row.
  dayCell: {
    width: `${100 / 7}%`,
    aspectRatio: 1,
    alignItems: "center",
    justifyContent: "center",
  },
  dayCellMuted: {
    color: colors.mutedForeground,
  },
  dayCellPressable: {
    width: `${100 / 7}%`,
    aspectRatio: 1,
    alignItems: "center",
    justifyContent: "center",
    borderRadius: radii.full,
  },
  dayCellToday: {
    backgroundColor: colors.primary,
  },
  dayCellSelected: {
    backgroundColor: colors.muted,
  },
  dayCellText: {
    fontSize: fontSizes.sm,
    color: colors.foreground,
  },
  // Below the number without pushing it up, so a row's numbers line up
  // whether or not a day was answered.
  dayMark: {
    position: "absolute",
    bottom: 2,
    fontSize: 9,
    lineHeight: 10,
  },
  dayCellFaded: {
    opacity: 0.5,
  },
  dayHeading: {
    marginTop: spacing.md,
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.semibold,
    color: colors.foreground,
  },
  hint: {
    fontSize: fontSizes.sm,
    color: colors.mutedForeground,
  },
  error: {
    fontSize: fontSizes.sm,
    color: colors.danger,
  },
}));
