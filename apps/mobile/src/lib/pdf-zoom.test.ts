import { PAGE_IMAGE_WIDTHS } from "@lp/api-client";

import {
  clampZoom,
  DOUBLE_TAP_ZOOM,
  doubleTapZoom,
  MAX_ZOOM,
  MIN_ZOOM,
  pageBox,
  pageImageWidth,
  pageIndexAt,
  pageWindow,
  scrollAfterZoom,
  SPACER_CHUNK,
  spacerChunks,
  windowPages,
  WINDOW_PAGES,
} from "./pdf-zoom";

const A4 = 1.414;

describe("clampZoom", () => {
  test("holds between fit-width and three times it", () => {
    expect(clampZoom(0.2)).toBe(MIN_ZOOM);
    expect(clampZoom(1.5)).toBe(1.5);
    expect(clampZoom(9)).toBe(MAX_ZOOM);
  });

  test("a number that is not one falls back to fit-width", () => {
    // A pinch reports a ratio, so NaN and Infinity are one strange native
    // event away rather than hypothetical.
    expect(clampZoom(NaN)).toBe(MIN_ZOOM);
    expect(clampZoom(Infinity)).toBe(MAX_ZOOM);
    expect(clampZoom(-Infinity)).toBe(MIN_ZOOM);
  });
});

describe("pageBox", () => {
  test("at fit-width the page and both margins are exactly the column", () => {
    const box = pageBox(300, A4, 1);

    expect(box.marginWidth).toBe(40); // round(300 * 0.18 / 1.36)
    expect(box.width).toBe(220);
    expect(box.rowWidth).toBe(300);
  });

  test("everything grows with the zoom, in proportion", () => {
    const fit = pageBox(300, A4, 1);
    const zoomed = pageBox(300, A4, 2);

    expect(zoomed.width).toBe(fit.width * 2);
    expect(zoomed.height).toBe(fit.height * 2);
    expect(zoomed.marginWidth).toBe(fit.marginWidth * 2);
    expect(zoomed.rowWidth).toBe(fit.rowWidth * 2);
  });

  test("the gap scales too, so the column is exactly proportional", () => {
    const fit = pageBox(300, A4, 1);
    const zoomed = pageBox(300, A4, 2);

    expect(fit.gap).toBe(18);
    expect(zoomed.gap).toBe(36);
    expect(fit.stride).toBe(fit.height + fit.gap);
    expect(zoomed.stride).toBe(fit.stride * 2);
  });

  test("the row grows with the page, so there is something to scroll sideways", () => {
    const box = pageBox(300, A4, 2.5);

    expect(box.rowWidth).toBe(750);
    expect(box.width + 2 * box.marginWidth).toBeCloseTo(box.rowWidth, 6);
  });

  test("page and margins account for the row at every column width", () => {
    for (const across of [300, 301, 359, 412, 768, 1024]) {
      for (const zoom of [1, 1.37, 2, 3]) {
        const box = pageBox(across, A4, zoom);
        expect(box.width + 2 * box.marginWidth).toBeCloseTo(box.rowWidth, 6);
        // And at fit-width it is whole points, so nothing lands on a half.
        if (zoom === 1) {
          expect(Number.isInteger(box.width)).toBe(true);
          expect(Number.isInteger(box.marginWidth)).toBe(true);
          expect(box.rowWidth).toBe(across);
        }
      }
    }
  });

  test("a zoom out of range is clamped rather than trusted", () => {
    const fit = pageBox(300, A4, 1);

    expect(pageBox(300, A4, 99).width).toBe(fit.width * MAX_ZOOM);
    expect(pageBox(300, A4, 0).width).toBe(fit.width);
    expect(pageBox(300, A4, NaN).width).toBe(fit.width);
  });

  test("a column with no width yet asks for nothing", () => {
    const box = pageBox(0, A4, 2);

    expect(box.width).toBe(0);
    expect(box.height).toBe(0);
    expect(box.rowWidth).toBe(0);
  });

  test("the aspect ratio decides the height, at any zoom", () => {
    expect(pageBox(300, 2, 1).height).toBe(440);
    expect(pageBox(300, 0.5, 1).height).toBe(110);
    expect(pageBox(300, 2, 3).height).toBe(1320);
  });
});

