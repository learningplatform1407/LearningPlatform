import type { FeedCategory, FeedPost } from "@lp/contracts";
import {
  FEED_IMAGES_BUCKET,
  FEED_PAGE_SIZE,
  MAX_FEED_IMAGE_BYTES,
  formatPostDate,
  type Translator,
  isAllowedFeedImageType,
  splitLinkifiedBody,
} from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import * as ImagePicker from "expo-image-picker";
import * as WebBrowser from "expo-web-browser";
import { Fragment, useState } from "react";
import { ActivityIndicator, FlatList, Pressable, Text, TextInput, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { supabase } from "@/lib/supabase";
import { fontSizes, fontWeights, lineHeight, radii, spacing } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import { ConfirmDialog } from "@/lib/ui/confirm-dialog";
import { ScreenHeader } from "@/lib/ui/primitives";
import { useI18n } from "@/lib/i18n";
import { useTabBarSpace } from "@/lib/ui/layout";

function imageUrl(imagePath: string): string {
  // A synchronous string concat against a public bucket -- no network call
  // and no expiry, unlike the signed URLs the documents bucket needs.
  return supabase.storage.from(FEED_IMAGES_BUCKET).getPublicUrl(imagePath).data.publicUrl;
}

/** The body with bare URLs made tappable.
 *
 * There is no `link_url` column -- a URL belongs in the text the author is
 * already writing -- so this is what makes a pasted livestream or Instagram
 * link usable. What counts as a link is decided by `splitLinkifiedBody` in
 * @lp/ui, shared with web so the http(s)-only rule has one home. Opened in
 * the in-app browser rather than handed to Linking.openURL, so an unexpected
 * target cannot hand off to another app. */
function LinkifiedBody({ body }: { body: string }) {
  const styles = useStyles();
  return (
    <Text style={styles.body}>
      {splitLinkifiedBody(body).map((segment, index) =>
        segment.href === undefined ? (
          <Fragment key={index}>{segment.text}</Fragment>
        ) : (
          <Text
            key={index}
            style={styles.link}
            accessibilityRole="link"
            onPress={() => {
              void WebBrowser.openBrowserAsync(segment.href!);
            }}
          >
            {segment.text}
          </Text>
        ),
      )}
    </Text>
  );
}

/** Upload-on-submit, not upload-on-pick: abandoning the composer uploads
 * nothing, which removes the largest source of orphaned objects. */
async function uploadImage(
  t: Translator["t"],
  asset: ImagePicker.ImagePickerAsset,
): Promise<string> {
  // Checked, not cast. iOS commonly hands back image/heic, and a cast would
  // hide that from the type checker only for FastAPI's Literal to reject it --
  // surfacing as "API request failed with status 422" after the user has
  // already waited on the fetch below. The bucket's allowed_mime_types would
  // refuse it too.
  if (!isAllowedFeedImageType(asset.mimeType)) {
    throw new Error(t("feed.pickImageType"));
  }
  const mimeType = asset.mimeType;

  // The picker hands back a uri, never bytes -- same step every upload in
  // this app takes (see profile.tsx).
  const blob = await (await fetch(asset.uri)).blob();

  // blob.size, not asset.fileSize: the latter describes the original file
  // while `quality: 0.8` means we upload a re-encode, so the two disagree --
  // and on Android fileSize is frequently undefined, which also made the
  // pick-time guard a no-op. Measuring the bytes we are about to send is what
  // makes this error match the bucket's hard file_size_limit.
  if (blob.size > MAX_FEED_IMAGE_BYTES) {
    throw new Error(t("feed.imageTooLarge"));
  }

  const { storage_path, token } = await getApiClient().requestFeedImageUploadUrl({
    mime_type: mimeType,
    size_bytes: blob.size,
  });
  const { error } = await supabase.storage
    .from(FEED_IMAGES_BUCKET)
    .uploadToSignedUrl(storage_path, token, blob, { contentType: mimeType });
  if (error) throw error;
  return storage_path;
}

function Composer() {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [title, setTitle] = useState("");
  const [body, setBody] = useState("");
  const [category, setCategory] = useState<FeedCategory>("news");
  const [asset, setAsset] = useState<ImagePicker.ImagePickerAsset | null>(null);
  // The key of an upload that already landed. If createFeedPost then fails,
  // pressing Post again must reuse it rather than minting a second object --
  // a public bucket with no sweeper would otherwise collect one orphan per
  // retry. Cleared whenever the pick changes.
  const [uploadedPath, setUploadedPath] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const createMutation = useMutation({
    mutationFn: async () => {
      let imagePath = uploadedPath;
      if (asset && imagePath === null) {
        imagePath = await uploadImage(t, asset);
        setUploadedPath(imagePath);
      }
      return getApiClient().createFeedPost({
        title: title.trim(),
        body: body.trim(),
        category,
        image_path: imagePath,
      });
    },
    onSuccess: () => {
      setTitle("");
      setBody("");
      setCategory("news");
      setAsset(null);
      setUploadedPath(null);
      setError(null);
      queryClient.invalidateQueries({ queryKey: ["feed"] });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : t("feed.postFailed"));
    },
  });

  async function handlePickImage() {
    setError(null);
    // Required before the library opens, or the picker silently returns
    // nothing on a device that has not been asked yet.
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (permission.status !== "granted") {
      setError(t("feed.photoPermission"));
      return;
    }

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.8,
    });
    if (result.canceled) return;

    const picked = result.assets[0];
    if (!picked) return;
    // Optimistic only: fileSize is often undefined on Android, and describes
    // the pre-re-encode file when present. uploadImage re-checks blob.size,
    // which is the number that actually matters -- this just saves the user a
    // round trip when the picker does tell us.
    if (picked.fileSize && picked.fileSize > MAX_FEED_IMAGE_BYTES) {
      setError(t("feed.imageTooLarge"));
      return;
    }
    if (!isAllowedFeedImageType(picked.mimeType)) {
      setError(t("feed.pickImageType"));
      return;
    }
    setAsset(picked);
    setUploadedPath(null);
  }

  const canPost = title.trim().length > 0 && body.trim().length > 0;
  const isPending = createMutation.isPending;

  return (
    <View style={styles.composer}>
      <Text style={styles.composerTitle}>{t("feed.newAnnouncement")}</Text>

      <Text style={styles.label}>{t("feed.postTitle")}</Text>
      <TextInput
        style={styles.input}
        value={title}
        onChangeText={setTitle}
        editable={!isPending}
        placeholder={t("feed.titlePlaceholder")}
        placeholderTextColor={colors.mutedForeground}
        accessibilityLabel={t("feed.postTitle")}
      />

      <Text style={styles.label}>{t("feed.body")}</Text>
      <TextInput
        style={[styles.input, styles.bodyInput]}
        value={body}
        onChangeText={setBody}
        editable={!isPending}
        multiline
        placeholder={t("feed.bodyPlaceholderMobile")}
        placeholderTextColor={colors.mutedForeground}
        accessibilityLabel={t("feed.body")}
      />

      <Text style={styles.label}>{t("feed.category")}</Text>
      <View style={styles.segmented}>
        {(["news", "media"] as const).map((value) => {
          const selected = category === value;
          return (
            <Pressable
              key={value}
              onPress={() => setCategory(value)}
              disabled={isPending}
              accessibilityRole="button"
              accessibilityState={{ selected }}
              style={[styles.segment, selected && styles.segmentSelected]}
            >
              <Text style={[styles.segmentText, selected && styles.segmentTextSelected]}>
                {t(`feed.categories.${value}`)}
              </Text>
            </Pressable>
          );
        })}
      </View>

      <Pressable
        onPress={() => void handlePickImage()}
        disabled={isPending}
        accessibilityRole="button"
        style={styles.secondaryButton}
      >
        <Text style={styles.secondaryButtonText}>
          {asset ? t("feed.changePicture") : t("feed.addPicture")}
        </Text>
      </Pressable>

      {asset ? (
        <View style={styles.previewRow}>
          <Image source={{ uri: asset.uri }} style={styles.preview} contentFit="cover" />
          <Pressable
            onPress={() => {
              setAsset(null);
              setUploadedPath(null);
            }}
            disabled={isPending}
            accessibilityRole="button"
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText}>{t("feed.removePicture")}</Text>
          </Pressable>
        </View>
      ) : null}

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      <Pressable
        onPress={() => createMutation.mutate()}
        disabled={!canPost || isPending}
        accessibilityRole="button"
        style={[styles.primaryButton, (!canPost || isPending) && styles.buttonDisabled]}
      >
        {isPending ? (
          <ActivityIndicator color={colors.primaryForeground} />
        ) : (
          <Text style={styles.primaryButtonText}>{t("feed.post")}</Text>
        )}
      </Pressable>
    </View>
  );
}

