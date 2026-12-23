import { describe, expect, it } from "vitest";

import { MARGIN_FRACTION, pdfPageLayout, zoomAnchoredOffset } from "./pdf-layout";

describe("pdfPageLayout", () => {
  it("gives the page the whole width and no margins when they are off", () => {
    expect(pdfPageLayout(920, false)).toEqual({
      pageWidth: 920,
      marginWidth: 0,
      marginFraction: 0,
    });
  });

  it("adds up to exactly the width available, in whole pixels", () => {
    // Every width a reading column plausibly takes, at every zoom step.
    for (const across of [300, 301, 599, 760, 920, 921, 1333, 2760]) {
      const { pageWidth, marginWidth } = pdfPageLayout(across);
      expect(pageWidth + 2 * marginWidth).toBe(across);
      // Whole pixels, so nothing lands on a half-pixel boundary.
      expect(Number.isInteger(pageWidth)).toBe(true);
      expect(Number.isInteger(marginWidth)).toBe(true);
    }
  });

  it("makes each margin about MARGIN_FRACTION of the page", () => {
    const { pageWidth, marginWidth, marginFraction } = pdfPageLayout(920);
    expect(marginWidth / pageWidth).toBeCloseTo(MARGIN_FRACTION, 2);
    // The fraction is the *rounded* width's, not the nominal fraction, so the
    // geometry the ink is stored in matches the geometry it is drawn in.
    expect(marginFraction).toBe(marginWidth / pageWidth);
  });

  it("asks for nothing from a column with no width yet", () => {
    expect(pdfPageLayout(0)).toEqual({ pageWidth: 0, marginWidth: 0, marginFraction: 0 });
    expect(pdfPageLayout(-5).pageWidth).toBe(0);
  });

  it("stays proportional when one fit-width layout is scaled by a zoom", () => {
    // Both readers round *once*, here, and multiply by the zoom; neither
    // re-divides the zoomed width. That is what keeps a column exactly
    // proportional, which is what lets a scroll offset be re-anchored by the
    // zoom ratio (zoomAnchoredOffset) and lands on the same place.
    // Re-dividing instead gives a 449px page at 75% of a 900px column against
    // 600px at 100% -- 1.3px off the ratio, and twenty pages of that is 37px.
    const fit = pdfPageLayout(900);
    for (const zoom of [0.5, 0.75, 1, 1.25, 1.5, 2, 2.5, 3]) {
      const scaled = {
        pageWidth: fit.pageWidth * zoom,
        marginWidth: fit.marginWidth * zoom,
      };
      const row = scaled.pageWidth + 2 * scaled.marginWidth;
      expect(row).toBeCloseTo(900 * zoom, 9);
      // And the fraction a stored `x` is read back against never moves, so a
      // mark made at 3x is in the same place at fit-width.
      expect(scaled.marginWidth / scaled.pageWidth).toBeCloseTo(fit.marginFraction, 12);
    }
  });

  it("leaves room to write: a margin is wide enough for a word beside the text", () => {
    // The reason this fraction exists. At a phone's column a margin used to
    // come out around 48pt, which is a tick rather than a note; the guard is
    // on the ratio rather than the pixels so it holds at every column width.
    expect(MARGIN_FRACTION).toBeGreaterThanOrEqual(0.25);
    // And an upper bound, because the page pays for every point of it: the
    // text itself must keep most of the column.
    const { pageWidth } = pdfPageLayout(1000);
    expect(pageWidth / 1000).toBeGreaterThan(0.6);
  });
});

describe("zoomAnchoredOffset", () => {
  it("keeps the point at the centre of the viewport under the centre", () => {
    // 800 wide, scrolled to 200: the centre sits 600 into the content. At 2x
    // that content point is at 1200, so the offset has to be 1200 - 400.
    expect(zoomAnchoredOffset(200, 800, 2)).toBe(800);
  });

  it("is the inverse of itself: zooming back lands where it started", () => {
    const offset = zoomAnchoredOffset(340, 900, 1.5);
    expect(zoomAnchoredOffset(offset, 900, 1 / 1.5)).toBeCloseTo(340, 6);
  });

  it("holds the centre from the very top, rather than staying pinned there", () => {
    // The bug this exists for: at the top of a page, zooming in used to leave
    // the offset at 0 and march the top-left corner into view. The centre of
    // the viewport is half a screen in, and that is what must stay still.
    expect(zoomAnchoredOffset(0, 800, 2)).toBe(400);
  });

  it("clamps at zero rather than returning a scroll position that cannot exist", () => {
    // Zooming out past the point where the content fills the viewport.
    expect(zoomAnchoredOffset(100, 800, 0.25)).toBe(0);
    // A negative offset is what an over-scrolled column reports mid-bounce;
    // it is not a position to scroll back to, even at an unchanged zoom.
    expect(zoomAnchoredOffset(-50, 800, 1)).toBe(0);
  });

  it("leaves the offset alone when the ratio is nonsense", () => {
    // A zoom that never moved, or a previous zoom of 0 -- better a still page
    // than a leap to NaN, which the browser reads as a scroll to the top.
    for (const ratio of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(zoomAnchoredOffset(250, 800, ratio)).toBe(250);
    }
  });
});
