/**
 * Pinch-to-zoom geometry for the lecture PDF's pages.
 *
 * Kept pure and separate from the view because of what the view may not do:
 * **the native `<Pdf>` must never be resized.** AndroidPdfViewer renders
 * bitmaps on its own thread and recycles the document when a view detaches,
 * without cancelling the jobs queued against it, so resizing every mounted
 * page at once reliably crashes it ("Get page pdf document null" — see
 * docs/architecture/lecture-pdf-ink.md §6.2.1).
 *
 * So zoom is two sizes, not one:
 *
 * - `base*`, the fit-width size every `<Pdf>` is rendered at, for the life
 *   of the screen. It changes only when the column's own width does.
 * - the laid-out size, which grows with `zoom`. The page image is
 *   transform-scaled to fill it, which costs sharpness; the overlays (ink,
 *   highlights) are laid out at the zoomed size instead, so they stay crisp
 *   and keep sitting exactly where they sat.
 *
 * Everything stored stays in page units — a fraction of the page, margins
 * included — so nothing about zoom reaches the server, and a mark made at
 * 3× is in the same place at 1×.
 */

/**
 * How much of a page's width each writing margin takes. Mirrors the web's
 * MARGIN_FRACTION, and so does the storage: ink in a margin keeps
 * page-normalised coordinates, just outside [0, 1], so a note written beside
 * the text on one platform lands in the same place on the other.
 */
export const MARGIN_FRACTION = 0.18;

/**
 * The gap below each page, at fit-width. It scales with zoom like everything
 * else, which is not decoration: a gap that stayed 18pt while the pages grew
 * would make the column only *nearly* proportional, and the accumulated
 * difference puts `pageIndexAt` off by a page about twenty pages in. With it
 * scaled, scaling the scroll offset by the zoom ratio is exact.
 */
export const PAGE_GAP = 18;

/** Fit-width. Below this a page would be smaller than the column. */
export const MIN_ZOOM = 1;
/**
 * Three times fit-width. The page image is a bitmap rendered at the base
 * size, so zooming past this is mostly magnifying its pixels; the number is
 * a judgement about where that stops being worth it, not a limit of the
 * maths.
 */
export const MAX_ZOOM = 3;