describe("pageImageWidth", () => {
  // A phone's page is about 286pt wide inside a 390pt column, at a pixel
  // ratio of 3.
  const PHONE_PAGE = 286;

  test("asks for the first rung that covers the device pixels on screen", () => {
    expect(pageImageWidth(PHONE_PAGE, 1, 3)).toBe(960); // 858 pixels wanted
    expect(pageImageWidth(PHONE_PAGE, 1, 2)).toBe(640); // 572
    expect(pageImageWidth(PHONE_PAGE, 2, 3)).toBe(1920); // 1716
  });

  test("never asks for more than the API renders", () => {
    const widest = PAGE_IMAGE_WIDTHS[PAGE_IMAGE_WIDTHS.length - 1];

    expect(pageImageWidth(PHONE_PAGE, 3, 3)).toBe(widest); // 2574 wanted
    expect(pageImageWidth(1024, 3, 3)).toBe(widest);
    // A zoom past the maximum cannot ask for a rung that is not there.
    expect(pageImageWidth(PHONE_PAGE, 99, 3)).toBe(widest);
  });

  test("only ever returns a rung of the ladder", () => {
    for (const page of [0, 100, 286, 390, 820, 1366]) {
      for (const zoom of [0, 1, 1.4, 2, 3]) {
        for (const ratio of [0, 1, 2, 3, 3.5]) {
          expect(PAGE_IMAGE_WIDTHS).toContain(pageImageWidth(page, zoom, ratio));
        }
      }
    }
  });

  test("a page with no width yet asks for the smallest rung, not for nothing", () => {
    // There is no zero-width image, and asking for one would be a 422.
    expect(pageImageWidth(0, 1, 3)).toBe(PAGE_IMAGE_WIDTHS[0]);
  });
});

describe("pageIndexAt", () => {
  test("is the page the viewport has scrolled into", () => {
    // Stride 300: page 0 spans 0-300, page 1 spans 300-600, and so on.
    expect(pageIndexAt(0, 300, 10)).toBe(0);
    expect(pageIndexAt(299, 300, 10)).toBe(0);
    expect(pageIndexAt(300, 300, 10)).toBe(1);
    expect(pageIndexAt(901, 300, 10)).toBe(3);
  });

  test("never leaves the document", () => {
    expect(pageIndexAt(-500, 300, 10)).toBe(0); // scrolled above the top
    expect(pageIndexAt(99_999, 300, 10)).toBe(9); // or past the end
    expect(pageIndexAt(500, 0, 10)).toBe(0); // no stride measured yet
    expect(pageIndexAt(500, 300, 0)).toBe(0); // no pages
  });
});

describe("pageWindow", () => {
  test("mounts the page being read and WINDOW_PAGES either side at fit-width", () => {
    expect(pageWindow(20, 40, 1)).toEqual({
      first: 20 - WINDOW_PAGES,
      last: 20 + WINDOW_PAGES,
    });
  });

  test("the window is clipped by the document rather than running off it", () => {
    expect(pageWindow(0, 40, 1)).toEqual({ first: 0, last: WINDOW_PAGES });
    expect(pageWindow(39, 40, 1)).toEqual({ first: 39 - WINDOW_PAGES, last: 39 });
    // A page index from a stale scroll offset cannot push it off either.
    expect(pageWindow(99, 40, 1)).toEqual({ first: 39 - WINDOW_PAGES, last: 39 });
    expect(pageWindow(-5, 40, 1)).toEqual({ first: 0, last: WINDOW_PAGES });
  });

  test("a document with no pages mounts nothing", () => {
    const { first, last } = pageWindow(0, 0, 1);
    expect(last).toBeLessThan(first);
  });

  test("it narrows as the reader zooms in, where each page image costs more", () => {
    expect(windowPages(1)).toBe(WINDOW_PAGES);
    expect(windowPages(2)).toBeLessThan(WINDOW_PAGES);
    expect(windowPages(MAX_ZOOM)).toBe(1);
    // Never to nothing, though: the page being read always has a neighbour
    // mounted, however far in the reader is.
    for (const zoom of [1, 1.5, 2, 3, 99, NaN]) {
      expect(windowPages(zoom)).toBeGreaterThanOrEqual(1);
    }
  });

  test("at fit-width it absorbs how stale the lesson's scroll offset can be", () => {
    // The lesson reports a scroll only once it has moved 200pt, which is
    // half a page; the window has to cover that as well as the screen.
    expect(WINDOW_PAGES).toBeGreaterThan(200 / pageBox(300, A4, 1).stride);
  });
});

