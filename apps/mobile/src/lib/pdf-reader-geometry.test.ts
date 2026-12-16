import {
  clampTransform,
  documentLayout,
  fitTransform,
  offsetBounds,
  OVERSCAN_PAGES,
  pageToDocument,
  pageTop,
  pointOnPage,
  pointToPage,
  visibleRange,
  zoomAbout,
} from "./pdf-reader-geometry";
import { MARGIN_FRACTION, MAX_ZOOM } from "./pdf-zoom";

const A4 = 1.414;
/** A phone's reading column, ten pages of it. */
const layout = documentLayout(300, A4, 10);
const VIEWPORT = { width: 300, height: 800 };

const fit = () => fitTransform(layout, VIEWPORT.width, VIEWPORT.height);
/** The document point a viewport point is looking at. */
const under = (t: { scale: number; tx: number; ty: number }, x: number, y: number) => ({
  x: (x - t.tx) / t.scale,
  y: (y - t.ty) / t.scale,
});

describe("documentLayout", () => {
  test("a page and both margins are exactly the width given", () => {
    expect(layout.marginWidth).toBe(40); // round(300 * 0.18 / 1.36)
    expect(layout.pageWidth).toBe(220);
    expect(layout.contentWidth).toBe(300);
    expect(layout.pageHeight).toBeCloseTo(220 * A4, 5);
  });

  test("the column is every page and every gap but the last", () => {
    // The gap after the final page is space below the document, not part
    // of it: including it would let the reader scroll to a blank strip and
    // believe that was the end.
    expect(layout.contentHeight).toBeCloseTo(10 * layout.stride - layout.gap, 5);
    expect(layout.stride).toBeCloseTo(layout.pageHeight + layout.gap, 5);
  });

  test("a document with no pages has no height", () => {
    expect(documentLayout(300, A4, 0).contentHeight).toBe(0);
  });

  test("page tops are strides from the top", () => {
    expect(pageTop(0, layout)).toBe(0);
    expect(pageTop(3, layout)).toBeCloseTo(3 * layout.stride, 5);
  });
});

describe("clampTransform", () => {
  test("fit-width starts at the top, with nothing to pan sideways", () => {
    expect(fit()).toEqual({ scale: 1, tx: 0, ty: 0 });
  });

  test("a page narrower than the canvas is centred, not pinned left", () => {
    // A phone's layout shown in a wider canvas -- a fold opening, or the
    // reader zoomed out from a wider page.
    const centred = clampTransform({ scale: 1, tx: -200, ty: 0 }, layout, 400, 800);
    expect(centred.tx).toBe(50);
  });

  test("zoomed in, panning stops at the page's edges", () => {
    const zoomed = { scale: 2, tx: 0, ty: 0 };
    // Content is 600 wide in a 300 canvas, so tx lives in [-300, 0].
    expect(clampTransform({ ...zoomed, tx: 90 }, layout, 300, 800).tx).toBe(0);
    expect(clampTransform({ ...zoomed, tx: -900 }, layout, 300, 800).tx).toBe(-300);
    expect(clampTransform({ ...zoomed, tx: -120 }, layout, 300, 800).tx).toBe(-120);
  });

  test("scrolling stops at the first and last page", () => {
    const end = VIEWPORT.height - layout.contentHeight;
    expect(clampTransform({ scale: 1, tx: 0, ty: 200 }, layout, 300, 800).ty).toBe(0);
    expect(clampTransform({ scale: 1, tx: 0, ty: -99999 }, layout, 300, 800).ty).toBeCloseTo(
      end,
      5,
    );
  });

  test("a document shorter than the canvas sits at the top", () => {
    // A document starts at its first page; it is not a picture in a frame.
    const single = documentLayout(300, 0.5, 1); // 110pt tall in an 800pt canvas
    expect(clampTransform({ scale: 1, tx: 0, ty: -50 }, single, 300, 800).ty).toBe(0);
  });

  test("the zoom itself is held to the readable range", () => {
    expect(clampTransform({ scale: 99, tx: 0, ty: 0 }, layout, 300, 800).scale).toBe(MAX_ZOOM);
    expect(clampTransform({ scale: NaN, tx: 0, ty: 0 }, layout, 300, 800).scale).toBe(1);
  });
});

