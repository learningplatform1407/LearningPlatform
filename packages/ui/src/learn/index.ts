export * from "./pdf-layout";

/** How long the Learn hub's "Recently opened" list is.
 *
 * Shared rather than written twice: the hub is the same screen on both
 * platforms, and a hub that lists three lessons on the phone and five in the
 * browser is the kind of drift nobody notices until it is reported as a bug.
 *
 * Three, not five: the newest lesson is already pulled out above as
 * "Continue", so this list is the tail behind it -- a shortcut back to the
 * handful of lessons still in play, not a history. The Library is where every
 * lesson lives.
 */
export const RECENT_LESSONS_SHOWN = 3;

/** How many of the people-you-follow events the profile page lists.
 *
 * Three, like RECENT_LESSONS_SHOWN above and for the same reason: this is a
 * glance at what happened, with "See all" right beside it for the rest. Five
 * filled half a phone screen with other people's exam scores before the
 * reader ever reached their own stats.
 */
export const RECENT_ACTIVITY_SHOWN = 3;

/**
 * The end of the word that `at` falls inside, or `at` itself when it already
 * sits on a boundary.
 *
 * Where an inline note's marker goes. A note anchored to a drag that stopped
 * mid-word used to put its marker exactly there, splitting the word around a
 * bubble ("beha|✎|viour"); the marker belongs after the word instead. The
 * note's own range is untouched -- its underline still shows exactly what was
 * picked, which is the thing the reader chose.
 */
export function wordEndAfter(text: string, at: number): number {
  let end = Math.max(0, Math.min(at, text.length));
  while (end < text.length && !/\s/u.test(text[end]!)) end += 1;
  return end;
}

/**
 * Cuts text segments further at each of `offsets`, counted from the start of
 * the whole text.
 *
 * Both readers build their paragraphs from runs produced by
 * `spliceAnnotations`, whose only boundaries are the annotations' own edges.
 * An inline marker has to land somewhere that is not one of those (the end of
 * a word, above), so the offset is made into a boundary first and the marker
 * then goes where a run ends, exactly as before.
 */
export function splitSegmentsAt<T extends { text: string }>(
  segments: T[],
  offsets: readonly number[],
): T[] {
  if (offsets.length === 0) return segments;
  const out: T[] = [];
  let at = 0;
  for (const segment of segments) {
    const start = at;
    const end = start + segment.text.length;
    at = end;
    const cuts = [...new Set(offsets.filter((offset) => offset > start && offset < end))].sort(
      (a, b) => a - b,
    );
    let from = start;
    for (const cut of [...cuts, end]) {
      out.push({ ...segment, text: segment.text.slice(from - start, cut - start) });
      from = cut;
    }
  }
  return out;
}

/** The shape of a range-anchored annotation this module needs to see. */
interface RangeMark {
  type: string;
  block_index: number;
  start_offset: number | null;
  end_offset: number | null;
}

/**
 * What marking [start, end) in a block does to the highlights already under
 * it: the ones to delete, and the pieces of them that survive either side.
 *
 * Used by the eraser, which is where it started, *and* by the highlighter --
 * a new colour over an old one replaces the part it covers rather than
 * stacking on top of it. Stacking was the bug behind "highlighting over a
 * highlight doesn't override it": two annotations then covered the same
 * words, the renderers resolved that by creation time, and the eraser's
 * delete-and-recreate (there is no resize endpoint) gave the older of the two
 * a *newer* creation time -- so rubbing out a neighbouring word could bring
 * the colour underneath back to the top. With the overlap trimmed away on the
 * way in, there is only ever one highlight over a given word and none of that
 * can happen.
 */
export function clearHighlightRange<T extends RangeMark>(
  marks: readonly T[],
  blockIndex: number,
  start: number,
  end: number,
): { remove: T[]; keep: { mark: T; start: number; end: number }[] } {
  const remove: T[] = [];
  const keep: { mark: T; start: number; end: number }[] = [];
  for (const mark of marks) {
    if (mark.type !== "highlight" || mark.block_index !== blockIndex) continue;
    const from = mark.start_offset;
    const to = mark.end_offset;
    if (from === null || to === null) continue;
    if (from >= end || to <= start) continue;
    remove.push(mark);
    if (from < start) keep.push({ mark, start: from, end: start });
    if (to > end) keep.push({ mark, start: end, end: to });
  }
  return { remove, keep };
}

/** A normalised [x0, y0, x1, y1] box on a page, 0-1 in both axes. */
type PageRect = [number, number, number, number];

// Narrower than this and a kept piece is nothing but the padding
// `rectsForWords` adds around a run (0.002 a side), not print.
const MIN_RECT_WIDTH = 0.004;

/** Whether two boxes sit on the same printed line: their heights overlap by
 * more than half of the shorter one. Word boxes on one line share a baseline;
 * boxes on different lines barely touch. */
function sameLine(a: PageRect, b: PageRect): boolean {
  const overlap = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  return overlap > 0 && overlap >= 0.5 * Math.min(a[3] - a[1], b[3] - b[1]);
}

/**
 * The page's highlights with everything under `covered` taken out of them --
 * `clearHighlightRange` for a PDF page, where a mark is boxes rather than
 * offsets.
 *
 * A page's highlights are stored as one box per run of words on a line, so
 * "take this out" is a horizontal cut through the boxes on the same line: a
 * box is kept whole, trimmed to one side, or split in two around the new
 * mark. Without it a second colour over the first left both in place and the
 * two translucent fills mixed into a third colour that is in neither swatch.
 */
