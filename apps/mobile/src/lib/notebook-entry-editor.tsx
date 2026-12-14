import type { NotebookEntry, Stroke } from "@lp/contracts";
import { createAutosaver, type Autosaver, type AutosaveStatus } from "@lp/ui";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { ActivityIndicator, Pressable, Text, TextInput, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { fontSizes, fontWeights, spacing } from "@/lib/theme";

import { DrawingCanvas, DrawingThumbnail } from "./notebook-drawing-canvas";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import { useI18n } from "@/lib/i18n";

// Shared between the Notebook list screen and the lesson reader's Notes
// modal — notes live in one common pool (`notebook_entries`), not linked to
// any lesson, so both surfaces browse/edit the exact same data with the
// exact same components.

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
  const styles = useStyles();
  if (!entry.source_document_title) return null;
  return (
    <Text style={styles.rowSource} numberOfLines={1}>
      {t("notebook.fromLesson", { lesson: entry.source_document_title })}
    </Text>
  );
}

/** The same provenance above an open note, where -- unlike in a list --
 * "not from a lesson" is worth saying, because a blank line there would just
 * look like missing data. */
export function NoteSource({ entry }: { entry: NotebookEntry }) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <Text style={styles.rowSource}>
      {entry.source_document_title
        ? t("notebook.fromLesson", { lesson: entry.source_document_title })
        : t("notebook.noLesson")}
    </Text>
  );
}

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
  const styles = useStyles();
  return (
    <View style={styles.list}>
      {entries.length === 0 && <Text style={styles.hint}>{t("notebook.empty")}</Text>}
      {entries.map((entry) => {
        const active = selectedEntryId === entry.id;
        return (
          <Pressable
            key={entry.id}
            style={({ pressed }) => [styles.row, (active || pressed) && styles.rowActive]}
            onPress={() => onSelect(entry.id)}
            accessibilityRole="button"
            accessibilityState={{ selected: active }}
          >
            {entry.type === "text" ? (
              <>
                <Text style={[styles.rowTitle, active && styles.rowTitleActive]} numberOfLines={1}>
                  {firstLine(entry.content ?? "") || t("notebook.untitled")}
                </Text>
                <SourceLine entry={entry} />
              </>
            ) : (
              <View style={styles.drawingRow}>
                <Text style={[styles.rowTitle, active && styles.rowTitleActive]}>
                  {t("notebook.drawing")}
                </Text>
                <SourceLine entry={entry} />
                <DrawingThumbnail strokes={entry.strokes ?? []} />
              </View>
            )}
          </Pressable>
        );
      })}
    </View>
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
  const styles = useStyles();
  return (
    <View style={styles.newRow}>
      <Pressable style={styles.newButton} onPress={onNewText} accessibilityRole="button">
        <Text style={styles.newButtonText}>{t("notebook.newText")}</Text>
      </Pressable>
      <Pressable style={styles.newButton} onPress={onNewDrawing} accessibilityRole="button">
        <Text style={styles.newButtonText}>{t("notebook.newDrawing")}</Text>
      </Pressable>
    </View>
  );
}

// One rule per line of text, as in the web notebook and the lesson's
// notebook panel (design.md §7): the body's line height, so the writing sits
// on the rules.
const LINE = 28;

/** Ruled lines drawn behind whatever it wraps, as many as its height holds.
 * React Native has no repeating background, so the rules are views. */
function LinedPaper({ children }: { children: React.ReactNode }) {
  const styles = useStyles();
  const [height, setHeight] = useState(0);
  const rules = Math.max(0, Math.floor(height / LINE));
  return (
    <View style={styles.paper} onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
      {Array.from({ length: rules }, (_, index) => (
        <View
          key={index}
          pointerEvents="none"
          style={[styles.rule, { top: (index + 1) * LINE - 1 }]}
        />
      ))}
      {children}
    </View>
  );
}

export function NotebookEntryEditor({
  entry,
  type = "text",
  sourceDocumentId,
  onCreated,
  onDeleted,
}: {
  entry?: NotebookEntry;
  type?: "text" | "drawing";
  sourceDocumentId?: string;
  onCreated?: (id: string) => void;
  onDeleted?: () => void;
}) {
  const resolvedType: "text" | "drawing" = entry?.type ?? type;
  if (resolvedType === "drawing") {
    return (
      <DrawingEntryEditor
        entry={entry}
        sourceDocumentId={sourceDocumentId}
        onCreated={onCreated}
        onDeleted={onDeleted}
      />
    );
  }
  return (
    <TextEntryEditor
      entry={entry}
      sourceDocumentId={sourceDocumentId}
      onCreated={onCreated}
      onDeleted={onDeleted}
    />
  );
}

