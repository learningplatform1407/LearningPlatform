/**
 * Explanations under a line of a lesson's Text sheet
 * (docs/architecture/explanations.md): the body's little format, and where
 * things move when panels open.
 */

/** A run of text, bold or not. */
export interface ExplanationRun {
  text: string;
  bold: boolean;
}

export type ExplanationNode =
  | { kind: "paragraph"; runs: ExplanationRun[] }
  | { kind: "bullet"; runs: ExplanationRun[] }
  | { kind: "image"; path: string };

const IMAGE_LINE = /^!\[[^\]]*\]\(([^)\s]+)\)$/;

function runsOf(text: string): ExplanationRun[] {
  const runs: ExplanationRun[] = [];
  const parts = text.split("**");
  // An odd count of markers leaves the last one unmatched: it stays text.
  const balanced = parts.length % 2 === 1;
  parts.forEach((part, index) => {
    const bold = balanced && index % 2 === 1;
    const piece = !balanced && index > 0 ? `**${part}` : part;
    if (!piece) return;
    const last = runs[runs.length - 1];
    if (last && last.bold === bold) last.text += piece;
    else runs.push({ text: piece, bold });
  });
  return runs;
}

/**
 * An explanation's body, one node per line: `- ` starts a bullet,
 * `![](path)` is an image, anything else is a paragraph; `**bold**` inside
 * a line. Blank lines are dropped. Both apps render from this, so an
 * explanation reads the same on each.
 */
export function parseExplanation(body: string): ExplanationNode[] {
  const nodes: ExplanationNode[] = [];
  for (const raw of body.split("\n")) {
    const line = raw.trim();
    if (!line) continue;
    const image = IMAGE_LINE.exec(line);
    if (image) nodes.push({ kind: "image", path: image[1]! });
    else if (line.startsWith("- ")) nodes.push({ kind: "bullet", runs: runsOf(line.slice(2)) });
    else nodes.push({ kind: "paragraph", runs: runsOf(line) });
  }
  return nodes;
}

/** The body with an image line added at the end. */
export function withImage(body: string, path: string): string {
  const trimmed = body.replace(/\s+$/, "");
  return `${trimmed ? `${trimmed}\n` : ""}![](${path})`;
}

/**
 * An open panel on the sheet: under block `blockIndex`'s line that ends
 * `splitY` sheet units below the block's top (in the layout with no panel
 * open), `height` units tall.
 */
export interface OpenPanel {
  blockIndex: number;
  splitY: number;
  height: number;
}

/**
 * How far a point `y` units into block `blockIndex` is pushed down by the
 * panels open inside that same block, above it. Panels in earlier blocks
 * need no help: they push the later blocks themselves, and a block's
 * strokes ride on the block.
 */
export function panelShift(panels: OpenPanel[], blockIndex: number, y: number): number {
  let shift = 0;
  for (const panel of panels) {
    if (panel.blockIndex === blockIndex && panel.splitY <= y) shift += panel.height;
  }
  return shift;
}

/**
 * The reverse: a point drawn `y` units into a block with panels open in it,
 * back where it would be with them closed -- which is how ink is stored. A
 * point on a panel itself goes to the line the panel hangs from.
 */
export function closedY(panels: OpenPanel[], blockIndex: number, y: number): number {
  const inBlock = panels
    .filter((panel) => panel.blockIndex === blockIndex)
    .sort((a, b) => a.splitY - b.splitY);
  let above = 0;
  for (const panel of inBlock) {
    const top = panel.splitY + above;
    if (y < top) break;
    if (y < top + panel.height) return panel.splitY;
    above += panel.height;
  }
  return y - above;
}

/** Where each open panel sits on the sheet, top to bottom, in sheet units
 * (`tops`: each block's measured top, with the panels open). */
export function panelBands(
  panels: OpenPanel[],
  tops: ReadonlyMap<number, number>,
): { top: number; bottom: number }[] {
  const bands: { top: number; bottom: number }[] = [];
  for (const panel of panels) {
    const blockTop = tops.get(panel.blockIndex);
    if (blockTop === undefined) continue;
    let above = 0;
    for (const other of panels) {
      if (other.blockIndex === panel.blockIndex && other.splitY < panel.splitY) {
        above += other.height;
      }
    }
    const top = blockTop + panel.splitY + above;
    bands.push({ top, bottom: top + panel.height });
  }
  return bands;
}

/**
 * A pen's points (sheet units, panels open) as the runs that lie off every
 * panel: nothing is drawn on an explanation. A run is cut where the pen goes
 * onto a panel and a new one starts where it comes off.
 */
export function runsOffPanels<P extends { y: number }>(
  points: P[],
  bands: { top: number; bottom: number }[],
): P[][] {
  const runs: P[][] = [];
  let current: P[] | null = null;
  for (const point of points) {
    if (bands.some((band) => point.y >= band.top && point.y < band.bottom)) {
      current = null;
      continue;
    }
    if (!current) {
      current = [];
      runs.push(current);
    }
    current.push(point);
  }
  return runs;
}

/**
 * Where a paragraph is cut to open panels under some of its lines: given the
 * paragraph's lines (each a character range, in order), the offsets of the
 * characters whose lines get a panel, sorted and without repeats. A cut sits
 * at the start of the next line, so the text after it wraps as it did.
 */
export function splitOffsets(
  lines: { start: number; end: number }[],
  anchors: number[],
): { offset: number; line: number }[] {
  const cuts = new Map<number, number>();
  for (const anchor of anchors) {
    const line = lineOfOffset(lines, anchor);
    if (line === null) continue;
    const next = lines[line + 1];
    cuts.set(line, next ? next.start : lines[line]!.end);
  }
  return [...cuts].sort((a, b) => a[0] - b[0]).map(([line, offset]) => ({ offset, line }));
}

/** Which line a character is on: the last line starting at or before it. */
export function lineOfOffset(
  lines: { start: number; end: number }[],
  offset: number,
): number | null {
  let found: number | null = null;
  lines.forEach((line, index) => {
    if (line.start <= offset) found = index;
  });
  return found ?? (lines.length ? 0 : null);
}
