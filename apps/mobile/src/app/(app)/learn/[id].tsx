import type {
  Annotation,
  AnnotationCreateRequest,
  ClozeRating,
  DocumentResponse,
  Flashcard,
  FlashcardCard,
  FlashcardScope,
  FlashcardScopeFilter,
  ReviewRating,
  TextStroke,
} from "@lp/contracts";
import {
  ANNOTATION_UNDO_LIMIT,
  HIGHLIGHT_COLOR_NAMES,
  clearHighlightRange,
  clozeGap,
  describeInterval,
  findQuote,
  sentenceAround,
  formatInterval,
  highlightIndex,
  pageColors,
  pushAnnotationUndo,
  recreateRequest,
  splitSegmentsAt,
  wordEndAfter,
  PEN_SIZES,
  PEN_SIZE_SCALE,
  type AnnotationUndoOp,
  type PenSize,
} from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { createContext, useCallback, useContext, useMemo, useRef, useState } from "react";
import {
  ActivityIndicator,
  Alert,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type ScrollViewInstance,
} from "react-native";

import { getApiClient } from "@/lib/api-client";
import { letterAtPoint, type LetterSpan, type TextLine } from "@/lib/text-letters";
import {
  SheetBlock,
  sheetBody,
  sheetHeading,
  TextSheet,
  useReportLines,
  useSheetParagraph,
  useSheetScale,
  useTextInk,
} from "@/lib/text-sheet";
import { useExplanations } from "@/lib/explanations";
import {
  NewEntryButtons,
  NotebookEntryEditor,
  NotebookEntryList,
} from "@/lib/notebook-entry-editor";
import { Overlay } from "@/lib/overlay";
import { PdfLessonView } from "@/lib/pdf-lesson-view";
import { PdfReader, type PdfReaderHandle } from "@/lib/pdf-reader";
import { QuestionBankList, type SeeInLesson } from "@/lib/question-bank-list";
import { supabase } from "@/lib/supabase";
import { useTabSwipe } from "@/lib/use-tab-swipe";
import { fontSizes, fontWeights, lineHeight, shadows, spacing } from "@/lib/theme";
import { spliceAnnotations, spliceClozeSpans } from "@/lib/text-offset";
import { makeStyles, useThemeColors, type ThemeColors } from "@/lib/theme-context";
import {
  ArrowLeftIcon,
  BulbIcon,
  BulbOffIcon,
  CardsIcon,
  ChevronRightIcon,
  EraserIcon,
  NoteIcon,
  PenIcon,
  SparkleIcon,
  UndoIcon,
} from "@/lib/ui/icons";
import { NotchTabs } from "@/lib/ui/notch-tabs";
import { Dot, SegmentedSwitch } from "@/lib/ui/primitives";
import { useI18n } from "@/lib/i18n";
import { LessonPlanFooter } from "@/lib/learning-plan";
import { LessonNav } from "@/lib/lesson-nav";

function ExtractedImage({ path }: { path: string }) {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const {
    data: url,
    isPending,
    isError,
  } = useQuery({
    queryKey: ["document-image", path],
    queryFn: async () => {
      const { data, error } = await supabase.storage.from("documents").createSignedUrl(path, 3600);
      if (error) throw error;
      return data.signedUrl;
    },
  });

  if (isPending) {
    return (
      <View style={styles.imagePlaceholder}>
        <ActivityIndicator color={colors.mutedForeground} />
      </View>
    );
  }
  if (isError || !url) {
    return (
      <View style={styles.imagePlaceholder}>
        <Text style={styles.error}>{t("lesson.imageFailed")}</Text>
      </View>
    );
  }
  return (
    <Image
      testID="extracted-image"
      source={{ uri: url }}
      style={styles.image}
      resizeMode="contain"
    />
  );
}

/** Cuts text segments further wherever a source passage starts or ends,
 * marking the pieces inside one -- quiz sources paint over highlights. */
function splitBySources<T extends { text: string }>(
  segments: T[],
  sources: { start: number; end: number }[],
): (T & { source: boolean })[] {
  const out: (T & { source: boolean })[] = [];
  let at = 0;
  for (const segment of segments) {
    const start = at;
    const end = at + segment.text.length;
    at = end;
    const cuts = new Set([start, end]);
    for (const source of sources) {
      if (source.start > start && source.start < end) cuts.add(source.start);
      if (source.end > start && source.end < end) cuts.add(source.end);
    }
    const points = [...cuts].sort((a, b) => a - b);
    for (let i = 0; i < points.length - 1; i += 1) {
      const from = points[i]!;
      const to = points[i + 1]!;
      out.push({
        ...segment,
        text: segment.text.slice(from - start, to - start),
        source: sources.some((source) => from >= source.start && to <= source.end),
      });
    }
  }
  return out;
}

/** A heading on the Text sheet, in the sheet's fixed type. */
function SheetHeading({ text, first }: { text: string; first: boolean }) {
  const styles = useStyles();
  const scale = useSheetScale() ?? 1;
  return <Text style={[styles.heading, sheetHeading(scale, first)]}>{text}</Text>;
}

