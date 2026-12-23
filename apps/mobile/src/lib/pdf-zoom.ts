import { PAGE_IMAGE_WIDTHS, type PageImageWidth } from "@lp/api-client";
import { pdfPageLayout } from "@lp/ui";

/**
 * Geometry for the lecture PDF's pages: how big a page is at a given zoom,
 * which pages are mounted, how sharp an image to ask the API for, and where
 * to scroll once a pinch lands.
 *
 * A page is an image of a page (`GET .../pages/{n}/image?width=`) with the
 * ink and highlights laid over it, which is what lets all of this be plain
 * arithmetic: the page's size is ours to choose, not a native renderer's to
 * report, so one zoom number decides the layout, the overlays and how many
 * pixels to fetch. See docs/architecture/mobile-pdf-canvas.md.
 *
 * Everything stored stays in page units -- a fraction of the page, margins
 * included -- so nothing about zoom reaches the server, and a mark made at
 * 3x is in the same place at 1x.
 */

/**
 * How much of a page's width each writing margin takes.
 *
 * Re-exported from `@lp/ui` rather than declared here: this used to be its own
 * literal with a comment saying it mirrored the web's, which is a promise the
 * compiler cannot keep. Both readers now read the one definition, so the two
 * cannot drift and leave a note written on the phone sitting somewhere else in
 * the browser. Still exported from this module because that is where the
 * reader's geometry is assembled, and every caller already looks for it here.
 */
export { MARGIN_FRACTION } from "@lp/ui";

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
 * Three times fit-width, which is where the sharpness runs out: the top rung
 * of the API's width ladder is 1920px, about three times the pixels a phone's
 * column has at fit-width (PAGE_IMAGE_WIDTHS). Past here the reader would be
 * magnifying an image again, which is the thing this design set out to stop.
 */
export const MAX_ZOOM = 3;

