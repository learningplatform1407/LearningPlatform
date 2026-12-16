import { clampZoom, pageBox } from "./pdf-zoom";

/**
 * The lecture reader's geometry: where the reader is looking, what is on
 * screen, and how a touch becomes a point on a page.
 *
 * The reader draws every page into one canvas and moves them all with a
 * single transform, so there is exactly one mapping to reason about and it
 * lives here, in plain arithmetic, testable without a canvas.
 *
 * Two spaces:
 *
 * - **document space** -- the whole column laid out at fit-width, y growing
 *   downwards from the top of page 1, x from the left edge of the left
 *   writing margin. It never changes, whatever the reader does, which is the
 *   point: zoom is no longer a layout.
 * - **viewport space** -- points inside the canvas, which is what a gesture
 *   reports and what Skia draws into.
 *
 * `ReaderTransform` maps the first to the second. A gesture reports its
 * focal point in viewport space and the transform is applied in viewport
 * space, so the two-coordinate-spaces bug that haunted the scrolling
 * reader -- iOS reporting content coordinates where Android reported
 * viewport ones -- cannot be expressed here.
 *
 * Everything in this file is a worklet: the pinch runs on the UI thread and
 * calls straight into it. Nothing here touches Skia, so none of it needs a
 * canvas to test.
 */

/**
 * Where the reader is looking. A document point `(x, y)` is drawn at
 * `(x * scale + tx, y * scale + ty)`.
 *
 * Three numbers rather than an `SkMatrix` so that this module stays pure
 * arithmetic -- the component turns them into a matrix in one place. `scale`
 * is also exactly the reader's zoom, which is what picks an image width.
 */
export interface ReaderTransform {
  scale: number;
  tx: number;
  ty: number;
}

/** The column at fit-width: what the transform is applied to. */
export interface DocumentLayout {
  /** The page itself, without its margins. */
  pageWidth: number;
  pageHeight: number;
  /** One writing margin. Document x starts at the left margin's left edge,
   * so the page begins at `marginWidth`. */
  marginWidth: number;
  /** The page and both margins: the width of everything drawn. */
  contentWidth: number;
  /** The gap below a page. */
  gap: number;
  /** A page plus the gap after it: what one page costs vertically, and the
   * unit page tops are multiples of. */
  stride: number;
  pageCount: number;
  /**
   * The whole column. The gap after the *last* page is left out: it is
   * space below the final page, and including it would let the reader
   * scroll to a blank strip and call it the end of the document.
   */
  contentHeight: number;
}

/**
 * The column's fit-width layout, from the width the reader has to draw in.
 *
 * Takes the page's size from `pageBox` at zoom 1 -- the same rounding the
 * scrolling reader and the web reader use, so a page is the same shape in
 * all three and stored marks land in the same place.
 */
export function documentLayout(
  viewportWidth: number,
  aspect: number,
  pageCount: number,
): DocumentLayout {
  const box = pageBox(viewportWidth, aspect, 1);
  const pages = Math.max(0, Math.floor(pageCount));
  return {
    pageWidth: box.width,
    pageHeight: box.height,
    marginWidth: box.marginWidth,
    contentWidth: box.rowWidth,
    gap: box.gap,
    stride: box.stride,
    pageCount: pages,
    contentHeight: pages > 0 ? pages * box.stride - box.gap : 0,
  };
}

/** Where a page's top edge sits in document space. `page` is 0-based. */
export function pageTop(page: number, layout: DocumentLayout): number {
  "worklet";
  return page * layout.stride;
}

/** How far the reader may be moved at a given zoom, per axis. */
export interface OffsetBounds {
  minTx: number;
  maxTx: number;
  minTy: number;
  maxTy: number;
}

/**
 * The limits a drag, a fling and a zoom all have to respect.
 *
 * One function for all three, because a fling's momentum is handed these as
 * its own bounds: if they disagreed with the drag's, a fling would settle
 * somewhere a finger could not reach, and the next drag would jump.
 *
 * Narrower than the viewport, horizontally, means **centred** rather than
 * clamped -- min and max meet -- because a page at fit-width is exactly as
 * wide as the canvas and should not be pinned to one side. Vertically a
 * short document sits at the top: a document starts at its first page, it
 * is not a picture in a frame.
 */
export function offsetBounds(
  layout: DocumentLayout,
  scale: number,
  viewportWidth: number,
  viewportHeight: number,
): OffsetBounds {
  "worklet";
  const width = layout.contentWidth * scale;
  const height = layout.contentHeight * scale;
  const centred = (viewportWidth - width) / 2;
  const across = width <= viewportWidth;
  const down = height <= viewportHeight;
  return {
    minTx: across ? centred : viewportWidth - width,
    maxTx: across ? centred : 0,
    minTy: down ? 0 : viewportHeight - height,
    maxTy: 0,
  };
}

/** The transform, with the reader kept inside the document. */
export function clampTransform(
  next: ReaderTransform,
  layout: DocumentLayout,
  viewportWidth: number,
  viewportHeight: number,
): ReaderTransform {
  "worklet";
  const scale = clampZoom(next.scale);
  const bounds = offsetBounds(layout, scale, viewportWidth, viewportHeight);
  return {
    scale,
    tx: Math.min(bounds.maxTx, Math.max(bounds.minTx, next.tx)),
    ty: Math.min(bounds.maxTy, Math.max(bounds.minTy, next.ty)),
  };
}