function AnnotatedParagraph({
  text,
  blockIndex,
  annotations,
  sources = [],
  onLongPress,
  onOpenNote,
  onLayoutY,
}: {
  text: string;
  blockIndex: number;
  annotations: Annotation[];
  /** Quiz-source passages in this paragraph ("See in lesson"). */
  sources?: { start: number; end: number }[];
  onLongPress: () => void;
  onOpenNote: (note: Annotation) => void;
  /** Where the paragraph sits in the scroll content, for jumping to it. */
  onLayoutY?: (y: number) => void;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const body = useScaledBody();
  const sheet = useSheetScale();
  const sheetParagraph = useSheetParagraph(blockIndex);
  const split = sheetParagraph?.split ?? null;
  // Each part's measured lines, for finding the letter a pick lands on.
  const partLines = useRef<TextLine[][]>([]);
  const blockAnnotations = annotations.filter((a) => a.block_index === blockIndex);
  // Notes anchored to a passage draw on the passage, with their marker right
  // after it (see below). Only a note with no offsets belongs to the whole
  // block, and those -- the ones made before notes could be anchored, and
  // the ones made from the long-press menu -- still get a badge at the end,
  // exactly as apps/web/src/app/(app)/learn/[id]/text-lesson-view.tsx does.
  const blockNotes = blockAnnotations.filter(
    (a) => a.type === "margin_note" && a.start_offset === null,
  );

  // The paragraph's anchored notes, read on their own rather than taken from
  // whichever annotation won a segment.
  //
  // `spliceAnnotations` picks one winner per sub-range ("most recent paints
  // over"), so a highlight drawn across a note would otherwise hide the note
  // *and* its marker -- and on a phone that makes the note unreachable, since
  // the notes panel lists notebook entries, not a lesson's margin notes. The
  // note's underline and the highlight's fill both apply instead.
  const rangeNotes = blockAnnotations.filter(
    (a): a is Annotation & { start_offset: number; end_offset: number } =>
      a.type === "margin_note" && a.start_offset !== null && a.end_offset !== null,
  );

  // A marker goes after the word its note stops in, not at the exact letter
  // the drag ended on -- a bubble in the middle of a word breaks the word in
  // two (`wordEndAfter`). Those offsets are rarely an annotation boundary, so
  // the runs are cut there as well; without that the marker would have no
  // segment to follow and would fall to the end of the paragraph.
  const markerOffset = (note: Annotation) => wordEndAfter(text, note.end_offset ?? 0);
  const segments = splitSegmentsAt(
    splitBySources(spliceAnnotations(text, blockAnnotations), sources),
    [...rangeNotes.map(markerOffset), ...(split?.cuts ?? [])],
  );

  function noteMarker(note: Annotation) {
    // A nested `Text` with onPress, because RN's Text takes only more Text as
    // inline children -- the web's round <button> can't be one, so this is a
    // small pill of the same colour instead of an icon in a circle.
    return (
      <Text
        key={`note-${note.id}`}
        testID={`note-marker-${note.id}`}
        onPress={() => onOpenNote(note)}
        style={styles.noteMarker}
        accessibilityRole="button"
        accessibilityLabel={t("lesson.panel.openNote")}
      >
        {" ✎ "}
      </Text>
    );
  }

  // Walked with a cursor so each segment knows its absolute offset: that is
  // the only way to tell where a note's run ends, and so where its marker
  // goes. `splitBySources` can cut one annotation into several segments.
  let cursor = 0;
  let pieces: React.ReactNode[] = [];
  // Cut under some lines for explanation panels: one run of pieces a part.
  const parts: { start: number; pieces: React.ReactNode[] }[] = [];
  let partStart = 0;
  const marked = new Set<string>();
  segments.forEach((segment, index) => {
    const start = cursor;
    const end = start + segment.text.length;
    cursor = end;
    const highlight = segment.annotation?.type === "highlight" ? segment.annotation : null;
    const noted = rangeNotes.some((note) => note.start_offset <= start && note.end_offset >= end);

    pieces.push(
      segment.source ? (
        <Text key={index} testID="quiz-source" style={styles.quizSource}>
          {segment.text}
        </Text>
      ) : (
        <Text
          key={index}
          style={[
            noted && styles.noteRun,
            highlight && { backgroundColor: highlightMarkColor(colors, highlight.color) },
          ]}
        >
          {segment.text}
        </Text>
      ),
    );

    // The note's bubble, inline after the passage it is anchored to.
    for (const note of rangeNotes) {
      if (marked.has(note.id) || markerOffset(note) !== end) continue;
      marked.add(note.id);
      pieces.push(noteMarker(note));
    }
    if (split?.cuts.includes(end)) {
      parts.push({ start: partStart, pieces });
      pieces = [];
      partStart = end;
    }
  });

  // A note whose end offset falls outside the text it is anchored to -- a
  // paragraph edited shorter under it, say. `spliceAnnotations` clamps its
  // boundaries, so no segment ends where the note does and the loop above
  // never reaches it. It still has to be openable, so its marker goes last.
  for (const note of rangeNotes) {
    if (!marked.has(note.id)) pieces.push(noteMarker(note));
  }

  parts.push({ start: partStart, pieces });
  const textStyle = [styles.paragraph, sheet !== null && styles.sheetText, body];
  const picking = sheetParagraph?.picking ?? false;

  /** A tap while an admin chooses a line: the letter under it. */
  function pickIn(part: number, start: number, x: number, y: number) {
    const letter = letterAtPoint(partLines.current[part] ?? [], x, y);
    if (letter) sheetParagraph?.pick(start + letter.start);
  }

  return (
    <View onLayout={(event) => onLayoutY?.(event.nativeEvent.layout.y)}>
      {parts.map((part, i) => (
        <View key={i}>
          {part.pieces.length > 0 && (
            <Pressable
              testID={i === 0 ? `paragraph-${blockIndex}` : `paragraph-${blockIndex}-part-${i}`}
              onLongPress={picking ? undefined : onLongPress}
              onPress={
                picking
                  ? (event) =>
                      pickIn(
                        i,
                        part.start,
                        event.nativeEvent.locationX,
                        event.nativeEvent.locationY,
                      )
                  : undefined
              }
            >
              <Text
                testID={i === 0 ? `paragraph-text-${blockIndex}` : undefined}
                style={[textStyle, split !== null && styles.paragraphPart]}
                onTextLayout={(event) => {
                  partLines.current[i] = event.nativeEvent.lines;
                  // Only the whole paragraph's lines: a cut one keeps the
                  // lines it had closed, which are where its explanations
                  // and ink are measured from.
                  if (split === null) sheetParagraph?.report(event.nativeEvent.lines);
                }}
              >
                {part.pieces}
              </Text>
            </Pressable>
          )}
          {split?.panels[i]}
        </View>
      ))}
      {blockNotes.length > 0 && (
        <View style={styles.noteRow}>
          {blockNotes.map((note) => (
            <Pressable
              key={note.id}
              onPress={() => onOpenNote(note)}
              style={styles.noteBadge}
              accessibilityRole="button"
            >
              <Text style={styles.noteBadgeText}>{t("lesson.panel.note").toLowerCase()}</Text>
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

/** `label`s are catalogue keys; translate them where they're shown. */
/**
 * Which lecture reader to use: the canvas one, or the scrolling one it
 * replaces.
 *
 * A constant rather than a setting. There are no releases yet, Fast Refresh
 * flips this in a second, and the losing reader gets deleted rather than
 * kept switchable -- see docs/architecture/mobile-pdf-canvas.md.
 *
 * On: it reads, zooms, draws, erases and marks words, which is everything
 * the scrolling reader does. That one stays a constant away until this has
 * been through a few lessons on a device, and then it goes.
 */
const CANVAS_READER = true;

/** However little room is left, the canvas reader gets at least this. */
const MIN_READER_HEIGHT = 320;

/**
 * The room the bottom tab bar needs. It is a notch floating over the
 * content (`NotchTabBar`), so nothing else may use this space: the
 * scrolling layout keeps it clear with padding, and the canvas reader --
 * which is given a height rather than growing -- has to stop short of it by
 * the same amount, or the foot of every page sits behind the bar and the
 * taps meant for it reach the bar instead.
 */
const TAB_BAR_SPACE = 140;

/** The lesson content's side padding: room for the side notches. */
const CONTENT_SIDE_PADDING = 50;

const VIEW_MODES = [
  { value: "text", label: "lesson.text" },
  { value: "pdf", label: "lesson.pdf" },
] as const;

const TABS = [
  { key: "lesson", label: "lesson.tabs.lesson" },
  { key: "review", label: "lesson.tabs.review" },
  { key: "quizzes", label: "lesson.tabs.quizzes" },
  { key: "flashcards", label: "lesson.tabs.flashcards" },
] as const;

type TabKey = (typeof TABS)[number]["key"];

// The design's five marker colours (design.md §1); stored by name, like the
// web. Legacy "pink" highlights render red (highlightIndex).
const HIGHLIGHT_COLORS = HIGHLIGHT_COLOR_NAMES.map((name, index) => ({
  name,
  swatch: pageColors.swatches[index]!,
  pen: pageColors.pens[index]!,
}));

function highlightMarkColor(colors: ThemeColors, color: string | null): string {
  return colors[`highlight${highlightIndex(color)}`];
}

/** Text size from the Aa dot, as a percentage (the web's TEXT_SCALES). */
const TEXT_SCALES = [100, 110, 120, 130, 140, 150] as const;
const TextScaleContext = createContext(100);

/** Body text at the reader's chosen size: 17px at 100%, line height 1.6. */
function useScaledBody() {
  const scale = useContext(TextScaleContext);
  // On the lesson's Text sheet the type is fixed and scaled with the sheet
  // (lib/text-sheet); the reader's text size applies to Review only.
  const sheet = useSheetScale();
  if (sheet !== null) return sheetBody(sheet);
  const size = (17 * scale) / 100;
  return { fontSize: size, lineHeight: Math.round(size * 1.6) };
}

type ActiveTool =
  | { type: "highlight"; color: string }
  | { type: "pen"; color: string; size: PenSize }
  | { type: "eraser"; size: PenSize }
  // Anchors the next word range to a note, like the web's note tool. Text
  // view only: a PDF page is an image plus the server's word boxes, which
  // are enough to highlight but not to anchor a note to a run of text.
  | { type: "note" }
  | null;

// The pen starts in graphite; with the pen up, a swatch changes its colour
// to that swatch's ink (design.md §5), as on the web.
const PEN_GRAPHITE = "#1D1F23";

/**
 * The tool notch glued to the left edge (design.md §5): contents toggle,
 * the five swatches, then Explain, the pen and the eraser. Tapping the
 * active swatch again puts the tool down. The marking tools are the same in
 * the text and the PDF view (`toolsEnabled` is the Lesson tab); the pen
 * draws on PDF pages only, so it's greyed out over the text, like the web.
 */
function ToolNotch({
  explainToolAvailable = false,
  explaining = false,
  onExplainTool,
  activeTool,
  onToolChange,
  penSize,
  onPenSize,
  eraserSize,
  onEraserSize,
  toolsEnabled,
  penAvailable,
  noteAvailable,
  onContents,
  onExplain,
  textScaleAvailable,
  onTextScale,
  undoAvailable,
  canUndo,
  onUndo,
}: {
  /** An admin, on the text: the button that adds an explanation. */
  explainToolAvailable?: boolean;
  explaining?: boolean;
  onExplainTool?: () => void;
  activeTool: ActiveTool;
  onToolChange: (tool: ActiveTool) => void;
  /** The nib the pen picks up with, remembered while it is put down. */
  penSize: PenSize;
  onPenSize: (size: PenSize) => void;
  /** The same for the eraser, remembered the same way. */
  eraserSize: PenSize;
  onEraserSize: (size: PenSize) => void;
  toolsEnabled: boolean;
  penAvailable: boolean;
  /** Notes anchor to text, so this is the text view -- the pen's mirror. */
  noteAvailable: boolean;
  onContents: () => void;
  onExplain: () => void;
  /** Text size. Only the Lesson and Review tabs render prose that reads the
   * scale (`useScaledBody`), so the control is hidden elsewhere rather than
   * offered and inert -- design.md §6 scopes it to those two. */
  textScaleAvailable: boolean;
  onTextScale: () => void;
  /** Undo is offered over a PDF page, where it steps the reader's ink back,
   * and in the text view, where it steps that lesson's annotations back --
   * two stacks of different shapes behind one button, as on the web. */
  undoAvailable: boolean;
  canUndo: boolean;
  onUndo: () => void;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  return (
    // Bounded and scrollable, because the notch outgrows the screen: with
    // the pen in hand it holds fourteen buttons, which at 34pt apiece ran
    // from 30% of the way down the screen to past the bottom of it -- and
    // the bottom tab bar sits over that, so the last ones (the rule and Aa)
    // could be neither seen nor tapped. The cap is a percentage rather than
    // window-minus-insets arithmetic: 30% down plus 58% tall always leaves
    // room below for the tab bar and the safe area.
    <View
      style={styles.toolNotch}
      accessibilityRole="toolbar"
      accessibilityLabel={t("lesson.tools.label")}
    >
      <ScrollView
        contentContainerStyle={styles.toolNotchTools}
        showsVerticalScrollIndicator={false}
        // The tools are a short list to flick through, not a page: this
        // keeps a drag that starts on a button from being taken for a
        // scroll and swallowing the tap.
        directionalLockEnabled
      >
        <Pressable
          onPress={onContents}
          style={styles.tool}
          accessibilityRole="button"
          accessibilityLabel={t("lesson.tools.contents")}
          hitSlop={4}
        >
          {/* The same chevron the drawer closes with (lib/overlay.tsx), so the
            arrow reads as one control that turns round rather than two. */}
          <ChevronRightIcon color={colors.foreground} size={22} />
        </Pressable>
        {toolsEnabled && (
          <>
            {HIGHLIGHT_COLORS.map((color) => {
              const isActive =
                activeTool?.type === "pen"
                  ? activeTool.color === color.pen
                  : activeTool?.type === "highlight" && activeTool.color === color.name;
              return (
                <Pressable
                  key={color.name}
                  onPress={() =>
                    onToolChange(
                      activeTool?.type === "pen"
                        ? { ...activeTool, color: isActive ? PEN_GRAPHITE : color.pen }
                        : isActive
                          ? null
                          : { type: "highlight", color: color.name },
                    )
                  }
                  accessibilityRole="button"
                  accessibilityLabel={t("lesson.tools.highlight", {
                    color: t(`colors.${color.name}`),
                  })}
                  accessibilityState={{ selected: isActive }}
                  style={styles.tool}
                  hitSlop={2}
                >
                  <View
                    style={[
                      styles.swatch,
                      { backgroundColor: color.swatch },
                      isActive && styles.swatchActive,
                    ]}
                  />
                </Pressable>
              );
            })}
            <View style={styles.toolSeparator} />
            <Pressable
              onPress={onExplain}
              style={styles.tool}
              accessibilityRole="button"
              accessibilityLabel={t("lesson.tools.explain")}
            >
              <BulbIcon color={colors.mutedForeground} />
            </Pressable>
            {explainToolAvailable && (
              <Pressable
                onPress={onExplainTool}
                style={[styles.tool, explaining && styles.toolActive]}
                accessibilityRole="button"
                accessibilityLabel={t("lesson.explanations.tool")}
                accessibilityState={{ selected: explaining }}
              >
                <Text style={{ fontSize: 15 }}>💡</Text>
              </Pressable>
            )}
            {/* Notes anchor to a passage of text, so the tool is greyed out
              over a PDF page the same way the pen is over the text. */}
            <Pressable
              onPress={() => onToolChange(activeTool?.type === "note" ? null : { type: "note" })}
              disabled={!noteAvailable}
              accessibilityRole="button"
              accessibilityLabel={
                noteAvailable ? t("lesson.tools.note") : t("lesson.tools.noteTextOnly")
              }
              accessibilityState={{
                selected: activeTool?.type === "note",
                disabled: !noteAvailable,
              }}
              style={[
                styles.tool,
                activeTool?.type === "note" && styles.toolActive,
                !noteAvailable && styles.toolDisabled,
              ]}
            >
              <NoteIcon
                color={activeTool?.type === "note" ? colors.background : colors.foreground}
              />
            </Pressable>
            <Pressable
              onPress={() =>
                onToolChange(
                  activeTool?.type === "pen"
                    ? null
                    : { type: "pen", color: PEN_GRAPHITE, size: penSize },
                )
              }
              disabled={!penAvailable}
              accessibilityRole="button"
              accessibilityLabel={t("lesson.tools.pen")}
              accessibilityState={{ selected: activeTool?.type === "pen", disabled: !penAvailable }}
              style={[
                styles.tool,
                activeTool?.type === "pen" && styles.toolActive,
                !penAvailable && styles.toolDisabled,
              ]}
            >
              <PenIcon color={activeTool?.type === "pen" ? colors.background : colors.foreground} />
            </Pressable>
            {/* The nib sizes, only while the pen is in hand: a dot per size,
              drawn at that size, as on the web. */}
            {activeTool?.type === "pen" &&
              PEN_SIZES.map((nib) => (
                <Pressable
                  key={nib}
                  onPress={() => onPenSize(nib)}
                  accessibilityRole="button"
                  accessibilityLabel={t("notebook.penSize", { size: t(`penSizes.${nib}`) })}
                  accessibilityState={{ selected: activeTool.size === nib }}
                  style={[styles.tool, activeTool.size === nib && styles.toolSelected]}
                  hitSlop={2}
                >
                  <View
                    style={[
                      styles.penSizeDot,
                      { width: 4 * PEN_SIZE_SCALE[nib], height: 4 * PEN_SIZE_SCALE[nib] },
                    ]}
                  />
                </Pressable>
              ))}
            <Pressable
              onPress={() =>
                onToolChange(
                  activeTool?.type === "eraser" ? null : { type: "eraser", size: eraserSize },
                )
              }
              accessibilityRole="button"
              accessibilityLabel={t("lesson.tools.eraser")}
              accessibilityState={{ selected: activeTool?.type === "eraser" }}
              style={[styles.tool, activeTool?.type === "eraser" && styles.toolActive]}
            >
              <EraserIcon
                color={activeTool?.type === "eraser" ? colors.background : colors.foreground}
              />
            </Pressable>

            {/* The eraser's sizes, only while it is in hand -- the pen's dots
                and the pen's rule, a dot drawn at the size it picks. */}
            {activeTool?.type === "eraser" &&
              PEN_SIZES.map((nib) => (
                <Pressable
                  key={nib}
                  onPress={() => onEraserSize(nib)}
                  accessibilityRole="button"
                  accessibilityLabel={t("notebook.eraserSize", { size: t(`penSizes.${nib}`) })}
                  accessibilityState={{ selected: activeTool.size === nib }}
                  style={[styles.tool, activeTool.size === nib && styles.toolSelected]}
                  hitSlop={2}
                >
                  <View
                    style={[
                      styles.penSizeDot,
                      { width: 4 * PEN_SIZE_SCALE[nib], height: 4 * PEN_SIZE_SCALE[nib] },
                    ]}
                  />
                </Pressable>
              ))}
            {/* After the eraser, as on the web's notch. Disabled rather
                than hidden when there is nothing to step back from: a
                control that comes and goes is harder to find again than one
                that greys out. */}
            {undoAvailable && (
              <Pressable
                onPress={onUndo}
                disabled={!canUndo}
                accessibilityRole="button"
                accessibilityLabel={t("lesson.tools.undo")}
                accessibilityState={{ disabled: !canUndo }}
                style={[styles.tool, !canUndo && styles.toolDisabled]}
                hitSlop={4}
              >
                <UndoIcon color={canUndo ? colors.foreground : colors.mutedForeground} />
              </Pressable>
            )}
          </>
        )}
        {textScaleAvailable && (
          <>
            <View style={styles.toolSeparator} />
            <Pressable
              onPress={onTextScale}
              style={styles.tool}
              accessibilityRole="button"
              accessibilityLabel={t("lesson.tools.textSize")}
            >
              <Text style={styles.toolAa}>Aa</Text>
            </Pressable>
          </>
        )}
      </ScrollView>
    </View>
  );
}

// How long a finger has to rest on a letter before a drag marks instead of
// scrolling, and how far it may drift while resting.
const MARK_HOLD_MS = 250;
const MARK_SLOP = 10;

/**
 * A paragraph that can be marked letter by letter while a marking tool is
 * armed (design.md §9). Press and hold on a letter, then drag: the mark
 * runs from that letter to the one under the finger, as the web's drag
 * does. A quick swipe still scrolls the lesson, so the tool can stay in
 * hand while reading on; the scroll is locked only once a mark is under way.
 *
 * React Native can't say which character is under a point, so the letter is
 * worked out from the paragraph's measured lines (lib/text-letters).
 */
function MarkableParagraph({
  text,
  blockIndex,
  annotations,
  onMark,
  onMarkingChange,
}: {
  text: string;
  blockIndex: number;
  annotations: Annotation[];
  onMark: (blockIndex: number, start: number, end: number) => void;
  /** True while a mark is being dragged: the screen locks its scroll. */
  onMarkingChange: (marking: boolean) => void;
}) {
  const styles = useStyles();
  const colors = useThemeColors();
  const body = useScaledBody();
  const sheet = useSheetScale();
  const reportLines = useReportLines(blockIndex);
  const lines = useRef<TextLine[]>([]);
  // Cut under some lines for open explanation panels, which stay open while
  // a tool is in hand (the ink under them is placed with them open). Each
  // part is laid out and measured on its own.
  const split = useSheetParagraph(blockIndex)?.split ?? null;
  const partStarts = [0, ...(split?.cuts ?? [])];
  const partLines = useRef<TextLine[][]>([]);
  const partFrames = useRef<{ y: number; height: number }[]>([]);
  const gesture = useRef<{
    part: number;
    x: number;
    y: number;
    pageX: number;
    pageY: number;
    timer: ReturnType<typeof setTimeout>;
    anchor: LetterSpan | null;
    current: LetterSpan | null;
  } | null>(null);
  const [preview, setPreview] = useState<LetterSpan | null>(null);

  function span(a: LetterSpan, b: LetterSpan): LetterSpan {
    return { start: Math.min(a.start, b.start), end: Math.max(a.end, b.end) };
  }

  /** The letter at a point in part `part`'s own coordinates; null on a
   * panel, which can't be marked. */
  function letterAt(part: number, x: number, y: number): LetterSpan | null {
    if (!split) return letterAtPoint(lines.current, x, y);
    const frames = partFrames.current;
    const at = (frames[part]?.y ?? 0) + y;
    for (let j = 0; j < partStarts.length; j += 1) {
      const frame = frames[j];
      if (!frame || at < frame.y || at >= frame.y + frame.height) continue;
      const letter = letterAtPoint(partLines.current[j] ?? [], x, at - frame.y);
      const offset = partStarts[j]!;
      return letter && { start: letter.start + offset, end: letter.end + offset };
    }
    return null;
  }

  function begin() {
    const g = gesture.current;
    if (!g) return;
    const letter = letterAt(g.part, g.x, g.y);
    if (!letter) return;
    g.anchor = letter;
    g.current = letter;
    setPreview(letter);
    onMarkingChange(true);
  }

  function finish(commit: boolean) {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    clearTimeout(g.timer);
    if (!g.anchor || !g.current) return;
    setPreview(null);
    onMarkingChange(false);
    if (commit) {
      const range = span(g.anchor, g.current);
      onMark(blockIndex, range.start, range.end);
    }
  }

  // The paragraph's highlights stay painted while marking, so a new mark
  // shows up the moment it's made -- not only once the tool is put down.
  const marks = annotations.filter(
    (a) =>
      a.type === "highlight" &&
      a.block_index === blockIndex &&
      a.start_offset !== null &&
      a.end_offset !== null,
  );
  // Cut wherever a mark or the drag preview starts or stops, and paint each
  // piece by what covers it.
  const cuts = new Set([0, text.length, ...(split?.cuts ?? [])]);
  for (const mark of marks) {
    cuts.add(Math.min(text.length, mark.start_offset!));
    cuts.add(Math.min(text.length, mark.end_offset!));
  }
  if (preview) {
    cuts.add(preview.start);
    cuts.add(preview.end);
  }
  const points = [...cuts].sort((a, b) => a - b);
  const pieces = points.slice(0, -1).map((from, i) => {
    const to = points[i + 1]!;
    // The most recent of the marks covering this piece, as spliceAnnotations
    // resolves them for the tool-down view -- `find` took whichever the
    // server happened to list first, so marking over a highlight in another
    // colour left the old colour showing while the tool was still in hand.
    const mark = marks
      .filter((a) => a.start_offset! <= from && from < a.end_offset!)
      .reduce<Annotation | undefined>(
        (latest, a) => (latest && latest.created_at > a.created_at ? latest : a),
        undefined,
      );
    const previewed = preview !== null && preview.start <= from && from < preview.end;
    return (
      <Text
        key={from}
        style={[
          mark && { backgroundColor: highlightMarkColor(colors, mark.color) },
          previewed && styles.markPreview,
        ]}
      >
        {text.slice(from, to)}
      </Text>
    );
  });

  // Which part of a cut paragraph each piece goes in.
  const pieceParts = points
    .slice(0, -1)
    .map((from) => partStarts.filter((cut) => cut <= from).length - 1);

  const textStyle = [styles.paragraph, sheet !== null && styles.sheetText, body];
  // Uncut, one part. Cut for explanation panels: its parts, each its own
  // touch target, with the panels between them. A cut paragraph doesn't
  // report its lines again: the closed ones the sheet already has are where
  // its ink is measured from.
  return (
    <View>
      {partStarts.map((_start, part) => (
        <View
          key={part}
          onLayout={(event) => {
            const height = partFrames.current[part]?.height ?? 0;
            partFrames.current[part] = { y: event.nativeEvent.layout.y, height };
          }}
        >
          <View
            testID={
              part === 0
                ? `markable-paragraph-${blockIndex}`
                : `markable-paragraph-${blockIndex}-part-${part}`
            }
            onLayout={(event) => {
              const y = partFrames.current[part]?.y ?? 0;
              partFrames.current[part] = { y, height: event.nativeEvent.layout.height };
            }}
            onStartShouldSetResponder={() => true}
            onResponderGrant={(event) => {
              const { locationX, locationY, pageX, pageY } = event.nativeEvent;
              gesture.current = {
                part,
                x: locationX,
                y: locationY,
                pageX,
                pageY,
                timer: setTimeout(begin, MARK_HOLD_MS),
                anchor: null,
                current: null,
              };
            }}
            onResponderMove={(event) => {
              const g = gesture.current;
              if (!g) return;
              // Moves arrive relative to whatever is under the finger, so the
              // point is tracked from where the press started instead.
              const x = g.x + (event.nativeEvent.pageX - g.pageX);
              const y = g.y + (event.nativeEvent.pageY - g.pageY);
              if (!g.anchor) {
                // Moving before the hold is up: a scroll, not a mark.
                if (Math.hypot(x - g.x, y - g.y) > MARK_SLOP) clearTimeout(g.timer);
                return;
              }
              const letter = letterAt(g.part, x, y);
              if (!letter || letter.start === g.current?.start) return;
              g.current = letter;
              setPreview(span(g.anchor, letter));
            }}
            // Once a mark is under way, the scroll view may not take the touch.
            onResponderTerminationRequest={() => !gesture.current?.anchor}
            onResponderRelease={() => finish(true)}
            onResponderTerminate={() => finish(false)}
          >
            <Text
              testID={part === 0 ? `markable-text-${blockIndex}` : undefined}
              style={[textStyle, split !== null && styles.paragraphPart]}
              onTextLayout={(event) => {
                partLines.current[part] = event.nativeEvent.lines;
                if (split) return;
                lines.current = event.nativeEvent.lines;
                reportLines?.(event.nativeEvent.lines);
              }}
            >
              {split ? pieces.filter((_piece, k) => pieceParts[k] === part) : pieces}
            </Text>
          </View>
          {split?.panels[part]}
        </View>
      ))}
    </View>
  );
}

function QuizzesTab({
  documentId,
  onSeeInLesson,
}: {
  documentId: string;
  onSeeInLesson: SeeInLesson;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  // Scoped by questions.document_id — a question's provenance, and the only
  // link between a lesson and a question. Lessons carry no tags of their
  // own, so "this lesson's questions" means exactly this.
  return (
    <View style={styles.quizzesTab}>
      <QuestionBankList
        filter={{ documentIds: [documentId] }}
        emptyMessage={t("bank.noLessonQuestions")}
        onSeeInLesson={onSeeInLesson}
      />
      <Pressable onPress={() => router.push("/exams")}>
        <Text style={styles.tabLink}>{t("lesson.quizzes.practise")}</Text>
      </Pressable>
    </View>
  );
}

const SCOPE_FILTERS = [
  { key: "all", label: "lesson.flashcards.all" },
  { key: "official", label: "lesson.flashcards.official" },
  { key: "personal", label: "lesson.flashcards.mine" },
] as const;

function ScopeToggle({
  scope,
  onChange,
}: {
  scope: FlashcardScopeFilter;
  onChange: (scope: FlashcardScopeFilter) => void;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <View style={styles.scopeToggle} accessibilityRole="radiogroup">
      {SCOPE_FILTERS.map((filter) => (
        <Pressable
          key={filter.key}
          onPress={() => onChange(filter.key)}
          accessibilityRole="radio"
          accessibilityState={{ selected: scope === filter.key }}
          style={[styles.scopeButton, scope === filter.key && styles.scopeButtonActive]}
        >
          <Text
            style={[styles.scopeButtonText, scope === filter.key && styles.scopeButtonTextActive]}
          >
            {t(filter.label)}
          </Text>
        </Pressable>
      ))}
    </View>
  );
}

/** Official vs personal, always paired with a word rather than colour alone. */
function ScopeBadge({ scope }: { scope: FlashcardScope }) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <View style={styles.scopeBadge}>
      <Text style={styles.scopeBadgeText}>
        {scope === "official" ? t("lesson.flashcards.official") : t("lesson.flashcards.mine")}
      </Text>
    </View>
  );
}

function AddFlashcardForm({ documentId, onDone }: { documentId: string; onDone: () => void }) {
  const { t } = useI18n();
  const styles = useStyles();
  const [front, setFront] = useState("");
  const [back, setBack] = useState("");
  const [error, setError] = useState<string | null>(null);

  const create = useMutation({
    mutationFn: () =>
      getApiClient().createFlashcard(documentId, { front_text: front, back_text: back }),
    onSuccess: onDone,
    onError: () => setError(t("lesson.flashcards.saveFailed")),
  });

  return (
    <View style={styles.cardForm}>
      <Text style={styles.formLabel}>{t("lesson.flashcards.front")}</Text>
      <TextInput
        accessibilityLabel={t("lesson.flashcards.front")}
        value={front}
        onChangeText={setFront}
        style={styles.formInput}
      />
      <Text style={styles.formLabel}>{t("lesson.flashcards.back")}</Text>
      <TextInput
        accessibilityLabel={t("lesson.flashcards.back")}
        value={back}
        onChangeText={setBack}
        multiline
        style={[styles.formInput, styles.formInputMultiline]}
      />
      {error && <Text style={styles.errorText}>{error}</Text>}
      <View style={styles.formActions}>
        <Pressable
          disabled={front.trim() === "" || back.trim() === "" || create.isPending}
          onPress={() => create.mutate()}
          accessibilityRole="button"
          style={styles.primaryButton}
        >
          <Text style={styles.primaryButtonText}>{t("lesson.flashcards.saveCard")}</Text>
        </Pressable>
        <Pressable onPress={onDone} accessibilityRole="button" style={styles.secondaryButton}>
          <Text style={styles.secondaryButtonText}>{t("common.cancel")}</Text>
        </Pressable>
      </View>
    </View>
  );
}

function LessonCardRow({ card, onChanged }: { card: Flashcard; onChanged: () => void }) {
  const { t } = useI18n();
  const styles = useStyles();
  const [editing, setEditing] = useState(false);
  const [front, setFront] = useState(card.front_text);
  const [back, setBack] = useState(card.back_text);
  const [error, setError] = useState<string | null>(null);

  // Reseeds the draft from the card every time the row opens, so Cancel
  // genuinely discards. Without it the state survives the close (the row is
  // keyed by card.id and never remounts) and the next Save would commit an
  // edit the learner had explicitly cancelled.
  function openEditor() {
    setFront(card.front_text);
    setBack(card.back_text);
    setError(null);
    setEditing(true);
  }

  const update = useMutation({
    mutationFn: () =>
      getApiClient().updateFlashcard(card.id, { front_text: front, back_text: back }),
    onSuccess: () => {
      setEditing(false);
      setError(null);
      onChanged();
    },
    onError: () => setError(t("lesson.flashcards.saveFailed")),
  });
  const remove = useMutation({
    mutationFn: () => getApiClient().deleteFlashcard(card.id),
    onSuccess: onChanged,
    onError: () => setError(t("lesson.flashcards.deleteFailed")),
  });
  const suspension = useMutation({
    mutationFn: () => getApiClient().setFlashcardSuspension(card.id, !card.suspended),
    onSuccess: onChanged,
    // This toggle is the only route back into the rotation, so a silent
    // failure would leave the learner unable to tell the card is still out.
    onError: () =>
      setError(
        card.suspended
          ? t("lesson.flashcards.includeFailed")
          : t("lesson.flashcards.excludeFailed"),
      ),
  });

  if (editing) {
    return (
      <View style={styles.cardForm}>
        <TextInput
          accessibilityLabel={t("lesson.flashcards.front")}
          value={front}
          onChangeText={setFront}
          style={styles.formInput}
        />
        <TextInput
          accessibilityLabel={t("lesson.flashcards.back")}
          value={back}
          onChangeText={setBack}
          multiline
          style={[styles.formInput, styles.formInputMultiline]}
        />
        {error && <Text style={styles.errorText}>{error}</Text>}
        <View style={styles.formActions}>
          <Pressable
            disabled={!front.trim() || !back.trim() || update.isPending}
            onPress={() => update.mutate()}
            accessibilityRole="button"
            style={styles.primaryButton}
          >
            <Text style={styles.primaryButtonText}>{t("common.save")}</Text>
          </Pressable>
          <Pressable
            onPress={() => setEditing(false)}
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
    <View style={[styles.myCardRow, card.suspended && styles.myCardRowSuspended]}>
      <View style={styles.myCardText}>
        <Text style={styles.rowTitle}>{card.front_text}</Text>
        <Text style={styles.hint}>{card.back_text}</Text>
        {error && <Text style={styles.errorText}>{error}</Text>}
      </View>
      <View style={styles.myCardActions}>
        <ScopeBadge scope={card.scope} />
        {card.suspended && (
          <View style={styles.scopeBadge}>
            <Text style={styles.scopeBadgeText}>{t("lesson.flashcards.notInRotation")}</Text>
          </View>
        )}
        {/* Offered on every visible card, official included — suspension is
            the caller's own review state, not a change to shared content.
            This row is the only place a suspended card is still listed, so
            it is the only way back into the rotation. */}
        <Pressable
          disabled={suspension.isPending}
          onPress={() => suspension.mutate()}
          accessibilityRole="button"
          accessibilityState={{ selected: !card.suspended }}
        >
          <Text style={styles.linkText}>
            {card.suspended ? t("lesson.flashcards.include") : t("lesson.flashcards.exclude")}
          </Text>
        </Pressable>
        {card.can_edit && (
          <Pressable onPress={openEditor} accessibilityRole="button">
            <Text style={styles.linkText}>{t("lesson.flashcards.edit")}</Text>
          </Pressable>
        )}
        {card.can_delete && (
          <Pressable
            disabled={remove.isPending}
            onPress={() => remove.mutate()}
            accessibilityRole="button"
          >
            {/* Retiring an official card archives it for everyone; deleting
                your own personal card removes it. */}
            <Text style={styles.deleteText}>
              {card.scope === "official" ? t("lesson.flashcards.retire") : t("common.delete")}
            </Text>
          </Pressable>
        )}
      </View>
    </View>
  );
}

/** Again / Hard / Good / Easy, in scheduler order.
 *
 * Declared once for both places that grade a card -- the flashcards tab below
 * and the review bar -- so the two cannot drift apart visually. `tone` is the
 * colour token that names the grade. */
const GRADES: { rating: ClozeRating; tone: "again" | "hard" | "good" | "easy" }[] = [
  { rating: "again", tone: "again" },
  { rating: "hard", tone: "hard" },
  { rating: "good", tone: "good" },
  { rating: "easy", tone: "easy" },
];

function FlashcardsTab({ documentId }: { documentId: string }) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const [scope, setScope] = useState<FlashcardScopeFilter>("all");
  const [revealedCardId, setRevealedCardId] = useState<string | null>(null);
  // Cards removed from the server-driven queue. Every graded card lands
  // here, including t("lesson.grades.again") ones — those are re-added to the tail via
  // `againCards` instead.
  const [gradedIds, setGradedIds] = useState<Set<string>>(new Set());
  // t("lesson.grades.again") means show me again now. The scheduler's floor is one whole day,
  // so the server will say tomorrow; holding the card locally is what keeps
  // the promise within this session. Kept as card objects rather than ids so
  // a background refetch (which no longer returns them, they are not due)
  // cannot drop them mid-session.
  const [againCards, setAgainCards] = useState<FlashcardCard[]>([]);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  // The lesson's whole deck, listed on demand. It used to sit open at the
  // bottom of the tab, below the card being reviewed and its grade buttons,
  // which put the one thing you manage cards from (including getting an
  // excluded one back) behind a scroll nobody takes -- and pushed the card
  // itself up the screen on a lesson with many cards. It opens from the
  // header now, beside Add a card.
  const [listingAll, setListingAll] = useState(false);

  const deckQuery = useQuery({
    queryKey: ["flashcards", "due", documentId, scope],
    queryFn: () => getApiClient().listDueFlashcards(documentId, { scope }),
  });
  // Every visible card, not just the learner's own: this list is where a
  // suspended card is re-included, and a suspended card is absent from the
  // deck and from every count, so a personal-only list would leave an
  // excluded official card with no way back in.
  const cardsQuery = useQuery({
    queryKey: ["flashcards", "lesson", documentId],
    queryFn: () => getApiClient().listFlashcards(documentId),
  });

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: ["flashcards"] });
  }

  const reviewMutation = useMutation({
    mutationFn: ({ cardId, rating }: { cardId: string; rating: ReviewRating }) =>
      getApiClient().submitFlashcardReview(cardId, rating),
    onSuccess: (state, variables) => {
      const { cardId, rating } = variables;
      setGradedIds((previous) => new Set(previous).add(cardId));
      setRevealedCardId(null);
      setActionError(null);

      if (rating === "again") {
        setAgainCards((previous) => {
          const card = [...(deckQuery.data ?? []), ...previous].find((c) => c.id === cardId);
          const withoutIt = previous.filter((c) => c.id !== cardId);
          // Appended, so it comes back after the rest of the queue rather
          // than immediately — re-reading the answer you just saw teaches
          // nothing.
          return card ? [...withoutIt, card] : withoutIt;
        });
        setFeedback(t("lesson.flashcards.seeAgain"));
      } else {
        setAgainCards((previous) => previous.filter((c) => c.id !== cardId));
        setFeedback(t("lesson.flashcards.nextReview", { count: state.interval_days }));
      }
      refresh();
    },
    // Without this a failed grade silently does nothing: the card stays
    // revealed, the buttons re-enable, and the learner has no idea the
    // rating never landed.
    onError: () => setActionError(t("lesson.flashcards.rateFailed")),
  });

  const excludeMutation = useMutation({
    mutationFn: (cardId: string) => getApiClient().setFlashcardSuspension(cardId, true),
    onSuccess: (_state, cardId) => {
      // Reuses gradedIds: from the runner's point of view an excluded card
      // is simply done with for this session, and the server has already
      // dropped it from the deck.
      setGradedIds((previous) => new Set(previous).add(cardId));
      setAgainCards((previous) => previous.filter((c) => c.id !== cardId));
      setRevealedCardId(null);
      setActionError(null);
      setFeedback(t("lesson.flashcards.excluded"));
      refresh();
    },
    onError: () => setActionError(t("lesson.flashcards.excludeFailed")),
  });

  // Filtered client-side rather than trusting the refetched list to shrink,
  // so a background refetch can't move the card out from under you — same
  // reasoning as the Review tab.
  const queue = [
    ...(deckQuery.data ?? []).filter((card) => !gradedIds.has(card.id)),
    ...againCards,
  ];
  const currentCard = queue[0];
  // Cards actually finished: graded and not waiting to come back round.
  const completed = gradedIds.size - againCards.length;
  const revealed = currentCard !== undefined && revealedCardId === currentCard.id;

  const lessonCards = cardsQuery.data ?? [];
  const excludedCount = lessonCards.filter((card) => card.suspended).length;

  if (deckQuery.isPending) {
    return <Text style={styles.hint}>{t("common.loading")}</Text>;
  }
  if (deckQuery.isError) {
    return <Text style={styles.errorText}>{t("lesson.flashcards.loadFailed")}</Text>;
  }

  return (
    <View style={styles.flashcardsTab}>
      <View style={styles.flashcardsHeader}>
        <ScopeToggle
          scope={scope}
          onChange={(next) => {
            // The deck is re-keyed by scope, so the session state derived
            // from it has to go too — otherwise "Card 4 of 5" carries over
            // from the previous scope onto a shorter deck.
            setScope(next);
            setGradedIds(new Set());
            setAgainCards([]);
            setRevealedCardId(null);
            setFeedback(null);
            setActionError(null);
          }}
        />
        <View style={styles.flashcardsActions}>
          {lessonCards.length > 0 && (
            <Pressable
              onPress={() => setListingAll((open) => !open)}
              accessibilityRole="button"
              accessibilityState={{ expanded: listingAll }}
              style={[styles.secondaryButton, listingAll && styles.secondaryButtonActive]}
            >
              <Text style={styles.secondaryButtonText}>
                {t("lesson.flashcards.allCardsCount", { count: lessonCards.length })}
              </Text>
            </Pressable>
          )}
          {!adding && (
            <Pressable
              onPress={() => setAdding(true)}
              accessibilityRole="button"
              style={styles.secondaryButton}
            >
              <Text style={styles.secondaryButtonText}>{t("lesson.flashcards.addCard")}</Text>
            </Pressable>
          )}
        </View>
      </View>

      {adding && (
        <AddFlashcardForm
          documentId={documentId}
          onDone={() => {
            setAdding(false);
            refresh();
          }}
        />
      )}

      {listingAll && lessonCards.length > 0 && (
        <View style={styles.myCardsSection}>
          <Text style={styles.myCardsHeading}>
            {t("lesson.flashcards.allCards")}
            {excludedCount > 0
              ? t("lesson.flashcards.excludedCount", { count: excludedCount })
              : ""}
          </Text>
          <View style={styles.tabList}>
            {lessonCards.map((card) => (
              <LessonCardRow key={card.id} card={card} onChanged={refresh} />
            ))}
          </View>
        </View>
      )}

      {!currentCard && (
        <Text style={styles.hint}>
          {/* Tests the lesson's cards, not the deck: with every card
              excluded the deck is empty while the lesson is not, and the
              "no flashcards yet" copy would contradict the list below. */}
          {lessonCards.length === 0 && cardsQuery.isSuccess && gradedIds.size === 0
            ? t("lesson.flashcards.none")
            : t("lesson.review.allCaughtUp")}
        </Text>
      )}

      {currentCard && (
        <>
          <Text style={styles.hint}>
            {t("lesson.flashcards.cardOf", {
              current: completed + 1,
              total: completed + queue.length,
            })}
          </Text>
          <Pressable
            onPress={() => setRevealedCardId(currentCard.id)}
            accessibilityRole="button"
            accessibilityState={{ expanded: revealed }}
            style={styles.flashcard}
          >
            <ScopeBadge scope={currentCard.scope} />
            <Text style={styles.flashcardFront}>{currentCard.front_text}</Text>
            {revealed ? (
              <Text style={styles.flashcardBack}>{currentCard.back_text}</Text>
            ) : (
              <Text style={styles.flashcardHint}>{t("lesson.flashcards.tapToReveal")}</Text>
            )}
          </Pressable>

          {revealed && (
            <View style={styles.gradeRow}>
              {GRADES.map((grade) => (
                <Pressable
                  key={grade.rating}
                  disabled={reviewMutation.isPending}
                  onPress={() =>
                    reviewMutation.mutate({ cardId: currentCard.id, rating: grade.rating })
                  }
                  accessibilityRole="button"
                  accessibilityLabel={t("lesson.gradeWithInterval", {
                    grade: t(`lesson.grades.${grade.rating}`),
                    interval: describeInterval(currentCard.next_intervals[grade.rating], language),
                  })}
                  style={[styles.gradeButton, { borderColor: colors[grade.tone] }]}
                >
                  <Text style={styles.gradeButtonText}>{t(`lesson.grades.${grade.rating}`)}</Text>
                  <Text style={styles.gradeInterval}>
                    {formatInterval(currentCard.next_intervals[grade.rating], language)}
                  </Text>
                </Pressable>
              ))}
            </View>
          )}

          {revealed && (
            // Offered at the moment you've just seen the answer and decided
            // you're done with this card, rather than making you hunt for it
            // in the list below.
            <Pressable
              disabled={excludeMutation.isPending}
              onPress={() => excludeMutation.mutate(currentCard.id)}
              accessibilityRole="button"
            >
              <Text style={styles.hint}>{t("lesson.flashcards.excludeThis")}</Text>
            </Pressable>
          )}
        </>
      )}

      {feedback && <Text style={styles.hint}>{feedback}</Text>}
      {actionError && <Text style={styles.errorText}>{actionError}</Text>}

      {cardsQuery.isError && (
        <Text style={styles.errorText}>{t("lesson.flashcards.manageFailed")}</Text>
      )}
    </View>
  );
}

type ClozeSpanState = { id: string; start_offset: number; end_offset: number; hidden: boolean };

/**
 * Owns all Review-tab state/data (the due queue, which card is currently
 * revealed, grading) independently of where it's rendered. Split out from
 * the review UI itself because the review bar has to live *outside* the
 * screen's ScrollView to stay pinned to the bottom of the viewport while
 * the lesson content scrolls underneath it -- see ReviewArticle/ReviewBar
 * below and their call sites in LectureScreen.
 */
function useClozeReview(documentId: string, enabled: boolean) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const dueQuery = useQuery({
    queryKey: ["cloze-cards", "due", documentId],
    queryFn: () => getApiClient().listDueClozeCards(documentId),
    enabled,
  });

  // Cards graded this session are tracked locally rather than relying on
  // the due-list query's own (invalidated, refetched) data to shrink --
  // that keeps the reading position stable even if a background refetch
  // reshapes dueQuery.data mid-session. At most one card is "revealed but
  // not yet graded" at a time; everything queued behind it stays hidden.
  const [gradedIds, setGradedIds] = useState<Set<string>>(new Set());
  const [revealedCardId, setRevealedCardId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [hints, setHints] = useState(true);
  const [cardsView, setCardsView] = useState(false);

  const reviewMutation = useMutation({
    mutationFn: ({ cardId, rating }: { cardId: string; rating: ClozeRating }) =>
      getApiClient().submitClozeReview(documentId, cardId, rating),
    onSuccess: (state, variables) => {
      queryClient.invalidateQueries({ queryKey: ["cloze-cards", "due", documentId] });
      setGradedIds((prev) => new Set(prev).add(variables.cardId));
      setRevealedCardId(null);
      setFeedback(t("lesson.flashcards.nextReview", { count: state.interval_days }));
    },
  });

  const dueCards = dueQuery.data ?? [];
  const queue = dueCards.filter((card) => !gradedIds.has(card.id));
  const currentCard = queue[0];

  // Every due card not yet graded renders hidden, except the one queue head
  // currently revealed (awaiting a grade) -- grouped by block so a
  // paragraph with more than one due word renders each independently.
  const spansByBlock = new Map<number, ClozeSpanState[]>();
  for (const card of dueCards) {
    if (gradedIds.has(card.id)) continue;
    const existing = spansByBlock.get(card.block_index) ?? [];
    existing.push({
      id: card.id,
      start_offset: card.start_offset,
      end_offset: card.end_offset,
      hidden: card.id !== revealedCardId,
    });
    spansByBlock.set(card.block_index, existing);
  }

  return {
    isPending: dueQuery.isPending,
    isError: dueQuery.isError,
    spansByBlock,
    currentCardId: currentCard?.id,
    nextIntervals: currentCard?.next_intervals,
    hints,
    toggleHints: () => setHints((on) => !on),
    currentCard,
    cardsView,
    setCardsView,
    isRevealed: currentCard !== undefined && revealedCardId === currentCard.id,
    queueLength: queue.length,
    feedback,
    isGrading: reviewMutation.isPending,
    reveal: () => {
      if (!currentCard) return;
      setRevealedCardId(currentCard.id);
      setFeedback(null);
    },
    grade: (rating: ClozeRating) => {
      if (!currentCard) return;
      reviewMutation.mutate({ cardId: currentCard.id, rating });
    },
  };
}

/** The text a hidden card covers, read from the block -- only its shape
 * reaches the screen, through clozeGap (spliceClozeSpans gives a hidden
 * segment no text, so the answer can't leak through a rendering slip). */
function hiddenText(text: string, spans: ClozeSpanState[] | undefined, id: string | null): string {
  const span = spans?.find((s) => s.id === id);
  return span ? text.slice(span.start_offset, span.end_offset) : "";
}

/** A hidden gap: "[ … ]", or each word's first letter and length with
 * hints on (design.md §11), with swallowed spaces kept outside it. */
function ClozeGapText({
  hidden,
  hints,
  current,
}: {
  hidden: string;
  hints: boolean;
  current: boolean;
}) {
  const styles = useStyles();
  const gap = clozeGap(hidden, hints);
  return (
    <Text style={[styles.clozeHidden, current && styles.clozeCurrent]}>
      {gap.lead}
      <Text style={styles.clozeGap}>{gap.label}</Text>
      {gap.trail}
    </Text>
  );
}

function ReviewArticle({
  version,
  spansByBlock,
  currentCardId,
  hints,
}: {
  version: DocumentResponse["current_version"] | undefined;
  spansByBlock: Map<number, ClozeSpanState[]>;
  hints: boolean;
  currentCardId: string | undefined;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const body = useScaledBody();
  if (!version) return <Text style={styles.hint}>{t("lesson.notProcessed")}</Text>;
  if (version.status === "processing")
    return <Text style={styles.hint}>{t("lesson.processing")}</Text>;
  if (version.status === "failed") {
    return (
      <Text style={styles.error}>
        {t("lesson.processingFailed", {
          message: version.error_message ?? t("lesson.unknownError"),
        })}
      </Text>
    );
  }
  if (version.status !== "ready" || !version.extracted_content) return null;

  return (
    <>
      {version.extracted_content.blocks.map((block, index) => {
        if (block.type === "heading") {
          return (
            <Text key={index} style={styles.heading}>
              {block.text}
            </Text>
          );
        }
        if (block.type === "image") {
          return block.image_path ? <ExtractedImage key={index} path={block.image_path} /> : null;
        }
        const segments = spliceClozeSpans(block.text ?? "", spansByBlock.get(index) ?? []);
        return (
          <Text key={index} style={[styles.paragraph, body]}>
            {segments.map((segment, i) =>
              segment.hidden ? (
                <ClozeGapText
                  key={i}
                  hidden={hiddenText(block.text ?? "", spansByBlock.get(index), segment.id)}
                  hints={hints}
                  current={segment.id === currentCardId}
                />
              ) : segment.id === currentCardId ? (
                <Text key={i} style={styles.clozeRevealed}>
                  {segment.text}
                </Text>
              ) : (
                <Text key={i}>{segment.text}</Text>
              ),
            )}
          </Text>
        );
      })}
    </>
  );
}

/** The review bar: a bottom notch with Show, then the four grades on light
 * paper buttons that stay light in dark mode (design.md §11). */
function ReviewBar({
  review,
  inline = false,
}: {
  review: ReturnType<typeof useClozeReview>;
  /** Inside the cards view, where it sits under the card, not on the edge. */
  inline?: boolean;
}) {
  const { t, language } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const barStyle = inline ? styles.reviewBarInline : styles.reviewBar;
  if (review.isPending) {
    return (
      <View style={barStyle}>
        <Text style={styles.hint}>{t("common.loading")}</Text>
      </View>
    );
  }
  if (review.isError) {
    return (
      <View style={barStyle}>
        <Text style={styles.error}>{t("lesson.review.loadFailed")}</Text>
      </View>
    );
  }

  return (
    <View style={barStyle}>
      {!review.currentCardId && (
        <>
          <Text style={styles.hint}>{t("lesson.review.allCaughtUp")}</Text>
          {review.feedback && <Text style={styles.hint}>{review.feedback}</Text>}
        </>
      )}
      {review.currentCardId && !review.isRevealed && (
        <>
          <View style={styles.reviewCountRow}>
            <Text style={styles.reviewCount}>
              {t("lesson.review.wordsLeft", { count: review.queueLength })}
            </Text>
            {!inline && (
              <Dot label={t("lesson.review.cardsView")} onPress={() => review.setCardsView(true)}>
                <CardsIcon color={colors.foreground} />
              </Dot>
            )}
            <Dot
              label={t("lesson.review.hints")}
              pressed={review.hints}
              onPress={review.toggleHints}
            >
              {review.hints ? (
                <BulbIcon color={colors.background} />
              ) : (
                <BulbOffIcon color={colors.foreground} />
              )}
            </Dot>
          </View>
          <Pressable style={styles.showButton} onPress={review.reveal} accessibilityRole="button">
            <Text style={styles.showButtonText}>{t("lesson.show")}</Text>
          </Pressable>
        </>
      )}
      {review.currentCardId && review.isRevealed && (
        <View style={styles.reviewGradeRow}>
          {GRADES.map((grade) => (
            <Pressable
              key={grade.rating}
              style={[styles.gradeButton, { borderColor: colors[grade.tone] }]}
              disabled={review.isGrading}
              onPress={() => review.grade(grade.rating)}
              accessibilityRole="button"
              accessibilityLabel={
                review.nextIntervals
                  ? t("lesson.gradeWithInterval", {
                      grade: t(`lesson.grades.${grade.rating}`),
                      interval: describeInterval(review.nextIntervals[grade.rating], language),
                    })
                  : t(`lesson.grades.${grade.rating}`)
              }
            >
              <Text style={styles.gradeButtonText}>{t(`lesson.grades.${grade.rating}`)}</Text>
              {review.nextIntervals && (
                <Text style={styles.gradeInterval}>
                  {formatInterval(review.nextIntervals[grade.rating], language)}
                </Text>
              )}
            </Pressable>
          ))}
        </View>
      )}
    </View>
  );
}

/**
 * Review as cards (design.md §11): one gap at a time, inside just the
 * sentence that holds it, on light paper; the grade controls sit under it.
 */
function CardsOverlay({
  review,
  blocks,
}: {
  review: ReturnType<typeof useClozeReview>;
  blocks: { type: string; text?: string | null }[];
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const card = review.currentCard;
  const close = () => review.setCardsView(false);
  let sentence: React.ReactNode = null;
  let section = t("lesson.tabs.review");
  if (card) {
    for (let i = card.block_index; i >= 0; i -= 1) {
      if (blocks[i]?.type === "heading") {
        section = blocks[i]!.text ?? t("lesson.tabs.review");
        break;
      }
    }
    const text = blocks[card.block_index]?.text ?? "";
    const { start, end } = sentenceAround(text, card.start_offset, card.end_offset);
    const hidden = text.slice(card.start_offset, card.end_offset);
    sentence = (
      <Text style={styles.cardSentence}>
        {start > 0 && "… "}
        {text.slice(start, card.start_offset)}
        {review.isRevealed ? (
          <Text style={styles.cardRevealed}>{hidden}</Text>
        ) : (
          <ClozeGapText hidden={hidden} hints={review.hints} current />
        )}
        {text.slice(card.end_offset, end)}
        {end < text.length && " …"}
      </Text>
    );
  }
  return (
    <Modal visible={review.cardsView} transparent animationType="fade" onRequestClose={close}>
      <View style={styles.cardsScrim}>
        <Pressable
          style={styles.cardsDismiss}
          onPress={close}
          accessibilityLabel={t("lesson.review.closeCards")}
        />
        <View style={styles.paperCard} accessibilityLabel={t("lesson.review.card")}>
          <View style={styles.cardMeta}>
            <Text style={styles.cardMetaText} numberOfLines={1}>
              {section}
            </Text>
            <Text style={styles.cardMetaText}>
              {t("lesson.review.left", { count: review.queueLength })}
            </Text>
          </View>
          {sentence ?? <Text style={styles.cardSentence}>{t("lesson.review.nothingLeft")}</Text>}
        </View>
        <ReviewBar review={review} inline />
        <Pressable onPress={close} accessibilityRole="button">
          <Text style={styles.cardsClose}>{t("lesson.review.backToText")}</Text>
        </Pressable>
      </View>
    </Modal>
  );
}

type NotesView =
  | { kind: "list" }
  | { kind: "entry"; entryId: string }
  | { kind: "new-text" }
  | { kind: "new-drawing" };

/**
 * The table of contents: the whole chapter the lesson belongs to, as on the
 * web -- the chapter's title on top, then its lessons beneath, so the reader
 * can move to any lesson in the chapter. The chapter comes from the content tree the
 * Library and the Question Bank already load, in one request. A lesson
 * outside the hierarchy lists the Uncategorized bucket instead.
 */
function TocModal({
  visible,
  onClose,
  chapter,
  currentDocumentId,
}: {
  visible: boolean;
  onClose: () => void;
  chapter: { id: string; title: string } | null;
  currentDocumentId: string;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const tree = useQuery({
    queryKey: ["question-bank-tree"],
    queryFn: () => getApiClient().getQuestionBankTree(),
    enabled: visible && chapter !== null,
  });
  const uncategorized = useQuery({
    queryKey: ["documents", "none"],
    queryFn: () => getApiClient().listDocuments("none"),
    enabled: visible && chapter === null,
  });
  const chapterNode = chapter
    ? tree.data?.books.flatMap((book) => book.chapters).find((node) => node.id === chapter.id)
    : undefined;

  // The lesson to open once the panel is gone. Closing and pushing in the
  // same tick mounted the new lesson underneath a panel that was still on
  // screen -- on iOS a Modal is its own native window, so the old drawer hung
  // over the new screen until it finished dismissing. Overlay fires
  // onDismissed after the panel has left the tree, which is the safe moment.
  //
  // The drawer stays closed on the lesson it opened. It used to carry over
  // (`?toc=1`), on the theory that moving through a chapter shouldn't shut it
  // at every step -- but on a phone the drawer *is* the screen, so picking a
  // lesson left you looking at the contents list again instead of the lesson
  // you had just chosen. The web keeps carrying it over, where the drawer
  // sits beside the lesson rather than on top of it.
  const [pendingLessonId, setPendingLessonId] = useState<string | null>(null);

  function lessonRow(lesson: { id: string; title: string }) {
    const current = lesson.id === currentDocumentId;
    return (
      <Pressable
        key={lesson.id}
        style={[styles.tocRow, current && styles.tocRowActive]}
        onPress={() => {
          setPendingLessonId(lesson.id);
          onClose();
        }}
        accessibilityRole="button"
        accessibilityState={{ selected: current }}
      >
        <Text style={[styles.rowTitle, current && styles.tocRowActiveText]}>{lesson.title}</Text>
      </Pressable>
    );
  }

  return (
    <Overlay
      visible={visible}
      title={chapter?.title ?? t("lesson.toc.lessonsInChapter")}
      onClose={onClose}
      side="left"
      onDismissed={() => {
        if (!pendingLessonId) return;
        setPendingLessonId(null);
        router.push(`/learn/${pendingLessonId}`);
      }}
    >
      {chapter ? (
        <>
          {tree.isPending && <Text style={styles.hint}>{t("common.loading")}</Text>}
          {tree.isError && <Text style={styles.error}>{t("lesson.toc.loadFailed")}</Text>}
          {chapterNode && (
            <View style={styles.tocSection}>
              {chapterNode.lessons.length > 0 ? (
                chapterNode.lessons.map(lessonRow)
              ) : (
                <Text style={styles.hint}>{t("bank.noLessons")}</Text>
              )}
            </View>
          )}
        </>
      ) : (
        <>
          {uncategorized.isPending && <Text style={styles.hint}>{t("common.loading")}</Text>}
          {uncategorized.data?.length === 0 && (
            <Text style={styles.hint}>{t("bank.noLessons")}</Text>
          )}
          {uncategorized.data?.map(lessonRow)}
        </>
      )}
    </Overlay>
  );
}

function NotesModal({
  visible,
  onClose,
  documentId,
}: {
  visible: boolean;
  onClose: () => void;
  documentId: string;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  const [view, setView] = useState<NotesView>({ kind: "list" });
  const entries = useQuery({
    queryKey: ["notebook-entries"],
    queryFn: () => getApiClient().listNotebookEntries(),
    enabled: visible,
  });

  const selectedEntry =
    view.kind === "entry" ? entries.data?.find((e) => e.id === view.entryId) : undefined;

  return (
    <Overlay
      visible={visible}
      title={t("lesson.panel.notebook")}
      onClose={onClose}
      side="right"
      footer={
        view.kind === "list" ? (
          <NewEntryButtons
            onNewText={() => setView({ kind: "new-text" })}
            onNewDrawing={() => setView({ kind: "new-drawing" })}
          />
        ) : undefined
      }
    >
      <>
        {entries.isPending && <Text style={styles.hint}>{t("common.loading")}</Text>}
        {entries.isError && <Text style={styles.error}>{t("lesson.panel.notesLoadFailed")}</Text>}
        {entries.data && (
          <>
            {view.kind !== "list" && (
              <Pressable onPress={() => setView({ kind: "list" })} accessibilityRole="button">
                <Text style={styles.backLink}>{t("lesson.panel.backToNotes")}</Text>
              </Pressable>
            )}
            {view.kind === "list" && (
              <NotebookEntryList
                entries={entries.data}
                onSelect={(entryId) => setView({ kind: "entry", entryId })}
              />
            )}
            {view.kind === "new-text" && (
              <NotebookEntryEditor
                type="text"
                sourceDocumentId={documentId}
                onCreated={(id) => setView({ kind: "entry", entryId: id })}
              />
            )}
            {/* Stays on the new drawing after its first autosave creates it:
                switching to the entry would remount the canvas mid-drawing. */}
            {view.kind === "new-drawing" && (
              <NotebookEntryEditor
                type="drawing"
                sourceDocumentId={documentId}
                onDeleted={() => setView({ kind: "list" })}
              />
            )}
            {view.kind === "entry" && selectedEntry && (
              <NotebookEntryEditor
                key={selectedEntry.id}
                entry={selectedEntry}
                onDeleted={() => setView({ kind: "list" })}
              />
            )}
          </>
        )}
      </>
    </Overlay>
  );
}

export default function LectureScreen() {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const { id, tab: tabParam } = useLocalSearchParams<{ id: string; tab?: string }>();
  const queryClient = useQueryClient();
  // Deep link support: navigating here with ?tab=review (e.g. from the
  // review dashboard) opens straight to that tab instead of always
  // starting on Lesson.
  const [activeTab, setActiveTab] = useState<TabKey>(() =>
    TABS.some((t) => t.key === tabParam) ? (tabParam as TabKey) : "lesson",
  );
  // One value rather than two booleans: it makes presenting the contents
  // panel and the notebook at the same time unrepresentable. On iOS each is
  // its own native window, and the stacking between two of those is
  // undefined -- which is how they ended up overlapping.
  const [activeDrawer, setActiveDrawer] = useState<"toc" | "notes" | null>(null);
  const [activeTool, setActiveToolState] = useState<ActiveTool>(null);
  const [penSize, setPenSize] = useState<PenSize>("medium");
  const [eraserSize, setEraserSize] = useState<PenSize>("medium");
  // A mark being dragged (MarkableParagraph, or a PDF page): the lesson
  // stops scrolling under the finger until it lifts.
  const [marking, setMarking] = useState(false);
  // A pinch zooming a PDF page: the lesson must not scroll under it.
  const [zooming, setZooming] = useState(false);
  // An admin's explanation tool: tapping a line opens an editor under it.
  const [explaining, setExplaining] = useState(false);
  function setActiveTool(tool: ActiveTool) {
    setActiveToolState(tool);
    if (tool) setExplaining(false);
    setMarking(false);
  }

  function saveFailed() {
    Alert.alert(t("lesson.saveFailedTitle"), t("lesson.saveFailedDetail"));
  }

  // Defaults to "text" -- the PDF/Text toggle itself only renders when the
  // lesson has a *ready* lecture_pdf attached (see `readyLecturePdf` below).
  const [lessonViewMode, setLessonViewMode] = useState<"text" | "pdf">("text");
  const review = useClozeReview(id, activeTab === "review");
  const [textScale, setTextScale] = useState<(typeof TEXT_SCALES)[number]>(100);
  // The lesson title stays on screen: once the page's h1 scrolls under the
  // top notch, a compact title line appears inside the notch instead.
  const [titleBottom, setTitleBottom] = useState<number | null>(null);
  // "See in lesson" (design.md §12): the question it came from, its
  // passages, and where the Quizzes tab was scrolled to, for the way back.
  const [seeInLesson, setSeeInLesson] = useState<{
    questionId: string;
    quotes: string[];
    returnY: number;
  } | null>(null);
  const scrollRef = useRef<ScrollViewInstance>(null);
  // Where the canvas reader starts, in the content. It owns its own
  // scrolling, so it is given the rest of the screen below the title rather
  // than growing with the document -- and while it is up, the lesson's own
  // scroll stands down, since everything on screen fits.
  const [readerTop, setReaderTop] = useState<number | null>(null);
  // Undo lives in the tool notch, which is outside the reader, so the
  // reader reports whether it has anything to step back from and is asked
  // to do it through a handle -- the same shape as the web's.
  const readerRef = useRef<PdfReaderHandle>(null);
  const [readerCanUndo, setReaderCanUndo] = useState(false);
  // The text view's own history, which the reader's does not cover: ink is a
  // page at a time, a lesson's annotations are one list for the whole text.
  // Held in a ref and counted in state, as on the web -- the depth is what
  // the notch reads, the stack is what undo pops.
  // Ink on the Text sheet goes on the same stack (`ink`: the strokes before).
  const undoStack = useRef<(AnnotationUndoOp<Annotation> & { ink?: TextStroke[] })[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const pendingSourceBlock = useRef<number | null>(null);
  const { height: windowHeight, width: windowWidth } = useWindowDimensions();
  // Where the Text sheet starts in the scroll content, for jumping to a
  // block on it.
  const sheetY = useRef(0);
  const [titleHidden, setTitleHidden] = useState(false);
  // Where the lesson is scrolled to, for the PDF view's lazy pages: kept
  // coarse, so a scroll re-renders the screen every few hundred pixels.
  const [pdfScrollTop, setPdfScrollTop] = useState(0);
  // Memoised, not inline: expo-router's `Screen` calls `navigation.setOptions`
  // from a layout effect keyed on this object (expo-router/build/views/
  // Screen.js), and this screen re-renders on every scroll report -- a fresh
  // object each time means setOptions on every one of them, which React
  // Navigation is documented to loop on in some cases.
  const screenOptions = useMemo(() => ({ gestureEnabled: activeTool === null }), [activeTool]);

  // Set when a zoom has asked the lesson to scroll somewhere, cleared by the
  // scroll event that answers it. See the scroll handler.
  const settlingAfterZoom = useRef(false);
  // Where a zoom wants the lesson, held until the pages have actually grown.
  // A scroll issued before that is clamped against the content as it still
  // is, which lands the reader short -- on another page, at the zoom ratios
  // involved.
  const pendingZoomScrollTop = useRef<number | null>(null);
  // The live scroll offset, every event, no re-render. `pdfScrollTop` is
  // throttled to 200pt because it decides which pages are mounted and that
  // tolerates being stale; a pinch does not -- 200pt is most of a page, and
  // the zoom lands that far from where the fingers were. Leaving a question
  // to read its source does not either: it has to come back to the pixel.
  const scrollTopExact = useRef(0);
  const readViewportTop = useCallback(() => scrollTopExact.current, []);

  const { data, isPending, isError, error } = useQuery({
    queryKey: ["documents", id],
    queryFn: () => getApiClient().getDocument(id),
  });
  const version = data?.current_version;
  // Only a PDF that actually processed is offered. `status` and
  // `error_message` used to be plumbed through the whole stack and read by
  // nobody, so a failed upload still rendered the toggle and dead-ended in
  // "Failed to load the lecture PDF." The admin who uploaded it sees the
  // real reason on the library screen instead, where the upload happens.
  const readyLecturePdf = data?.lecture_pdf?.status === "ready" ? data.lecture_pdf : null;
  const canvasReader =
    CANVAS_READER && activeTab === "lesson" && lessonViewMode === "pdf" && readyLecturePdf !== null;
  /** The text view of a lesson, which has annotations of its own to undo. */
  const textReader = activeTab === "lesson" && lessonViewMode === "text";
  // Derived rather than reset: the reader's stack lives in the reader, so
  // "there is something to undo" cannot outlive the reader that holds it,
  // and there is no stale `true` to remember to clear on the way out. The
  // text view's stack is this screen's, and lasts as long as the lesson.
  const canUndo = canvasReader ? readerCanUndo : textReader && undoDepth > 0;
  const readerHeight =
    readerTop === null ? 0 : Math.max(MIN_READER_HEIGHT, windowHeight - readerTop - TAB_BAR_SPACE);

  const textInk = useTextInk(id, version?.status === "ready", saveFailed);
  const explanations = useExplanations(id, version?.status === "ready");
  const me = useQuery({ queryKey: ["me"], queryFn: () => getApiClient().getMe() });
  const isAdmin = me.data?.role === "admin";

  const { data: annotations = [] } = useQuery({
    queryKey: ["annotations", id],
    queryFn: () => getApiClient().listAnnotations(id),
    enabled: version?.status === "ready",
  });

  const [actionMenuBlockIndex, setActionMenuBlockIndex] = useState<number | null>(null);
  // What the note being composed will be attached to. Offsets are present
  // when it came from the note tool (a passage you picked) and absent when it
  // came from the long-press menu, which selects a whole paragraph -- the
  // same two kinds of note the web creates, and what decides whether the
  // marker lands on the passage or at the end of the block.
  const [composing, setComposing] = useState<{
    blockIndex: number;
    start?: number;
    end?: number;
  } | null>(null);
  const [noteDraft, setNoteDraft] = useState("");
  const [viewingNote, setViewingNote] = useState<Annotation | null>(null);
  const [explainComingSoonVisible, setExplainComingSoonVisible] = useState(false);

  const createNoteMutation = useMutation({
    mutationFn: (target: { blockIndex: number; start?: number; end?: number }) =>
      getApiClient().createAnnotation(id, {
        type: "margin_note",
        block_index: target.blockIndex,
        start_offset: target.start,
        end_offset: target.end,
        note_text: noteDraft.trim(),
      }),
    onSuccess: (created) => {
      // The row the server made, so stepping back knows what to delete.
      pushUndo({ created: [created], removed: [] });
      queryClient.invalidateQueries({ queryKey: ["annotations", id] });
      setComposing(null);
      setNoteDraft("");
    },
  });

  // Edited in place (PATCH): the note keeps its id. Saved on Close, only
  // when the text actually changed.
  const noteEdit = useRef<string | null>(null);
  const updateNoteMutation = useMutation({
    mutationFn: ({ annotationId, text }: { annotationId: string; text: string }) =>
      getApiClient().updateAnnotation(id, annotationId, { note_text: text }),
    onSuccess: () => queryClient.invalidateQueries({ queryKey: ["annotations", id] }),
  });

  function closeNote() {
    const text = noteEdit.current;
    if (viewingNote && text !== null && text.trim() && text !== viewingNote.note_text) {
      updateNoteMutation.mutate({ annotationId: viewingNote.id, text });
    }
    noteEdit.current = null;
    setViewingNote(null);
  }

  // Bare requests: reporting and refetching belong to `applyAnnotations`
  // below, which every undoable change goes through, so that a caller cannot
  // make one without the other.
  const deleteAnnotationMutation = useMutation({
    mutationFn: (annotationId: string) => getApiClient().deleteAnnotation(id, annotationId),
  });

  const createAnnotationMutation = useMutation({
    mutationFn: (body: AnnotationCreateRequest) => getApiClient().createAnnotation(id, body),
  });

  /**
   * Applies a set of deletions and creations, and hands back what was
   * created -- or null if any of it failed.
   *
   * The web's `apply` (learn/[id]/page.tsx). Awaited rather than fired and
   * forgotten, which is what the undo stack needs: a step has to name the
   * rows it made, and those ids only exist once the server has answered.
   */
  async function applyAnnotations(
    remove: Annotation[],
    create: AnnotationCreateRequest[],
  ): Promise<Annotation[] | null> {
    try {
      await Promise.all(remove.map((mark) => deleteAnnotationMutation.mutateAsync(mark.id)));
      return await Promise.all(create.map((body) => createAnnotationMutation.mutateAsync(body)));
    } catch {
      saveFailed();
      return null;
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["annotations", id] });
    }
  }

  function pushUndo(op: AnnotationUndoOp<Annotation>) {
    undoStack.current = pushAnnotationUndo(undoStack.current, op);
    setUndoDepth(undoStack.current.length);
  }

  /** One step back in the text view: whatever that change created is
   * deleted, and whatever it removed is made again. */
  async function undoAnnotation() {
    const op = undoStack.current.pop();
    setUndoDepth(undoStack.current.length);
    if (!op) return;
    if (op.ink) {
      textInk.save(op.ink);
      return;
    }
    await applyAnnotations(op.created, op.removed.map(recreateRequest));
  }

  function changeInk(next: TextStroke[], before: TextStroke[]) {
    undoStack.current = [
      ...undoStack.current.slice(-(ANNOTATION_UNDO_LIMIT - 1)),
      { created: [], removed: [], ink: before },
    ];
    setUndoDepth(undoStack.current.length);
    textInk.save(next);
  }

  /** The note on screen, deleted -- and undoable, unlike editing its text.
   * A note has no restore endpoint, so stepping back makes a new row with
   * the same anchor and words. */
  async function deleteNote(note: Annotation) {
    if (!(await applyAnnotations([note], []))) return;
    pushUndo({ created: [], removed: [note] });
    setViewingNote(null);
  }

  async function handleSelectionSettled(blockIndex: number, start: number, end: number) {
    if (start === end) return;

    if (activeTool?.type === "note") {
      // The tool goes down as soon as the passage is picked: the next thing
      // to do is write the note, not mark another passage.
      setActiveTool(null);
      setComposing({ blockIndex, start, end });
      return;
    }

    // Marking clears the range first, whether a colour is going down or
    // being rubbed out: the highlights the range covers are deleted and the
    // parts of them outside it are recreated, since annotations have no
    // resize endpoint. Same partial-trim behaviour as the web eraser, now
    // applied to the highlighter too -- see clearHighlightRange for what
    // stacking a second colour on top of the first did instead.
    if (activeTool?.type === "highlight" || activeTool?.type === "eraser") {
      const { remove, keep } = clearHighlightRange(annotations, blockIndex, start, end);
      const create: AnnotationCreateRequest[] = keep.map((piece) => ({
        ...recreateRequest(piece.mark),
        start_offset: piece.start,
        end_offset: piece.end,
      }));
      if (activeTool.type === "highlight") {
        create.push({
          type: "highlight",
          block_index: blockIndex,
          start_offset: start,
          end_offset: end,
          color: activeTool.color,
        });
      }
      // A drag that found nothing to trim and is laying nothing down is not
      // a change, and must not cost a press of Undo that does nothing.
      if (remove.length === 0 && create.length === 0) return;
      const created = await applyAnnotations(remove, create);
      // The whole drag is one step: the marks it cut, the pieces it put back
      // and the colour it laid down all go back together.
      if (created) pushUndo({ created, removed: remove });
    }
  }

  // Off while marking (a sideways drag is a selection then) and in PDF
  // view, where drags pan, zoom and draw.
  const swipeHandlers = useTabSwipe(
    !(activeTab === "lesson" && (activeTool !== null || lessonViewMode === "pdf")),
    (direction) => {
      const next = TABS[TABS.findIndex((tab) => tab.key === activeTab) + direction];
      if (!next) return;
      setActiveTab(next.key);
      setSeeInLesson(null);
    },
  );

  if (isPending) {
    return (
      <View style={styles.container}>
        <Text style={styles.loading}>{t("common.loading")}</Text>
      </View>
    );
  }

  if (isError) {
    return (
      <View style={styles.container}>
        <Text style={styles.error}>
          {t("lesson.loadLectureFailed", { message: (error as Error).message })}
        </Text>
      </View>
    );
  }

  const blocks = version?.status === "ready" ? (version.extracted_content?.blocks ?? []) : [];
  const sourcesByBlock = new Map<number, { start: number; end: number }[]>();
  for (const quote of seeInLesson?.quotes ?? []) {
    blocks.forEach((block, index) => {
      const found = block.type === "paragraph" ? findQuote(block.text ?? "", quote) : null;
      if (found) sourcesByBlock.set(index, [...(sourcesByBlock.get(index) ?? []), found]);
    });
  }

  function showSources(questionId: string, quotes: string[]) {
    const first = blocks.findIndex(
      (block) => block.type === "paragraph" && quotes.some((q) => findQuote(block.text ?? "", q)),
    );
    // A PDF page carries no text runs to search, so the passage is shown
    // in the text view only.
    if (first < 0) {
      Alert.alert(t("lesson.seeInLesson"), t("lesson.passageGoneText"));
      return;
    }
    setSeeInLesson({ questionId, quotes, returnY: scrollTopExact.current });
    pendingSourceBlock.current = first;
    setActiveTool(null);
    setLessonViewMode("text");
    setActiveTab("lesson");
  }

  function backToQuizzes() {
    const returnY = seeInLesson?.returnY ?? 0;
    setSeeInLesson(null);
    setActiveTab("quizzes");
    requestAnimationFrame(() => scrollRef.current?.scrollTo({ y: returnY, animated: false }));
  }

  const chapter = data.chapter ?? null;

  // Back to where the lesson was opened from; opened straight from a link
  // (nothing to go back to), to the lesson's book. The mobile library has no
  // chapter page -- pushing `/learn/library/{book}/{chapter}` used to land
  // on a route that doesn't exist, so the back button did nothing useful.
  function goBack() {
    if (router.canGoBack()) router.back();
    else if (chapter) router.navigate(`/learn/library/${chapter.book_id}`);
    else router.navigate("/learn");
  }

  const tabLabel = t(TABS.find((tab) => tab.key === activeTab)!.label);

  /** The lesson's blocks on the Text sheet, each reporting where it sits. */
  function renderSheetBlocks(sheetBlocks: typeof blocks) {
    const first = sheetBlocks.findIndex((b) => b.type !== "image" || b.image_path);
    return sheetBlocks.map((block, index) => {
      if (block.type === "image" && !block.image_path) return null;
      const kind =
        block.type === "heading" ? "heading" : block.type === "image" ? "image" : "paragraph";
      return (
        <SheetBlock
          key={index}
          index={index}
          kind={kind}
          onLayoutY={(y) => {
            // The first quoted passage, a third of the way down.
            if (pendingSourceBlock.current !== index) return;
            pendingSourceBlock.current = null;
            scrollRef.current?.scrollTo({
              y: Math.max(0, sheetY.current + y - windowHeight / 3),
            });
          }}
        >
          {renderSheetBlock(block, index, index === first)}
        </SheetBlock>
      );
    });
  }

  function renderSheetBlock(block: (typeof blocks)[number], index: number, first: boolean) {
    if (block.type === "heading") {
      return <SheetHeading text={block.text ?? ""} first={first} />;
    }
    if (block.type === "image") return <ExtractedImage path={block.image_path!} />;
    // With the pen or eraser in hand the sheet's ink surface takes the
    // touches; the paragraphs only paint (and the eraser reads their lines).
    if (activeTool) {
      return (
        <MarkableParagraph
          text={block.text ?? ""}
          blockIndex={index}
          annotations={annotations}
          onMark={handleSelectionSettled}
          onMarkingChange={setMarking}
        />
      );
    }
    return (
      <AnnotatedParagraph
        text={block.text ?? ""}
        blockIndex={index}
        annotations={annotations}
        sources={sourcesByBlock.get(index)}
        onLongPress={() => setActionMenuBlockIndex(index)}
        onOpenNote={setViewingNote}
      />
    );
  }
  // The same marking tools in both views of the lesson.
  const lessonTools =
    activeTab === "lesson" &&
    (lessonViewMode === "pdf" ? readyLecturePdf !== null : version?.status === "ready");
  const markingHint = !lessonTools
    ? null
    : explaining
      ? t("lesson.explanations.toolHint")
      : activeTool?.type === "highlight" || activeTool?.type === "note"
        ? t("lesson.tools.holdToMark")
        : activeTool?.type === "pen"
          ? t("lesson.tools.penHint")
          : activeTool?.type === "eraser"
            ? t("lesson.tools.eraserHint")
            : null;

  return (
    <TextScaleContext.Provider value={textScale}>
      {/* iOS's swipe-from-the-left-edge-to-go-back stands down while a tool
          is in hand. The ink canvas covers the page's left writing margin,
          which is exactly where that gesture lives, and a native recogniser
          wins against a JS responder every time: a stroke started there was
          cancelled mid-draw and thrown away, so drawing only worked if the
          first movement was vertical. Put the tool down and the swipe is
          back. */}
      <Stack.Screen options={screenOptions} />
      <View style={styles.screenRoot} {...swipeHandlers}>
        <ScrollView
          // Without this the three places that call `scrollRef.current
          // ?.scrollTo` -- a zoom keeping its place, the way back from "see
          // in lesson", and jumping to a quoted passage -- all silently did
          // nothing, because the optional call swallowed a null ref.
          ref={scrollRef}
          testID="lesson-scroll"
          style={styles.container}
          contentContainerStyle={[
            styles.content,
            activeTab === "review" && styles.contentWithReviewBar,
          ]}
          scrollEventThrottle={32}
          // With the pen or eraser up on a PDF page, a drag draws or erases;
          // put the tool down to scroll.
          // A mark being dragged locks it too, until the finger lifts, and
          // so does a pinch zooming a page.
          scrollEnabled={
            !canvasReader &&
            !marking &&
            !zooming &&
            !(
              activeTab === "lesson" &&
              (activeTool?.type === "pen" || activeTool?.type === "eraser")
            )
          }
          onContentSizeChange={() => {
            // The pages have been laid out at the new zoom, so the offset a
            // zoom asked for is now reachable.
            const y = pendingZoomScrollTop.current;
            if (y === null) return;
            pendingZoomScrollTop.current = null;
            settlingAfterZoom.current = true;
            scrollRef.current?.scrollTo({ y, animated: false });
          }}
          onScroll={(event) => {
            const y = event.nativeEvent.contentOffset.y;
            scrollTopExact.current = y;
            // Normally only worth re-reading once it has moved half a page;
            // but right after a zoom, take whatever the scroll view actually
            // settled on. The offset a zoom asks for can be clamped -- the
            // content has not grown yet, or the target is past the end --
            // and this is what decides which pages the reader mounts, so a
            // stale one leaves blank pages on screen.
            const settling = settlingAfterZoom.current;
            if (lessonViewMode === "pdf" && (settling || Math.abs(y - pdfScrollTop) > 200)) {
              settlingAfterZoom.current = false;
              setPdfScrollTop(y);
            }
            if (titleBottom === null) return;
            // 64 = the top notch's height: the h1 is "away" once it's under it.
            const hidden = event.nativeEvent.contentOffset.y > titleBottom - 64;
            if (hidden !== titleHidden) setTitleHidden(hidden);
          }}
        >
          <View style={styles.lessonHeader}>
            <Pressable
              onPress={() => chapter && router.navigate(`/learn/library/${chapter.book_id}`)}
              disabled={!chapter}
              accessibilityRole={chapter ? "link" : undefined}
            >
              <Text style={styles.breadcrumb}>{chapter ? chapter.title : tabLabel}</Text>
            </Pressable>
            <Text
              style={styles.title}
              accessibilityRole="header"
              onLayout={(event) => {
                const { y, height } = event.nativeEvent.layout;
                setTitleBottom(y + height);
              }}
            >
              {data.title}
            </Text>
          </View>

          {/* The design's mobile dots: under the title on a phone. */}
          <View style={styles.dots}>
            <Dot label={t("lesson.backToLibrary")} onPress={goBack}>
              <ArrowLeftIcon color={colors.foreground} />
            </Dot>
            {activeTab === "lesson" && readyLecturePdf && (
              <SegmentedSwitch
                label={t("lesson.viewMode")}
                options={VIEW_MODES.map((option) => ({ ...option, label: t(option.label) }))}
                value={lessonViewMode}
                onChange={(mode) => {
                  setLessonViewMode(mode);
                  // The pen only draws on PDF pages.
                  if (activeTool?.type === "pen") setActiveTool(null);
                }}
              />
            )}
          </View>

          {activeTab === "review" && (
            <ReviewArticle
              version={version}
              spansByBlock={review.spansByBlock}
              currentCardId={review.currentCardId}
              hints={review.hints}
            />
          )}
          {/* Kept mounted (hidden) during a "See in lesson" visit, so the
              way back finds the question with its answer still shown. */}
          {(activeTab === "quizzes" || seeInLesson) && (
            <View style={activeTab !== "quizzes" && styles.hidden}>
              <QuizzesTab documentId={id} onSeeInLesson={showSources} />
            </View>
          )}
          {activeTab === "flashcards" && <FlashcardsTab documentId={id} />}

          {canvasReader && readyLecturePdf && (
            <View
              testID="pdf-reader-box"
              onLayout={(event) => setReaderTop(event.nativeEvent.layout.y)}
            >
              <PdfReader
                ref={readerRef}
                onUndoChange={setReaderCanUndo}
                documentId={id}
                pageCount={readyLecturePdf.page_count}
                height={readerHeight}
                // The note tool never reaches a page: it is for the text
                // view, and switching views puts it down.
                tool={activeTool?.type === "note" ? null : activeTool}
                onSaveError={saveFailed}
              />
            </View>
          )}

          {!canvasReader &&
            activeTab === "lesson" &&
            lessonViewMode === "pdf" &&
            readyLecturePdf && (
              <PdfLessonView
                documentId={id}
                pageCount={readyLecturePdf.page_count}
                // The note tool never reaches here: it is disabled outside the
                // text view, and switching views puts it down.
                tool={activeTool?.type === "note" ? null : activeTool}
                viewportTop={pdfScrollTop}
                onMarkingChange={setMarking}
                onZoomingChange={setZooming}
                // A zoom keeps whatever was under the pinch under the pinch,
                // which is also what keeps the page being read -- and so the
                // mounted pages -- from moving.
                readViewportTop={readViewportTop}
                onZoomCommit={(y) => {
                  // Optimistic, so the mounted window follows at once; the
                  // actual scroll waits for onContentSizeChange above, and the
                  // scroll event that answers it corrects this.
                  setPdfScrollTop(y);
                  pendingZoomScrollTop.current = y;
                }}
                onSaveError={saveFailed}
              />
            )}

          {activeTab === "lesson" && lessonViewMode === "text" && (
            <>
              {!version && <Text style={styles.hint}>{t("lesson.notProcessed")}</Text>}
              {version?.status === "processing" && (
                <Text style={styles.hint}>{t("lesson.processing")}</Text>
              )}
              {version?.status === "failed" && (
                <Text style={styles.error}>
                  {t("lesson.processingFailed", {
                    message: version.error_message ?? t("lesson.unknownError"),
                  })}
                </Text>
              )}
              {version?.status === "ready" && version.extracted_content && (
                <View
                  // Out to the screen's edges, so the pen works beside the
                  // text too (a view takes touches only inside its parent).
                  style={styles.sheetBleed}
                  onLayout={(event) => (sheetY.current = event.nativeEvent.layout.y)}
                >
                  <TextSheet
                    // The content's side padding is the side notches' room.
                    availableWidth={windowWidth - 2 * CONTENT_SIDE_PADDING}
                    // The side padding is the pen's too: a line may start
                    // beside the text.
                    sideRoom={CONTENT_SIDE_PADDING}
                    strokes={textInk.strokes}
                    inkTool={
                      activeTool?.type === "pen"
                        ? { kind: "pen", color: activeTool.color, size: activeTool.size }
                        : activeTool?.type === "eraser"
                          ? { kind: "eraser", size: activeTool.size }
                          : null
                    }
                    onStrokes={changeInk}
                    onEraseLetters={(blockIndex, start, end) =>
                      void handleSelectionSettled(blockIndex, start, end)
                    }
                    explanations={explanations.explanations}
                    isAdmin={isAdmin}
                    explainTool={explaining}
                    onSaveExplanation={async (draft) => {
                      const ok = await explanations.save(draft);
                      if (ok) setExplaining(false);
                      return ok;
                    }}
                    onDeleteExplanation={(e) => void explanations.remove(e)}
                    onPickImage={explanations.pickImage}
                  >
                    {renderSheetBlocks(version.extracted_content.blocks)}
                  </TextSheet>
                </View>
              )}
            </>
          )}
          {activeTab === "lesson" && !canvasReader && (
            <>
              <LessonPlanFooter documentId={id} />
              <LessonNav documentId={id} />
            </>
          )}
        </ScrollView>

        <View style={styles.topNotch} pointerEvents="box-none">
          <NotchTabs
            tabs={TABS.map((entry) => ({ ...entry, label: t(entry.label) }))}
            active={activeTab}
            onChange={(key) => {
              setActiveTab(key);
              setActiveTool(null);
              setSeeInLesson(null);
            }}
            label={t("lesson.sections")}
            header={
              titleHidden ? (
                <Text numberOfLines={1} style={styles.notchTitle}>
                  {chapter ? <Text style={styles.notchKicker}>{chapter.title} · </Text> : null}
                  {data.title}
                </Text>
              ) : null
            }
          />
        </View>

        {/* Pinned under the top notch rather than at the top of the text:
            the reader is usually scrolled well past that when picking a
            colour, and a hint they can't see is no hint. */}
        {markingHint && (
          <View style={styles.markHint} pointerEvents="none">
            <Text style={styles.markHintText}>{markingHint}</Text>
          </View>
        )}

        {seeInLesson && activeTab === "lesson" && (
          <Pressable style={styles.backBar} onPress={backToQuizzes} accessibilityRole="button">
            <Text style={styles.backBarText}>{t("lesson.backToQuizzes")}</Text>
          </Pressable>
        )}

        <ToolNotch
          explainToolAvailable={
            isAdmin && activeTab === "lesson" && lessonViewMode === "text" && lessonTools
          }
          explaining={explaining}
          onExplainTool={() => {
            if (!explaining) setActiveTool(null);
            setExplaining(!explaining);
          }}
          activeTool={activeTool}
          onToolChange={setActiveTool}
          penSize={penSize}
          onPenSize={(size) => {
            setPenSize(size);
            // Not setActiveTool: changing nib keeps a highlight anchor.
            setActiveToolState((current) =>
              current?.type === "pen" ? { ...current, size } : current,
            );
          }}
          eraserSize={eraserSize}
          onEraserSize={(size) => {
            setEraserSize(size);
            setActiveToolState((current) =>
              current?.type === "eraser" ? { ...current, size } : current,
            );
          }}
          toolsEnabled={lessonTools}
          penAvailable={activeTab === "lesson"}
          noteAvailable={activeTab === "lesson" && lessonViewMode === "text"}
          onContents={() => setActiveDrawer("toc")}
          onExplain={() => setExplainComingSoonVisible(true)}
          // Review only: both lesson views are sheets you draw on, so their
          // type is sized by zooming (a pinch) rather than resized, which
          // would move every drawing.
          textScaleAvailable={activeTab === "review"}
          onTextScale={() =>
            setTextScale(
              (current) => TEXT_SCALES[(TEXT_SCALES.indexOf(current) + 1) % TEXT_SCALES.length]!,
            )
          }
          undoAvailable={canvasReader || textReader}
          canUndo={canUndo}
          onUndo={() => {
            if (canvasReader) readerRef.current?.undo();
            else void undoAnnotation();
          }}
        />

        <Pressable
          style={[styles.edgeButton, activeTab === "review" && styles.edgeButtonRaised]}
          onPress={() => setActiveDrawer("notes")}
          accessibilityRole="button"
          accessibilityLabel={t("lesson.panel.notes")}
        >
          <SparkleIcon color={colors.foreground} />
        </Pressable>

        {activeTab === "review" && <ReviewBar review={review} />}
        {activeTab === "review" && <CardsOverlay review={review} blocks={blocks} />}

        <Modal
          visible={actionMenuBlockIndex !== null}
          transparent
          animationType="fade"
          onRequestClose={() => setActionMenuBlockIndex(null)}
        >
          <View style={styles.modalBackdrop}>
            <View style={styles.modalCard}>
              <Pressable
                onPress={() => {
                  // No offsets: a note on the paragraph as a whole.
                  if (actionMenuBlockIndex !== null) {
                    setComposing({ blockIndex: actionMenuBlockIndex });
                  }
                  setActionMenuBlockIndex(null);
                }}
                style={styles.actionMenuItem}
                accessibilityRole="button"
                // The header's t("lesson.panel.notes") button (whole-lesson notes panel) has the
                // same visible label as this menu item (adds a margin note on
                // the selected block) — distinct accessible names keep screen
                // readers from announcing two identically-named buttons.
                accessibilityLabel={t("lesson.panel.addNoteMenu")}
              >
                <Text style={styles.actionMenuItemText}>{t("lesson.panel.notes")}</Text>
              </Pressable>
              <Pressable
                onPress={() => {
                  setExplainComingSoonVisible(true);
                  setActionMenuBlockIndex(null);
                }}
                style={styles.actionMenuItem}
                accessibilityRole="button"
              >
                <Text style={styles.actionMenuItemText}>{t("lesson.tools.explain")}</Text>
              </Pressable>
              <Pressable
                onPress={() => setActionMenuBlockIndex(null)}
                style={styles.modalButton}
                accessibilityRole="button"
              >
                <Text style={styles.modalButtonText}>{t("common.cancel")}</Text>
              </Pressable>
            </View>
          </View>
        </Modal>

        <Modal
          visible={explainComingSoonVisible}
          transparent
          animationType="fade"
          onRequestClose={() => setExplainComingSoonVisible(false)}
        >
          <View style={styles.modalBackdrop}>
            <View style={styles.modalCard}>
              <Text style={styles.modalTitle}>{t("lesson.tools.explain")}</Text>
              <Text style={styles.hint}>{t("lesson.tools.explainSoon")}</Text>
              <Pressable
                onPress={() => setExplainComingSoonVisible(false)}
                style={[styles.modalButton, styles.modalButtonPrimary]}
                accessibilityRole="button"
              >
                <Text style={styles.modalButtonPrimaryText}>{t("lesson.tools.gotIt")}</Text>
              </Pressable>
            </View>
          </View>
        </Modal>

        {/* Both note modals hold a multiline input, where the return key
            inserts a newline instead of dismissing the keyboard -- so a tap
            on the dimmed page puts it away, and the card rides above it
            rather than being covered by it. Without either, the keyboard
            came up with the note and could not be sent back down. */}
        <Modal
          visible={composing !== null}
          transparent
          animationType="fade"
          onRequestClose={() => setComposing(null)}
        >
          <Pressable style={styles.modalBackdrop} onPress={Keyboard.dismiss}>
            <KeyboardAvoidingView
              style={styles.modalLift}
              behavior={Platform.OS === "ios" ? "padding" : "height"}
            >
              <View style={[styles.modalCard, styles.noteCard]}>
                <Text style={styles.modalTitle}>{t("lesson.panel.addNote")}</Text>
                <TextInput
                  style={[styles.modalInput, styles.noteInput]}
                  value={noteDraft}
                  onChangeText={setNoteDraft}
                  placeholder={t("lesson.panel.notePlaceholder")}
                  multiline
                  autoFocus
                />
                <View style={styles.modalActions}>
                  <Pressable
                    onPress={() => {
                      setComposing(null);
                      setNoteDraft("");
                    }}
                    style={styles.modalButton}
                    accessibilityRole="button"
                  >
                    <Text style={styles.modalButtonText}>{t("common.cancel")}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => composing && createNoteMutation.mutate(composing)}
                    style={[styles.modalButton, styles.modalButtonPrimary]}
                    disabled={!noteDraft.trim() || createNoteMutation.isPending}
                    accessibilityRole="button"
                  >
                    {createNoteMutation.isPending ? (
                      <ActivityIndicator color={colors.primaryForeground} />
                    ) : (
                      <Text style={styles.modalButtonPrimaryText}>{t("common.save")}</Text>
                    )}
                  </Pressable>
                </View>
              </View>
            </KeyboardAvoidingView>
          </Pressable>
        </Modal>

        <Modal
          visible={viewingNote !== null}
          transparent
          animationType="fade"
          onRequestClose={closeNote}
        >
          <Pressable style={styles.modalBackdrop} onPress={Keyboard.dismiss}>
            <KeyboardAvoidingView
              style={styles.modalLift}
              behavior={Platform.OS === "ios" ? "padding" : "height"}
            >
              <View style={[styles.modalCard, styles.noteCard]}>
                <Text style={styles.modalTitle}>{t("lesson.panel.note")}</Text>
                {viewingNote && (
                  <TextInput
                    // Keyed by note so reopening another note starts from its text.
                    key={viewingNote.id}
                    style={[styles.modalInput, styles.noteInput]}
                    defaultValue={viewingNote.note_text ?? ""}
                    onChangeText={(text) => {
                      noteEdit.current = text;
                    }}
                    multiline
                    accessibilityLabel={t("lesson.panel.noteText")}
                  />
                )}
                <View style={styles.modalActions}>
                  <Pressable
                    onPress={closeNote}
                    style={styles.modalButton}
                    accessibilityRole="button"
                  >
                    <Text style={styles.modalButtonText}>{t("common.close")}</Text>
                  </Pressable>
                  <Pressable
                    onPress={() => void (viewingNote && deleteNote(viewingNote))}
                    style={styles.modalButton}
                    accessibilityRole="button"
                  >
                    <Text style={styles.deleteText}>{t("common.delete")}</Text>
                  </Pressable>
                </View>
              </View>
            </KeyboardAvoidingView>
          </Pressable>
        </Modal>

        <TocModal
          visible={activeDrawer === "toc"}
          onClose={() => setActiveDrawer(null)}
          chapter={chapter}
          currentDocumentId={id}
        />
        <NotesModal
          visible={activeDrawer === "notes"}
          onClose={() => setActiveDrawer(null)}
          documentId={id}
        />
      </View>
    </TextScaleContext.Provider>
  );
}

const useStyles = makeStyles((colors) => ({
  toolAa: {
    fontSize: 13,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
  },
  flashcardHint: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.semibold,
    color: "#5F6269",
  },
  reviewBarInline: {
    alignItems: "center",
    gap: spacing.sm,
    paddingVertical: spacing.md,
  },
  cardsScrim: {
    flex: 1,
    justifyContent: "center",
    paddingHorizontal: 24,
    backgroundColor: colors.scrim,
  },
  cardsDismiss: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
  },
  // Light paper in both themes, so its text uses the light palette.
  paperCard: {
    borderRadius: 18,
    padding: 24,
    backgroundColor: colors.paper,
    ...shadows.card,
  },
  cardMeta: {
    flexDirection: "row",
    justifyContent: "space-between",
    gap: 10,
    marginBottom: 14,
  },
  cardMetaText: {
    flexShrink: 1,
    fontSize: 12,
    fontWeight: fontWeights.bold,
    letterSpacing: 1.2,
    textTransform: "uppercase",
    color: "#6C6F76",
  },
  cardSentence: {
    fontSize: 19,
    lineHeight: 29,
    color: "#1D1F23",
  },
  cardRevealed: {
    fontWeight: fontWeights.bold,
    color: "#1D1F23",
    backgroundColor: "rgba(47, 111, 159, 0.10)",
  },
  cardsClose: {
    textAlign: "center",
    fontSize: 14,
    fontWeight: fontWeights.bold,
    color: colors.accent,
  },
  // The web toast's place and shape: a pill under the top notch.
  markHint: {
    position: "absolute",
    top: 76,
    left: 56,
    right: 16,
    alignItems: "center",
  },
  markHintText: {
    backgroundColor: colors.foreground,
    color: colors.background,
    fontSize: 13,
    fontWeight: fontWeights.bold,
    borderRadius: 999,
    paddingVertical: 7,
    paddingHorizontal: 14,
    overflow: "hidden",
    textAlign: "center",
  },
  // A mark being dragged, before it is made: the web's preview tint.
  markPreview: {
    backgroundColor: pageColors.noteSelection,
  },
  hidden: {
    display: "none",
  },
  quizSource: {
    backgroundColor: pageColors.quizSourceFillText,
    textDecorationLine: "underline",
    textDecorationColor: pageColors.quizSourceLine,
  },
  backBar: {
    position: "absolute",
    top: 72,
    alignSelf: "center",
    paddingHorizontal: 16,
    paddingVertical: 8,
    borderRadius: 999,
    backgroundColor: colors.foreground,
    ...shadows.notch,
  },
  backBarText: {
    fontSize: 14,
    fontWeight: fontWeights.bold,
    color: colors.background,
  },
  lessonHeader: {
    paddingTop: 30,
  },
  dots: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "center",
    gap: 8,
  },
  dotText: {
    fontSize: 14,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
  },
  topNotch: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    paddingHorizontal: 12,
  },
  notchTitle: {
    paddingHorizontal: 8,
    paddingBottom: 4,
    fontSize: 16,
    lineHeight: 21,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
  },
  notchKicker: {
    fontWeight: fontWeights.semibold,
    color: colors.mutedForeground,
  },
  toolNotch: {
    position: "absolute",
    left: 0,
    top: "30%",
    // Explicit, so the ScrollView inside has a width to lay out in, and
    // capped so the notch can never reach the bottom tab bar.
    width: 42,
    maxHeight: "58%",
    backgroundColor: colors.background,
    borderWidth: 1,
    borderLeftWidth: 0,
    borderColor: colors.border,
    borderTopRightRadius: 16,
    borderBottomRightRadius: 16,
    ...shadows.notch,
  },
  toolNotchTools: {
    paddingVertical: 8,
    paddingHorizontal: 4,
    gap: 2,
    alignItems: "center",
  },
  tool: {
    width: 34,
    height: 34,
    borderRadius: 10,
    alignItems: "center",
    justifyContent: "center",
  },
  toolActive: {
    backgroundColor: colors.foreground,
  },
  // A pen size in use: outlined rather than filled, so it reads as an
  // option of the (filled) pen above it rather than a second tool.
  toolSelected: {
    backgroundColor: colors.muted,
    borderWidth: 1.5,
    borderColor: colors.foreground,
  },
  penSizeDot: {
    borderRadius: 999,
    backgroundColor: colors.foreground,
  },
  toolDisabled: {
    opacity: 0.35,
  },
  swatch: {
    width: 14,
    height: 20,
    borderRadius: 4,
  },
  swatchActive: {
    width: 18,
    height: 24,
    borderWidth: 2,
    borderColor: colors.foreground,
  },
  toolSeparator: {
    width: 20,
    height: 1,
    marginVertical: 4,
    backgroundColor: colors.border,
  },
  edgeButton: {
    position: "absolute",
    right: 0,
    top: "50%",
    width: 40,
    height: 48,
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: colors.background,
    borderWidth: 1,
    borderRightWidth: 0,
    borderColor: colors.border,
    borderTopLeftRadius: 16,
    borderBottomLeftRadius: 16,
    ...shadows.notch,
  },
  edgeButtonRaised: {
    top: "35%",
  },
  reviewCountRow: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.sm,
  },
  reviewCount: {
    fontSize: 13,
    fontWeight: fontWeights.semibold,
    color: colors.mutedForeground,
  },
  showButton: {
    minWidth: 220,
    alignItems: "center",
    paddingVertical: 12,
    borderRadius: 12,
    borderWidth: 1.5,
    borderColor: "#DEDBD2",
    backgroundColor: colors.paper,
  },
  showButtonText: {
    fontSize: 15,
    fontWeight: fontWeights.extrabold,
    color: "#1D1F23",
  },
  // A paper button outlined in its grade's colour, with dark text -- the web
  // GradeButtons' PAPER_BUTTON (learn/[id]/grade-bar.tsx), which is what
  // design.md §11 asks for. This used to put the colour on the *text* and
  // give all four the same flat border, so the row read as four greyed-out
  // buttons with oddly coloured words in them. The caller supplies
  // `borderColor` from the grade's tone.
  //
  // The four share the row rather than each claiming 62px: "Din nou" next to
  // "10 minute" is wider than that on a narrow phone, and the row has no
  // flexWrap, so the fourth button used to be clipped off the edge.
  gradeButton: {
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
    alignItems: "center",
    justifyContent: "center",
    gap: 2,
    paddingVertical: 10,
    paddingHorizontal: 6,
    borderRadius: 12,
    borderWidth: 1.5,
    backgroundColor: colors.paper,
  },
  gradeInterval: {
    fontSize: 12,
    fontWeight: fontWeights.semibold,
    // Paper tokens, not the page's: these buttons stay light in dark mode,
    // so their text has to as well.
    color: colors.paperMutedForeground,
  },
  gradeButtonText: {
    fontSize: 15,
    fontWeight: fontWeights.extrabold,
    color: colors.paperForeground,
  },
  clozeGap: {
    fontSize: 15,
    fontWeight: fontWeights.semibold,
    color: colors.cloze,
    backgroundColor: colors.clozeBg,
  },
  clozeCurrent: {
    textDecorationLine: "underline",
    textDecorationColor: colors.cloze,
  },
  screenRoot: {
    flex: 1,
  },
  container: {
    flex: 1,
    backgroundColor: colors.background,
  },
  content: {
    // Room for the top notch above and the side notches either side
    // (design.md §13: 50px side padding on a phone).
    paddingTop: 64,
    paddingHorizontal: CONTENT_SIDE_PADDING,
    paddingBottom: TAB_BAR_SPACE,
    gap: spacing.md,
  },
  contentWithReviewBar: {
    // Keeps the last line of lesson text from sitting under the fixed
    // review bar at the bottom of the screen.
    paddingBottom: spacing.xl * 3,
  },
  backLink: {
    fontSize: fontSizes.sm,
    color: colors.mutedForeground,
  },
  breadcrumb: {
    fontSize: fontSizes.xs,
    fontWeight: fontWeights.bold,
    letterSpacing: 1.7,
    textTransform: "uppercase",
    color: colors.mutedForeground,
  },
  title: {
    marginTop: 6,
    fontSize: 28,
    lineHeight: 32,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
  },
  // The overlay chrome these two sheets used now lives in @/lib/overlay, so
  // the question of the day gets the same sheet rather than a fourth copy.
  tocRow: {
    borderRadius: 8,
    paddingVertical: 6,
    paddingHorizontal: 8,
  },
  tocRowActive: {
    backgroundColor: colors.muted,
  },
  tocRowActiveText: {
    fontWeight: fontWeights.extrabold,
  },
  tocSection: {
    marginBottom: spacing.md,
  },
  quizzesTab: {
    gap: spacing.md,
  },
  tabLink: {
    fontSize: fontSizes.sm,
    color: colors.primary,
  },
  tabList: {
    gap: spacing.xs,
  },
  tabListRow: {
    borderWidth: 0,
    borderRadius: 0,
    paddingVertical: spacing.sm,
    paddingHorizontal: 0,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  heading: {
    marginTop: spacing.md,
    paddingTop: spacing.md,
    borderTopWidth: 1,
    borderTopColor: colors.border,
    fontSize: 22,
    lineHeight: 27,
    fontWeight: fontWeights.extrabold,
    color: colors.foreground,
  },
  paragraph: {
    fontSize: 17,
    lineHeight: 27,
    color: colors.foreground,
  },
  sheetBleed: { marginHorizontal: -CONTENT_SIDE_PADDING },
  // One part of a paragraph cut for an explanation panel: no gap of its
  // own, so the parts sit line on line as the whole did.
  paragraphPart: { marginBottom: 0 },
  // The web sheet's body weight, so both lay the same words on a line.
  sheetText: {
    fontWeight: fontWeights.medium,
  },
  // A note's passage and its inline bubble, in the design's note blue
  // (pageColors, unthemed -- the lesson page's own colours, like the web's
  // NoteBubble). `textDecorationStyle` is iOS-only; Android draws a solid
  // underline in the same colour, which is the right fallback.
  noteRun: {
    textDecorationLine: "underline",
    textDecorationStyle: "dashed",
    textDecorationColor: pageColors.noteUnderline,
  },
  noteMarker: {
    fontSize: 13,
    fontWeight: fontWeights.bold,
    color: pageColors.noteBubbleIcon,
    backgroundColor: pageColors.noteBubble,
  },
  noteRow: {
    flexDirection: "row",
    marginTop: spacing.xs,
  },
  noteBadge: {
    borderRadius: 999,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.muted,
    paddingVertical: 2,
    paddingHorizontal: spacing.xs,
  },
  noteBadgeText: {
    fontSize: fontSizes.xs,
    color: colors.mutedForeground,
  },
  hint: {
    fontSize: fontSizes.sm,
    color: colors.mutedForeground,
  },
  rowTitle: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.medium,
    color: colors.foreground,
  },
  image: {
    width: "100%",
    aspectRatio: 4 / 3,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
  },
  imagePlaceholder: {
    height: 150,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: colors.border,
    alignItems: "center",
    justifyContent: "center",
  },
  error: {
    color: colors.danger,
    fontSize: fontSizes.sm,
  },
  loading: {
    color: colors.mutedForeground,
    fontSize: fontSizes.sm,
  },
  modalBackdrop: {
    flex: 1,
    backgroundColor: "rgba(0, 0, 0, 0.4)",
    alignItems: "center",
    justifyContent: "center",
    padding: spacing.xl,
  },
  // Between the backdrop and the card: the KeyboardAvoidingView that lifts
  // the card clear of the keyboard. It has to carry the card's own width
  // rules, since it now sits where the card used to.
  modalLift: {
    width: "100%",
    maxWidth: 400,
    justifyContent: "center",
  },
  modalCard: {
    width: "100%",
    maxWidth: 400,
    borderRadius: 12,
    backgroundColor: colors.background,
    padding: spacing.lg,
    gap: spacing.sm,
  },
  // In-text notes are meant to be short, so they open in a small pop-up
  // rather than a page-wide card; a long note scrolls inside the field.
  noteCard: {
    maxWidth: 300,
    alignSelf: "center",
    padding: spacing.md,
  },
  noteInput: {
    minHeight: 64,
    maxHeight: 180,
  },
  modalTitle: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.semibold,
    color: colors.foreground,
  },
  modalInput: {
    minHeight: 80,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
    fontSize: 15,
    color: colors.foreground,
    textAlignVertical: "top",
    backgroundColor: colors.background,
  },
  actionMenuItem: {
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.xs,
  },
  actionMenuItemText: {
    fontSize: fontSizes.base,
    fontWeight: fontWeights.medium,
    color: colors.foreground,
  },
  modalActions: {
    flexDirection: "row",
    justifyContent: "flex-end",
    gap: spacing.sm,
  },
  modalButton: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.md,
    alignItems: "center",
    justifyContent: "center",
  },
  modalButtonText: {
    color: colors.foreground,
    fontWeight: fontWeights.medium,
    fontSize: fontSizes.sm,
  },
  modalButtonPrimary: {
    backgroundColor: colors.primary,
    borderColor: colors.primary,
    borderRadius: 10,
  },
  modalButtonPrimaryText: {
    color: colors.primaryForeground,
    fontWeight: fontWeights.medium,
    fontSize: fontSizes.sm,
  },
  deleteText: {
    color: colors.danger,
    fontWeight: fontWeights.medium,
    fontSize: fontSizes.sm,
  },
  clozeHidden: {
    color: colors.cloze,
  },
  clozeRevealed: {
    fontWeight: fontWeights.bold,
    color: colors.foreground,
    backgroundColor: colors.clozeBg,
  },
  reviewBar: {
    position: "absolute",
    left: 0,
    right: 0,
    bottom: 0,
    alignSelf: "center",
    borderTopLeftRadius: 22,
    borderTopRightRadius: 22,
    borderWidth: 1,
    borderBottomWidth: 0,
    borderColor: colors.border,
    backgroundColor: colors.background,
    paddingHorizontal: spacing.md,
    paddingTop: 12,
    paddingBottom: 18,
    gap: spacing.sm,
    alignItems: "center",
    ...shadows.notch,
    shadowOffset: { width: 0, height: -6 },
  },
  reviewGradeRow: {
    flexDirection: "row",
    alignSelf: "stretch",
    gap: 6,
  },
  flashcardsTab: {
    gap: spacing.md,
    alignItems: "center",
  },
  flashcardsHeader: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    gap: spacing.sm,
    alignSelf: "stretch",
  },
  // The two buttons stay together when the row has to wrap, rather than one
  // of them dropping under the filter chips on its own.
  flashcardsActions: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
  },
  scopeToggle: {
    flexDirection: "row",
    gap: spacing.xs,
  },
  scopeButton: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  scopeButtonActive: {
    borderColor: colors.primary,
    backgroundColor: colors.muted,
  },
  scopeButtonText: {
    fontSize: fontSizes.xs,
    color: colors.mutedForeground,
  },
  scopeButtonTextActive: {
    color: colors.foreground,
  },
  scopeBadge: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 999,
    paddingVertical: 1,
    paddingHorizontal: spacing.xs,
  },
  scopeBadgeText: {
    fontSize: fontSizes.xs,
    color: colors.mutedForeground,
  },
  flashcard: {
    alignSelf: "stretch",
    alignItems: "center",
    justifyContent: "center",
    gap: spacing.sm,
    minHeight: 160,
    borderRadius: 18,
    padding: spacing.xl,
    backgroundColor: colors.paper,
    ...shadows.card,
  },
  flashcardFront: {
    fontSize: fontSizes.lg,
    lineHeight: lineHeight(fontSizes.lg),
    fontWeight: fontWeights.medium,
    color: "#1D1F23",
    textAlign: "center",
  },
  flashcardBack: {
    fontSize: fontSizes.sm,
    lineHeight: lineHeight(fontSizes.sm),
    color: "#1D1F23",
    textAlign: "center",
    borderTopWidth: 1,
    borderTopColor: "rgba(0, 0, 0, 0.1)",
    paddingTop: spacing.sm,
    alignSelf: "stretch",
  },
  // `alignSelf: stretch` because flashcardsTab centres its children: without
  // it the row is only as wide as its content wants to be, and buttons that
  // share the row by flex have nothing to share.
  gradeRow: {
    flexDirection: "row",
    alignSelf: "stretch",
    gap: 6,
  },
  cardForm: {
    alignSelf: "stretch",
    gap: spacing.xs,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 16,
    padding: spacing.md,
  },
  formLabel: {
    fontSize: fontSizes.sm,
    color: colors.foreground,
  },
  formInput: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: 9,
    paddingHorizontal: 12,
    fontSize: 15,
    color: colors.foreground,
    backgroundColor: colors.background,
  },
  formInputMultiline: {
    minHeight: 72,
    textAlignVertical: "top",
  },
  formActions: {
    flexDirection: "row",
    gap: spacing.sm,
    marginTop: spacing.xs,
  },
  primaryButton: {
    borderWidth: 1,
    borderRadius: 10,
    backgroundColor: colors.primary,
    borderColor: colors.primary,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  primaryButtonText: {
    color: colors.primaryForeground,
    fontWeight: fontWeights.medium,
    fontSize: fontSizes.sm,
  },
  secondaryButton: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 10,
    paddingVertical: spacing.sm,
    paddingHorizontal: spacing.md,
  },
  secondaryButtonActive: {
    backgroundColor: colors.muted,
    borderColor: colors.foreground,
  },
  secondaryButtonText: {
    color: colors.foreground,
    fontWeight: fontWeights.medium,
    fontSize: fontSizes.sm,
  },
  linkText: {
    fontSize: fontSizes.sm,
    color: colors.primary,
  },
  errorText: {
    fontSize: fontSizes.sm,
    color: colors.danger,
  },
  myCardsSection: {
    alignSelf: "stretch",
    gap: spacing.xs,
  },
  myCardsHeading: {
    fontSize: fontSizes.sm,
    fontWeight: fontWeights.medium,
    color: colors.foreground,
  },
  myCardRow: {
    gap: 6,
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  myCardRowSuspended: {
    opacity: 0.6,
  },
  myCardText: {
    flexShrink: 1,
  },
  myCardActions: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    gap: spacing.sm,
  },
}));
