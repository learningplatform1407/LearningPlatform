import type { PageWord } from "@lp/contracts";

import { runOf } from "./pdf-words";

const letters: PageWord[] = [..."abcdef"].map((text, index) => ({
  text,
  line: 1,
  box: [index / 6, 0, (index + 1) / 6, 0.05],
}));

describe("runOf", () => {
  test("a run from one letter to another includes both", () => {
    expect(runOf(letters, 1, 3).map((l) => l.text)).toEqual(["b", "c", "d"]);
  });

  test("dragging backwards marks the same run", () => {
    expect(runOf(letters, 3, 1)).toEqual(runOf(letters, 1, 3));
  });

  test("a run of one is one letter, not none", () => {
    expect(runOf(letters, 2, 2).map((l) => l.text)).toEqual(["c"]);
  });
});