/**
 * Zoom to `scale` about a point on the glass, leaving whatever is under
 * that point under it.
 *
 * `focal` is in viewport space -- where the fingers are. The document point
 * beneath it is `(focal - t) / scale`; putting that same point back under
 * the same pixel at the new scale is the whole of it. This replaces the
 * scrolling reader's `scrollAfterZoom`, its pan-offset bookkeeping and the
 * deferred `scrollTo` that waited for the pages to grow.
 */
export function zoomAbout(
  current: ReaderTransform,
  focalX: number,
  focalY: number,
  scale: number,
  layout: DocumentLayout,
  viewportWidth: number,
  viewportHeight: number,
): ReaderTransform {
  "worklet";
  const next = clampZoom(scale);
  const documentX = (focalX - current.tx) / current.scale;
  const documentY = (focalY - current.ty) / current.scale;
  return clampTransform(
    { scale: next, tx: focalX - documentX * next, ty: focalY - documentY * next },
    layout,
    viewportWidth,
    viewportHeight,
  );
}

/** Fit-width, at the top of the document. */
export function fitTransform(
  layout: DocumentLayout,
  viewportWidth: number,
  viewportHeight: number,
): ReaderTransform {
  "worklet";
  return clampTransform({ scale: 1, tx: 0, ty: 0 }, layout, viewportWidth, viewportHeight);
}

/**
 * How many pages either side of the visible ones are drawn anyway.
 *
 * One, and it is not a memory decision the way the scrolling reader's
 * window was: nothing is laid out here, so an extra page costs an image
 * that will be wanted in a moment anyway. Its job is to have that image
 * decoded *before* its edge comes over the horizon, which is what makes
 * a fling look continuous.
 */
export const OVERSCAN_PAGES = 1;

/**
 * The pages to draw: the ones the viewport covers, plus `OVERSCAN_PAGES`
 * either side, as 0-based indices. `last` is inclusive, and `first > last`
 * means an empty document.
 */
export function visibleRange(
  transform: ReaderTransform,
  layout: DocumentLayout,
  viewportHeight: number,
): { first: number; last: number } {
  "worklet";
  // A layout with no page has nothing visible, and saying otherwise is not
  // harmless: before the reader has been measured its width is zero, the
  // stride is just the gap between pages, and "which pages are on screen"
  // answers *all of them* -- which for a four-hundred-page book is four
  // hundred pages of ink fetched before anything has been drawn.
  if (
    layout.pageCount <= 0 ||
    !(layout.pageWidth > 0) ||
    !(layout.stride > 0) ||
    !(transform.scale > 0)
  ) {
    return { first: 0, last: -1 };
  }
  const top = -transform.ty / transform.scale;
  const bottom = (viewportHeight - transform.ty) / transform.scale;
  const first = Math.floor(top / layout.stride) - OVERSCAN_PAGES;
  const last = Math.floor(bottom / layout.stride) + OVERSCAN_PAGES;
  return {
    first: Math.max(0, Math.min(layout.pageCount - 1, first)),
    last: Math.max(0, Math.min(layout.pageCount - 1, last)),
  };
}

/** A point on a page, as the ink and the highlights store it. */
export interface PagePoint {
  /** 0-based. */
  page: number;
  /**
   * Across the page, as a fraction of the page's width -- so 0 and 1 are
   * the page's edges and a point in a writing margin is **outside** that
   * range, which is exactly how a stroke in a margin has always been
   * stored. See MARGIN_FRACTION in pdf-zoom.ts.
   */
  u: number;
  /** Down the page, as a fraction of its height. In the gap below a page
   * this is greater than 1. */
  v: number;
}

/**
 * A touch in the canvas, in the coordinates of one *particular* page.
 *
 * Which page matters, because a stroke belongs to the page it started on.
 * Drawing off the bottom of page 3 has to keep writing in page 3's
 * coordinates -- where y simply passes 1 -- rather than start reporting the
 * top of page 4, which is what re-deciding the page per point would do. The
 * page's own clip is what stops the overshoot being drawn.
 */
export function pointOnPage(
  viewportX: number,
  viewportY: number,
  page: number,
  transform: ReaderTransform,
  layout: DocumentLayout,
): { x: number; y: number } {
  "worklet";
  const documentX = (viewportX - transform.tx) / transform.scale;
  const documentY = (viewportY - transform.ty) / transform.scale;
  return {
    x: layout.pageWidth > 0 ? (documentX - layout.marginWidth) / layout.pageWidth : 0,
    y: layout.pageHeight > 0 ? (documentY - page * layout.stride) / layout.pageHeight : 0,
  };
}

/** A touch in the canvas, as a point on whichever page is under it. */
export function pointToPage(
  viewportX: number,
  viewportY: number,
  transform: ReaderTransform,
  layout: DocumentLayout,
): PagePoint {
  "worklet";
  const documentY = (viewportY - transform.ty) / transform.scale;
  const under = layout.stride > 0 ? Math.floor(documentY / layout.stride) : 0;
  const page = Math.max(0, Math.min(Math.max(0, layout.pageCount - 1), under));
  const on = pointOnPage(viewportX, viewportY, page, transform, layout);
  return { page, u: on.x, v: on.y };
}

/** The reverse: a stored point, in document space, ready to be drawn. */
export function pageToDocument(point: PagePoint, layout: DocumentLayout): { x: number; y: number } {
  "worklet";
  return {
    x: layout.marginWidth + point.u * layout.pageWidth,
    y: point.page * layout.stride + point.v * layout.pageHeight,
  };
}
