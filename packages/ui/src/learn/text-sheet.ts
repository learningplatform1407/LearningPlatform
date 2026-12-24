import { closedY, panelShift, type OpenPanel } from "./explanations";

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

/**
 * The sheet with every explanation panel closed: each block's top then
 * (`tops` are measured with the panels open). A panel pushes down every
 * block after its own.
 */
function closedTops(tops: ReadonlyMap<number, number>, panels: OpenPanel[]): Map<number, number> {
  const closed = new Map<number, number>();
  for (const [index, top] of tops) {
    let above = 0;
    for (const panel of panels) if (panel.blockIndex < index) above += panel.height;
    closed.set(index, top - above);
  }
  return closed;
}

function sortedBlocks(tops: ReadonlyMap<number, number>): SheetBlock[] {
  return [...tops].map(([index, top]) => ({ index, top })).sort((a, b) => a.top - b.top);
}

/** A stroke drawn in sheet units, anchored to the block its first point is
 * over. Width is in sheet units too. Ink is stored as if every explanation
 * panel were closed: with `panels` open, each point is first taken back to
 * where it is with them closed, by the block it is over. */
export function anchorStroke(
  points: StrokePoint[],
  width: number,
  color: string,
  blocks: SheetBlock[],
  panels: OpenPanel[] = [],
): TextStroke | null {
  const first = points[0];
  if (!first || blocks.length === 0) return null;
  const open = new Map(blocks.map((b) => [b.index, b.top]));
  const closed = closedTops(open, panels);
  const toClosed = (y: number) => {
    const block = blockAtY(blocks, y)!;
    return closed.get(block.index)! + closedY(panels, block.index, y - block.top);
  };
  const anchor = blockAtY(sortedBlocks(closed), toClosed(first.y))!;
  return {
    block_index: anchor.index,
    color,
    width: width / SHEET_WIDTH,
    points: points.map((p) => ({
      x: p.x / SHEET_WIDTH,
      y: (toClosed(p.y) - anchor.top) / SHEET_WIDTH,
      pressure: p.pressure ?? null,
    })),
  };
}

/** A stored stroke back in sheet units, or null when its block isn't on the
 * sheet (an image that failed to load, a block that is gone). Each point is
 * placed by the block it is over: it moves down with the panels opened
 * above it, in its block or any before. Where a panel opens between two
 * points the stroke is drawn in two pieces, one either side: ink never lies
 * over a panel. */
export function placeStroke(
  stroke: TextStroke,
  tops: ReadonlyMap<number, number>,
  panels: OpenPanel[] = [],
): { points: StrokePoint[]; pieces: StrokePoint[][]; width: number; color: string } | null {
  if (!tops.has(stroke.block_index)) return null;
  const closed = closedTops(tops, panels);
  const closedSorted = sortedBlocks(closed);
  const anchorTop = closed.get(stroke.block_index)!;
  const pieces: StrokePoint[][] = [];
  let lastOffset: number | null = null;
  const points = stroke.points.map((p) => {
    const y = anchorTop + p.y * SHEET_WIDTH;
    const block = blockAtY(closedSorted, y)!;
    const inBlock = y - block.top;
    const openY = tops.get(block.index)! + inBlock + panelShift(panels, block.index, inBlock);
    const point = { x: p.x * SHEET_WIDTH, y: openY, pressure: p.pressure ?? null };
    const offset = openY - y;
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
