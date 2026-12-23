import type { Explanation } from "@lp/contracts";
import { parseExplanation, withImage, type ExplanationRun } from "@lp/ui";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import * as ImagePicker from "expo-image-picker";
import { useCallback, useState } from "react";
import { ActivityIndicator, Alert, Image, Pressable, Text, TextInput, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { useI18n } from "@/lib/i18n";
import { supabase } from "@/lib/supabase";
import { fontWeights } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";

/**
 * Explanations on the phone (docs/architecture/explanations.md): the same
 * body format as the web, parsed by the same @lp/ui function, and the same
 * admin-only writes.
 */

/** What the editor is working on: a new explanation (no id) or an edit. */
export interface ExplanationDraft {
  id?: string;
  block_index: number;
  char_offset: number;
  body: string;
}

const NONE: Explanation[] = [];
const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"];

export function useExplanations(documentId: string, enabled: boolean) {
  const queryClient = useQueryClient();
  const { t } = useI18n();
  const { data } = useQuery({
    queryKey: ["explanations", documentId],
    queryFn: () => getApiClient().listExplanations(documentId),
    enabled,
  });
  const refresh = useCallback(
    () => queryClient.invalidateQueries({ queryKey: ["explanations", documentId] }),
    [queryClient, documentId],
  );
  const failed = useCallback(() => Alert.alert(t("lesson.explanations.saveFailed")), [t]);

  async function save(draft: ExplanationDraft): Promise<boolean> {
    try {
      if (draft.id) {
        await getApiClient().updateExplanation(documentId, draft.id, { body: draft.body });
      } else {
        await getApiClient().createExplanation(documentId, {
          block_index: draft.block_index,
          char_offset: draft.char_offset,
          body: draft.body,
        });
      }
      await refresh();
      return true;
    } catch {
      return false;
    }
  }

  async function remove(explanation: Explanation) {
    try {
      await getApiClient().deleteExplanation(documentId, explanation.id);
    } catch {
      failed();
    }
    await refresh();
  }

  async function place(explanation: Explanation, blockIndex: number, charOffset: number) {
    try {
      await getApiClient().updateExplanation(documentId, explanation.id, {
        block_index: blockIndex,
        char_offset: charOffset,
      });
    } catch {
      failed();
    }
    await refresh();
  }

  /** Picks an image from the library and uploads it; its storage path. */
  async function pickImage(): Promise<string | null> {
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (!permission.granted) return null;
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.8,
    });
    if (result.canceled) return null;
    const picked = result.assets[0];
    if (!picked?.mimeType || !IMAGE_TYPES.includes(picked.mimeType)) {
      Alert.alert(t("lesson.explanations.imageType"));
      return null;
    }
    try {
      const blob = await (await fetch(picked.uri)).blob();
      const { storage_path, token } = await getApiClient().requestExplanationImageUploadUrl(
        documentId,
        { mime_type: picked.mimeType, size_bytes: blob.size },
      );
      const { error } = await supabase.storage
        .from("documents")
        .uploadToSignedUrl(storage_path, token, blob, { contentType: picked.mimeType });
      if (error) throw error;
      return storage_path;
    } catch {
      Alert.alert(t("lesson.explanations.imageFailed"));
      return null;
    }
  }

  return { explanations: data ?? NONE, save, remove, place, pickImage };
}

function ExplanationImage({ path }: { path: string }) {
  const styles = useStyles();
  const colors = useThemeColors();
  const { data: url } = useQuery({
    queryKey: ["document-image", path],
    queryFn: async () => {
      const { data, error } = await supabase.storage.from("documents").createSignedUrl(path, 3600);
      if (error) throw error;
      return data.signedUrl;
    },
  });
  if (!url) return <ActivityIndicator color={colors.mutedForeground} />;
  return <Image testID="explanation-image" source={{ uri: url }} style={styles.image} />;
}

function Runs({ runs, scale }: { runs: ExplanationRun[]; scale: number }) {
  const styles = useStyles();
  return (
    <>
      {runs.map((run, i) => (
        <Text key={i} style={run.bold ? [styles.bold, { fontSize: 14 * scale }] : undefined}>
          {run.text}
        </Text>
      ))}
    </>
  );
}

export function ExplanationBody({ body, scale = 1 }: { body: string; scale?: number }) {
  const styles = useStyles();
  const text = [styles.text, { fontSize: 14 * scale, lineHeight: 21 * scale }];
  return (
    <View style={{ gap: 6 * scale }}>
      {parseExplanation(body).map((node, i) => {
        if (node.kind === "image") return <ExplanationImage key={i} path={node.path} />;
        if (node.kind === "bullet") {
          return (
            <Text key={i} style={text}>
              {"•  "}
              <Runs runs={node.runs} scale={scale} />
            </Text>
          );
        }
        return (
          <Text key={i} style={text}>
            <Runs runs={node.runs} scale={scale} />
          </Text>
        );
      })}
    </View>
  );
}

