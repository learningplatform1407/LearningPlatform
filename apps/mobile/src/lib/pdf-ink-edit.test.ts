import type { Stroke } from "@lp/contracts";

import {
  ERASER_RADIUS,
  eraseStrokesAtPoint,
  pushUndo,
  UNDO_LIMIT,
  type UndoStep,
} from "./pdf-ink-edit";

const line = (points: [number, number][]): Stroke => ({
  color: "#1D1F23",
  width: 0.006,
  points: points.map(([x, y]) => ({ x, y })),
});

describe("eraseStrokesAtPoint", () => {
  test("a touch away from everything changes nothing", () => {
    const strokes = [
      line([
        [0.1, 0.1],
        [0.2, 0.2],
      ]),
    ];
    expect(eraseStrokesAtPoint(strokes, { x: 0.9, y: 0.9 }, ERASER_RADIUS)).toEqual(strokes);
  });

  // Both of these are about identity rather than contents, and both are what
  // makes erasing affordable: the canvas memoises a stroke's path on the
  // stroke itself, so handing back a copy costs as much as a change. `toBe`,
  // deliberately, where every other test here uses `toEqual`.
  test("a touch away from everything hands back the very same array", () => {
    const strokes = [
      line([
        [0.1, 0.1],
        [0.2, 0.2],
      ]),
    ];
    expect(eraseStrokesAtPoint(strokes, { x: 0.9, y: 0.9 }, ERASER_RADIUS)).toBe(strokes);
  });

  test("strokes the eraser did not reach come back as themselves", () => {
    const hit = line([
      [0.5, 0.5],
      [0.52, 0.5],
    ]);
    const elsewhere = line([
      [0.1, 0.1],
      [0.2, 0.2],
    ]);
    const far = line([
      [0.8, 0.8],
      [0.9, 0.9],
    ]);

    const left = eraseStrokesAtPoint([hit, elsewhere, far], { x: 0.5, y: 0.5 }, ERASER_RADIUS);

    // The one under the eraser is gone, and the other two are not merely equal
    // to what went in -- they are the same objects, so nothing redraws them.
    expect(left).toHaveLength(2);
    expect(left[0]).toBe(elsewhere);
    expect(left[1]).toBe(far);
  });

  test("erasing the middle of a stroke leaves two, not one that jumps the gap", () => {
    const strokes = [
      line([
        [0, 0],
        [0.25, 0],
        [0.5, 0],
        [0.75, 0],
        [1, 0],
      ]),
    ];
    const left = eraseStrokesAtPoint(strokes, { x: 0.5, y: 0 }, 0.05);

    expect(left).toHaveLength(2);
    expect(left[0]!.points.map((p) => p.x)).toEqual([0, 0.25]);
    expect(left[1]!.points.map((p) => p.x)).toEqual([0.75, 1]);
  });

  test("what is left of a stroke keeps its colour and width", () => {
    const strokes = [
      {
        ...line([
          [0, 0],
          [0.25, 0],
          [0.5, 0],
        ]),
        color: "#D93636",
        width: 0.012,
      },
    ];
    const left = eraseStrokesAtPoint(strokes, { x: 0.5, y: 0 }, 0.05);

    expect(left[0]!.color).toBe("#D93636");
    expect(left[0]!.width).toBe(0.012);
  });

  test("a remnant of one point is dropped, since it cannot draw a line", () => {
    const strokes = [
      line([
        [0, 0],
        [0.5, 0],
        [1, 0],
      ]),
    ];
    expect(eraseStrokesAtPoint(strokes, { x: 0.5, y: 0 }, 0.05)).toEqual([]);
  });

  test("ink in a margin is erasable too", () => {
    // Stored outside [0, 1], which the distance test does not care about --
    // and must not, or a note beside the page could never be rubbed out.
    const strokes = [
      line([
        [-0.1, 0.2],
        [-0.12, 0.3],
        [-0.11, 0.4],
      ]),
    ];
    expect(eraseStrokesAtPoint(strokes, { x: -0.11, y: 0.3 }, ERASER_RADIUS)).toEqual([]);
  });

  test("it reaches about as far as the radius, and not much further", () => {
    // Not an exact boundary test: 0.5 + 0.02 is a hair further from 0.5
    // than 0.02 in binary, so "exactly the radius" is not a thing the
    // arithmetic can be asked about.
    const strokes = [
      line([
        [0.5, 0.5],
        [0.5, 0.6],
      ]),
    ];
    const just = (away: number) =>
      eraseStrokesAtPoint(strokes, { x: 0.5 + ERASER_RADIUS * away, y: 0.5 }, ERASER_RADIUS);

    // Inside: the first point goes, and a single point left cannot draw.
    expect(just(0.99)).toEqual([]);
    // Outside: untouched.
    expect(just(1.01)).toEqual(strokes);
  });
});

describe("pushUndo", () => {
  const step = (page: number): UndoStep => ({
    page,
    before: { strokes: [], highlights: [] },
  });

  test("the newest step is the one that comes off next", () => {
    const stack = pushUndo(pushUndo([], step(1)), step(2));
    expect(stack.map((s) => s.page)).toEqual([1, 2]);
  });

  test("it stops growing at the limit, dropping the oldest", () => {
    let stack: UndoStep[] = [];
    for (let page = 1; page <= UNDO_LIMIT + 10; page += 1) stack = pushUndo(stack, step(page));

    expect(stack).toHaveLength(UNDO_LIMIT);
    // The last UNDO_LIMIT steps, in order, with the first ten gone.
    expect(stack[0]!.page).toBe(11);
    expect(stack[stack.length - 1]!.page).toBe(UNDO_LIMIT + 10);
  });

  test("the stack handed in is not changed", () => {
    // A render that has already read it must not see it grow underneath.
    const before: UndoStep[] = [step(1)];
    pushUndo(before, step(2));
    expect(before).toHaveLength(1);
  });
});
