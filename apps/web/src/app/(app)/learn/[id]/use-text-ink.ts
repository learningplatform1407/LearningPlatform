"use client";

import { useCallback, useRef } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { LessonTextInk, TextStroke } from "@lp/contracts";

import { useToast } from "@/components/toast";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";

const NO_STROKES: TextStroke[] = [];

/**
 * The reader's ink on this lesson's Text sheet, and a save that replaces it.
 *
 * Shown at once (the cache is set before the request), and saved in the
 * order the edits were made: each PUT waits for the one before, so a quick
 * stroke-then-undo can't land on the server the other way round.
 */
export function useTextInk(documentId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useI18n();
  const queue = useRef<Promise<void>>(Promise.resolve());

  const { data } = useQuery({
    queryKey: ["text-ink", documentId],
    queryFn: () => getBrowserApiClient().getTextInk(documentId),
    enabled,
  });

  const save = useCallback(
    (strokes: TextStroke[]) => {
      const key = ["text-ink", documentId];
      queryClient.setQueryData<LessonTextInk>(key, { strokes });
      queue.current = queue.current.then(async () => {
        try {
          await getBrowserApiClient().updateTextInk(documentId, { strokes });
        } catch {
          toast(t("lesson.saveFailed"));
          void queryClient.invalidateQueries({ queryKey: key });
        }
      });
    },
    [documentId, queryClient, toast, t],
  );

  return { strokes: data?.strokes ?? NO_STROKES, save };
}