describe("zoomAbout", () => {
  test("whatever is under the fingers stays under the fingers", () => {
    // The whole point of the transform model, and the bug that took three
    // attempts in the scrolling reader.
    const before = fit();
    const focal = { x: 210, y: 500 };
    const after = zoomAbout(before, focal.x, focal.y, 2.4, layout, 300, 800);

    const wasLookingAt = under(before, focal.x, focal.y);
    const nowLookingAt = under(after, focal.x, focal.y);
    expect(nowLookingAt.x).toBeCloseTo(wasLookingAt.x, 5);
    expect(nowLookingAt.y).toBeCloseTo(wasLookingAt.y, 5);
    expect(after.scale).toBe(2.4);
  });

  test("and still does on the way back out", () => {
    const zoomed = zoomAbout(fit(), 150, 600, 3, layout, 300, 800);
    const focal = { x: 80, y: 300 };
    const out = zoomAbout(zoomed, focal.x, focal.y, 1.5, layout, 300, 800);

    expect(under(out, focal.x, focal.y).y).toBeCloseTo(under(zoomed, focal.x, focal.y).y, 5);
  });

  test("but never past the document's edges", () => {
    // Zoomed in on page 1 and pinching back out low on the screen: holding
    // that point would mean showing the nothing above page 1, so the
    // anchor gives way to the edge. The one case where the reader cannot
    // honour the gesture exactly, and the right one to lose.
    const out = zoomAbout({ scale: 3, tx: -300, ty: 0 }, 150, 600, 1, layout, 300, 800);
    expect(out.ty).toBe(0);
    expect(out.tx).toBe(0);
  });
});

describe("visibleRange", () => {
  test("at the top: the pages on screen, plus one either side", () => {
    // 800pt of canvas over 329pt pages shows parts of three.
    const range = visibleRange(fit(), layout, VIEWPORT.height);
    expect(range.first).toBe(0);
    expect(range.last).toBe(2 + OVERSCAN_PAGES);
  });

  test("scrolled into the middle, it follows", () => {
    const atPage5 = { scale: 1, tx: 0, ty: -5 * layout.stride };
    const range = visibleRange(atPage5, layout, VIEWPORT.height);
    expect(range.first).toBe(5 - OVERSCAN_PAGES);
    expect(range.last).toBe(7 + OVERSCAN_PAGES);
  });

  test("zoomed in, fewer pages fit and fewer are drawn", () => {
    const zoomed = { scale: 3, tx: -300, ty: -3 * 3 * layout.stride };
    const range = visibleRange(zoomed, layout, VIEWPORT.height);
    expect(range.last - range.first).toBeLessThan(3);
    expect(range.first).toBeLessThanOrEqual(3);
    expect(range.last).toBeGreaterThanOrEqual(3);
  });

  test("never past the ends of the document", () => {
    const end = visibleRange(
      { scale: 1, tx: 0, ty: VIEWPORT.height - layout.contentHeight },
      layout,
      VIEWPORT.height,
    );
    expect(end.last).toBe(9);
  });

  test("an empty document draws nothing", () => {
    const empty = documentLayout(300, A4, 0);
    expect(visibleRange(fit(), empty, VIEWPORT.height)).toEqual({ first: 0, last: -1 });
  });

  test("a document with no width yet draws nothing either", () => {
    // Before the reader has been measured. Answering "every page" here
    // means fetching every page of the book before anything is on screen.
    const unmeasured = documentLayout(0, A4, 400);
    expect(visibleRange(fit(), unmeasured, VIEWPORT.height)).toEqual({ first: 0, last: -1 });
  });
});