export function clampZoom(zoom: number): number {
  // A worklet because the canvas reader's pinch clamps on the UI thread,
  // and one clamp for both readers beats two that can drift apart.
  "worklet";
  // NaN only: it means "no idea", so fit-width is the safe reset. The
  // infinities are a direction rather than nonsense -- spreading the fingers
  // infinitely far means zoom in -- and Math.min/max land them on the bounds
  // by themselves.
  if (Number.isNaN(zoom)) return MIN_ZOOM;
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

export interface PageBox {
  /** The page itself at this zoom: what the image fills, and what the
   * overlays are laid out against. */
  width: number;
  height: number;
  /** One writing margin, at this zoom. */
  marginWidth: number;
  /** The page and both its margins: the row's width, and what has to be
   * scrolled sideways once it is wider than the column. */
  rowWidth: number;
  /** The gap below this page, scaled. */
  gap: number;
  /** A page plus its gap: what one page costs vertically, and the unit
   * `pageIndexAt` divides a scroll offset by. */
  stride: number;
}

/**
 * The page's size at this zoom, from the column's width.
 *
 * The division between page and margins is `pdfPageLayout`'s, shared with the
 * web reader, so a page is the same shape in both. Zoom is applied after it,
 * to every part at once: the rounding that makes page + margins exactly the
 * column has to happen at fit-width, or each zoom step would round again and
 * the three would stop adding up.
 */
export function pageBox(columnWidth: number, aspect: number, zoom: number): PageBox {
  const safeZoom = clampZoom(zoom);
  const { pageWidth: width, marginWidth } = pdfPageLayout(Math.max(0, columnWidth));
  const height = width * aspect;
  return {
    width: width * safeZoom,
    height: height * safeZoom,
    marginWidth: marginWidth * safeZoom,
    rowWidth: (width + 2 * marginWidth) * safeZoom,
    gap: PAGE_GAP * safeZoom,
    stride: (height + PAGE_GAP) * safeZoom,
  };
}

/**
 * Which rung of the API's width ladder covers a page this size: the smallest
 * with at least a pixel for every device pixel the page is about to fill,
 * and the largest rung once the reader has zoomed past what we render.
 *
 * Asking in steps rather than for the exact size is what makes a page image
 * cacheable -- one URL, one image, kept for a year -- and bounds how many
 * variants of a page a reader can pull down while pinching about.
 */
export function pageImageWidth(
  pageWidth: number,
  zoom: number,
  pixelRatio: number,
): PageImageWidth {
  // A worklet: the canvas reader works out which rung it wants on the UI
  // thread, as the pinch moves, and reports only the changes.
  "worklet";
  const needed = Math.max(0, pageWidth) * clampZoom(zoom) * Math.max(1, pixelRatio);
  const widest = PAGE_IMAGE_WIDTHS[PAGE_IMAGE_WIDTHS.length - 1]!;
  return PAGE_IMAGE_WIDTHS.find((step) => step >= needed) ?? widest;
}

/**
 * How many pages either side of the one being read stay mounted at
 * fit-width, where a phone shows most of two at once. Two either side is the
 * margin that keeps a page from being reached before it is mounted: the
 * lesson only reports a scroll once it has moved 200pt, which is half a page.
 */
export const WINDOW_PAGES = 2;

/**
 * The same, at a given zoom: fewer pages the further in the reader is, since
 * a zoomed page fills the screen by itself while its image costs several
 * times the memory of the fit-width one.
 *
 * Mounting is windowed by **page index** rather than by pixel span. That was
 * a crash fix when a page was a native `<Pdf>`, whose unmount recycled a
 * pdfium document out from under its own render thread; a page is an image
 * now and unmounting one costs nothing, but indexes stay, because a span
 * window shrinks the moment a page grows and re-windows several pages in one
 * frame for no good reason.
 */
export function windowPages(zoom: number): number {
  return Math.max(1, Math.round(WINDOW_PAGES / clampZoom(zoom)));
}

/** The page being read, from how far into the column the viewport has
 * scrolled. `stride` is a page plus the gap after it, at the current zoom. */
export function pageIndexAt(scrolledBy: number, stride: number, pageCount: number): number {
  if (!(stride > 0) || pageCount <= 0) return 0;
  const index = Math.floor(Math.max(0, scrolledBy) / stride);
  return Math.min(pageCount - 1, Math.max(0, index));
}

/**
 * Which pages are mounted: the one being read and `windowPages(zoom)` either
 * side of it, clipped to the document.
 *
 * A range rather than a per-page test, because everything outside it is two
 * spacer views rather than four hundred cards -- see the column in
 * pdf-lesson-view.tsx.
 */
export function pageWindow(
  current: number,
  pageCount: number,
  zoom: number,
): { first: number; last: number } {
  if (pageCount <= 0) return { first: 0, last: -1 };
  const reach = windowPages(zoom);
  const page = Math.min(pageCount - 1, Math.max(0, current));
  return {
    first: Math.max(0, page - reach),
    last: Math.min(pageCount - 1, page + reach),
  };
}

/**
 * Where a double tap zooms to, and what a second one returns from.
 *
 * Every reader has this, and here it earns its place twice over. Android's
 * `ScaleGestureDetector` abandons a pinch once the fingers come within about
 * 27mm -- gesture-handler's `PinchGestureHandler.kt` says exactly that, and
 * ignoring the detector's `onScaleEnd` cannot bring its updates back -- and
 * halving a zoom needs the span halved, which a hand can only do so far. So
 * pinching *back* to fit-width is fiddly in a way that spreading out is not,
 * and a tap is the way out.
 */
export const DOUBLE_TAP_ZOOM = 2;

/**
 * What a double tap zooms to from here: out to fit-width when the reader is
 * meaningfully zoomed in, otherwise in.
 *
 * "Meaningfully", because a pinch rarely lands exactly on 1 -- 1.01 is
 * fit-width as far as anyone reading is concerned, and a double tap there
 * should zoom in rather than nudge.
 */
export function doubleTapZoom(current: number): number {
  return clampZoom(current) > MIN_ZOOM * 1.02 ? MIN_ZOOM : DOUBLE_TAP_ZOOM;
}

/**
 * No single stand-in view is taller than this.
 *
 * The pages outside the mounted window are represented by empty space rather
 * than by a card each, and that space can be enormous: a 400-page column at
 * 3x is about half a million points. One view that tall is outside what
 * either platform reliably draws -- iOS layers run into trouble around
 * 16,000 points, Android has its own ceiling -- and the symptom is a surface
 * that stays blank until something invalidates it. So the space is cut into
 * pieces, which costs a few dozen empty views instead of hundreds of cards.
 */
export const SPACER_CHUNK = 4000;

/** `height` split into pieces no taller than SPACER_CHUNK, summing exactly
 * to it -- the column's total height is what the scroll arithmetic rests on,
 * so it cannot drift. */
export function spacerChunks(height: number): number[] {
  if (!(height > 0)) return [];
  const whole = Math.floor(height / SPACER_CHUNK);
  const chunks: number[] = new Array<number>(whole).fill(SPACER_CHUNK);
  const rest = height - whole * SPACER_CHUNK;
  if (rest > 0) chunks.push(rest);
  return chunks;
}

/**
 * Where to scroll an axis to after zooming, so the content under the pinch
 * stays under the pinch.
 *
 * `scrolledBy` and `focal` are both in that axis's current content
 * coordinates: how far it has scrolled, and where the fingers' midpoint sits
 * in the content. The point under the fingers moves to `focal * (to / from)`,
 * and the scroll has to move with it to leave that point on the same patch
 * of glass.
 *
 * Anchoring the pinch's own midpoint is what every reader does, and what the
 * first attempt at this did not: scaling about the column's centre while
 * leaving the offsets alone is why zooming used to walk off the page.
 *
 * **The result can be negative, and the caller clamps it.** Clamping here
 * would be clamping in the wrong coordinate space: the lesson's scroll is
 * allowed to sit above this column -- there is a header above it -- so zero
 * here is not the floor. Doing it here once sent a zoom-out to the column's
 * top when it should have gone 161pt higher, into the header.
 */
export function scrollAfterZoom(
  scrolledBy: number,
  focal: number,
  from: number,
  to: number,
): number {
  if (!(from > 0) || !(to > 0)) return scrolledBy;
  return scrolledBy + Math.max(0, focal) * (to / from - 1);
}
