"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useEffect, useRef, useState } from "react";

import type { NotebookEntry, Stroke } from "@lp/contracts";
import { createAutosaver, type Autosaver, type AutosaveStatus } from "@lp/ui";

import { Button } from "@/components/button";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";

import { DrawingCanvas, DrawingThumbnail } from "./drawing-canvas";

// Shared between the main Notebook page and the lesson reader's Notes panel
// — notes live in one common pool (`notebook_entries`), not linked to any
// lesson, so both surfaces browse/edit the exact same data with the exact
// same components.

/** A text note's first non-blank line, or "" when it has none. */
export function firstLine(content: string): string {
  const line = content.split("\n").find((l) => l.trim().length > 0);
  return line?.trim() ?? "";
}

/**
 * Which lesson a note was written in, under its title in a list.
 *
 * Notes are one pool browsed whole, so a list of them spans lessons and the
 * titles alone ("Untitled note", "Drawing") cannot tell two apart. Renders
 * nothing for a note that belongs to no lesson -- in a list, no line reads
 * as "not from a lesson" without repeating it down every row.
 */
function SourceLine({ entry }: { entry: NotebookEntry }) {
  const { t } = useI18n();
  if (!entry.source_document_title) return null;
  return (
    <span className="block truncate text-caption font-semibold text-muted-foreground">
      {t("notebook.fromLesson", { lesson: entry.source_document_title })}
    </span>
  );
}

/**
 * The same provenance above an open note, where it can be a link back to
 * the lesson -- and where, unlike in a list, "not from a lesson" is worth
 * saying, because a blank line there would just look like missing data.
 */
export function NoteSource({ entry }: { entry: NotebookEntry }) {
  const { t } = useI18n();
  if (!entry.source_document_title) {
    return (
      <p className="text-caption font-semibold text-muted-foreground">{t("notebook.noLesson")}</p>
    );
  }
  const label = t("notebook.fromLesson", { lesson: entry.source_document_title });
  // The id goes null with the lesson while the title would too, so a title
  // without an id cannot happen -- but it costs nothing to not link it.
  return entry.source_document_id ? (
    <Link
      href={`/learn/${entry.source_document_id}`}
      className="text-caption font-semibold text-accent hover:underline"
    >
      {label}
    </Link>
  ) : (
    <p className="text-caption font-semibold text-muted-foreground">{label}</p>
  );
}

export function useNotebookEntries() {
  return useQuery({
    queryKey: ["notebook-entries"],
    queryFn: () => getBrowserApiClient().listNotebookEntries(),
  });
}

/** Lined paper, as in the lesson's notebook panel (design.md §7). */
const LINED_PAPER: React.CSSProperties = {
  backgroundImage:
    "linear-gradient(transparent calc(1.65em - 1px), var(--border) calc(1.65em - 1px))",
  backgroundSize: "100% 1.65em",
  backgroundAttachment: "local",
};

