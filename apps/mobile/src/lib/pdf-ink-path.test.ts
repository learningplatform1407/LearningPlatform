import { inkPathData, inkStrokeWidth } from "./pdf-ink-path";
import { documentLayout } from "./pdf-reader-geometry";
import { MARGIN_FRACTION } from "./pdf-zoom";

const layout = documentLayout(300, 1.414, 10); // page 200 wide, margins 50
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
    expect(data).toBe(`M50,0 L150,${0.5 * layout.pageHeight} L250,${layout.pageHeight}`);
  });

  test("ink written in a margin keeps its place beside the page", () => {
    // Stored outside [0, 1] -- that is how a note beside the text is held,
    // and it must land in the margin rather than be clamped onto the page.
    const y = 0.2 * layout.pageHeight;
    const pageLeft = layout.marginWidth;
    const pageRight = layout.marginWidth + layout.pageWidth;
    const reach = MARGIN_FRACTION * layout.pageWidth;

    const left = inkPathData(stroke([{ x: -MARGIN_FRACTION, y: 0.2 }]), layout);
    expect(left).toBe(`M${pageLeft - reach},${y}`);
    expect(pageLeft - reach).toBeLessThan(pageLeft);

    const right = inkPathData(stroke([{ x: 1 + MARGIN_FRACTION, y: 0.2 }]), layout);
    expect(right).toBe(`M${pageRight + reach},${y}`);
    expect(pageRight + reach).toBeGreaterThan(pageRight);
  });

  test("an empty stroke is an empty path, not a broken one", () => {
    expect(inkPathData(stroke([]), layout)).toBe("");
  });

  test("the page's edges are the page's edges, not the margin fraction's", () => {
    // The SVG renderer this replaces derives the page's width from the
    // margin *fraction* -- size.width / (1 + 2 * MARGIN_FRACTION) -- while
    // pageBox rounds each margin to a whole point and gives the page the
    // remainder. A 301pt column is where the two part company: 200.67 from
    // the fraction against pageBox's 201, so ink drawn the old way sat a
    // third of a point out at fit-width and a point out at 3x. A column of
    // 300 happens to divide evenly at this fraction and would prove nothing.
    const odd = documentLayout(301, 1.414, 10);
    expect(odd.pageWidth).toBe(301 - 2 * odd.marginWidth);
    expect(odd.pageWidth).not.toBeCloseTo(301 / (1 + 2 * MARGIN_FRACTION), 1);

    const left = inkPathData(stroke([{ x: 0, y: 0 }]), odd);
    const right = inkPathData(stroke([{ x: 1, y: 0 }]), odd);

    expect(left).toBe(`M${odd.marginWidth},0`);
    expect(right).toBe(`M${odd.marginWidth + odd.pageWidth},0`);
  });
});

describe("inkStrokeWidth", () => {
  test("a nib is a fraction of the page, in page units", () => {
    expect(inkStrokeWidth(0.006, layout)).toBeCloseTo(1.2, 5);
    expect(inkStrokeWidth(0.012, layout)).toBeCloseTo(2.4, 5);
  });

  test("never thinner than a hairline", () => {
    expect(inkStrokeWidth(0.0001, layout)).toBe(1);
  });
});