function PostCard({ post }: { post: FeedPost }) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const queryClient = useQueryClient();
  const [isEditing, setIsEditing] = useState(false);
  const [title, setTitle] = useState(post.title);
  const [body, setBody] = useState(post.body);
  const [error, setError] = useState<string | null>(null);

  // Re-seed the form from refetched data (same pattern as profile.tsx and the
  // web card). Without this the card keeps whatever the post said when it
  // mounted, so opening Edit after another admin's correction landed would
  // offer the pre-correction text and Save would quietly overwrite them.
  // Skipped while editing, so a refetch cannot yank text out mid-sentence.
  const [syncedFrom, setSyncedFrom] = useState<FeedPost>(post);
  if (post !== syncedFrom && !isEditing) {
    setTitle(post.title);
    setBody(post.body);
    setSyncedFrom(post);
  }

  // Picture edits, kept out of the text state because this is the one field
  // where "left alone" and "cleared" are different requests. Without these the
  // server's replace and clear branches had no caller at all: an announcement
  // published with the wrong photo could only be fixed by deleting it.
  const [replacement, setReplacement] = useState<ImagePicker.ImagePickerAsset | null>(null);
  const [removeImage, setRemoveImage] = useState(false);

  function resetImageEdits() {
    setReplacement(null);
    setRemoveImage(false);
  }

  const updateMutation = useMutation({
    mutationFn: async () => {
      // Three cases, which the server tells apart by whether the key is
      // present at all: a new pick uploads and sends its path, an explicit
      // removal sends null, and anything else omits the field.
      let imagePatch: { image_path?: string | null } = {};
      if (replacement) imagePatch = { image_path: await uploadImage(t, replacement) };
      else if (removeImage) imagePatch = { image_path: null };

      return getApiClient().updateFeedPost(post.id, {
        title: title.trim(),
        body: body.trim(),
        ...imagePatch,
      });
    },
    onSuccess: () => {
      setIsEditing(false);
      resetImageEdits();
      setError(null);
      queryClient.invalidateQueries({ queryKey: ["feed"] });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : t("feed.saveFailed"));
    },
  });

  async function handleReplaceImage() {
    setError(null);
    const permission = await ImagePicker.requestMediaLibraryPermissionsAsync();
    if (permission.status !== "granted") {
      setError(t("feed.photoPermission"));
      return;
    }
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ["images"],
      quality: 0.8,
    });
    if (result.canceled) return;
    const picked = result.assets[0];
    if (!picked) return;
    if (!isAllowedFeedImageType(picked.mimeType)) {
      setError(t("feed.pickImageType"));
      return;
    }
    setReplacement(picked);
    // Picking a new file supersedes a pending removal.
    setRemoveImage(false);
  }

  const deleteMutation = useMutation({
    mutationFn: () => getApiClient().deleteFeedPost(post.id),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["feed"] });
    },
    onError: (err) => {
      setError(err instanceof Error ? err.message : t("feed.deleteFailed"));
    },
  });

  const isBusy = updateMutation.isPending || deleteMutation.isPending;

  const [confirmingDelete, setConfirmingDelete] = useState(false);

  function confirmDelete() {
    setConfirmingDelete(true);
  }

  if (isEditing) {
    return (
      <View style={styles.card}>
        <Text style={styles.label}>{t("feed.postTitle")}</Text>
        <TextInput
          style={styles.input}
          value={title}
          onChangeText={setTitle}
          editable={!isBusy}
          accessibilityLabel={t("feed.editTitle")}
        />
        <Text style={styles.label}>{t("feed.body")}</Text>
        <TextInput
          style={[styles.input, styles.bodyInput]}
          value={body}
          onChangeText={setBody}
          editable={!isBusy}
          multiline
          accessibilityLabel={t("feed.editBody")}
        />

        {replacement ? (
          <View style={styles.previewRow}>
            <Image source={{ uri: replacement.uri }} style={styles.preview} contentFit="cover" />
            <Pressable
              onPress={resetImageEdits}
              disabled={isBusy}
              accessibilityRole="button"
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonText}>{t("feed.undo")}</Text>
            </Pressable>
          </View>
        ) : removeImage ? (
          <View style={styles.previewRow}>
            <Text style={styles.bylineMeta}>{t("feed.pictureWillBeRemoved")}</Text>
            <Pressable
              onPress={resetImageEdits}
              disabled={isBusy}
              accessibilityRole="button"
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonText}>{t("feed.keepIt")}</Text>
            </Pressable>
          </View>
        ) : null}

        <View style={styles.actions}>
          <Pressable
            onPress={() => void handleReplaceImage()}
            disabled={isBusy}
            accessibilityRole="button"
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText}>
              {post.image_path ? t("feed.replacePictureShort") : t("feed.addPicture")}
            </Text>
          </Pressable>
          {post.image_path && !removeImage && !replacement ? (
            <Pressable
              onPress={() => setRemoveImage(true)}
              disabled={isBusy}
              accessibilityRole="button"
              style={styles.secondaryButton}
            >
              <Text style={styles.dangerButtonText}>{t("feed.removePicture")}</Text>
            </Pressable>
          ) : null}
        </View>

        {error ? (
          <Text accessibilityRole="alert" style={styles.error}>
            {error}
          </Text>
        ) : null}
        <View style={styles.actions}>
          <Pressable
            onPress={() => updateMutation.mutate()}
            disabled={isBusy || title.trim().length === 0 || body.trim().length === 0}
            accessibilityRole="button"
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>
              {updateMutation.isPending ? t("feed.saving") : t("common.save")}
            </Text>
          </Pressable>
          <Pressable
            onPress={() => {
              setTitle(post.title);
              setBody(post.body);
              resetImageEdits();
              setIsEditing(false);
              setError(null);
            }}
            disabled={isBusy}
            accessibilityRole="button"
            style={styles.secondaryButton}
          >
            <Text style={styles.secondaryButtonText}>{t("common.cancel")}</Text>
          </Pressable>
        </View>
      </View>
    );
  }

  return (
    <View style={styles.card}>
      <Text style={styles.postTitle}>{post.title}</Text>
      <View style={styles.byline}>
        {post.author?.avatar_url ? (
          <Image
            source={{ uri: post.author.avatar_url }}
            style={styles.avatar}
            contentFit="cover"
            accessibilityIgnoresInvertColors
          />
        ) : null}
        {/* `author` is null once the authoring admin's profile is deleted --
            the announcement outlives them by design, so this falls back
            rather than hiding the post. */}
        <Text style={styles.authorName}>{post.author?.display_name ?? t("feed.staff")}</Text>
        <Text style={styles.bylineMeta}>· {formatPostDate(post.published_at, language)}</Text>
        {post.updated_at !== post.created_at ? (
          <Text style={styles.bylineMeta}>· {t("feed.edited")}</Text>
        ) : null}
        <View style={styles.chip}>
          <Text style={styles.chipText}>{t(`feed.categories.${post.category}`)}</Text>
        </View>
      </View>

      <LinkifiedBody body={post.body} />

      {post.image_path ? (
        // expo-image rather than RN's Image: a scrolling list of remote
        // photos is the case RN's has no disk cache for, so every mount
        // would re-download on a student's data plan.
        <Image
          source={{ uri: imageUrl(post.image_path) }}
          style={styles.postImage}
          contentFit="cover"
          accessibilityIgnoresInvertColors
        />
      ) : null}

      {error ? (
        <Text accessibilityRole="alert" style={styles.error}>
          {error}
        </Text>
      ) : null}

      {/* Gated on the server's flags, never on the caller's own role:
          re-deriving a permission client-side is the bug ad08d02 fixed on
          flashcards. Here they are role-based, so every admin sees these on
          every post including other people's. */}
      {post.can_edit || post.can_delete ? (
        <View style={styles.actions}>
          {post.can_edit ? (
            <Pressable
              onPress={() => setIsEditing(true)}
              disabled={isBusy}
              accessibilityRole="button"
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonText}>{t("feed.edit")}</Text>
            </Pressable>
          ) : null}
          {post.can_delete ? (
            <Pressable
              onPress={confirmDelete}
              disabled={isBusy}
              accessibilityRole="button"
              style={styles.secondaryButton}
            >
              <Text style={styles.dangerButtonText}>
                {deleteMutation.isPending ? t("feed.deleting") : t("common.delete")}
              </Text>
            </Pressable>
          ) : null}
        </View>
      ) : null}
      <ConfirmDialog
        visible={confirmingDelete}
        title={t("feed.confirmDeleteTitle")}
        message={t("feed.cannotBeUndone")}
        confirmLabel={t("common.delete")}
        destructive
        onCancel={() => setConfirmingDelete(false)}
        onConfirm={() => {
          setConfirmingDelete(false);
          deleteMutation.mutate();
        }}
      />
    </View>
  );
}