function ExplanationEditor({
  draft,
  scale,
  onSave,
  onCancel,
  onPickImage,
}: {
  draft: ExplanationDraft;
  scale: number;
  onSave: (body: string) => Promise<boolean>;
  onCancel: () => void;
  onPickImage: () => Promise<string | null>;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const [body, setBody] = useState(draft.body);
  const [selection, setSelection] = useState({ start: body.length, end: body.length });
  const [busy, setBusy] = useState(false);

  function bold() {
    const { start, end } = selection;
    setBody(`${body.slice(0, start)}**${body.slice(start, end)}**${body.slice(end)}`);
  }

  function bullet() {
    const lineStart = body.lastIndexOf("\n", selection.start - 1) + 1;
    if (!body.startsWith("- ", lineStart)) {
      setBody(`${body.slice(0, lineStart)}- ${body.slice(lineStart)}`);
    }
  }

  async function addImage() {
    setBusy(true);
    const path = await onPickImage();
    setBusy(false);
    if (path) setBody((current) => withImage(current, path));
  }

  async function save() {
    if (!body.trim()) return;
    setBusy(true);
    const ok = await onSave(body);
    setBusy(false);
    if (!ok) Alert.alert(t("lesson.explanations.saveFailed"));
  }

  const chip = (label: string, onPress: () => void) => (
    <Pressable
      key={label}
      onPress={onPress}
      disabled={busy}
      accessibilityRole="button"
      accessibilityLabel={label}
      style={styles.chip}
    >
      <Text style={styles.chipText}>{label}</Text>
    </Pressable>
  );

  return (
    <View style={{ gap: 6 * scale }} testID="explanation-editor">
      <View style={styles.row}>
        {chip(t("lesson.explanations.bold"), bold)}
        {chip(t("lesson.explanations.bullet"), bullet)}
        {chip(t("lesson.explanations.addImage"), () => void addImage())}
      </View>
      <TextInput
        accessibilityLabel={t("lesson.explanations.open")}
        placeholder={t("lesson.explanations.placeholder")}
        placeholderTextColor={colors.mutedForeground}
        multiline
        value={body}
        onChangeText={setBody}
        onSelectionChange={(event) => setSelection(event.nativeEvent.selection)}
        style={styles.input}
      />
      {busy && <ActivityIndicator color={colors.mutedForeground} />}
      {body.trim() ? <ExplanationBody body={body} scale={scale} /> : null}
      <View style={styles.row}>
        <Pressable
          onPress={() => void save()}
          disabled={busy || !body.trim()}
          accessibilityRole="button"
          accessibilityLabel={t("lesson.explanations.save")}
          style={styles.save}
        >
          <Text style={styles.saveText}>{t("lesson.explanations.save")}</Text>
        </Pressable>
        {chip(t("lesson.explanations.cancel"), onCancel)}
      </View>
    </View>
  );
}

/** The recessed panel under a line: its open explanations, and the editor
 * when an admin is writing one there. */
export function ExplanationPanel({
  panelKey,
  explanations,
  draft,
  isAdmin,
  scale,
  onLayoutHeight,
  onEdit,
  onDelete,
  onSaveDraft,
  onCancelDraft,
  onPickImage,
}: {
  panelKey: string;
  explanations: Explanation[];
  draft: ExplanationDraft | null;
  isAdmin: boolean;
  scale: number;
  onLayoutHeight: (height: number) => void;
  onEdit: (explanation: Explanation) => void;
  onDelete: (explanation: Explanation) => void;
  onSaveDraft: (body: string) => Promise<boolean>;
  onCancelDraft: () => void;
  onPickImage: () => Promise<string | null>;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <View
      testID={`explanation-panel-${panelKey}`}
      accessibilityLabel={t("lesson.explanations.open")}
      onLayout={(event) => onLayoutHeight(event.nativeEvent.layout.height)}
      style={[
        styles.panel,
        {
          marginVertical: 6 * scale,
          paddingHorizontal: 12 * scale,
          paddingVertical: 10 * scale,
          gap: 10 * scale,
          borderRadius: 8 * scale,
        },
      ]}
    >
      {explanations.map((explanation) =>
        draft?.id === explanation.id ? null : (
          <View key={explanation.id}>
            <ExplanationBody body={explanation.body} scale={scale} />
            {isAdmin && (
              <View style={[styles.row, { marginTop: 4 }]}>
                <Pressable
                  onPress={() => onEdit(explanation)}
                  accessibilityRole="button"
                  accessibilityLabel={t("lesson.explanations.edit")}
                >
                  <Text style={styles.action}>{t("lesson.explanations.edit")}</Text>
                </Pressable>
                <Pressable
                  onPress={() =>
                    Alert.alert(t("lesson.explanations.deleteConfirm"), undefined, [
                      { text: t("lesson.explanations.cancel"), style: "cancel" },
                      {
                        text: t("lesson.explanations.delete"),
                        style: "destructive",
                        onPress: () => onDelete(explanation),
                      },
                    ])
                  }
                  accessibilityRole="button"
                  accessibilityLabel={t("lesson.explanations.delete")}
                >
                  <Text style={styles.action}>{t("lesson.explanations.delete")}</Text>
                </Pressable>
              </View>
            )}
          </View>
        ),
      )}
      {draft && (
        <ExplanationEditor
          key={draft.id ?? "new"}
          draft={draft}
          scale={scale}
          onSave={onSaveDraft}
          onCancel={onCancelDraft}
          onPickImage={onPickImage}
        />
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  panel: {
    backgroundColor: colors.recessed,
    // The soft top edge of something set back behind the page.
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  text: { color: colors.foreground, fontWeight: fontWeights.medium },
  bold: { color: colors.foreground, fontWeight: fontWeights.extrabold },
  image: { width: "100%", aspectRatio: 4 / 3, borderRadius: 6 },
  row: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    paddingHorizontal: 8,
    paddingVertical: 3,
    backgroundColor: colors.background,
  },
  chipText: { fontSize: 12, fontWeight: fontWeights.bold, color: colors.foreground },
  input: {
    minHeight: 80,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    padding: 6,
    fontSize: 13,
    color: colors.foreground,
    backgroundColor: colors.background,
    textAlignVertical: "top",
  },
  save: {
    backgroundColor: colors.foreground,
    borderRadius: 6,
    paddingHorizontal: 10,
    paddingVertical: 4,
  },
  saveText: { fontSize: 12, fontWeight: fontWeights.bold, color: colors.background },
  action: { fontSize: 12, fontWeight: fontWeights.bold, color: colors.mutedForeground },
}));
