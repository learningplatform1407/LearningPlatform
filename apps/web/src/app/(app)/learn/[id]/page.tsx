"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import Link from "next/link";
import { useParams, useSearchParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

import type { Annotation, AnnotationCreateRequest, TextStroke } from "@lp/contracts";
import {
  ANNOTATION_UNDO_LIMIT,
  clearHighlightRange,
  pushAnnotationUndo,
  recreateRequest,
  type AnnotationUndoOp,
  type PenSize,
} from "@lp/ui";

import { ApiClientError } from "@lp/api-client";

import { useToast } from "@/components/toast";
import { questionElementId } from "@/components/question-bank-list";
import { findQuote } from "@/lib/text-offset";
import { scrollBehavior } from "@/lib/use-media-query";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { useI18n } from "@/lib/i18n";

import { LessonPlanFooter } from "../../plan/lesson-plan-footer";
import { FlashcardsTab } from "./flashcards-tab";
import {
  colorName,
  nextTextScale,
  pickSwatch,
  TEXT_SCALES,
  toolAvailable,
  type BlockRange,
  type LessonTab,
  type LessonTool,
  type LessonViewMode,
  type SwatchIndex,
  type TextScale,
} from "./lesson-tools";
import { LessonNav } from "./lesson-nav";
import { LESSON_TABS, LessonMobileDots, LessonTopNotch } from "./lesson-top-notch";
import { PdfLessonView, type PdfLessonHandle, type PdfOutlineItem } from "./pdf-lesson-view";
import { QuizzesTab } from "./quizzes-tab";
import { ReviewTab } from "./review-tab";
import { SidePanel, type SidePanelTab } from "./side-panel";
import { headingId, TextLessonView } from "./text-lesson-view";
import { NotePopover } from "./note-popover";
import { TocDrawer, type TocHeading } from "./toc-drawer";
import { ToolNotch } from "./tool-notch";
import { useLessonKeys } from "./use-lesson-keys";
import { useTabSwipe } from "./use-tab-swipe";
import { useExplanations } from "./use-explanations";
import { useTextInk } from "./use-text-ink";

const TEXT_SCALE_KEY = "lp-text-scale";
const ZOOM_STEPS = [50, 75, 100, 125, 150, 200, 250, 300] as const;
const TEXT_ZOOM_STEPS = [75, 100, 125, 150, 175, 200] as const;

function readTextScale(): TextScale {
  try {
    const stored = Number(window.localStorage.getItem(TEXT_SCALE_KEY));
    return (TEXT_SCALES as readonly number[]).includes(stored) ? (stored as TextScale) : 100;
  } catch {
    return 100;
  }
}

export default function LecturePage() {
  const { t } = useI18n();
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const toast = useToast();
  const titleRef = useRef<HTMLHeadingElement>(null);

  // Lazy-initialized so a deep link like /learn/{id}?tab=review (e.g. from
  // the review dashboard) opens straight to that tab instead of always
  // starting on Lesson.
  // A visit from a checked question to the passages behind it.
  const [seeInLesson, setSeeInLesson] = useState<{
    questionId: string;
    quotes: string[];
  } | null>(null);
  const [activeTab, setActiveTab] = useState<LessonTab>(() => {
    const tabParam = searchParams.get("tab");
    return LESSON_TABS.some((tab) => tab.key === tabParam) ? (tabParam as LessonTab) : "lesson";
  });
  // Defaults to "text" -- the PDF/Text switch only renders when the lesson
  // has a *ready* lecture_pdf attached (see `readyLecturePdf` below).
  const [viewMode, setViewMode] = useState<LessonViewMode>("text");
  const [tool, setTool] = useState<LessonTool>(null);
  // Remembered while the pen is put down, so picking it up again draws at
  // the size last chosen.
  const [penSize, setPenSize] = useState<PenSize>("medium");
  // The same for the eraser, remembered the same way.
  const [eraserSize, setEraserSize] = useState<PenSize>("medium");
  // A lesson opened from the contents arrives with them still open (`toc=1`),
  // so moving through a chapter doesn't close the drawer at every step.
  const [tocOpen, setTocOpen] = useState(() => searchParams.get("toc") === "1");
  const [panelOpen, setPanelOpen] = useState(false);
  const [panelTab, setPanelTab] = useState<SidePanelTab>("notebook");
  const [focusNoteId, setFocusNoteId] = useState<string | null>(null);
  const [popoverNoteId, setPopoverNoteId] = useState<string | null>(null);
  const [textScale, setTextScale] = useState<TextScale>(() =>
    typeof window === "undefined" ? 100 : readTextScale(),
  );
  const [titleScrolledAway, setTitleScrolledAway] = useState(false);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  // The Text view's history: annotation changes, and ink changes (`ink` is
  // the sheet's strokes before the change).
  const undoStack = useRef<(AnnotationUndoOp<Annotation> & { ink?: TextStroke[] })[]>([]);
  const [undoDepth, setUndoDepth] = useState(0);
  const pdfRef = useRef<PdfLessonHandle>(null);
  const [pdfCanUndo, setPdfCanUndo] = useState(false);
  const [pdfOutline, setPdfOutline] = useState<PdfOutlineItem[]>([]);
  const [zoom, setZoom] = useState(100);
  const [textZoom, setTextZoom] = useState(100);
  const handleOutline = useCallback((items: PdfOutlineItem[]) => setPdfOutline(items), []);

  const { data, isPending, isError, error } = useQuery({
    queryKey: ["documents", params.id],
    queryFn: () => getBrowserApiClient().getDocument(params.id),
  });

  const version = data?.current_version;
  const blocks = version?.status === "ready" ? (version.extracted_content?.blocks ?? []) : [];
  const sourcesByBlock = new Map<number, { start: number; end: number }[]>();
  for (const quote of seeInLesson?.quotes ?? []) {
    blocks.forEach((block, index) => {
      const found = block.type === "paragraph" ? findQuote(block.text ?? "", quote) : null;
      if (found) sourcesByBlock.set(index, [...(sourcesByBlock.get(index) ?? []), found]);
    });
  }
  // Only a PDF that actually processed is offered. `status` and
  // `error_message` used to be plumbed through the whole stack and read by
  // nobody, so a failed upload still rendered the toggle and dead-ended in
  // "Failed to load the lecture PDF." The admin who uploaded it sees the
  // real reason on the library page instead, where the upload happens.
  const readyLecturePdf = data?.lecture_pdf?.status === "ready" ? data.lecture_pdf : null;
  const mode: LessonViewMode = readyLecturePdf ? viewMode : "text";
  const textInk = useTextInk(params.id, version?.status === "ready");

  const { data: annotations = [] } = useQuery({
    queryKey: ["annotations", params.id],
    queryFn: () => getBrowserApiClient().listAnnotations(params.id),
    enabled: version?.status === "ready",
  });

  const me = useQuery({
    queryKey: ["me"],
    queryFn: () => getBrowserApiClient().getMe(),
  });
  const isAdmin = me.data?.role === "admin";
  const explanations = useExplanations(params.id, version?.status === "ready");

  // Only fetched while an admin actually holds the review-word tool. The
  // cards say where every gap in the lesson is, so a learner's reader never
  // asks for them -- they would be the answer key to the Review tab.
  const { data: clozeCards = [] } = useQuery({
    queryKey: ["cloze-cards", params.id],
    queryFn: () => getBrowserApiClient().listClozeCards(params.id),
    enabled: isAdmin && tool?.kind === "cloze",
  });
  const clozeWords = new Map<number, { id: string; start: number; end: number }[]>();
  if (tool?.kind === "cloze") {
    for (const card of clozeCards) {
      const list = clozeWords.get(card.block_index) ?? [];
      list.push({ id: card.id, start: card.start_offset, end: card.end_offset });
      clozeWords.set(card.block_index, list);
    }
  }

  const markClozeWord = useMutation({
    mutationFn: (range: BlockRange) =>
      getBrowserApiClient().markClozeCard(params.id, {
        block_index: range.blockIndex,
        start_offset: range.start,
        end_offset: range.end,
      }),
  });
  const unmarkClozeWord = useMutation({
    mutationFn: (cardId: string) => getBrowserApiClient().unmarkClozeCard(params.id, cardId),
  });
  // Gone (deleted, or undone away) means closed.
  const popoverNote = annotations.find((a) => a.id === popoverNoteId) ?? null;

  const createAnnotation = useMutation({
    mutationFn: (body: AnnotationCreateRequest) =>
      getBrowserApiClient().createAnnotation(params.id, body),
  });
  const updateAnnotation = useMutation({
    mutationFn: ({ id, note_text }: { id: string; note_text: string }) =>
      getBrowserApiClient().updateAnnotation(params.id, id, { note_text }),
  });
  const deleteAnnotation = useMutation({
    mutationFn: (annotationId: string) =>
      getBrowserApiClient().deleteAnnotation(params.id, annotationId),
  });

  /** Applies a set of deletions and creations, and returns what was created. */
  async function apply(remove: Annotation[], create: AnnotationCreateRequest[]) {
    try {
      await Promise.all(remove.map((a) => deleteAnnotation.mutateAsync(a.id)));
      return await Promise.all(create.map((body) => createAnnotation.mutateAsync(body)));
    } catch {
      toast(t("lesson.saveFailed"));
      return [];
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["annotations", params.id] });
    }
  }

  function pushUndo(op: AnnotationUndoOp<Annotation>) {
    undoStack.current = pushAnnotationUndo(undoStack.current, op);
    setUndoDepth(undoStack.current.length);
  }

  async function undo() {
    // PDF pages keep their own history (ink and highlights live per page).
    if (mode === "pdf") {
      if (!pdfRef.current?.undo()) toast(t("lesson.nothingToUndo"));
      return;
    }
    const op = undoStack.current.pop();
    setUndoDepth(undoStack.current.length);
    if (!op) {
      toast(t("lesson.nothingToUndo"));
      return;
    }
    if (op.ink) {
      textInk.save(op.ink);
      return;
    }
    await apply(op.created, op.removed.map(recreateRequest));
  }

  function changeInk(next: TextStroke[], before: TextStroke[]) {
    undoStack.current = [
      ...undoStack.current.slice(-(ANNOTATION_UNDO_LIMIT - 1)),
      { created: [], removed: [], ink: before },
    ];
    setUndoDepth(undoStack.current.length);
    textInk.save(next);
  }

  // -- Marking ---------------------------------------------------------

  async function handleMark(ranges: BlockRange[]) {
    if (ranges.length === 0 || !tool) return;

    // Both marking tools clear the range they cover first: the highlights
    // under it are deleted and whatever is left either side is recreated
    // (there is no update endpoint, so this is delete + recreate, not a
    // resize). The eraser has always worked this way; the highlighter now
    // does too, so a second colour replaces the first instead of stacking on
    // it -- see clearHighlightRange for what two marks over the same words
    // did to the eraser afterwards.
    if (tool.kind === "highlight" || tool.kind === "eraser") {
      const removed: Annotation[] = [];
      const create: AnnotationCreateRequest[] = [];
      for (const range of ranges) {
        const { remove, keep } = clearHighlightRange(
          annotations,
          range.blockIndex,
          range.start,
          range.end,
        );
        removed.push(...remove);
        for (const piece of keep) {
          create.push({
            ...recreateRequest(piece.mark),
            start_offset: piece.start,
            end_offset: piece.end,
          });
        }
        if (tool.kind === "highlight") {
          create.push({
            type: "highlight",
            block_index: range.blockIndex,
            start_offset: range.start,
            end_offset: range.end,
            color: colorName(tool.color),
          });
        }
      }
      if (removed.length === 0 && create.length === 0) return;
      const created = await apply(removed, create);
      pushUndo({ created, removed });
      return;
    }

    if (tool.kind === "cloze") {
      // One drag, one word: a drag that touches words already marked takes
      // them off again, so the tool toggles rather than needing a separate
      // eraser -- the same "press it again to turn it off" rule the markers
      // follow (design.md §5). Otherwise the drag marks what it covers.
      const range = ranges[0]!;
      const overlapping = (clozeWords.get(range.blockIndex) ?? []).filter(
        (word) => word.start < range.end && word.end > range.start,
      );
      try {
        if (overlapping.length > 0) {
          await Promise.all(overlapping.map((word) => unmarkClozeWord.mutateAsync(word.id)));
          toast(t("lesson.review.wordUnmarked"));
        } else {
          await markClozeWord.mutateAsync(range);
          toast(t("lesson.review.wordMarked"));
        }
      } catch (error) {
        // The server refuses a passage that overlaps a word this client
        // hasn't seen yet (another admin marking the same lesson).
        const conflict = error instanceof ApiClientError && error.status === 409;
        toast(conflict ? t("lesson.review.wordOverlaps") : t("lesson.review.markFailed"));
      } finally {
        await queryClient.invalidateQueries({ queryKey: ["cloze-cards", params.id] });
        // The Review tab reads the due list, which this just changed.
        await queryClient.invalidateQueries({ queryKey: ["cloze-cards", "due", params.id] });
      }
      return;
    }

    if (tool.kind === "note") {
      // A note quotes one passage, so a drag across paragraphs anchors to
      // the first of them.
      const range = ranges[0]!;
      const [created] = await apply(
        [],
        [
          {
            type: "margin_note",
            block_index: range.blockIndex,
            start_offset: range.start,
            end_offset: range.end,
            note_text: null,
          },
        ],
      );
      setTool(null);
      if (created) {
        pushUndo({ created: [created], removed: [] });
        openNote(created.id);
      }
    }
  }

  // Annotations have no update endpoint, so editing a note's text replaces
  // the note, keeping its anchor.
  // Edited in place: the note keeps its id, so the panel stays on it.
  async function saveNoteText(note: Annotation, text: string) {
    try {
      await updateAnnotation.mutateAsync({ id: note.id, note_text: text });
    } catch {
      toast(t("lesson.saveFailed"));
    } finally {
      await queryClient.invalidateQueries({ queryKey: ["annotations", params.id] });
    }
  }

  async function deleteNote(note: Annotation) {
    await apply([note], []);
    pushUndo({ created: [], removed: [note] });
  }

  /** A note's bubble (or a note just made) opens it in the small pop-up;
   * pressing the same bubble again closes it. */
  function openNote(annotationId: string) {
    setPopoverNoteId((current) => (current === annotationId ? null : annotationId));
  }

  /** The note in the side panel's Notebook, for a longer read or edit. */
  function openNoteInPanel(annotationId: string) {
    setPopoverNoteId(null);
    setFocusNoteId(annotationId);
    setPanelTab("notebook");
    setPanelOpen(true);
  }

  // -- "See in lesson" (design.md §12) ------------------------------------

  /** Moving between tabs by hand ends a "See in lesson" visit. */
  function changeTab(next: LessonTab) {
    setActiveTab(next);
    setSeeInLesson(null);
  }

  function showSources(questionId: string, quotes: string[]) {
    // Text mode first when the passage is in the text; otherwise the PDF,
    // which searches its own pages and reports back.
    const inText = blocks.some(
      (block) => block.type === "paragraph" && quotes.some((q) => findQuote(block.text ?? "", q)),
    );
    if (!inText && !readyLecturePdf) {
      toast(t("lesson.passageGone"));
      return;
    }
    setSeeInLesson({ questionId, quotes });
    setTool(null);
    setActiveTab("lesson");
    setViewMode(inText ? "text" : "pdf");
    if (inText) {
      requestAnimationFrame(() => {
        const first = document.querySelector("[data-source]");
        if (!first) return;
        const y = first.getBoundingClientRect().top + window.scrollY;
        window.scrollTo({ top: y - window.innerHeight / 3, behavior: scrollBehavior() });
      });
    }
  }

  function backToQuizzes() {
    const questionId = seeInLesson?.questionId;
    setSeeInLesson(null);
    setActiveTab("quizzes");
    requestAnimationFrame(() =>
      document
        .getElementById(questionElementId(questionId ?? ""))
        ?.scrollIntoView({ behavior: scrollBehavior(), block: "start" }),
    );
  }

  function jumpToNote(note: Annotation) {
    setActiveTab("lesson");
    setViewMode("text");
    requestAnimationFrame(() =>
      document
        .querySelector(`[data-annotation-id="${note.id}"]`)
        ?.scrollIntoView({ behavior: scrollBehavior(), block: "center" }),
    );
  }

  // -- Tools -----------------------------------------------------------

  function chooseTool(kind: "pen" | "eraser" | "note" | "cloze" | "explain") {
    if (!toolAvailable(kind, mode)) {
      toast(
        kind === "cloze"
          ? t("lesson.tools.reviewWordsTextOnlyToast")
          : kind === "explain"
            ? t("lesson.explanations.toolTextOnly")
            : t("lesson.tools.noteTextOnlyToast"),
      );
      return;
    }
    // Rarely used and not obvious, so picking it up says what it does. Said
    // here rather than inside the updater below: an updater runs during
    // render, and showing a toast from there updates the toast provider
    // mid-render.
    if (kind === "cloze" && tool?.kind !== "cloze") toast(t("lesson.tools.reviewWordsHint"));
    if (kind === "explain" && tool?.kind !== "explain") toast(t("lesson.explanations.toolHint"));
    setTool((current) => {
      if (current?.kind === kind) return null;
      if (kind === "pen") {
        return {
          kind: "pen",
          color: current?.kind === "highlight" ? current.color : 1,
          size: penSize,
        };
      }
      if (kind === "eraser") return { kind: "eraser", size: eraserSize };
      return { kind };
    });
  }

  function choosePenSize(size: PenSize) {
    setPenSize(size);
    setTool((current) => (current?.kind === "pen" ? { ...current, size } : current));
  }

  function chooseEraserSize(size: PenSize) {
    setEraserSize(size);
    setTool((current) => (current?.kind === "eraser" ? { ...current, size } : current));
  }

  function chooseSwatch(color: SwatchIndex) {
    setTool((current) => pickSwatch(current, color));
  }

  function changeViewMode(next: LessonViewMode) {
    setViewMode(next);
    // A tool that doesn't exist in the other view is put down.
    setTool((current) => (current && !toolAvailable(current.kind, next) ? null : current));
  }

  function cycleTextScale() {
    const next = nextTextScale(textScale);
    setTextScale(next);
    toast(t("lesson.tools.textSizeValue", { percent: next }));
    try {
      window.localStorage.setItem(TEXT_SCALE_KEY, String(next));
    } catch {
      // Storage blocked: the size just won't be remembered.
    }
  }

  // Swiping stays off while a tool is armed: on the Lesson tab a sideways
  // drag is marking, not navigating (design.md §13).
  useTabSwipe(!(activeTab === "lesson" && tool !== null), (direction) => {
    const index = LESSON_TABS.findIndex((tab) => tab.key === activeTab) + direction;
    const next = LESSON_TABS[index];
    if (next) changeTab(next.key);
  });

  useLessonKeys(activeTab === "lesson", {
    swatch: chooseSwatch,
    toggleMarker: () =>
      setTool((current) =>
        current?.kind === "highlight" ? null : { kind: "highlight", color: 0 },
      ),
    eraser: () => chooseTool("eraser"),
    pen: () => chooseTool("pen"),
    note: () => chooseTool("note"),
    explain: () => toast(t("lesson.tools.explainSoon")),
    reviewWords: () => {
      // Not an admin: the key does nothing rather than explaining a tool
      // they have never been offered.
      if (isAdmin) chooseTool("cloze");
    },
    undo: () => void undo(),
    clear: () => setTool(null),
  });

  // -- Scroll-linked state ----------------------------------------------

  // In PDF mode the book's own outline (if it has one) is the contents.
  const headings: TocHeading[] =
    mode === "text"
      ? blocks.flatMap((block, index) =>
          block.type === "heading" && block.text
            ? [{ id: headingId(index), label: block.text }]
            : [],
        )
      : pdfOutline.map((item) => ({ id: item.id, label: item.label }));
  const headingKey = headings.map((h) => h.id).join(",");

  // The title line appears in the top notch once the page's own h1 has
  // scrolled up and away.
  useEffect(() => {
    const title = titleRef.current;
    if (!title || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(([entry]) => {
      if (entry) setTitleScrolledAway(!entry.isIntersecting && entry.boundingClientRect.top < 0);
    });
    observer.observe(title);
    return () => observer.disconnect();
  }, [isPending]);

  // Scroll-spy: the current heading is the last one above the top third.
  useEffect(() => {
    if (activeTab !== "lesson" || !headingKey) return;
    function spy() {
      let current: string | null = null;
      for (const id of headingKey.split(",")) {
        const element = document.getElementById(id);
        if (element && element.getBoundingClientRect().top <= window.innerHeight * 0.3) {
          current = id;
        }
      }
      setActiveHeadingId(current);
    }
    spy();
    window.addEventListener("scroll", spy, { passive: true });
    return () => window.removeEventListener("scroll", spy);
  }, [activeTab, headingKey]);

  function jumpToHeading(id: string) {
    setActiveTab("lesson");
    if (mode === "pdf") pdfRef.current?.jumpTo(id);
    else
      document.getElementById(id)?.scrollIntoView({ behavior: scrollBehavior(), block: "start" });
    if (!window.matchMedia("(min-width: 721px)").matches) setTocOpen(false);
  }

  if (isPending) {
    return (
      <main className="p-xl">
        <p className="text-sm text-muted-foreground">{t("common.loading")}</p>
      </main>
    );
  }

  if (isError) {
    return (
      <main className="p-xl">
        <p role="alert" className="text-sm text-danger">
          {t("lesson.loadLectureFailed", { message: (error as Error).message })}
        </p>
      </main>
    );
  }

  const chapter = data.chapter ?? null;
  const backHref = chapter ? `/learn/library/${chapter.book_id}` : "/learn/library";
  const tabLabel = t(LESSON_TABS.find((tab) => tab.key === activeTab)!.label);
  const dotsProps = {
    backHref,
    viewMode: mode,
    onViewMode: changeViewMode,
    showViewMode: activeTab === "lesson" && readyLecturePdf !== null,
    // Both views zoom: the Text view is a fixed sheet now, so zoom is how its
    // type gets bigger (the old text-size control stays on Review only).
    zoom:
      activeTab !== "lesson"
        ? undefined
        : mode === "pdf"
          ? {
              percent: zoom,
              onOut: () => setZoom((z) => ZOOM_STEPS.findLast((step) => step < z) ?? z),
              onIn: () => setZoom((z) => ZOOM_STEPS.find((step) => step > z) ?? z),
            }
          : {
              percent: textZoom,
              onOut: () => setTextZoom((z) => TEXT_ZOOM_STEPS.findLast((step) => step < z) ?? z),
              onIn: () => setTextZoom((z) => TEXT_ZOOM_STEPS.find((step) => step > z) ?? z),
            },
  };

  return (
    // Narrow screens get 50px gutters so the edge notches never cover text.
    <div className="min-h-screen px-[max(16px,env(safe-area-inset-left,0px))] pb-[140px] max-[720px]:px-[50px]">
      <LessonTopNotch
        tab={activeTab}
        onTabChange={changeTab}
        title={data.title}
        context={chapter?.title ?? null}
        showTitle={titleScrolledAway}
        {...dotsProps}
      />

      {seeInLesson && activeTab === "lesson" && (
        <button
          type="button"
          onClick={backToQuizzes}
          className="fixed top-[72px] left-1/2 z-[52] -translate-x-1/2 rounded-full bg-foreground px-4 py-2 text-sm font-bold text-background shadow-notch"
        >
          ← Back to quizzes
        </button>
      )}

      <ToolNotch
        tool={tool}
        viewMode={mode}
        onLessonTab={activeTab === "lesson"}
        // Review only. Both lesson views are fixed sheets you can draw on
        // (a PDF page, and the Text sheet), so their type is sized by the
        // zoom dots instead: resizing it would move every drawing.
        textScaleAvailable={activeTab === "review"}
        canUndo={mode === "pdf" ? pdfCanUndo : undoDepth > 0}
        tocOpen={tocOpen}
        onToggleToc={() => setTocOpen((open) => !open)}
        onSwatch={chooseSwatch}
        onPenSize={choosePenSize}
        onEraserSize={chooseEraserSize}
        onTool={chooseTool}
        onUndo={() => void undo()}
        textScale={textScale}
        onTextScale={cycleTextScale}
        isAdmin={isAdmin}
      />

      <TocDrawer
        open={tocOpen}
        title={data.title}
        headings={headings}
        activeHeadingId={activeHeadingId}
        onJump={jumpToHeading}
        chapter={chapter}
        currentDocumentId={params.id}
      />

      <SidePanel
        open={panelOpen}
        onOpenChange={setPanelOpen}
        tab={panelTab}
        onTabChange={setPanelTab}
        documentId={params.id}
        lessonTitle={data.title}
        blocks={blocks}
        annotations={annotations}
        focusNoteId={focusNoteId}
        onJumpToNote={jumpToNote}
        onDeleteNote={(note) => void deleteNote(note)}
        onSaveNoteText={(note, text) => void saveNoteText(note, text)}
      />

      <main
        className={`mx-auto w-full ${
          activeTab === "lesson" && mode === "pdf" ? "max-w-[57.5rem]" : "max-w-[47.5rem]"
        }`}
      >
        <header className="pt-[30px] pb-1.5">
          <p className="m-0 text-xs font-bold tracking-[0.14em] text-muted-foreground uppercase">
            {chapter ? (
              <Link
                href={`/learn/library/${chapter.book_id}/${chapter.id}`}
                className="hover:text-foreground action-link"
              >
                {chapter.title}
              </Link>
            ) : (
              tabLabel
            )}
          </p>
          <h1
            ref={titleRef}
            className="mt-1.5 mb-1 text-[clamp(26px,4vw,34px)] leading-[1.15] font-extrabold"
          >
            {data.title}
          </h1>
          <LessonMobileDots {...dotsProps} />
        </header>

        <div className="mt-md">
          {activeTab === "review" && <ReviewTab documentId={params.id} textScale={textScale} />}
          {/* Kept mounted (hidden) during a "See in lesson" visit, so the
              back bar returns to the question with its answer still shown. */}
          {(activeTab === "quizzes" || seeInLesson) && (
            <div hidden={activeTab !== "quizzes"}>
              <QuizzesTab documentId={params.id} onSeeInLesson={showSources} />
            </div>
          )}
          {activeTab === "flashcards" && <FlashcardsTab documentId={params.id} />}

          {activeTab === "lesson" && mode === "pdf" && readyLecturePdf && (
            <PdfLessonView
              ref={pdfRef}
              documentId={params.id}
              storagePath={readyLecturePdf.storage_path}
              pageCount={readyLecturePdf.page_count}
              tool={tool}
              zoom={zoom}
              onUndoChange={setPdfCanUndo}
              onOutline={handleOutline}
              sourceQuotes={seeInLesson?.quotes ?? null}
              onSourcesShown={(found) => {
                if (!found) toast(t("lesson.passageGone"));
              }}
            />
          )}

          {activeTab === "lesson" && mode === "text" && (
            <>
              {!version && (
                <p className="text-sm text-muted-foreground">{t("lesson.notProcessed")}</p>
              )}
              {version?.status === "processing" && (
                <p className="text-sm text-muted-foreground">{t("lesson.processing")}</p>
              )}
              {version?.status === "failed" && (
                <p role="alert" className="text-sm text-danger">
                  {t("lesson.processingFailed", {
                    message: version.error_message ?? t("lesson.unknownError"),
                  })}
                </p>
              )}
              {version?.status === "ready" && (
                <TextLessonView
                  blocks={blocks}
                  annotations={annotations}
                  tool={tool}
                  zoom={textZoom}
                  strokes={textInk.strokes}
                  onStrokes={changeInk}
                  onMark={(ranges) => void handleMark(ranges)}
                  onOpenNote={openNote}
                  sources={sourcesByBlock}
                  clozeWords={tool?.kind === "cloze" ? clozeWords : undefined}
                  explanations={explanations.explanations}
                  isAdmin={isAdmin}
                  onSaveExplanation={explanations.save}
                  onDeleteExplanation={(e) => void explanations.remove(e)}
                  onPlaceExplanation={(e, block, offset) =>
                    void explanations.place(e, block, offset)
                  }
                  onUploadExplanationImage={explanations.uploadImage}
                />
              )}
            </>
          )}
          {activeTab === "lesson" && (
            <>
              <LessonPlanFooter documentId={params.id} />
              <LessonNav documentId={params.id} />
            </>
          )}
        </div>
      </main>

      {popoverNote && activeTab === "lesson" && mode === "text" && (
        <NotePopover
          // Keyed so switching notes starts from the other note's text.
          key={popoverNote.id}
          note={popoverNote}
          onSave={(text) => void saveNoteText(popoverNote, text)}
          onDelete={() => {
            setPopoverNoteId(null);
            void deleteNote(popoverNote);
          }}
          onOpenInNotebook={() => openNoteInPanel(popoverNote.id)}
          onClose={() => setPopoverNoteId(null)}
        />
      )}
    </div>
  );
}