/** A drawing, saved as it's drawn -- there's no Save button. The mobile half
 * of the web DrawingEntryEditor. It keeps working after its first save
 * creates the entry, so a parent must not remount it then. */
function DrawingEntryEditor({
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
  const styles = useStyles();
  const queryClient = useQueryClient();
  const [strokes, setStrokes] = useState<Stroke[]>(entry?.strokes ?? []);
  const [status, setStatus] = useState<AutosaveStatus>("idle");
  const [savedId, setSavedId] = useState(entry?.id ?? null);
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
      entryId: entry?.id ?? null,
      isEmpty: (value) => value.length === 0,
      create: (value) =>
        getApiClient().createNotebookEntry({
          type: "drawing",
          strokes: value,
          source_document_id: latest.current.sourceDocumentId,
        }),
      update: (id, value) => getApiClient().updateNotebookEntry(id, { strokes: value }),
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

  // Leaving the drawing saves what's waiting.
  useEffect(() => () => void saverRef.current?.flush(), []);

  const deleteMutation = useMutation({
    mutationFn: (id: string) => getApiClient().deleteNotebookEntry(id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
      onDeleted?.();
    },
  });

  return (
    <View style={styles.editor}>
      {entry && <NoteSource entry={entry} />}
      <DrawingCanvas
        strokes={strokes}
        onChange={(next) => {
          setStrokes(next);
          saver().schedule(next);
        }}
      />
      <View style={styles.actions}>
        {savedId && onDeleted && (
          <Pressable
            style={[styles.button, styles.buttonDanger]}
            onPress={() => deleteMutation.mutate(savedId)}
            disabled={deleteMutation.isPending}
            accessibilityRole="button"
          >
            <Text style={styles.buttonDangerText}>{t("common.delete")}</Text>
          </Pressable>
        )}
        <Text style={styles.hint} accessibilityLiveRegion="polite">
          {status === "saving"
            ? t("common.saving")
            : status === "saved"
              ? t("common.saved")
              : status === "error"
                ? t("notebook.saveFailed")
                : ""}
        </Text>
      </View>
    </View>
  );
}

function TextEntryEditor({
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
  const styles = useStyles();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const isNew = !entry;

  const [textDraft, setTextDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const textValue = textDraft ?? entry?.content ?? "";
  const canSave = textValue.trim().length > 0;
  const bodyInputRef = useRef<ComponentRef<typeof TextInput>>(null);

  // The note's first line doubles as its title (Apple Notes/Keep-style) —
  // there's no separate title field, so splitting/joining on "\n" is what
  // keeps the title and body editable as two inputs while staying a single
  // `content` string for storage.
  const textLines = textValue.split("\n");
  const titleValue = textLines[0] ?? "";
  const bodyValue = textLines.slice(1).join("\n");

  function setTitle(next: string) {
    setTextDraft([next, ...textLines.slice(1)].join("\n"));
    setSaved(false);
  }

  function setBody(next: string) {
    setTextDraft([titleValue, next].join("\n"));
    setSaved(false);
  }

  const createMutation = useMutation({
    mutationFn: () =>
      getApiClient().createNotebookEntry({
        type: "text",
        content: textValue,
        source_document_id: sourceDocumentId,
      }),
    onSuccess: (created) => {
      queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
      onCreated?.(created.id);
    },
  });

  const updateMutation = useMutation({
    mutationFn: () => getApiClient().updateNotebookEntry(entry!.id, { content: textValue }),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
      setSaved(true);
    },
  });

  const deleteMutation = useMutation({
    mutationFn: () => getApiClient().deleteNotebookEntry(entry!.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["notebook-entries"] });
      onDeleted?.();
    },
  });

  return (
    <View style={styles.editor}>
      {entry && <NoteSource entry={entry} />}
      <View style={styles.textBox}>
        <TextInput
          accessibilityLabel={t("notebook.noteTitle")}
          style={styles.titleInput}
          value={titleValue}
          onChangeText={setTitle}
          placeholder={t("notebook.noteTitle")}
          placeholderTextColor={colors.mutedForeground}
          returnKeyType="next"
          onSubmitEditing={() => bodyInputRef.current?.focus()}
          blurOnSubmit={false}
        />
        <LinedPaper>
          <TextInput
            ref={bodyInputRef}
            accessibilityLabel={t("notebook.noteBody")}
            style={styles.bodyInput}
            value={bodyValue}
            onChangeText={setBody}
            placeholder={t("notebook.placeholder")}
            placeholderTextColor={colors.mutedForeground}
            multiline
            scrollEnabled={false}
          />
        </LinedPaper>
      </View>

      <View style={styles.actions}>
        <Pressable
          style={[styles.button, styles.buttonPrimary, !canSave && styles.buttonDisabled]}
          onPress={() => (isNew ? createMutation.mutate() : updateMutation.mutate())}
          disabled={!canSave || createMutation.isPending || updateMutation.isPending}
          accessibilityRole="button"
        >
          {createMutation.isPending || updateMutation.isPending ? (
            <ActivityIndicator color={colors.primaryForeground} />
          ) : (
            <Text style={styles.buttonPrimaryText}>{t("common.save")}</Text>
          )}
        </Pressable>
        {!isNew && (
          <Pressable
            style={[styles.button, styles.buttonDanger]}
            onPress={() => deleteMutation.mutate()}
            disabled={deleteMutation.isPending}
            accessibilityRole="button"
          >
            <Text style={styles.buttonDangerText}>{t("common.delete")}</Text>
          </Pressable>
        )}
        {saved && <Text style={styles.hint}>{t("common.saved")}</Text>}
      </View>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  list: {
    gap: 2,
  },
  // The lesson contents list's rows (design.md §6), as on the web notebook.
  row: {
    paddingVertical: 8,
    paddingHorizontal: 10,
    borderRadius: 8,
    gap: spacing.xs,
  },
  rowActive: {
    backgroundColor: colors.muted,
  },
  rowTitle: {
    fontSize: 14.5,
    lineHeight: 19,
    fontWeight: fontWeights.semibold,
    color: colors.foreground,
  },
  rowTitleActive: {
    fontWeight: fontWeights.extrabold,
  },
  rowSource: {
    fontSize: fontSizes.caption,
    lineHeight: 17,
    fontWeight: fontWeights.semibold,
    color: colors.mutedForeground,
  },
  drawingRow: {
    gap: spacing.xs,
  },
  newRow: {
    flexDirection: "row",
    gap: spacing.xs,
  },
  newButton: {
    flex: 1,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    backgroundColor: colors.background,
    paddingVertical: 8,
    alignItems: "center",
  },
  newButtonText: {
    fontSize: 13,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  editor: {
    gap: spacing.md,
  },
  textBox: {
    minHeight: 320,
  },
  titleInput: {
    paddingVertical: 0,
    paddingHorizontal: 0,
    paddingBottom: spacing.xs,
    fontSize: 26,
    lineHeight: 32,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
  },
  paper: {
    flex: 1,
    minHeight: LINE * 10,
  },
  rule: {
    position: "absolute",
    left: 0,
    right: 0,
    height: 1,
    backgroundColor: colors.border,
  },
  bodyInput: {
    flex: 1,
    padding: 0,
    fontSize: 17,
    lineHeight: LINE,
    color: colors.foreground,
    textAlignVertical: "top",
    includeFontPadding: false,
  },
  actions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  button: {
    borderWidth: 1,
    borderColor: "transparent",
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: spacing.md,
    minWidth: 96,
    alignItems: "center",
    justifyContent: "center",
  },
  buttonPrimary: {
    backgroundColor: colors.primary,
  },
  buttonPrimaryText: {
    color: colors.primaryForeground,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes.sm,
  },
  buttonDanger: {
    backgroundColor: colors.danger,
  },
  buttonDangerText: {
    color: colors.dangerForeground,
    fontWeight: fontWeights.bold,
    fontSize: fontSizes.sm,
  },
  buttonDisabled: {
    opacity: 0.5,
  },
  hint: {
    fontSize: fontSizes.sm,
    color: colors.mutedForeground,
  },
}));
