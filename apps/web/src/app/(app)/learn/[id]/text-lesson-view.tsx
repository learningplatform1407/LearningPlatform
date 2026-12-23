"use client";

import {
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from "react";

import type { Annotation, ExtractedContent, StrokePoint, TextStroke } from "@lp/contracts";
import {
  anchorStroke,
  highlightIndex,
  pageColors,
  PEN_SIZE_SCALE,
  placeStroke,
  SHEET_ERASER_RADIUS,
  SHEET_GUTTER,
  SHEET_PEN_WIDTH,
  SHEET_TYPE,
  SHEET_WIDTH,
  sheetScale,
  sheetStrokeHit,
  splitSegmentsAt,
  wordEndAfter,
  type SheetBlock,
} from "@lp/ui";

import { NoteIcon } from "@/components/icons";
import { spliceAnnotations } from "@/lib/text-offset";
import { useI18n } from "@/lib/i18n";

import { ExtractedImage } from "./extracted-image";
import { strokePath } from "./pdf-geometry";
import { letterRanges, type BlockRange, type LessonTool, type LetterRange } from "./lesson-tools";

type ExtractedBlock = ExtractedContent["blocks"][number];

const HIGHLIGHT_CLASSES = [
  "bg-highlight0",
  "bg-highlight1",
  "bg-highlight2",
  "bg-highlight3",
  "bg-highlight4",
] as const;

export function highlightClass(color: string | null): string {
  return HIGHLIGHT_CLASSES[highlightIndex(color)];
}

export function headingId(blockIndex: number): string {
  return `lesson-heading-${blockIndex}`;
}

interface LetterRef {
  gi: number;
  block: number;
  start: number;
  end: number;
}

function letterFromElement(element: Element | null): LetterRef | null {
  const letter = element?.closest<HTMLElement>("[data-gi]");
  if (!letter) return null;
  return {
    gi: Number(letter.dataset.gi),
    block: Number(letter.dataset.block),
    start: Number(letter.dataset.ls),
    end: Number(letter.dataset.le),
  };
}

/**
 * The lesson in Text mode (design.md §9-10): sections under a top rule, and
 * every letter its own span so marking is letter-level.
 *
 * Laid out as a fixed sheet (docs/architecture/text-sheet.md): always
 * `SHEET_WIDTH` wide in fixed type, then scaled to the column with a
 * transform, so the lines break in the same places on every screen and a
 * drawing stays on the words it was drawn over. The pen and eraser draw on
 * the sheet; each stroke is stored against the block it starts in.
 *
 * Letters carry their block and offsets, so a drag covers exactly the
 * letters from where it started to where it ended, and the result is stored
 * as the same block/offset annotations as before -- no contract change.
 * Highlights are rendered from their exact offsets (spliceAnnotations), so
 * marks made word by word before this still show where they were.
 */
export function TextLessonView({
  blocks,
  annotations,
  tool,
  zoom = 100,
  strokes = NO_STROKES,
  onStrokes,
  onMark,
  onOpenNote,
  sources,
  clozeWords,
}: {
  blocks: ExtractedBlock[];
  annotations: Annotation[];
  tool: LessonTool;
  /** The reader's zoom, a percentage on top of fitting the column. */
  zoom?: number;
  /** The reader's ink on this sheet. */
  strokes?: TextStroke[];
  /** A finished pen stroke or eraser pass: the new ink, and the ink before. */
  onStrokes?: (next: TextStroke[], before: TextStroke[]) => void;
  /** Quiz-source passages per block, painted orange ("See in lesson"). */
  sources?: Map<number, { start: number; end: number }[]>;
  /**
   * The words the Review tab hides, per block, underlined in the cloze
   * colour. Passed only while an admin holds the review-word tool: for a
   * learner this would show every answer in the lesson at a glance.
   *
   * Painted per letter, like `sources`, rather than spliced into the
   * annotation runs -- a review word is not an annotation and must not
   * compete with a highlight for the run it overlaps.
   */
  clozeWords?: Map<number, { start: number; end: number }[]>;
  /** A finished drag (or tap) with a marking tool, split per block. */
  onMark: (ranges: BlockRange[]) => void;
  onOpenNote: (annotationId: string) => void;
}) {
  const frameRef = useRef<HTMLDivElement>(null);
  const articleRef = useRef<HTMLElement>(null);
  const drag = useRef<{ anchor: LetterRef; current: LetterRef } | null>(null);
  const [frameWidth, setFrameWidth] = useState(0);
  const [sheetHeight, setSheetHeight] = useState(0);
  const [blockTops, setBlockTops] = useState<SheetBlock[]>([]);
  const ink = useRef<{
    kind: "pen" | "eraser";
    pointerId: number;
    points: StrokePoint[];
    width: number;
    kept: TextStroke[];
  } | null>(null);
  const [draft, setDraft] = useState<{ points: StrokePoint[]; width: number } | null>(null);
  const [erasing, setErasing] = useState<TextStroke[] | null>(null);
  const scale = sheetScale(frameWidth, zoom);
  const inkTool = tool?.kind === "pen" || tool?.kind === "eraser";
  // The letters' spans by global index, collected when a drag starts, and
  // the span of them currently painted -- so each pointer move repaints only
  // what changed rather than walking every letter of the lesson.
  const letterElements = useRef<HTMLElement[]>([]);
  const painted = useRef<[number, number] | null>(null);
  const marking = tool !== null && tool.kind !== "pen";

  // The column's width, which the sheet is fitted to.
  useLayoutEffect(() => {
    const frame = frameRef.current;
    if (!frame) return;
    setFrameWidth(frame.clientWidth);
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(() => setFrameWidth(frame.clientWidth));
    observer.observe(frame);
    return () => observer.disconnect();
  }, []);

  // Where each block sits on the sheet, in sheet units (offsetTop ignores
  // the transform), measured again whenever the sheet's height changes --
  // an image loading, the font arriving, a note bubble appearing.
  useLayoutEffect(() => {
    const article = articleRef.current;
    if (!article) return;
    const measure = () => {
      setSheetHeight(article.offsetHeight);
      const tops: SheetBlock[] = [];
      for (const element of article.querySelectorAll<HTMLElement>("[data-block-index]")) {
        tops.push({ index: Number(element.dataset.blockIndex), top: element.offsetTop });
      }
      tops.sort((a, b) => a.top - b.top || a.index - b.index);
      setBlockTops((previous) =>
        previous.length === tops.length &&
        previous.every((b, i) => b.index === tops[i]!.index && b.top === tops[i]!.top)
          ? previous
          : tops,
      );
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(article);
    return () => observer.disconnect();
  }, [blocks, annotations]);

  const topsByIndex = useMemo(
    () => new Map(blockTops.map((block) => [block.index, block.top])),
    [blockTops],
  );
  const shownStrokes = erasing ?? strokes;
  const placed = useMemo(
    () =>
      shownStrokes
        .map((stroke) => placeStroke(stroke, topsByIndex))
        .filter((stroke) => stroke !== null),
    [shownStrokes, topsByIndex],
  );

  /** A pointer position in sheet units. */
  function sheetPoint(event: { clientX: number; clientY: number }, pressure?: number) {
    const rect = articleRef.current!.getBoundingClientRect();
    return {
      x: (event.clientX - rect.left) / scale,
      y: (event.clientY - rect.top) / scale,
      pressure: pressure ?? null,
    };
  }

  function eraseAt(base: TextStroke[], point: StrokePoint): TextStroke[] {
    const size = tool?.kind === "eraser" ? tool.size : "medium";
    const radius = SHEET_ERASER_RADIUS * PEN_SIZE_SCALE[size];
    const next = base.filter((stroke) => {
      const at = placeStroke(stroke, topsByIndex);
      return !at || !sheetStrokeHit(at.points, at.width, point.x, point.y, radius);
    });
    return next.length === base.length ? base : next;
  }

  function startInk(event: ReactPointerEvent<HTMLElement>) {
    if (!tool || (tool.kind !== "pen" && tool.kind !== "eraser")) return;
    const pressure = event.pointerType === "pen" && event.pressure > 0 ? event.pressure : undefined;
    const point = sheetPoint(event, pressure);
    if (tool.kind === "pen") {
      const width =
        (pressure === undefined ? SHEET_PEN_WIDTH : SHEET_PEN_WIDTH * (0.8 + pressure * 0.5)) *
        PEN_SIZE_SCALE[tool.size];
      ink.current = { kind: "pen", pointerId: event.pointerId, points: [point], width, kept: [] };
      setDraft({ points: [point], width });
    } else {
      const kept = eraseAt(strokes, point);
      ink.current = { kind: "eraser", pointerId: event.pointerId, points: [], width: 0, kept };
      setErasing(kept);
    }
  }

  function moveInk(event: ReactPointerEvent<HTMLElement>) {
    const current = ink.current;
    if (!current || current.pointerId !== event.pointerId) return;
    // Coalesced events keep a fast stroke smooth, as on the PDF.
    const native = event.nativeEvent as PointerEvent;
    const samples = native.getCoalescedEvents?.() ?? [];
    const all = samples.length ? samples : [native];
    if (current.kind === "pen") {
      for (const sample of all) current.points.push(sheetPoint(sample));
      setDraft({ points: [...current.points], width: current.width });
    } else {
      let next = current.kept;
      for (const sample of all) next = eraseAt(next, sheetPoint(sample));
      if (next !== current.kept) {
        current.kept = next;
        setErasing(next);
      }
    }
  }

  function endInk(event: ReactPointerEvent<HTMLElement>) {
    const current = ink.current;
    if (!current || current.pointerId !== event.pointerId) return;
    ink.current = null;
    setDraft(null);
    setErasing(null);
    if (current.kind === "pen") {
      if (tool?.kind !== "pen") return;
      const stroke = anchorStroke(
        current.points,
        current.width,
        pageColors.pens[tool.color],
        blockTops,
      );
      if (stroke) onStrokes?.([...strokes, stroke], strokes);
    } else if (current.kept.length !== strokes.length) {
      onStrokes?.(current.kept, strokes);
    }
  }

  // Global letter numbering across paragraphs, so a drag from one paragraph
  // into the next covers everything in between.
  const { lettersByBlock, firstLetterIndex } = useMemo(() => {
    const letters = new Map<number, LetterRange[]>();
    const first = new Map<number, number>();
    let next = 0;
    blocks.forEach((block, index) => {
      if (block.type !== "paragraph") return;
      const ranges = letterRanges(block.text ?? "");
      letters.set(index, ranges);
      first.set(index, next);
      next += ranges.length;
    });
    return { lettersByBlock: letters, firstLetterIndex: first };
  }, [blocks]);

  function setPreview(lo: number, hi: number, on: boolean) {
    for (let gi = lo; gi <= hi; gi += 1) {
      letterElements.current[gi]?.toggleAttribute("data-preview", on);
    }
  }

  function paintPreview(from: number, to: number) {
    const [lo, hi] = from <= to ? [from, to] : [to, from];
    if (painted.current) setPreview(painted.current[0], painted.current[1], false);
    setPreview(lo, hi, true);
    painted.current = [lo, hi];
  }

  function clearPreview() {
    if (painted.current) setPreview(painted.current[0], painted.current[1], false);
    painted.current = null;
    letterElements.current = [];
  }

  function rangesBetween(a: LetterRef, b: LetterRef): BlockRange[] {
    const [first, last] = a.gi <= b.gi ? [a, b] : [b, a];
    const ranges: BlockRange[] = [];
    for (const [blockIndex, letters] of lettersByBlock) {
      if (blockIndex < first.block || blockIndex > last.block || letters.length === 0) continue;
      ranges.push({
        blockIndex,
        start: blockIndex === first.block ? first.start : letters[0]!.start,
        end: blockIndex === last.block ? last.end : letters[letters.length - 1]!.end,
      });
    }
    return ranges;
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLElement>) {
    if (event.button > 0) return;
    if (inkTool) {
      event.preventDefault();
      event.currentTarget.setPointerCapture?.(event.pointerId);
      startInk(event);
    }
    // The eraser also clears highlights under its path, as it always has.
    if (!marking) return;
    const letter = letterFromElement(event.target as Element);
    if (!letter) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const elements: HTMLElement[] = [];
    for (const element of articleRef.current?.querySelectorAll<HTMLElement>("[data-gi]") ?? []) {
      elements[Number(element.dataset.gi)] = element;
    }
    letterElements.current = elements;
    drag.current = { anchor: letter, current: letter };
    paintPreview(letter.gi, letter.gi);
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLElement>) {
    moveInk(event);
    if (!drag.current) return;
    // With the pointer captured, `target` stays the element the drag started
    // on, so hit-test the point instead. jsdom has no elementFromPoint.
    const hit =
      typeof document.elementFromPoint === "function"
        ? document.elementFromPoint(event.clientX, event.clientY)
        : (event.target as Element);
    const letter = letterFromElement(hit);
    if (!letter || letter.gi === drag.current.current.gi) return;
    drag.current.current = letter;
    paintPreview(drag.current.anchor.gi, letter.gi);
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLElement>) {
    endInk(event);
    const current = drag.current;
    drag.current = null;
    clearPreview();
    if (current) onMark(rangesBetween(current.anchor, current.current));
  }

  // Paragraphs are memoised (there is a span per letter), so the note
  // callback has to keep one identity across the parent's renders.
  const openNoteRef = useRef(onOpenNote);
  useEffect(() => {
    openNoteRef.current = onOpenNote;
  });
  const openNote = useCallback((id: string) => openNoteRef.current(id), []);

  // The first block on the sheet gets no space or rule above it.
  const firstBlock = blocks.findIndex((b) => b.type !== "image" || b.image_path);

  const annotationsByBlock = useMemo(() => {
    const byBlock = new Map<number, Annotation[]>();
    for (const annotation of annotations) {
      const list = byBlock.get(annotation.block_index) ?? [];
      list.push(annotation);
      byBlock.set(annotation.block_index, list);
    }
    return byBlock;
  }, [annotations]);

  return (
    <div ref={frameRef} className="w-full">
      <div
        data-testid="text-sheet"
        data-scale={scale}
        style={{ width: SHEET_WIDTH * scale, height: sheetHeight * scale }}
        className="relative mx-auto"
      >
        <article
          ref={articleRef}
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          data-marking={marking || undefined}
          data-ink={inkTool || undefined}
          style={{
            width: SHEET_WIDTH,
            paddingRight: SHEET_GUTTER,
            fontSize: SHEET_TYPE.bodySize,
            lineHeight: `${SHEET_TYPE.bodyLine}px`,
            transform: `scale(${scale})`,
          }}
          className="absolute top-0 left-0 flow-root origin-top-left font-medium text-foreground data-ink:cursor-crosshair data-ink:touch-none data-ink:select-none data-marking:cursor-text data-marking:touch-none data-marking:select-none"
        >
          {blocks.map((block, index) => renderBlock(block, index))}
          <svg
            aria-hidden="true"
            width={SHEET_WIDTH}
            height={Math.max(sheetHeight, 1)}
            className="pointer-events-none absolute top-0 left-0 overflow-visible"
          >
            {placed.map((stroke, i) => (
              <path
                key={i}
                data-stroke=""
                d={strokePath(stroke.points)}
                fill="none"
                stroke={stroke.color}
                strokeWidth={stroke.width}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            ))}
            {draft && tool?.kind === "pen" && (
              <path
                d={strokePath(draft.points)}
                fill="none"
                stroke={pageColors.pens[tool.color]}
                strokeWidth={draft.width}
                strokeLinecap="round"
                strokeLinejoin="round"
              />
            )}
          </svg>
        </article>
      </div>
    </div>
  );

  function renderBlock(block: ExtractedBlock, index: number) {
    if (block.type === "heading") {
      return (
        <h3
          key={index}
          id={headingId(index)}
          data-heading-index={index}
          data-block-index={index}
          style={{
            fontSize: SHEET_TYPE.headingSize,
            lineHeight: `${SHEET_TYPE.headingLine}px`,
            marginTop: index === firstBlock ? 0 : SHEET_TYPE.headingGapAbove,
            paddingTop: index === firstBlock ? 0 : SHEET_TYPE.headingPadTop,
            marginBottom: SHEET_TYPE.headingGapBelow,
            borderTopWidth: index === firstBlock ? 0 : 1,
          }}
          className="scroll-mt-[88px] border-border font-extrabold"
        >
          {block.text}
        </h3>
      );
    }
    if (block.type === "image") {
      return block.image_path ? (
        <div key={index} data-block-index={index} style={{ marginBottom: SHEET_TYPE.imageGap }}>
          <ExtractedImage path={block.image_path} />
        </div>
      ) : null;
    }
    return (
      <Paragraph
        key={index}
        blockIndex={index}
        text={block.text ?? ""}
        letters={lettersByBlock.get(index) ?? NO_LETTERS}
        firstLetter={firstLetterIndex.get(index) ?? 0}
        annotations={annotationsByBlock.get(index) ?? NO_ANNOTATIONS}
        sources={sources?.get(index)}
        clozeWords={clozeWords?.get(index)}
        onOpenNote={openNote}
      />
    );
  }
}

const NO_STROKES: TextStroke[] = [];

const NO_LETTERS: LetterRange[] = [];
const NO_ANNOTATIONS: Annotation[] = [];

const Paragraph = memo(function Paragraph({
  blockIndex,
  text,
  letters,
  firstLetter,
  annotations,
  sources,
  clozeWords,
  onOpenNote,
}: {
  blockIndex: number;
  text: string;
  letters: LetterRange[];
  firstLetter: number;
  annotations: Annotation[];
  sources?: { start: number; end: number }[];
  clozeWords?: { start: number; end: number }[];
  onOpenNote: (annotationId: string) => void;
}) {
  // Block-level notes (no offsets) predate range-anchored ones; their bubble
  // sits at the end of the paragraph.
  const blockNotes = annotations.filter((a) => a.type === "margin_note" && a.start_offset === null);
  const rangeNotes = annotations.filter(
    (a): a is Annotation & { start_offset: number; end_offset: number } =>
      a.type === "margin_note" && a.start_offset !== null && a.end_offset !== null,
  );
  // A bubble goes after the word its note stops in, never inside it: a note
  // taken from a drag that ended mid-word used to break the word around a
  // 22px circle. The word's end is not an annotation boundary, so the runs
  // are cut there too -- `wordEndAfter` and `splitSegmentsAt` do the same job
  // in the phone's reader.
  const bubbleOffset = (note: Annotation) => wordEndAfter(text, note.end_offset ?? 0);
  const segments = splitSegmentsAt(
    spliceAnnotations(text, annotations),
    rangeNotes.map(bubbleOffset),
  );

  let cursor = 0;
  let letterCursor = 0;
  const children: ReactNode[] = [];
  const bubbled = new Set<string>();

  segments.forEach((segment, segmentIndex) => {
    const start = cursor;
    const end = start + segment.text.length;
    cursor = end;

    // The letters inside this segment, with the whitespace between them as
    // plain text.
    const pieces: ReactNode[] = [];
    let at = start;
    while (letterCursor < letters.length && letters[letterCursor]!.end <= start) letterCursor += 1;
    for (let l = letterCursor; l < letters.length && letters[l]!.start < end; l += 1) {
      const letter = letters[l]!;
      if (letter.start > at) pieces.push(text.slice(at, letter.start));
      pieces.push(
        <span
          key={`l${l}`}
          data-gi={firstLetter + l}
          data-block={blockIndex}
          data-ls={letter.start}
          data-le={letter.end}
          data-source={
            sources?.some((source) => letter.start < source.end && letter.end > source.start)
              ? ""
              : undefined
          }
          data-cloze={
            clozeWords?.some((word) => letter.start < word.end && letter.end > word.start)
              ? ""
              : undefined
          }
          className="data-preview:bg-[rgba(47,111,159,0.16)] data-source:bg-[rgba(255,140,0,0.24)] data-source:shadow-[inset_0_-2px_#ff7a00] data-cloze:bg-cloze-bg data-cloze:shadow-[inset_0_-2px_var(--cloze)]"
        >
          {text.slice(letter.start, letter.end)}
        </span>,
      );
      at = letter.end;
    }
    if (at < end) pieces.push(text.slice(at, end));

    const annotation = segment.annotation;
    if (annotation?.type === "highlight") {
      // Corners only where the colour ends: rounded where it meets another
      // highlight, they cut a notch into the run at the join.
      const isHighlight = (other?: { annotation: Annotation | null }) =>
        other?.annotation?.type === "highlight";
      const corners = [
        isHighlight(segments[segmentIndex - 1]) ? "" : "rounded-l-[2px]",
        isHighlight(segments[segmentIndex + 1]) ? "" : "rounded-r-[2px]",
      ].join(" ");
      children.push(
        <mark
          key={segmentIndex}
          data-annotation-id={annotation.id}
          className={`${corners} text-inherit ${highlightClass(annotation.color)}`}
        >
          {pieces}
        </mark>,
      );
    } else if (annotation?.type === "margin_note") {
      children.push(
        <span
          key={segmentIndex}
          data-annotation-id={annotation.id}
          className="border-b-2 border-dashed border-accent"
        >
          {pieces}
        </span>,
      );
    } else {
      children.push(<span key={segmentIndex}>{pieces}</span>);
    }

    // Read from the paragraph's notes rather than from whichever annotation
    // won this run: a highlight drawn across a note wins the run and used to
    // take the bubble down with it, leaving the note unreachable.
    for (const note of rangeNotes) {
      if (bubbled.has(note.id) || bubbleOffset(note) !== end) continue;
      bubbled.add(note.id);
      children.push(
        <NoteBubble key={`n${note.id}`} noteId={note.id} onClick={() => onOpenNote(note.id)} />,
      );
    }
  });

  // A note anchored past the end of the text it was written on -- a
  // paragraph edited shorter under it. `spliceAnnotations` clamps it, so no
  // run ends where it does; its bubble goes last rather than nowhere.
  for (const note of rangeNotes) {
    if (!bubbled.has(note.id)) {
      children.push(
        <NoteBubble key={`n${note.id}`} noteId={note.id} onClick={() => onOpenNote(note.id)} />,
      );
    }
  }

  return (
    <p data-block-index={blockIndex} style={{ marginBottom: SHEET_TYPE.paragraphGap }}>
      {children}
      {blockNotes.map((note) => (
        <NoteBubble key={note.id} noteId={note.id} onClick={() => onOpenNote(note.id)} />
      ))}
    </p>
  );
});

/** The design's inline note bubble: accent circle, white note glyph. */
export function NoteBubble({ noteId, onClick }: { noteId: string; onClick: () => void }) {
  const { t } = useI18n();
  return (
    <button
      type="button"
      // The note pop-up finds its bubble by this, to sit beside it.
      data-note-bubble={noteId}
      aria-label={t("lesson.panel.openNote")}
      // Stops a marking tool's drag from starting on the bubble itself.
      onPointerDown={(event) => event.stopPropagation()}
      onClick={onClick}
      className="relative mx-0.5 inline-flex h-[22px] w-[22px] -translate-y-0.5 items-center justify-center rounded-full bg-[#2f6f9f] align-middle text-white shadow-bubble"
    >
      <NoteIcon size={13} />
    </button>
  );
}
