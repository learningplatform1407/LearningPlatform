"use client";

import { lessonNeighbours, type LessonLink } from "@lp/ui";
import { useQuery } from "@tanstack/react-query";
import Link from "next/link";

import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";

/** At the end of a lesson: the previous lesson on the left and the next on
 * the right, in book order (see `lessonNeighbours`). Either side is left
 * empty at the ends of the book; a lesson in no book shows nothing. */
export function LessonNav({ documentId }: { documentId: string }) {
  const { t } = useI18n();
  // The tree the Library and the Question Bank already load, so moving
  // between lessons usually costs no request at all.
  const tree = useQuery({
    queryKey: ["question-bank-tree"],
    queryFn: () => getBrowserApiClient().getQuestionBankTree(),
  });
  if (!tree.data) return null;
  const { previous, next } = lessonNeighbours(tree.data, documentId);
  if (!previous && !next) return null;

  return (
    <nav
      aria-label={t("lesson.lessonNav")}
      className="mt-xl grid grid-cols-2 gap-sm border-t border-border pt-md"
    >
      {previous ? (
        <NeighbourLink lesson={previous} label={`← ${t("lesson.previousLesson")}`} />
      ) : (
        <span />
      )}
      {next && <NeighbourLink lesson={next} label={`${t("lesson.nextLesson")} →`} alignEnd />}
    </nav>
  );
}

function NeighbourLink({
  lesson,
  label,
  alignEnd = false,
}: {
  lesson: LessonLink;
  label: string;
  alignEnd?: boolean;
}) {
  return (
    <Link
      href={`/learn/${lesson.id}`}
      className={`flex min-w-0 flex-col gap-0.5 rounded-md border border-border bg-background px-4 py-[9px] transition-colors hover:bg-muted ${
        alignEnd ? "col-start-2 items-end text-right" : "items-start"
      }`}
    >
      <span className="text-sm font-bold text-foreground">{label}</span>
      <span className="w-full truncate text-toc text-muted-foreground">{lesson.title}</span>
    </Link>
  );
}
