"use client";

import type { ActiveLearningPlan, LearningPlan } from "@lp/contracts";
import { splitMinutes } from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";

import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";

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

/** The plan refusal code of an error, if it is one. */
export function planErrorCode(error: unknown): string | null {
  return (error as { body?: { code?: string } } | null)?.body?.code ?? null;
}

export const ACTIVE_PLAN_KEY = ["learning-plan", "active"] as const;
export const PLAN_HISTORY_KEY = ["learning-plans"] as const;

export const PLAN_TODAY_KEY = ["learning-plan", "today"] as const;

/** Today's checklist: review, then the plan's lessons for today. */
export function usePlanToday() {
  return useQuery({
    queryKey: PLAN_TODAY_KEY,
    queryFn: () => getBrowserApiClient().getPlanToday(),
  });
}

/** Today and the active plan, shared by the Plan page, the Learn hub card and
 * the lesson reader through the query cache. */
export function useActivePlan() {
  return useQuery({
    queryKey: ACTIVE_PLAN_KEY,
    queryFn: () => getBrowserApiClient().getActiveLearningPlan(),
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

/** Ticks or unticks a lesson in the active plan, showing it at once and
 * settling on what the server says -- which, on the last tick, is a plan
 * that has just completed and so is no longer the active one. */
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
    }) => getBrowserApiClient().setPlanLessonDone(planId, documentId, done),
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
      if (plan.status !== "active")
        void queryClient.invalidateQueries({ queryKey: PLAN_HISTORY_KEY });
    },
  });
}

/** "40 min", "1 h 20 min", "2 h": exactly, for one item's time. Totals go
 * through `roundToFive` first. */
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

/** The lesson rows of today's date in the plan, and whether today is a
 * study day at all. */
export function todayOf(plan: LearningPlan) {
  const day = plan.days.find((candidate) => candidate.date === plan.today);
  return { lessons: day?.lessons ?? [], minutes: day?.minutes ?? 0 };
}
