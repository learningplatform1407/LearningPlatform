import type { PageHighlight, PageWord, StrokePoint } from "@lp/contracts";

import { ERASER_RADIUS } from "@/lib/pdf-ink-edit";
import { charWidth } from "@/lib/text-letters";

/**
 * Marking words on a page of a lecture PDF.
 *
 * The API gives one box per word, in page units. Everything here turns that
 * into what a highlight needs -- which letter is under a finger, and which
 * rectangles cover a run of them -- and none of it knows how the page is
 * drawn, so both readers use the same answers.
 */

// How long a finger has to rest on a page before a drag marks instead of
// scrolling, and how far it may drift while resting -- as in the text view.
export const MARK_HOLD_MS = 250;
export const MARK_SLOP = 10;

/**
 * Each word's box split into one box per letter, so a PDF highlight can
 * start and stop inside a word, as in the text view. The server gives word
 * boxes only, so each word's width is shared out between its letters by
 * their typical advance widths (lib/text-letters): exact at both ends of the
 * word, and within a letter of the print in between.
 */
export function lettersOfWords(words: PageWord[]): PageWord[] {
  const letters: PageWord[] = [];
  for (const word of words) {
    const chars = [...word.text].filter((ch) => !/\s/u.test(ch));
    if (chars.length === 0) continue;
    const [x0, y0, x1, y1] = word.box;
    const total = chars.reduce((sum, ch) => sum + charWidth(ch), 0);
    let at = x0;
    for (const ch of chars) {
      const next = at + ((x1 - x0) * charWidth(ch)) / total;
      letters.push({ text: ch, line: word.line, box: [at, y0, next, y1] });
      at = next;
    }
  }
  return letters;
}

/** One rectangle per run of words on a printed line, padded a little so the
 * mark covers the whole glyphs rather than their tight boxes. */
export function rectsForWords(words: PageWord[]): PageHighlight["rects"] {
  const rects: PageHighlight["rects"] = [];
  let line: number | null = null;
  for (const { box, line: wordLine } of words) {
    const last = rects[rects.length - 1];
    if (last && wordLine === line) {
      last[0] = Math.min(last[0], box[0]);
      last[1] = Math.min(last[1], box[1]);
      last[2] = Math.max(last[2], box[2]);
      last[3] = Math.max(last[3], box[3]);
    } else {
      rects.push([...box]);
    }
    line = wordLine;
  }
  const pad = 0.002;
  return rects.map(([x0, y0, x1, y1]) => [
    Math.max(0, x0 - pad),
    Math.max(0, y0 - pad),
    Math.min(1, x1 + pad),
    Math.min(1, y1 + pad),
  ]);
}

/** The letters between two of them, in whichever order they were picked:
 * dragging backwards over a line marks it just the same. */
export function runOf(letters: PageWord[], from: number, to: number): PageWord[] {
  return letters.slice(Math.min(from, to), Math.max(from, to) + 1);
}

/** The word (or letter) under a point, or failing that the closest one on
 * the same line height -- a point between two of them still means one. */
export function wordAt(words: PageWord[], x: number, y: number): number | null {
  let best: number | null = null;
  let bestDistance = 0.05;
  words.forEach(({ box: [x0, y0, x1, y1] }, index) => {
    if (y < y0 - 0.01 || y > y1 + 0.01) return;
    const distance = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

/**
 * `radius` is how far the eraser reaches, defaulting to the size it has always
 * been -- the canvas reader passes its own, the eraser being sized there now,
 * while the superseded scrolling reader takes the default.
 */
export function hitsHighlight(
  highlight: PageHighlight,
  { x, y }: StrokePoint,
  radius: number = ERASER_RADIUS,
): boolean {
  return highlight.rects.some(
    ([x0, y0, x1, y1]) =>
      x >= x0 - radius && x <= x1 + radius && y >= y0 - radius && y <= y1 + radius,
  );
}
