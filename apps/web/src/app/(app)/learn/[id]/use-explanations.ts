"use client";

import { useCallback } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { Explanation } from "@lp/contracts";

import { useToast } from "@/components/toast";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";
import { createClient } from "@/lib/supabase/client";

import type { ExplanationDraft } from "./explanation-panel";

const NONE: Explanation[] = [];

/**
 * The lesson's explanations (docs/architecture/explanations.md), and an
 * admin's ways of changing them. Everyone reads them; the server refuses
 * the writes to anyone but an admin, and lists orphaned ones to admins only.
 */
export function useExplanations(documentId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const toast = useToast();
  const { t } = useI18n();
  const key = ["explanations", documentId];

  const { data } = useQuery({
    queryKey: key,
    queryFn: () => getBrowserApiClient().listExplanations(documentId),
    enabled,
  });

  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["explanations", documentId] }),
    [queryClient, documentId],
  );

  async function save(draft: ExplanationDraft): Promise<boolean> {
    const client = getBrowserApiClient();
    try {
      if (draft.id) await client.updateExplanation(documentId, draft.id, { body: draft.body });
      else
        await client.createExplanation(documentId, {
          block_index: draft.block_index,
          char_offset: draft.char_offset,
          body: draft.body,
        });
      await refresh();
      return true;
    } catch {
      return false;
    }
  }

  async function remove(explanation: Explanation) {
    try {
      await getBrowserApiClient().deleteExplanation(documentId, explanation.id);
    } catch {
      toast(t("lesson.explanations.saveFailed"));
    }
    await refresh();
  }

  async function place(explanation: Explanation, blockIndex: number, charOffset: number) {
    try {
      await getBrowserApiClient().updateExplanation(documentId, explanation.id, {
        block_index: blockIndex,
        char_offset: charOffset,
      });
    } catch {
      toast(t("lesson.explanations.saveFailed"));
    }
    await refresh();
  }

  async function uploadImage(file: File): Promise<string | null> {
    try {
      const { storage_path, token } = await getBrowserApiClient().requestExplanationImageUploadUrl(
        documentId,
        {
          mime_type: file.type,
          size_bytes: file.size,
        },
      );
      const { error } = await createClient()
        .storage.from("documents")
        .uploadToSignedUrl(storage_path, token, file, { contentType: file.type });
      return error ? null : storage_path;
    } catch {
      return null;
    }
  }

  return { explanations: data ?? NONE, save, remove, place, uploadImage };
}