describe("scrollAfterZoom", () => {
  test("leaves the content under the fingers under the fingers", () => {
    // Scrolled to 600, pinching 300pt below the top of the viewport: that
    // content sits at 900 and will sit at 1800, so the scroll has to end up
    // 300 above it.
    expect(scrollAfterZoom(600, 900, 1, 2)).toBe(1500);
    // The same pinch, zooming back out.
    expect(scrollAfterZoom(1500, 1800, 2, 1)).toBe(600);
  });

  test("pinching the top of the viewport is the plain proportional case", () => {
    expect(scrollAfterZoom(600, 600, 1, 2)).toBe(1200);
    expect(scrollAfterZoom(1200, 1200, 2, 1)).toBe(600);
  });

  test("a pinch that changes nothing scrolls nothing", () => {
    expect(scrollAfterZoom(600, 900, 2, 2)).toBe(600);
  });

  test("it may go negative, because zero is not this function's floor", () => {
    // The column sits below the lesson's header, so an offset above the
    // column is a real place to be. Clamping here would have pinned a
    // zoom-out to the column's top instead of letting it rise into the
    // header -- the caller clamps, in the lesson's own coordinates.
    expect(scrollAfterZoom(-50, 0, 1, 3)).toBe(-50);
    expect(scrollAfterZoom(100, 4000, 3, 1)).toBeCloseTo(100 - 4000 * (2 / 3), 6);
  });

  test("a zoom of zero is left alone rather than divided by", () => {
    expect(scrollAfterZoom(600, 900, 0, 2)).toBe(600);
    expect(scrollAfterZoom(600, 900, 2, 0)).toBe(600);
  });
});

describe("zooming keeps the page under the fingers", () => {
  // Which is what the scaled gap buys: a page's stride scales by exactly the
  // zoom ratio, so a page's place in the content and the scroll offset move
  // together however many pages in the reader is.
  test("the page under the pinch is the same page afterwards, at every zoom", () => {
    const columnWidth = 300;
    const pageCount = 40;

    for (const [from, to] of [
      [1, 2],
      [1, 3],
      [2, 1],
      [3, 1.5],
      [1, 1.37],
    ] as const) {
      const strideFrom = pageBox(columnWidth, A4, from).stride;
      const strideTo = pageBox(columnWidth, A4, to).stride;

      for (const page of [0, 1, 7, 23, 39]) {
        // Fingers a third of the way into some page, with the top of the
        // viewport a little above them.
        const focal = page * strideFrom + strideFrom / 3;
        const scrolled = Math.max(0, focal - 200);
        expect(pageIndexAt(focal, strideFrom, pageCount)).toBe(page);

        const after = scrollAfterZoom(scrolled, focal, from, to);
        // What was under the fingers is still on the page it was on...
        expect(pageIndexAt(focal * (to / from), strideTo, pageCount)).toBe(page);
        // ...and still exactly the same distance below the top of the
        // viewport. No exception at the top of the document any more: this
        // returns the honest answer and leaves clamping to the caller.
        expect(focal * (to / from) - after).toBeCloseTo(focal - scrolled, 6);
      }
    }
  });
});

describe("spacerChunks", () => {
  test("adds up to exactly the height asked for", () => {
    for (const height of [0, 1, 3999, 4000, 4001, 12345, 506_000]) {
      const chunks = spacerChunks(height);
      expect(chunks.reduce((sum, chunk) => sum + chunk, 0)).toBeCloseTo(height, 6);
    }
  });

  test("no piece is taller than a platform will draw", () => {
    // Half a million points is a 400-page column at 3x; as one view, neither
    // platform draws it reliably, and the symptom is a blank screen.
    for (const chunk of spacerChunks(506_000)) {
      expect(chunk).toBeGreaterThan(0);
      expect(chunk).toBeLessThanOrEqual(SPACER_CHUNK);
    }
  });

  test("nothing to stand in for is no views at all", () => {
    expect(spacerChunks(0)).toEqual([]);
    expect(spacerChunks(-10)).toEqual([]);
    expect(spacerChunks(NaN)).toEqual([]);
  });
});

describe("doubleTapZoom", () => {
  test("zooms in from fit-width and out from anywhere past it", () => {
    expect(doubleTapZoom(MIN_ZOOM)).toBe(DOUBLE_TAP_ZOOM);
    expect(doubleTapZoom(2)).toBe(MIN_ZOOM);
    expect(doubleTapZoom(MAX_ZOOM)).toBe(MIN_ZOOM);
  });

  test("a pinch that landed just off fit-width still counts as fit-width", () => {
    // 1.01 is fit-width to anyone reading, and a double tap there should
    // zoom in rather than nudge by a hundredth.
    expect(doubleTapZoom(1.01)).toBe(DOUBLE_TAP_ZOOM);
    expect(doubleTapZoom(1.1)).toBe(MIN_ZOOM);
  });

  test("nonsense in is still a sensible zoom out", () => {
    expect(doubleTapZoom(NaN)).toBe(DOUBLE_TAP_ZOOM);
    expect(doubleTapZoom(99)).toBe(MIN_ZOOM);
  });
});
