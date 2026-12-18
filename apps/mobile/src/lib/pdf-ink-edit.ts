import type { LessonPageInk, Stroke, StrokePoint } from "@lp/contracts";
import type { PenSize } from "@lp/ui";

/**
 * Editing stored ink: the parts that are pure arithmetic over strokes, and
 * are therefore shared rather than reimplemented.
 *
 * Both readers and the notebook hold a stroke the same way -- points as
 * fractions of the surface, `width` as a fraction of its width -- so these
 * work the same wherever they are called from, and a mark erased on one
 * platform is erased on the other.
 */

/** A tool from the lesson's tool notch, as it applies to a PDF page. */
export type PdfTool =
  | { type: "highlight"; color: string }
  | { type: "pen"; color: string; size: PenSize }
  // The eraser is sized the way the pen is, by the same three names: the
  // radius below is what `medium` means, so nothing moves for anyone who
  // never touches the control.
  | { type: "eraser"; size: PenSize }
  | null;

/**
 * How close the eraser has to come, as a fraction of the page. Matches the
 * web DrawingCanvas's ERASER_RADIUS so the two feel the same.
 */
export const ERASER_RADIUS = 0.02;

/** The medium nib, as a fraction of the page's width; a size scales it. */
export const STROKE_WIDTH = 0.006;

/**
 * Removes every point within `radius` of `point` from every stroke, then
 * splits each stroke's remaining points into separate strokes wherever a
 * removal broke a run -- erasing the middle of a stroke yields two shorter
 * strokes rather than one that jumps across the gap. A run of fewer than
 * two points is dropped, since a single point cannot draw a line.
 */
export function eraseStrokesAtPoint(
  strokes: Stroke[],
  point: StrokePoint,
  radius: number,
): Stroke[] {
  const result: Stroke[] = [];
  // Whether anything was actually rubbed out. An eraser dragged across a page
  // asks this question once per touch event and the answer is usually "no" --
  // so when it is no, the same array comes back, and the caller can see that
  // for nothing instead of walking every point on the page to compare.
  // Counting was never a shortcut either way: splitting a stroke can leave the
  // number of points exactly as it was.
  let erased = false;
  for (const stroke of strokes) {
    let touched = false;
    let run: StrokePoint[] = [];
    for (const p of stroke.points) {
      const dx = p.x - point.x;
      const dy = p.y - point.y;
      const hit = dx * dx + dy * dy <= radius * radius;
      if (hit) {
        touched = true;
        if (run.length >= 2) result.push({ ...stroke, points: run });
        run = [];
      } else {
        run.push(p);
      }
    }
    // A stroke the eraser never reached goes back as *itself*, not as a copy
    // of itself carrying a copy of its points. The canvas draws each stroke
    // through a component memoised on the stroke's identity, so handing back
    // copies -- which is what this did for every stroke on the page the moment
    // one point was rubbed out anywhere on it -- had the canvas rebuild every
    // path on every visible page, each one a walk of every point in it. That
    // was the cost of erasing.
    if (!touched) {
      if (stroke.points.length >= 2) result.push(stroke);
      continue;
    }
    erased = true;
    if (run.length >= 2) result.push({ ...stroke, points: run });
  }
  return erased ? result : strokes;
}

/** One step back: a page, and the ink it had before a change. */
export interface UndoStep {
  /** 1-based, as the API numbers pages. */
  page: number;
  before: LessonPageInk;
}

/**
 * How many steps back a reader remembers. Eighty, as on the web, so that
 * undo reaches as far on a phone as it does in a browser.
 *
 * A step is a whole page's ink rather than an inverse operation, which is
 * what makes undo one line per edit instead of a reverse for every kind of
 * change -- and the reason it can be bounded: eighty snapshots of the pages
 * somebody has just been writing on, not of the book.
 */
export const UNDO_LIMIT = 80;

/**
 * The stack with one more step on it, the oldest dropped once it is full.
 *
 * A new array rather than a push, so a caller holding the old one -- a
 * render that has already read it -- is not changed underneath.
 */
export function pushUndo(stack: readonly UndoStep[], step: UndoStep): UndoStep[] {
  return [...stack.slice(-(UNDO_LIMIT - 1)), step];
}