describe("pointToPage", () => {
  test("the middle of the first page is the middle of the first page", () => {
    const point = pointToPage(150, layout.pageHeight / 2, fit(), layout);
    expect(point.page).toBe(0);
    expect(point.u).toBeCloseTo(0.5, 5);
    expect(point.v).toBeCloseTo(0.5, 5);
  });

  test("a touch in a writing margin lands outside the page, as stored", () => {
    // Which is exactly how every stroke written in a margin is already
    // held -- a fraction of the page, just not between 0 and 1.
    const left = pointToPage(0, 10, fit(), layout);
    expect(left.u).toBeCloseTo(-MARGIN_FRACTION, 2);
    expect(pointToPage(300, 10, fit(), layout).u).toBeCloseTo(1 + MARGIN_FRACTION, 2);
  });

  test("it reads the page under the finger, zoomed and panned", () => {
    const transform = zoomAbout(
      { scale: 1, tx: 0, ty: -4 * layout.stride },
      150,
      100,
      2.5,
      layout,
      300,
      800,
    );
    expect(pointToPage(150, 100, transform, layout).page).toBe(4);
  });

  test("a point and its place on the page are the same thing twice", () => {
    const point = { page: 6, u: 0.42, v: 0.73 };
    const document = pageToDocument(point, layout);
    const transform = fit();
    const back = pointToPage(
      document.x * transform.scale + transform.tx,
      document.y * transform.scale + transform.ty,
      transform,
      layout,
    );

    expect(back.page).toBe(point.page);
    expect(back.u).toBeCloseTo(point.u, 5);
    expect(back.v).toBeCloseTo(point.v, 5);
  });
});

describe("offsetBounds", () => {
  test("at fit-width there is nowhere to go", () => {
    const bounds = offsetBounds(layout, 1, 300, 800);
    expect(bounds.minTx).toBe(0);
    expect(bounds.maxTx).toBe(0);
    expect(bounds.maxTy).toBe(0);
    expect(bounds.minTy).toBeCloseTo(800 - layout.contentHeight, 5);
  });

  test("zoomed in, the page can be panned by what it overhangs", () => {
    const bounds = offsetBounds(layout, 2, 300, 800);
    expect(bounds.minTx).toBe(-300); // 600 wide in a 300 canvas
    expect(bounds.maxTx).toBe(0);
  });

  test("a page narrower than the canvas has one position, not a range", () => {
    const bounds = offsetBounds(layout, 1, 400, 800);
    expect(bounds.minTx).toBe(50);
    expect(bounds.maxTx).toBe(50);
  });

  test("they are the bounds a drag is clamped to", () => {
    // The same limits a fling is handed, so momentum cannot settle
    // somewhere a finger could not reach.
    const bounds = offsetBounds(layout, 2, 300, 800);
    expect(clampTransform({ scale: 2, tx: -9999, ty: 0 }, layout, 300, 800).tx).toBe(bounds.minTx);
    expect(clampTransform({ scale: 2, tx: 9999, ty: 0 }, layout, 300, 800).tx).toBe(bounds.maxTx);
  });
});

describe("pointOnPage", () => {
  test("a stroke that runs off a page keeps writing in that page's units", () => {
    const transform = fit();
    // In the gap below page 3 (0-based), which still belongs to its stride.
    const inTheGap = 3 * layout.stride + layout.pageHeight + 5;
    expect(pointToPage(150, inTheGap, transform, layout).page).toBe(3);
    expect(pointOnPage(150, inTheGap, 3, transform, layout).y).toBeGreaterThan(1);

    // And well onto the next page, where re-deciding the page per point
    // would restart the stroke at the top of page 4 instead of carrying on.
    const ontoPage4 = 4 * layout.stride + 40;
    expect(pointToPage(150, ontoPage4, transform, layout).page).toBe(4);
    expect(pointOnPage(150, ontoPage4, 4, transform, layout).y).toBeLessThan(0.2);
    expect(pointOnPage(150, ontoPage4, 3, transform, layout).y).toBeGreaterThan(1);
  });

  test("and it agrees with pointToPage on the page under the finger", () => {
    const transform = fit();
    const point = pointToPage(170, 2 * layout.stride + 40, transform, layout);
    const on = pointOnPage(170, 2 * layout.stride + 40, point.page, transform, layout);

    expect(on.x).toBeCloseTo(point.u, 10);
    expect(on.y).toBeCloseTo(point.v, 10);
  });
});