export default function FeedScreen() {
  const { t } = useI18n();
  const styles = useStyles();
  const tabBarSpace = useTabBarSpace();
  const me = useQuery({ queryKey: ["me"], queryFn: () => getApiClient().getMe() });
  const feed = useQuery({
    queryKey: ["feed"],
    queryFn: () => getApiClient().listFeed({ limit: FEED_PAGE_SIZE }),
  });

  if (me.isPending || feed.isPending) {
    return (
      <View style={styles.centered}>
        <Text style={styles.loading}>{t("common.loading")}</Text>
      </View>
    );
  }

  if (feed.isError) {
    return (
      <View style={styles.centered}>
        <Text accessibilityRole="alert" style={styles.error}>
          {t("feed.loadFailed", { message: (feed.error as Error).message })}
        </Text>
      </View>
    );
  }

  // Handled explicitly rather than falling through to `me.data?.role`, which
  // would be undefined and silently render an admin the read-only view -- no
  // composer, no actions and no explanation.
  if (me.isError) {
    return (
      <View style={styles.centered}>
        <Text accessibilityRole="alert" style={styles.error}>
          {t("feed.profileFailed", { message: (me.error as Error).message })}
        </Text>
      </View>
    );
  }

  const isAdmin = me.data?.role === "admin";

  return (
    <FlatList
      style={styles.list}
      contentContainerStyle={[styles.listContent, { paddingBottom: spacing.xl + tabBarSpace }]}
      // The composer lives in this list's header, and a VirtualizedList
      // defaults to keyboardShouldPersistTaps="never" -- which means the first
      // tap on Post (or Add a picture, or a category) while the keyboard is up
      // only dismisses the keyboard and never reaches the handler. This is the
      // first FlatList in the app to host a form, so there was no existing
      // screen to copy the fix from, and `fireEvent.press` in the suite
      // bypasses the keyboard entirely so the tests cannot catch it either.
      keyboardShouldPersistTaps="handled"
      data={feed.data ?? []}
      keyExtractor={(post) => post.id}
      ListHeaderComponent={
        <View>
          <ScreenHeader kicker={t("feed.kicker")} title={t("feed.title")} />
          {isAdmin ? <Composer /> : null}
        </View>
      }
      ListEmptyComponent={<Text style={styles.empty}>{t("feed.empty")}</Text>}
      // No "Load more" yet (FEED-9), so a full page means older announcements
      // exist that this screen cannot reach. Saying so beats a list that just
      // ends and reads as the whole history.
      ListFooterComponent={
        (feed.data ?? []).length >= FEED_PAGE_SIZE ? (
          <Text style={styles.empty}>{t("feed.showingRecent", { count: FEED_PAGE_SIZE })}</Text>
        ) : undefined
      }
      renderItem={({ item }) => <PostCard post={item} />}
    />
  );
}

