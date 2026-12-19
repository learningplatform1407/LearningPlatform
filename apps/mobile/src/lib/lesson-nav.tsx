import { lessonNeighbours, type LessonLink } from "@lp/ui";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { Pressable, Text, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { useI18n } from "@/lib/i18n";
import { fontSizes, fontWeights, spacing } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import { ChevronLeftIcon, ChevronRightIcon } from "@/lib/ui/icons";

/** At the end of a lesson: the previous lesson on the left and the next on
 * the right, in book order -- the mobile half of the web's
 * `learn/[id]/lesson-nav.tsx`. Either side is left empty at the ends of the
 * book; a lesson in no book shows nothing. */
export function LessonNav({ documentId }: { documentId: string }) {
  const { t } = useI18n();
  const styles = useStyles();
  // The tree the Library and the contents panel already load.
  const tree = useQuery({
    queryKey: ["question-bank-tree"],
    queryFn: () => getApiClient().getQuestionBankTree(),
  });
  if (!tree.data) return null;
  const { previous, next } = lessonNeighbours(tree.data, documentId);
  if (!previous && !next) return null;

  return (
    <View style={styles.row} accessibilityLabel={t("lesson.lessonNav")}>
      <View style={styles.side}>
        {previous && <NeighbourButton lesson={previous} label={t("lesson.previousLesson")} />}
      </View>
      <View style={styles.side}>
        {next && <NeighbourButton lesson={next} label={t("lesson.nextLesson")} alignEnd />}
      </View>
    </View>
  );
}

function NeighbourButton({
  lesson,
  label,
  alignEnd = false,
}: {
  lesson: LessonLink;
  label: string;
  alignEnd?: boolean;
}) {
  const styles = useStyles();
  const colors = useThemeColors();
  const Chevron = alignEnd ? ChevronRightIcon : ChevronLeftIcon;
  return (
    <Pressable
      accessibilityRole="link"
      accessibilityLabel={`${label}: ${lesson.title}`}
      onPress={() => router.push(`/learn/${lesson.id}`)}
      style={({ pressed }) => [
        styles.button,
        alignEnd && styles.buttonEnd,
        pressed && styles.buttonPressed,
      ]}
    >
      <View style={[styles.labelRow, alignEnd && styles.labelRowEnd]}>
        <Chevron size={14} color={colors.foreground} />
        <Text style={styles.label}>{label}</Text>
      </View>
      <Text numberOfLines={1} style={[styles.title, alignEnd && styles.titleEnd]}>
        {lesson.title}
      </Text>
    </Pressable>
  );
}

const useStyles = makeStyles((colors) => ({
  row: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.xl,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  side: {
    flex: 1,
    minWidth: 0,
  },
  button: {
    gap: 2,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    backgroundColor: colors.background,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  buttonEnd: {
    alignItems: "flex-end",
  },
  buttonPressed: {
    backgroundColor: colors.muted,
  },
  labelRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: 2,
  },
  // The chevron stays on the outside edge: ‹ Previous, Next ›.
  labelRowEnd: {
    flexDirection: "row-reverse",
  },
  label: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  title: {
    fontSize: fontSizes.xs,
    color: colors.mutedForeground,
  },
  titleEnd: {
    textAlign: "right",
  },
}));
