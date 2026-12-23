import { describe, expect, test } from "vitest";

import {
  closedY,
  lineOfOffset,
  panelShift,
  parseExplanation,
  splitOffsets,
  withImage,
} from "./explanations";

describe("parseExplanation", () => {
  test("paragraphs, bullets, bold and images, a line each", () => {
    expect(
      parseExplanation("A **key** idea.\n\n- first\n- **second** one\n![](explanations/d/x.png)"),
    ).toEqual([
      {
        kind: "paragraph",
        runs: [
          { text: "A ", bold: false },
          { text: "key", bold: true },
          { text: " idea.", bold: false },
        ],
      },
      { kind: "bullet", runs: [{ text: "first", bold: false }] },
      {
        kind: "bullet",
        runs: [
          { text: "second", bold: true },
          { text: " one", bold: false },
        ],
      },
      { kind: "image", path: "explanations/d/x.png" },
    ]);
  });

  test("an unmatched ** stays as text", () => {
    expect(parseExplanation("2 ** 3")).toEqual([
      { kind: "paragraph", runs: [{ text: "2 ** 3", bold: false }] },
    ]);
  });

  test("withImage adds the image on its own line", () => {
    expect(withImage("Look:\n", "p.png")).toBe("Look:\n![](p.png)");
    expect(withImage("", "p.png")).toBe("![](p.png)");
  });
});

describe("panels on the sheet", () => {
  const panels = [
    { blockIndex: 2, splitY: 24, height: 100 },
    { blockIndex: 2, splitY: 72, height: 50 },
    { blockIndex: 5, splitY: 24, height: 10 },
  ];

  test("a point below a panel in its own block moves down by it", () => {
    expect(panelShift(panels, 2, 10)).toBe(0);
    expect(panelShift(panels, 2, 30)).toBe(100);
    expect(panelShift(panels, 2, 80)).toBe(150);
  });

  test("panels in other blocks don't count: they move whole blocks", () => {
    expect(panelShift(panels, 3, 999)).toBe(0);
  });

  test("closedY undoes panelShift", () => {
    for (const y of [10, 30, 80]) expect(closedY(panels, 2, y + panelShift(panels, 2, y))).toBe(y);
  });

  test("a point on a panel goes to the line it hangs from", () => {
    expect(closedY(panels, 2, 60)).toBe(24);
  });
});

describe("splitting a paragraph", () => {
  const lines = [
    { start: 0, end: 20 },
    { start: 20, end: 41 },
    { start: 41, end: 50 },
  ];

  test("a cut goes at the start of the next line, once per line", () => {
    expect(splitOffsets(lines, [25, 3, 30])).toEqual([
      { offset: 20, line: 0 },
      { offset: 41, line: 1 },
    ]);
  });

  test("a cut under the last line is the paragraph's end", () => {
    expect(splitOffsets(lines, [45])).toEqual([{ offset: 50, line: 2 }]);
  });

  test("lineOfOffset finds the line holding a character", () => {
    expect(lineOfOffset(lines, 20)).toBe(1);
    expect(lineOfOffset([], 3)).toBeNull();
  });
});