export function NotebookEntryList({
  entries,
  selectedEntryId,
  onSelect,
}: {
  entries: NotebookEntry[];
  selectedEntryId?: string;
  onSelect: (entryId: string) => void;
}) {
  const { t } = useI18n();
  return (
    <div>
      {entries.length === 0 && (
        <p className="text-sm text-muted-foreground">{t("notebook.empty")}</p>
      )}
      <ul className="flex flex-col gap-0.5">
        {entries.map((entry) => (
          <li key={entry.id}>
            <button
              type="button"
              onClick={() => onSelect(entry.id)}
              aria-current={selectedEntryId === entry.id ? "true" : undefined}
              className="block w-full rounded-sm px-sm py-1.5 text-left text-toc leading-snug font-semibold text-foreground hover:bg-muted aria-current:bg-muted aria-current:font-extrabold"
            >
              {entry.type === "text" ? (
                <>
                  <span className="block truncate">
                    {firstLine(entry.content ?? "") || t("notebook.untitled")}
                  </span>
                  <SourceLine entry={entry} />
                </>
              ) : (
                <span className="flex flex-col gap-xs">
                  <span>
                    <span className="block">{t("notebook.drawing")}</span>
                    <SourceLine entry={entry} />
                  </span>
                  <DrawingThumbnail strokes={entry.strokes ?? []} />
                </span>
              )}
            </button>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function NewEntryButtons({
  onNewText,
  onNewDrawing,
}: {
  onNewText: () => void;
  onNewDrawing: () => void;
}) {
  const { t } = useI18n();
  return (
    <div className="flex items-center gap-xs border-t border-border p-sm">
      <button
        type="button"
        onClick={onNewText}
        className="flex-1 rounded-full border border-border bg-background px-3 py-1.5 text-caption font-bold text-foreground hover:bg-muted"
      >
        {t("notebook.newText")}
      </button>
      <button
        type="button"
        onClick={onNewDrawing}
        className="flex-1 rounded-full border border-border bg-background px-3 py-1.5 text-caption font-bold text-foreground hover:bg-muted"
      >
        {t("notebook.newDrawing")}
      </button>
    </div>
  );
}

export function TextEntryEditor({
  entry,
  sourceDocumentId,
  onCreated,
  onDeleted,
}: {
  entry?: NotebookEntry;
  sourceDocumentId?: string;
  onCreated?: (id: string) => void;
  onDeleted?: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [draft, setDraft] = useState(entry?.content ?? "");
  const [saved, setSaved] = useState(false);
  const bodyRef = useRef<HTMLTextAreaElement>(null);

  // The note's first line doubles as its title (Apple Notes/Keep-style) —
  // there's no separate title field, so splitting/joining on "\n" is what
  // keeps the title and body editable as two inputs while staying a single
  // `content` string for storage.
  const draftLines = draft.split("\n");
  const titleValue = draftLines[0] ?? "";
  const bodyValue = draftLines.slice(1).join("\n");

  function setTitle(next: string) {
    setDraft([next, ...draftLines.slice(1)].join("\n"));
    setSaved(false);
  }

  function setBody(next: string) {
    setDraft([titleValue, next].join("\n"));
    setSaved(false);
  }

  const createMutation = useMutation({
    mutationFn: () =>
      getBrowserApiClient().createNotebookEntry({
        type: "text",
        content: draft,
        source_document_id: sourceDocumentId,
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
      setSaved(true);
      onCreated?.(created.id);
    },
  });

  const updateMutation = useMutation({
    mutationFn: () => getBrowserApiClient().updateNotebookEntry(entry!.id, { content: draft }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
      setSaved(true);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => getBrowserApiClient().deleteNotebookEntry(entry!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
      onDeleted?.();
    },
  });

  return (
    <div className="flex flex-1 flex-col gap-sm">
      {entry && <NoteSource entry={entry} />}
      <div className="flex min-h-[240px] flex-1 flex-col">
        <input
          type="text"
          value={titleValue}
          onChange={(event) => setTitle(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              bodyRef.current?.focus();
            }
          }}
          placeholder={t("notebook.noteTitle")}
          className="border-0 bg-transparent pb-xs text-heading font-extrabold text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
        <textarea
          ref={bodyRef}
          value={bodyValue}
          onChange={(event) => setBody(event.target.value)}
          placeholder={t("notebook.placeholder")}
          style={LINED_PAPER}
          className="w-full flex-1 resize-none border-0 bg-transparent text-body leading-[1.65] text-foreground placeholder:text-muted-foreground focus:outline-none"
        />
      </div>
      <div className="flex items-center gap-sm">
        <Button
          onClick={() => (entry ? updateMutation.mutate() : createMutation.mutate())}
          disabled={createMutation.isPending || updateMutation.isPending || !draft.trim()}
          className="self-start"
        >
          {createMutation.isPending || updateMutation.isPending
            ? t("common.saving")
            : t("common.save")}
        </Button>
        {entry && (
          <Button
            variant="danger"
            onClick={() => deleteMutation.mutate()}
            disabled={deleteMutation.isPending}
          >
            {t("common.delete")}
          </Button>
        )}
        {saved && <span className="text-xs text-muted-foreground">{t("common.saved")}</span>}
      </div>
    </div>
  );
}

/** Saves a drawing as it's drawn: a moment after each change, and on the way
 * out. Returns the status line's state and the entry's id once it exists. */
function useDrawingAutosave({
  entryId,
  sourceDocumentId,
  onCreated,
}: {
  entryId: string | null;
  sourceDocumentId?: string;
  onCreated?: (id: string) => void;
}) {
  const queryClient = useQueryClient();
  const [status, setStatus] = useState<AutosaveStatus>("idle");
  const [savedId, setSavedId] = useState(entryId);
  // The latest props, read when a save lands rather than when the saver was
  // made.
  const latest = useRef({ onCreated, sourceDocumentId });
  useEffect(() => {
    latest.current = { onCreated, sourceDocumentId };
  });

  // Made on the first change, from an event handler, and kept for the
  // editor's life: it holds the entry's id once the first save creates it.
  const saverRef = useRef<Autosaver<Stroke[]> | null>(null);
  function saver(): Autosaver<Stroke[]> {
    saverRef.current ??= createAutosaver<Stroke[]>({
      entryId,
      isEmpty: (strokes) => strokes.length === 0,
      create: (strokes) =>
        getBrowserApiClient().createNotebookEntry({
          type: "drawing",
          strokes,
          source_document_id: latest.current.sourceDocumentId,
        }),
      update: (id, strokes) => getBrowserApiClient().updateNotebookEntry(id, { strokes }),
      onStatus: (next) => {
        setStatus(next);
        if (next === "saved") {
          void queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
        }
      },
      onCreated: (id) => {
        setSavedId(id);
        latest.current.onCreated?.(id);
      },
    });
    return saverRef.current;
  }

  // Leaving the drawing (another note, closing the panel) saves what's waiting.
  useEffect(() => () => void saverRef.current?.flush(), []);

  return { status, savedId, schedule: (strokes: Stroke[]) => saver().schedule(strokes) };
}

/** A drawing, saved as it's drawn -- there's no Save button.
 *
 * A parent that shows the new drawing as a saved entry once it's created
 * must keep this mounted (same `key`) across that switch, or the strokes
 * drawn while the first save was in flight, and the undo history, are lost. */
export function DrawingEntryEditor({
  entry,
  sourceDocumentId,
  onCreated,
  onDeleted,
}: {
  entry?: NotebookEntry;
  sourceDocumentId?: string;
  onCreated?: (id: string) => void;
  onDeleted?: () => void;
}) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const [strokes, setStrokes] = useState(entry?.strokes ?? []);
  const { status, savedId, schedule } = useDrawingAutosave({
    entryId: entry?.id ?? null,
    sourceDocumentId,
    onCreated,
  });

  const deleteMutation = useMutation({
    mutationFn: (id: string) => getBrowserApiClient().deleteNotebookEntry(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
      onDeleted?.();
    },
  });

  return (
    <div className="flex flex-1 flex-col gap-sm">
      {entry && <NoteSource entry={entry} />}
      <DrawingCanvas
        strokes={strokes}
        onChange={(next) => {
          setStrokes(next);
          schedule(next);
        }}
      />
      <div className="flex min-h-8 items-center gap-sm">
        {savedId && onDeleted && (
          <Button
            variant="danger"
            onClick={() => deleteMutation.mutate(savedId)}
            disabled={deleteMutation.isPending}
          >
            {t("common.delete")}
          </Button>
        )}
        <span role="status" className="text-xs text-muted-foreground">
          {status === "saving"
            ? t("common.saving")
            : status === "saved"
              ? t("common.saved")
              : status === "error"
                ? t("notebook.saveFailed")
                : ""}
        </span>
      </div>
    </div>
  );
}