export function clampZoom(zoom: number): number {
  // NaN only: it means "no idea", so fit-width is the safe reset. The
  // infinities are a direction rather than nonsense -- spreading the fingers
  // infinitely far means zoom in -- and Math.min/max land them on the bounds
  // by themselves.
  if (Number.isNaN(zoom)) return MIN_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * The scale a pinch has reached, from how far apart the two fingers were
 * when it started and how far apart they are now. Returns 1 for a
 * degenerate start — both fingers on the same point — which would otherwise
 * divide by zero.
 */
export function pinchScale(startDistance: number, currentDistance: number): number {
  if (!(startDistance > 0) || !(currentDistance > 0)) return 1;
  return currentDistance / startDistance;
}

/** The distance between the first two touches of a gesture, or null when
 * fewer than two are down — which is what tells a pinch from a drag. */
export function touchDistance(touches: readonly { pageX: number; pageY: number }[]): number | null {
  const [a, b] = touches;
  if (!a || !b) return null;
  return Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
}

export interface PageBox {
  /** What the `<Pdf>` is rendered at, and never re-rendered at. */
  baseWidth: number;
  baseHeight: number;
  /** One margin at the base size: the page image's own scale. */
  baseMarginWidth: number;
  /** The laid-out size at this zoom, which the overlays use. */
  width: number;
  height: number;
  marginWidth: number;
  /** The page and both its margins: the row's width, and what has to be
   * scrolled sideways once it is wider than the column. */
  rowWidth: number;
  /** What the page image is transform-scaled by to fill its box. */
  scale: number;
  /** The gap below this page, scaled. */
  gap: number;
  /** A page plus its gap: what one page costs vertically, and the unit
   * `pageIndexAt` divides a scroll offset by. */
  stride: number;
}

/**
 * The page's size at this zoom, from the column's width.
 *
 * The margins are rounded to whole points **first** and the page takes the
 * remainder, so page + margins is exactly the column at 1× — rounding the
 * page instead left it a fraction of a point too wide, which is a scrollbar
 * on every lesson. The same rule as the web reader's `pageLayout`.
 */
export function pageBox(columnWidth: number, aspect: number, zoom: number): PageBox {
  const safeZoom = clampZoom(zoom);
  const across = Math.max(0, columnWidth);
  const baseMarginWidth = Math.round((across * MARGIN_FRACTION) / (1 + 2 * MARGIN_FRACTION));
  const baseWidth = Math.max(0, across - 2 * baseMarginWidth);
  const baseHeight = baseWidth * aspect;
  return {
    baseWidth,
    baseHeight,
    baseMarginWidth,
    width: baseWidth * safeZoom,
    height: baseHeight * safeZoom,
    marginWidth: baseMarginWidth * safeZoom,
    rowWidth: (baseWidth + 2 * baseMarginWidth) * safeZoom,
    scale: safeZoom,
    gap: PAGE_GAP * safeZoom,
    stride: (baseHeight + PAGE_GAP) * safeZoom,
  };
}

/**
 * How many pages either side of the one being read stay mounted.
 *
 * Mounting is windowed by **page index** rather than by pixel span, and that
 * is a crash fix rather than tidying: unmounting a `<Pdf>` recycles its
 * pdfium document, and `recycle()` races the render thread
 * (docs/architecture/mobile-pdf-canvas.md §1). A pixel-span window shrinks
 * the moment a page grows -- a zoom, a margins change -- and re-windows
 * several pages in one frame, which is the burst that lands a recycle on a
 * page still being drawn. An index window changes by one page at a time, as
 * you scroll, which is the gentle case that has always worked.
 *
 * Three either side, so seven are mounted. Not a round number pulled from
 * the air: the span window this replaced covered three screens (one above,
 * two below), which at fit-width is about eight pages. Dropping to one
 * either side would have mounted three, unmounting far more often while
 * scrolling -- and every unmount is a `recycle()`, which is the thing that
 * races the render thread. Matching the old coverage keeps the churn where
 * it was.
 *
 * It also has to absorb how stale `viewportTop` can be: the lesson only
 * reports a scroll once it has moved more than 200pt, which at fit-width is
 * most of a page.
 *
 * Unlike the span window, this mounts the same number of pages at every
 * zoom, and each `<Pdf>` always renders at the base size -- so the memory
 * is flat and predictable rather than growing as you zoom out.
 */
export const WINDOW_PAGES = 3;

/** The page being read, from how far into the column the viewport has
 * scrolled. `stride` is a page plus the gap after it, at the current zoom. */
export function pageIndexAt(scrolledBy: number, stride: number, pageCount: number): number {
  if (!(stride > 0) || pageCount <= 0) return 0;
  const index = Math.floor(Math.max(0, scrolledBy) / stride);
  return Math.min(pageCount - 1, Math.max(0, index));
}

/**
 * Which pages are mounted: the one being read and `WINDOW_PAGES` either
 * side. Zoom-stable so long as the scroll offset is scaled with the zoom
 * (see `scrollAfterZoom`) -- the page being read stays the page being read,
 * so the set does not change and nothing is recycled.
 */
export function isNearPage(index: number, current: number): boolean {
  return Math.abs(index - current) <= WINDOW_PAGES;
}

/**
 * Where the lesson should be scrolled to after zooming, so the reader keeps
 * their place. Without this the offset stays put while the content grows
 * under it, which both moves the reader somewhere else and changes which
 * page is being read -- re-windowing the mounted set, the thing we are
 * avoiding.
 *
 * Anchors the top of the viewport. Anchoring the pinch's own midpoint is
 * better and is phase 3's job, where the gesture owns pan and zoom; this is
 * the half available while the lesson still owns the scroll.
 */
export function scrollAfterZoom(scrolledBy: number, from: number, to: number): number {
  if (!(from > 0) || !(to > 0)) return scrolledBy;
  return Math.max(0, scrolledBy * (to / from));
}
