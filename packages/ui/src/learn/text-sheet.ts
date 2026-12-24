/**
 * The lesson's Text view as a fixed sheet (docs/architecture/text-sheet.md).
 *
 * The text is laid out once, at one width and in one font and size, on both
 * apps, and the whole sheet is then scaled to the screen. That is what lets
 * a drawing land on the same words on a laptop and on a phone: line breaks
 * depend only on the sheet, never on the window. Every number here is in
 * sheet units (CSS px / dp at scale 1).
 *
 * Strokes are stored per block -- a paragraph, heading or image -- with
 * points relative to the block's top-left corner, in fractions of the
 * sheet's width. Each app measures where its blocks sit and converts with
 * the functions below; the maths is here once so the two can't drift.
 */

/** Structurally the contracts' `StrokePoint` and `TextStroke` (this package
 * doesn't depend on contracts). */
export interface StrokePoint {
  x: number;
  y: number;
  pressure?: number | null;
}

export interface TextStroke {
  block_index: number;
  color: string;
  width: number;
  points: StrokePoint[];
}

/** The sheet's whole width, including the gutter. */
export const SHEET_WIDTH = 420;
/** Kept clear on the right of every line for the explanation bulbs, so a
 * bulb never covers text. */
export const SHEET_GUTTER = 28;
/** Where text may run: the sheet less its gutter. */
export const SHEET_TEXT_WIDTH = SHEET_WIDTH - SHEET_GUTTER;

export const SHEET_TYPE = {
  bodySize: 15,
  bodyLine: 24,
  headingSize: 19,
  headingLine: 24,
  /** Space under a paragraph. Only below, never above, so the web's margin
   * collapsing and React Native's lack of it lay out the same. */
  paragraphGap: 8,
  /** A heading after other text: space, a rule, then space again. */
  headingGapAbove: 20,
  headingPadTop: 16,
  headingGapBelow: 6,
  imageGap: 8,
} as const;

/** Never scaled up past this to fit a wide window: a 760px reading column
 * at 1.8× would set the body in 27px type. Zoom goes further on request. */
export const SHEET_MAX_FIT = 1.25;

/** How far the sheet is scaled: fitted to the width available, then the
 * reader's zoom (a percentage) on top. */
export function sheetScale(availableWidth: number, zoomPercent = 100): number {
  // Not measured yet (or no layout at all): the sheet's own size, zoomed.
  if (availableWidth <= 0) return zoomPercent / 100;
  return Math.min(availableWidth / SHEET_WIDTH, SHEET_MAX_FIT) * (zoomPercent / 100);
}

/** A block's place on the sheet, measured by the app that laid it out. */
export interface SheetBlock {
  index: number;
  top: number;
}

/** The block a point at sheet height `y` falls in: the last one starting at
 * or above it (or the first, above them all). `blocks` sorted by `top`. */
export function blockAtY(blocks: SheetBlock[], y: number): SheetBlock | null {
  let found: SheetBlock | null = null;
  for (const block of blocks) {
    if (block.top > y) break;
    found = block;
  }
  return found ?? blocks[0] ?? null;
}

/** A stroke drawn in sheet units, anchored to the block its first point is
 * in. Width is in sheet units too. `close` takes a point's offset into its
 * block with explanation panels open back to where it is with them closed
 * (`closedY`), which is how ink is stored; the whole stroke moves by what
 * its first point does, as `placeStroke` moves it back. */
export function anchorStroke(
  points: StrokePoint[],
  width: number,
  color: string,
  blocks: SheetBlock[],
  close?: (blockIndex: number, yInBlock: number) => number,
): TextStroke | null {
  const first = points[0];
  if (!first) return null;
  const block = blockAtY(blocks, first.y);
  if (!block) return null;
  const firstY = first.y - block.top;
  const lift = close ? firstY - close(block.index, firstY) : 0;
  return {
    block_index: block.index,
    color,
    width: width / SHEET_WIDTH,
    points: points.map((p) => ({
      x: p.x / SHEET_WIDTH,
      y: (p.y - block.top - lift) / SHEET_WIDTH,
      pressure: p.pressure ?? null,
    })),
  };
}

/** A stored stroke back in sheet units, or null when its block isn't on the
 * sheet (an image that failed to load, a block that is gone). `shift` moves
 * a point down when something has opened above it -- an explanation panel
 * (it receives the block and the point's offset inside it). */
export function placeStroke(
  stroke: TextStroke,
  tops: ReadonlyMap<number, number>,
  shift?: (blockIndex: number, yInBlock: number) => number,
): { points: StrokePoint[]; pieces: StrokePoint[][]; width: number; color: string } | null {
  const top = tops.get(stroke.block_index);
  if (top === undefined) return null;
  // Each point moves by what the explanation panels above it push it. A
  // stroke written across a line that now has a panel open under it is
  // drawn in two pieces, one either side: ink never lies over a panel.
  const pieces: StrokePoint[][] = [];
  let lastOffset: number | null = null;
  const points = stroke.points.map((p) => {
    const y = p.y * SHEET_WIDTH;
    const offset = shift ? shift(stroke.block_index, y) : 0;
    const point = { x: p.x * SHEET_WIDTH, y: top + offset + y, pressure: p.pressure ?? null };
    if (offset !== lastOffset) pieces.push([]);
    pieces[pieces.length - 1]!.push(point);
    lastOffset = offset;
    return point;
  });
  return { color: stroke.color, width: stroke.width * SHEET_WIDTH, points, pieces };
}

/** Whether an eraser of `radius` at (x, y) touches a stroke placed in
 * sheet units. */
export function sheetStrokeHit(
  points: StrokePoint[],
  width: number,
  x: number,
  y: number,
  radius: number,
): boolean {
  const reach = radius + width / 2;
  if (points.length === 1) return Math.hypot(points[0]!.x - x, points[0]!.y - y) <= reach;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i]!;
    const b = points[i + 1]!;
    const lengthSquared = (b.x - a.x) ** 2 + (b.y - a.y) ** 2;
    const t =
      lengthSquared === 0
        ? 0
        : Math.max(
            0,
            Math.min(1, ((x - a.x) * (b.x - a.x) + (y - a.y) * (b.y - a.y)) / lengthSquared),
          );
    if (Math.hypot(x - (a.x + t * (b.x - a.x)), y - (a.y + t * (b.y - a.y))) <= reach) return true;
  }
  return false;
}

/** Medium pen and eraser sizes on the sheet, in sheet units. */
export const SHEET_PEN_WIDTH = 2;
export const SHEET_ERASER_RADIUS = 7;
