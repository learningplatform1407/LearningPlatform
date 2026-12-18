import type { FlashcardSummaryResponse } from "@lp/contracts";
import { useQuery } from "@tanstack/react-query";
import { router } from "expo-router";
import { Pressable, ScrollView, Text, View } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { ExpandableRow } from "@/lib/expandable-row";
import { fontSizes, fontWeights, spacing } from "@/lib/theme";
import { makeStyles } from "@/lib/theme-context";
import { ScreenHeader, Tag } from "@/lib/ui/primitives";
import { useI18n } from "@/lib/i18n";
import { useTabBarSpace } from "@/lib/ui/layout";

// Derived from the response type rather than exporting four more schemas
// from @lp/validation — the tree only ever arrives as part of the whole.
// Mirrors apps/web/src/app/(app)/learn/flashcards/page.tsx.
type SummaryBook = FlashcardSummaryResponse["books"][number];
type SummaryChapter = SummaryBook["chapters"][number];
type SummarySubChapter = SummaryChapter["sub_chapters"][number];
type SummaryLesson = SummarySubChapter["lessons"][number];

/** Due and new are reported separately, never summed: a card nobody has
 * opened yet is not overdue, and conflating them would make a freshly
 * imported deck look like a backlog. */
function CountBadges({ dueCount, newCount }: { dueCount: number; newCount: number }) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <View style={styles.badges}>
      <Tag active={dueCount > 0}>{t("study.due", { count: dueCount })}</Tag>
      <Tag>{t("study.new", { count: newCount })}</Tag>
    </View>
  );
}

function LessonRow({ lesson }: { lesson: SummaryLesson }) {
  const styles = useStyles();
  return (
    <Pressable
      style={styles.lessonRow}
      onPress={() => router.push(`/learn/${lesson.id}?tab=flashcards`)}
      accessibilityRole="button"
    >
      <Text style={styles.rowTitle}>{lesson.title}</Text>
      <CountBadges dueCount={lesson.due_count} newCount={lesson.new_count} />
    </Pressable>
  );
}

function SubChapterRow({ subChapter }: { subChapter: SummarySubChapter }) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <ExpandableRow
      title={subChapter.title}
      badge={<CountBadges dueCount={subChapter.due_count} newCount={subChapter.new_count} />}
    >
      {subChapter.lessons.length === 0 ? (
        <Text style={styles.hint}>{t("bank.noLessons")}</Text>
      ) : (
        <View style={styles.list}>
          {subChapter.lessons.map((lesson) => (
            <LessonRow key={lesson.id} lesson={lesson} />
          ))}
        </View>
      )}
    </ExpandableRow>
  );
}

function ChapterRow({ chapter }: { chapter: SummaryChapter }) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <ExpandableRow
      title={chapter.title}
      badge={<CountBadges dueCount={chapter.due_count} newCount={chapter.new_count} />}
    >
      {chapter.sub_chapters.length === 0 ? (
        <Text style={styles.hint}>{t("bank.noSubChapters")}</Text>
      ) : (
        <View style={styles.list}>
          {chapter.sub_chapters.map((subChapter) => (
            <SubChapterRow key={subChapter.id} subChapter={subChapter} />
          ))}
        </View>
      )}
    </ExpandableRow>
  );
}

function BookRow({ book }: { book: SummaryBook }) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <ExpandableRow
      title={book.title}
      badge={<CountBadges dueCount={book.due_count} newCount={book.new_count} />}
    >
      {book.chapters.length === 0 ? (
        <Text style={styles.hint}>{t("bank.noChapters")}</Text>
      ) : (
        <View style={styles.list}>
          {book.chapters.map((chapter) => (
            <ChapterRow key={chapter.id} chapter={chapter} />
          ))}
        </View>
      )}
    </ExpandableRow>
  );
}

export default function FlashcardsScreen() {
  const { t } = useI18n();
  const styles = useStyles();
  const tabBarSpace = useTabBarSpace();
  const { data, isPending, isError } = useQuery({
    // Under the "flashcards" namespace on purpose: the lesson runner
    // invalidates that whole prefix after a grade or an exclusion, and these
    // counts are derived from exactly those writes. A sibling key like
    // ["flashcard-summary"] does *not* prefix-match, which left the hub
    // showing a stale backlog after studying — and unlike web there is no
    // window-focus refetch here to eventually cover it up.
    queryKey: ["flashcards", "summary"],
    queryFn: () => getApiClient().getFlashcardSummary(),
  });

  if (isPending) {
    return (
      <View style={styles.container}>
        <Text style={styles.hint}>{t("common.loading")}</Text>
      </View>
    );
  }

  if (isError) {
    return (
      <View style={styles.container}>
        <Text style={styles.error}>{t("study.flashcardsLoadFailed")}</Text>
      </View>
    );
  }

  const uncategorizedDue = data.uncategorized_lessons.reduce(
    (sum, lesson) => sum + lesson.due_count,
    0,
  );
  const uncategorizedNew = data.uncategorized_lessons.reduce(
    (sum, lesson) => sum + lesson.new_count,
    0,
  );
  const totalDue = data.books.reduce((sum, book) => sum + book.due_count, 0) + uncategorizedDue;
  const totalNew = data.books.reduce((sum, book) => sum + book.new_count, 0) + uncategorizedNew;

  return (
    <ScrollView
      style={styles.container}
      contentContainerStyle={[styles.content, { paddingBottom: spacing.xl + tabBarSpace }]}
    >
      <ScreenHeader kicker={t("nav.learn")} title={t("study.flashcards")} />
      <Text style={styles.hint}>
        {t("study.cardsDueToday", { count: totalDue, new: totalNew })}
      </Text>

      {data.books.length === 0 && data.uncategorized_lessons.length === 0 ? (
        <Text style={styles.hint}>{t("book.noLessons")}</Text>
      ) : (
        <View style={styles.list}>
          {data.books.map((book) => (
            <BookRow key={book.id} book={book} />
          ))}
          {data.uncategorized_lessons.length > 0 && (
            <ExpandableRow
              title={t("library.uncategorized")}
              badge={<CountBadges dueCount={uncategorizedDue} newCount={uncategorizedNew} />}
            >
              <View style={styles.list}>
                {data.uncategorized_lessons.map((lesson) => (
                  <LessonRow key={lesson.id} lesson={lesson} />
                ))}
              </View>
            </ExpandableRow>
          )}
        </View>
      )}
    </ScrollView>
  );
}

const useStyles = makeStyles((colors) => ({
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    padding: spacing.xl,
    gap: spacing.lg,
  },
  list: {
    gap: spacing.xs,
  },
  lessonRow: {
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
  },
  rowTitle: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.medium,
    color: colors.foreground,
  },
  badges: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  hint: {
    fontSize: fontSizes.sm,
    color: colors.mutedForeground,
  },
  error: {
    color: colors.danger,
    fontSize: fontSizes.sm,
  },
}));