export function clearHighlightRects<T extends { rects: PageRect[] }>(
  highlights: readonly T[],
  covered: readonly PageRect[],
): T[] {
  const kept: T[] = [];
  for (const highlight of highlights) {
    const rects = highlight.rects.flatMap((rect) => {
      let pieces: PageRect[] = [rect];
      for (const other of covered) {
        if (!sameLine(rect, other)) continue;
        pieces = pieces.flatMap(([x0, y0, x1, y1]): PageRect[] => {
          if (other[2] <= x0 || other[0] >= x1) return [[x0, y0, x1, y1]];
          const out: PageRect[] = [];
          if (other[0] > x0) out.push([x0, y0, Math.min(other[0], x1), y1]);
          if (other[2] < x1) out.push([Math.max(other[2], x0), y0, x1, y1]);
          return out;
        });
      }
      return pieces.filter(([x0, , x1]) => x1 - x0 >= MIN_RECT_WIDTH);
    });
    if (rects.length > 0) kept.push({ ...highlight, rects });
  }
  return kept;
}

/** The subset of an annotation the undo stack reads, so @lp/ui keeps not
 * depending on @lp/contracts (the same arrangement `ChallengeOrigin` has). */
export interface AnnotationLike {
  type: string;
  block_index: number;
  start_offset: number | null;
  end_offset: number | null;
  note_text: string | null;
  color: string | null;
}

/**
 * The body that would create this annotation again.
 *
 * Annotations have no restore endpoint and no way to resize one, so every
 * change to a highlight is a delete and a fresh create -- which is also what
 * makes undoing one possible: the mark comes back as a new row with the same
 * anchor and colour. `Pick` rather than a fixed return type so the caller's
 * own `type` union survives, and the result stays assignable to its
 * create-request type.
 */
export function recreateRequest<T extends AnnotationLike>(
  annotation: T,
): Pick<T, "type" | "block_index" | "start_offset" | "end_offset" | "note_text" | "color"> {
  return {
    type: annotation.type,
    block_index: annotation.block_index,
    start_offset: annotation.start_offset,
    end_offset: annotation.end_offset,
    note_text: annotation.note_text,
    color: annotation.color,
  };
}

/**
 * One undoable change to a lesson's text annotations: what it made, and what
 * it took away. Undoing is the reverse set -- delete the created, recreate
 * the removed -- which is what lets every kind of edit become undoable
 * through one function rather than each learning to reverse itself.
 *
 * The reader's ink is undone by a different shape (a whole page's snapshot,
 * `UndoStep`): ink lives per page and a page is small enough to copy, while
 * a lesson's annotations are one list for the whole text.
 */
export interface AnnotationUndoOp<T> {
  created: T[];
  removed: T[];
}

/**
 * How many steps back a lesson's text remembers. Eighty, the same bound the
 * reader's ink uses, so undo reaches as far in either view.
 */
export const ANNOTATION_UNDO_LIMIT = 80;

/**
 * The stack with one more step on it, the oldest dropped once it is full.
 *
 * A new array rather than a push, so a caller holding the old one -- a render
 * that has already read it -- is not changed underneath. A step that neither
 * created nor removed anything is not a step: a drag that found nothing to
 * mark would otherwise cost a press of Undo that did nothing visible.
 */
export function pushAnnotationUndo<T>(
  stack: readonly AnnotationUndoOp<T>[],
  op: AnnotationUndoOp<T>,
): AnnotationUndoOp<T>[] {
  if (op.created.length === 0 && op.removed.length === 0) return stack.slice();
  return [...stack.slice(-(ANNOTATION_UNDO_LIMIT - 1)), op];
}

/** A lesson as the content tree lists it: enough to link to it. */
export interface LessonLink {
  id: string;
  title: string;
}

/** The parts of the content tree (`getQuestionBankTree()`) that say where a
 * lesson sits, written out so this package needn't depend on the API's
 * types. */
export interface LessonOrderTree {
  books: {
    chapters: { sub_chapters: { lessons: LessonLink[] }[] }[];
  }[];
}

/**
 * The lessons either side of `documentId`, in book order -- chapter, then
 * sub-chapter, then lesson, as the Library lists them -- for the Previous /
 * Next buttons at the end of a lesson.
 *
 * Within the lesson's book and across its chapters: the last lesson of a
 * chapter leads on to the first of the next, and the book's first and last
 * lessons have nothing before and after them. A lesson in no book (the
 * uncategorized ones, which have no order) gets neither.
 */
export function lessonNeighbours(
  tree: LessonOrderTree,
  documentId: string,
): { previous: LessonLink | null; next: LessonLink | null } {
  for (const book of tree.books) {
    const lessons = book.chapters.flatMap((chapter) =>
      chapter.sub_chapters.flatMap((subChapter) => subChapter.lessons),
    );
    const index = lessons.findIndex((lesson) => lesson.id === documentId);
    if (index === -1) continue;
    return {
      previous: index > 0 ? pick(lessons[index - 1]) : null,
      next: index < lessons.length - 1 ? pick(lessons[index + 1]) : null,
    };
  }
  return { previous: null, next: null };
}

function pick(lesson: LessonLink | undefined): LessonLink | null {
  return lesson ? { id: lesson.id, title: lesson.title } : null;
}
