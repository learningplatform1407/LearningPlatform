import { inkPathData, inkStrokeWidth } from "./pdf-ink-path";
import { documentLayout } from "./pdf-reader-geometry";
import { MARGIN_FRACTION } from "./pdf-zoom";

const layout = documentLayout(300, 1.414, 10); // page 220 wide, margins 40
const stroke = (points: { x: number; y: number }[], width = 0.006) => ({
  color: "#1D1F23",
  width,
  points,
});

describe("inkPathData", () => {
  test("a stroke across the page is a path across the page", () => {
    const data = inkPathData(
      stroke([
        { x: 0, y: 0 },
        { x: 0.5, y: 0.5 },
        { x: 1, y: 1 },
      ]),
      layout,
    );

    // x counts from the row's left edge, so the page's left edge is the
    // margin's width in.
    expect(data).toBe(`M40,0 L150,${0.5 * layout.pageHeight} L260,${layout.pageHeight}`);
  });

  test("ink written in a margin keeps its place beside the page", () => {
    // Stored outside [0, 1] -- that is how a note beside the text is held,
    // and it must land in the margin rather than be clamped onto the page.
    const left = inkPathData(stroke([{ x: -MARGIN_FRACTION, y: 0.2 }]), layout);
    expect(left.startsWith("M0.")).toBe(true); // 40 - 0.18 * 220 = 0.4

    const right = inkPathData(stroke([{ x: 1 + MARGIN_FRACTION, y: 0.2 }]), layout);
    expect(right.startsWith("M299.")).toBe(true);
  });

  test("an empty stroke is an empty path, not a broken one", () => {
    expect(inkPathData(stroke([]), layout)).toBe("");
  });

  test("the page's edges are the page's edges, not the margin fraction's", () => {
    // The SVG renderer this replaces derives the page's width from the
    // margin *fraction* -- size.width / (1 + 2 * MARGIN_FRACTION), which
    // here is 220.59 -- while pageBox rounds each margin to a whole point
    // and gives the page the remainder, 220. So today's ink is drawn about
    // 0.6pt wider than the page beneath it, invisible at fit-width and
    // about 1.8pt out at 3x. This anchors ink to the page's real edges.
    const left = inkPathData(stroke([{ x: 0, y: 0 }]), layout);
    const right = inkPathData(stroke([{ x: 1, y: 0 }]), layout);

    expect(left).toBe(`M${layout.marginWidth},0`);
    expect(right).toBe(`M${layout.marginWidth + layout.pageWidth},0`);
  });
});

describe("inkStrokeWidth", () => {
  test("a nib is a fraction of the page, in page units", () => {
    expect(inkStrokeWidth(stroke([], 0.006), layout)).toBeCloseTo(1.32, 5);
    expect(inkStrokeWidth(stroke([], 0.012), layout)).toBeCloseTo(2.64, 5);
  });

  test("never thinner than a hairline", () => {
    expect(inkStrokeWidth(stroke([], 0.0001), layout)).toBe(1);
  });
});
