import type { Stroke, StrokePoint } from "@lp/contracts";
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
  | { type: "eraser" }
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
  for (const stroke of strokes) {
    let run: StrokePoint[] = [];
    for (const p of stroke.points) {
      const dx = p.x - point.x;
      const dy = p.y - point.y;
      const hit = dx * dx + dy * dy <= radius * radius;
      if (hit) {
        if (run.length >= 2) result.push({ ...stroke, points: run });
        run = [];
      } else {
        run.push(p);
      }
    }
    if (run.length >= 2) result.push({ ...stroke, points: run });
  }
  return result;
}
