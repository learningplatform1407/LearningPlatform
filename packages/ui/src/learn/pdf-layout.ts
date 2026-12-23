/**
 * The geometry of a lecture PDF page and its writing margins.
 *
 * Shared rather than written twice. Both readers lay out the same thing -- a
 * page with a strip either side to write notes in -- and both store ink in
 * page-normalised coordinates, so a note written beside the text on the phone
 * has to land in the same place in the browser. That only holds while the two
 * agree on one number, and for a while they agreed by having the same literal
 * copied into `apps/web/.../pdf-geometry.ts` and `apps/mobile/.../pdf-zoom.ts`,
 * each with a comment saying it mirrored the other. A fraction changed on one
 * side is then a silent, permanent misplacement of every margin note on the
 * other -- the kind of drift RECENT_LESSONS_SHOWN is shared to avoid, except
 * this one corrupts stored work rather than showing the wrong list length.
 */

/**
 * How much of a page's width each writing margin takes, when margins are on.
 *
 * Ink in the left margin lands at an `x` between `-MARGIN_FRACTION` and 0, in
 * the right one between 1 and `1 + MARGIN_FRACTION`; `y` stays in `[0, 1]`,
 * because the margins are exactly as tall as the page. Changing this number
 * does not migrate or invalidate anything already drawn -- the page stays the
 * coordinate system and a margin is just a wider window onto it -- but it does
 * move existing margin notes relative to the page edge, since their stored `x`
 * is read back against the new fraction. See
 * docs/architecture/lecture-pdf-ink.md §6.2.
 */
export const MARGIN_FRACTION = 0.25;

/** A page and its two writing margins, in pixels (web) or points (mobile),
 * plus the margins' size in page units -- which is what ink in them is
 * stored in. */
export interface PdfPageLayout {
  pageWidth: number;
  marginWidth: number;
  /** Each margin as a fraction of the page's width: 0 with margins off. */
  marginFraction: number;
}

/**
 * Divides the width available between a page and its writing margins.
 *
 * The page shrinks to make room rather than the column growing, so turning
 * margins on at fit-width never introduces a sideways scroll. The margins are
 * rounded to whole pixels **first** and the page takes the remainder, so the
 * three always add up to exactly `across` -- rounding the page instead left it
 * a fraction of a pixel too wide, which is a scrollbar on every lesson.
 * `marginFraction` is then derived from the rounded pixel width rather than
 * from MARGIN_FRACTION, so a point on the page maps to the coordinate it
 * always had, to the pixel.
 */
export function pdfPageLayout(across: number, margins = true): PdfPageLayout {
  if (!margins || across <= 0) {
    return { pageWidth: Math.max(0, across), marginWidth: 0, marginFraction: 0 };
  }
  const marginWidth = Math.round((across * MARGIN_FRACTION) / (1 + 2 * MARGIN_FRACTION));
  const pageWidth = across - 2 * marginWidth;
  return { pageWidth, marginWidth, marginFraction: marginWidth / pageWidth };
}

/**
 * Where to scroll so that whatever sat at the centre of the viewport is still
 * there after the content scales by `ratio`.
 *
 * Zoom scales the pages about the column's top-left corner, because that is
 * where laying out wider pages starts from. Left alone the scroll offsets stay
 * where they were, so zooming in walks the reader into the page's top-left
 * corner and away from the thing they were reading. Anchoring the centre
 * instead is what makes a zoom button feel like it magnifies the page rather
 * than navigating it.
 *
 * `offset` and the result are measured along one axis -- `scrollLeft` within
 * the column, or the window's scroll past the column's top -- and `viewport`
 * is how much of that axis is on screen. Clamped at 0 because a negative
 * offset is not a scroll position; the browser would clamp it anyway, but
 * returning it would make the caller's arithmetic lie.
 */
export function zoomAnchoredOffset(offset: number, viewport: number, ratio: number): number {
  if (!Number.isFinite(ratio) || ratio <= 0) return Math.max(0, offset);
  const centre = offset + viewport / 2;
  return Math.max(0, centre * ratio - viewport / 2);
}
