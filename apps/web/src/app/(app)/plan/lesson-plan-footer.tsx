"use client";

import Link from "next/link";

import { Button } from "@/components/button";
import { CheckIcon } from "@/components/icons";
import { useI18n } from "@/lib/i18n";
import { useActivePlan, useSetLessonDone } from "@/lib/use-learning-plan";

/** Under a lesson that's in the active plan: a way to tick it off without
 * going back to the plan. Nothing for a lesson the plan doesn't include. */
export function LessonPlanFooter({ documentId }: { documentId: string }) {
  const { t } = useI18n();
  const active = useActivePlan();
  const setDone = useSetLessonDone();
  const plan = active.data?.plan;
  const lesson = plan?.days
    .flatMap((day) => day.lessons)
    .find((candidate) => candidate.document_id === documentId);
  if (!plan || !lesson) return null;

  return (
    <aside
      aria-label={t("plan.inPlan")}
      className="mt-xl flex flex-wrap items-center justify-between gap-sm border-t border-border pt-md"
    >
      <p className="m-0 text-toc text-muted-foreground">
        <Link href="/plan" className="font-bold text-accent hover:underline">
          {t("plan.inPlan")}
        </Link>
        {lesson.book_title && ` · ${lesson.book_title}`}
      </p>
      <Button
        variant={lesson.done ? "success" : "secondary"}
        aria-pressed={lesson.done}
        onClick={() => setDone.mutate({ planId: plan.id, documentId, done: !lesson.done })}
        className="gap-1.5"
      >
        {lesson.done && <CheckIcon size={14} />}
        {lesson.done ? t("plan.lessonStudied") : t("plan.markLessonStudied")}
      </Button>
    </aside>
  );
}
