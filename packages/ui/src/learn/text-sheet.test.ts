import { describe, expect, test } from "vitest";

import {
  anchorStroke,
  blockAtY,
  placeStroke,
  SHEET_MAX_FIT,
  SHEET_WIDTH,
  sheetScale,
  sheetStrokeHit,
} from "./text-sheet";

const BLOCKS = [
  { index: 0, top: 0 },
  { index: 1, top: 100 },
  { index: 3, top: 250 },
];

describe("sheetScale", () => {
  test("fits a phone's width", () => {
    expect(sheetScale(378)).toBeCloseTo(0.9);
  });
  test("never fits a wide window past the cap, but zoom goes further", () => {
    expect(sheetScale(2000)).toBe(SHEET_MAX_FIT);
    expect(sheetScale(2000, 200)).toBe(SHEET_MAX_FIT * 2);
  });
  test("an unmeasured width is scale 1", () => {
    expect(sheetScale(0)).toBe(1);
  });
});

describe("blockAtY", () => {
  test("is the last block starting at or above the point", () => {
    expect(blockAtY(BLOCKS, 120)?.index).toBe(1);
    expect(blockAtY(BLOCKS, 250)?.index).toBe(3);
    expect(blockAtY(BLOCKS, 999)?.index).toBe(3);
  });
  test("is the first block for a point above them all", () => {
    expect(blockAtY(BLOCKS, -5)?.index).toBe(0);
  });
  test("is null on an empty sheet", () => {
    expect(blockAtY([], 10)).toBeNull();
  });
});

describe("anchoring and placing round-trip", () => {
  const points = [
    { x: 42, y: 130 },
    { x: 84, y: 260 },
  ];

  test("a stroke is stored relative to the block its first point is in", () => {
    const stroke = anchorStroke(points, 2, "#000", BLOCKS)!;
    expect(stroke.block_index).toBe(1);
    expect(stroke.points[0]).toEqual({ x: 42 / SHEET_WIDTH, y: 30 / SHEET_WIDTH, pressure: null });
    expect(stroke.width).toBeCloseTo(2 / SHEET_WIDTH);
  });

  test("placing it back lands where it was drawn", () => {
    const stroke = anchorStroke(points, 2, "#000", BLOCKS)!;
    const placed = placeStroke(stroke, new Map(BLOCKS.map((b) => [b.index, b.top])))!;
    expect(placed.points[0]!.x).toBeCloseTo(42);
    expect(placed.points[0]!.y).toBeCloseTo(130);
    expect(placed.points[1]!.y).toBeCloseTo(260);
    expect(placed.width).toBeCloseTo(2);
  });

  test("it moves with its block when the block moves", () => {
    const stroke = anchorStroke(points, 2, "#000", BLOCKS)!;
    const placed = placeStroke(stroke, new Map([[1, 140]]))!;
    expect(placed.points[0]!.y).toBeCloseTo(170);
  });

  test("an open panel moves every point below it, in its block and after", () => {
    const stroke = anchorStroke(points, 2, "#000", BLOCKS)!;
    // A 50-high panel under the top of block 1; block 3 is pushed down by it.
    const panels = [{ blockIndex: 1, splitY: 20, height: 50 }];
    const placed = placeStroke(
      stroke,
      new Map([
        [1, 100],
        [3, 300],
      ]),
      panels,
    )!;
    expect(placed.points.map((p) => Math.round(p.y))).toEqual([180, 310]);
    expect(placed.pieces).toHaveLength(1);
  });

  test("a stroke across a line with a panel open under it is drawn in two pieces", () => {
    const stroke = anchorStroke(points, 2, "#000", BLOCKS)!;
    const panels = [{ blockIndex: 1, splitY: 100, height: 50 }];
    const placed = placeStroke(
      stroke,
      new Map([
        [1, 100],
        [3, 300],
      ]),
      panels,
    )!;
    expect(placed.pieces.map((piece) => piece.map((p) => Math.round(p.y)))).toEqual([[130], [310]]);
  });

  test("a panel in a later block than the stroke's still splits it", () => {
    // Drawn from block 1 down into block 3, whose explanation then opens.
    const stroke = anchorStroke(points, 2, "#000", BLOCKS)!;
    const placed = placeStroke(stroke, new Map(BLOCKS.map((b) => [b.index, b.top])), [
      { blockIndex: 3, splitY: 5, height: 40 },
    ])!;
    expect(placed.pieces.map((piece) => piece.map((p) => Math.round(p.y)))).toEqual([[130], [300]]);
  });

  test("drawn with a panel open, a stroke is stored as if it were closed", () => {
    // A 20-high panel opens 10 into block 1; block 3 sits 20 lower for it.
    const stroke = anchorStroke(points, 2, "#000", BLOCKS, [
      { blockIndex: 1, splitY: 10, height: 20 },
    ])!;
    expect(stroke.block_index).toBe(1);
    expect(stroke.points.map((p) => Math.round(p.y * SHEET_WIDTH))).toEqual([10, 140]);
  });

  test("a stroke whose block isn't on the sheet isn't placed", () => {
    const stroke = anchorStroke(points, 2, "#000", BLOCKS)!;
    expect(placeStroke(stroke, new Map([[0, 0]]))).toBeNull();
  });
});

describe("sheetStrokeHit", () => {
  const line = [
    { x: 0, y: 0 },
    { x: 100, y: 0 },
  ];
  test("touches a segment within the radius plus half the width", () => {
    expect(sheetStrokeHit(line, 2, 50, 7.5, 7)).toBe(true);
    expect(sheetStrokeHit(line, 2, 50, 9, 7)).toBe(false);
  });
  test("a single point is a dot", () => {
    expect(sheetStrokeHit([{ x: 10, y: 10 }], 2, 14, 10, 4)).toBe(true);
  });
});