const useStyles = makeStyles((colors) => ({
  list: { flex: 1, backgroundColor: colors.background },
  listContent: { padding: spacing.xl, gap: spacing.lg },
  centered: { flex: 1, justifyContent: "center", padding: spacing.xl },
  loading: { fontSize: fontSizes.sm, color: colors.mutedForeground },
  empty: { fontSize: fontSizes.sm, color: colors.mutedForeground },
  error: { fontSize: fontSizes.sm, color: colors.danger },
  composer: {
    marginTop: spacing.lg,
    gap: spacing.sm,
    padding: spacing.md,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
  },
  composerTitle: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.semibold,
    color: colors.foreground,
  },
  label: {
    marginTop: spacing.xs,
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.medium,
    color: colors.foreground,
  },
  input: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingHorizontal: 12,
    paddingVertical: 9,
    fontSize: 15,
    color: colors.foreground,
    backgroundColor: colors.background,
  },
  bodyInput: { minHeight: 96, textAlignVertical: "top" },
  segmented: { flexDirection: "row", gap: spacing.sm },
  segment: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
  },
  segmentSelected: { backgroundColor: colors.primary, borderColor: colors.primary },
  segmentText: { fontSize: fontSizes.sm, color: colors.foreground },
  segmentTextSelected: { color: colors.primaryForeground, fontWeight: fontWeights.medium },
  primaryButton: {
    marginTop: spacing.sm,
    alignItems: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: 10,
    backgroundColor: colors.primary,
  },
  primaryButtonText: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.medium,
    color: colors.primaryForeground,
  },
  secondaryButton: {
    marginTop: spacing.sm,
    alignItems: "center",
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
  },
  secondaryButtonText: { fontSize: fontSizes.sm, color: colors.foreground },
  dangerButtonText: { fontSize: fontSizes.sm, color: colors.danger },
  buttonDisabled: { opacity: 0.5 },
  previewRow: { flexDirection: "row", alignItems: "flex-start", gap: spacing.sm },
  preview: { width: 96, height: 96, borderRadius: radii.md },
  card: {
    padding: spacing.md,
    borderWidth: 0,
    borderRadius: 0,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    paddingHorizontal: 0,
  },
  postTitle: {
    fontSize: fontSizes.lg,
    lineHeight: lineHeight(fontSizes.lg, "tight"),
    fontWeight: fontWeights.semibold,
    color: colors.foreground,
  },
  byline: {
    marginTop: spacing.xs,
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.xs,
  },
  // 24px round, matching the web byline's `size-6 rounded-full`.
  avatar: { width: 24, height: 24, borderRadius: 12 },
  authorName: {
    fontSize: fontSizes.xs,
    fontWeight: fontWeights.medium,
    color: colors.foreground,
  },
  bylineMeta: { fontSize: fontSizes.xs, color: colors.mutedForeground },
  chip: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radii.full,
    backgroundColor: colors.muted,
  },
  chipText: { fontSize: fontSizes.xs, color: colors.mutedForeground },
  body: {
    marginTop: spacing.sm,
    fontSize: fontSizes.sm,
    lineHeight: lineHeight(fontSizes.sm, "relaxed"),
    color: colors.foreground,
  },
  link: { color: colors.primary, textDecorationLine: "underline" },
  postImage: {
    marginTop: spacing.md,
    width: "100%",
    aspectRatio: 4 / 3,
    borderRadius: radii.md,
  },
  actions: { flexDirection: "row", gap: spacing.sm },
}));
