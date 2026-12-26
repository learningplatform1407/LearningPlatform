"use client";

import type { DailyQuestion } from "@lp/api-client";
import { formatCalendarDate, type Translator } from "@lp/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";

import { DailyQuestionBody } from "@/components/daily-question-body";
import { Modal } from "@/components/modal";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";
import { dismissDailyNotification } from "@/lib/notifications";

/** Today's question, plus which day the overlay is showing.
 *
 * Lives in the app layout (`DailyQuestionProvider`), not the Learn page: the
 * bell can open it from any page, as can the Learn rail and card, so the
 * state has to sit above all of them.
 *
 * `today` is fetched through `GET /v1/daily-question` -- the **only** endpoint
 * that draws the day if nobody has opened it yet. `GET /{for_date}` reads an
 * existing row and deliberately never materialises one, so asking it for today
 * would 404 until some other visitor happened to trigger the draw. Everything
 * here therefore routes today's question through this one query, so the rail,
 * the card and the overlay share a single fetch.
 */
export function useDailyQuestion() {
  const queryClient = useQueryClient();
  const today = useQuery({
    queryKey: ["daily-question", "today"],
    queryFn: () => getBrowserApiClient().getDailyQuestion(),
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

/** The question of the day for the whole app: one fetch and one overlay. */
export function DailyQuestionProvider({ children }: { children: ReactNode }) {
  const state = useDailyQuestion();
  const day = state.today.data;
  return (
    <DailyQuestionContext.Provider value={state}>
      {children}
      {/* One overlay for every entry point, so the bell, the rail and the
          card cannot each open their own. */}
      {day && <DailyQuestionOverlay forDate={state.openDate} today={day} onClose={state.close} />}
    </DailyQuestionContext.Provider>
  );
}

export function useDailyQuestionContext(): DailyQuestionState {
  const state = useContext(DailyQuestionContext);
  if (!state) throw new Error("useDailyQuestionContext must be used inside DailyQuestionProvider");
  return state;
}

/** The same, or null outside the provider (a page rendered on its own, as
 * in a test), for callers that can do without the overlay. */
export function useOptionalDailyQuestionContext(): DailyQuestionState | null {
  return useContext(DailyQuestionContext);
}

/** "Question of the day" for today, the date itself for any other day. */
export function dayTitle(
  { t, language }: Translator,
  forDate: string,
  serverToday: string,
): string {
  return forDate === serverToday ? t("daily.title") : formatCalendarDate(forDate, language);
}

export function DailyQuestionOverlay({
  forDate,
  today,
  onClose,
}: {
  /** `null` when nothing is open. */
  forDate: string | null;
  /** Already-loaded today, from `useDailyQuestion`. */
  today: DailyQuestion;
  onClose: () => void;
}) {
  const i18n = useI18n();
  const { t } = i18n;
  const isToday = forDate === today.server_today;

  // Only past days need a fetch; today is already in hand, and is the one day
  // whose endpoint has a side effect.
  const past = useQuery({
    queryKey: ["daily-question", "day", forDate],
    queryFn: () => getBrowserApiClient().getDailyQuestionForDate(forDate as string),
    enabled: forDate !== null && !isToday,
  });

  const day: DailyQuestion | undefined = isToday ? today : past.data;

  return (
    <Modal
      open={forDate !== null}
      title={forDate === null ? "" : dayTitle(i18n, forDate, today.server_today)}
      onClose={onClose}
    >
      {day ? (
        <DailyQuestionBody day={day} />
      ) : past.isError ? (
        <p role="alert" className="text-sm text-danger">
          {t("daily.dayFailed")}
        </p>
      ) : (
        <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
      )}
    </Modal>
  );
}
