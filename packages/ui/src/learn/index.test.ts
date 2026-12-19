import { describe, expect, it } from "vitest";

import {
  ANNOTATION_UNDO_LIMIT,
  clearHighlightRange,
  clearHighlightRects,
  lessonNeighbours,
  pushAnnotationUndo,
  recreateRequest,
  splitSegmentsAt,
  wordEndAfter,
} from "./index";

describe("wordEndAfter", () => {
  const text = "Mitochondria make the cell's energy.";

  it("runs on to the end of a word a mid-word offset falls in", () => {
    expect(wordEndAfter(text, 5)).toBe("Mitochondria".length);
  });

  it("leaves an offset already on a boundary alone", () => {
    const end = "Mitochondria".length;
    expect(wordEndAfter(text, end)).toBe(end);
  });

  it("stops at the end of the text", () => {
    expect(wordEndAfter(text, text.length)).toBe(text.length);
    expect(wordEndAfter("abc", 1)).toBe(3);
  });
});

describe("splitSegmentsAt", () => {
  it("cuts a run at an offset inside it, keeping the rest of the segment", () => {
    const segments = [{ text: "abcdef", mark: "x" }];
    expect(splitSegmentsAt(segments, [2])).toEqual([
      { text: "ab", mark: "x" },
      { text: "cdef", mark: "x" },
    ]);
  });

  it("ignores offsets on a boundary or outside the text", () => {
    const segments = [{ text: "abc" }, { text: "def" }];
    expect(splitSegmentsAt(segments, [0, 3, 6, 99])).toEqual(segments);
  });

  it("takes several cuts in one run, in order", () => {
    expect(splitSegmentsAt([{ text: "abcdef" }], [4, 2])).toEqual([
      { text: "ab" },
      { text: "cd" },
      { text: "ef" },
    ]);
  });
});

describe("clearHighlightRange", () => {
  const mark = (id: string, start: number, end: number, block = 0) => ({
    id,
    type: "highlight",
    block_index: block,
    start_offset: start,
    end_offset: end,
  });

  it("deletes a highlight the new mark covers whole", () => {
    const yellow = mark("y", 4, 8);
    const { remove, keep } = clearHighlightRange([yellow], 0, 0, 10);
    expect(remove).toEqual([yellow]);
    expect(keep).toEqual([]);
  });

  it("keeps the parts either side of the new mark", () => {
    const yellow = mark("y", 0, 20);
    const { remove, keep } = clearHighlightRange([yellow], 0, 5, 10);
    expect(remove).toEqual([yellow]);
    expect(keep).toEqual([
      { mark: yellow, start: 0, end: 5 },
      { mark: yellow, start: 10, end: 20 },
    ]);
  });

  it("leaves highlights that only touch the range, other blocks, and notes", () => {
    const note = { ...mark("n", 0, 20), type: "margin_note" };
    const marks = [mark("before", 0, 5), mark("after", 10, 20), mark("other", 0, 20, 1), note];
    expect(clearHighlightRange(marks, 0, 5, 10)).toEqual({ remove: [], keep: [] });
  });

  it("skips a block-level annotation with no offsets", () => {
    const whole = { ...mark("w", 0, 0), start_offset: null, end_offset: null };
    expect(clearHighlightRange([whole], 0, 0, 10).remove).toEqual([]);
  });
});

describe("clearHighlightRects", () => {
  // One printed line, y 0.10-0.14; the second line sits well below it.
  const line = (x0: number, x1: number): [number, number, number, number] => [x0, 0.1, x1, 0.14];
  const below = (x0: number, x1: number): [number, number, number, number] => [x0, 0.2, x1, 0.24];

  it("splits a run the new mark lands in the middle of", () => {
    const kept = clearHighlightRects(
      [{ color: "yellow", rects: [line(0.1, 0.5)] }],
      [line(0.25, 0.35)],
    );
    expect(kept).toEqual([{ color: "yellow", rects: [line(0.1, 0.25), line(0.35, 0.5)] }]);
  });

  it("trims a run the new mark overlaps at one end", () => {
    const kept = clearHighlightRects([{ rects: [line(0.1, 0.5)] }], [line(0.4, 0.8)]);
    expect(kept).toEqual([{ rects: [line(0.1, 0.4)] }]);
  });

  it("drops a highlight the new mark covers entirely", () => {
    expect(clearHighlightRects([{ rects: [line(0.2, 0.4)] }], [line(0.1, 0.5)])).toEqual([]);
  });

  it("leaves the other lines of the same highlight alone", () => {
    const kept = clearHighlightRects(
      [{ rects: [line(0.1, 0.5), below(0.1, 0.5)] }],
      [line(0.1, 0.5)],
    );
    expect(kept).toEqual([{ rects: [below(0.1, 0.5)] }]);
  });

  it("keeps a run the new mark only passes over on another line", () => {
    const highlight = { rects: [line(0.1, 0.5)] };
    expect(clearHighlightRects([highlight], [below(0.1, 0.5)])).toEqual([highlight]);
  });

  it("throws away a sliver left behind by the mark's own padding", () => {
    expect(clearHighlightRects([{ rects: [line(0.1, 0.502)] }], [line(0.1, 0.5)])).toEqual([]);
  });
});

describe("recreateRequest", () => {
  const note = {
    id: "n1",
    document_version_id: "v1",
    type: "margin_note" as const,
    block_index: 2,
    start_offset: 4,
    end_offset: 9,
    note_text: "see chapter 3",
    color: null,
    created_at: "2026-01-01T00:00:00Z",
  };

  it("keeps the anchor and what the mark was, and nothing else", () => {
    expect(recreateRequest(note)).toEqual({
      type: "margin_note",
      block_index: 2,
      start_offset: 4,
      end_offset: 9,
      note_text: "see chapter 3",
      color: null,
    });
  });

  it("leaves out the identity the server gives a new row", () => {
    const body = recreateRequest(note);
    expect(body).not.toHaveProperty("id");
    expect(body).not.toHaveProperty("created_at");
    expect(body).not.toHaveProperty("document_version_id");
  });
});

describe("pushAnnotationUndo", () => {
  const mark = (id: string) => ({
    id,
    type: "highlight",
    block_index: 0,
    start_offset: 0,
    end_offset: 4,
    note_text: null,
    color: "yellow",
  });
  const step = (id: string) => ({ created: [mark(id)], removed: [] });

  it("adds a step without changing the stack it was given", () => {
    const before = [step("a")];
    const after = pushAnnotationUndo(before, step("b"));
    expect(after).toHaveLength(2);
    expect(before).toHaveLength(1);
  });

  it("ignores a step that neither created nor removed anything", () => {
    const stack = pushAnnotationUndo([step("a")], { created: [], removed: [] });
    expect(stack).toHaveLength(1);
  });

  it("drops the oldest step once it is full, keeping the newest", () => {
    let stack = [] as ReturnType<typeof pushAnnotationUndo<ReturnType<typeof mark>>>;
    for (let index = 0; index < ANNOTATION_UNDO_LIMIT + 10; index += 1) {
      stack = pushAnnotationUndo(stack, step(String(index)));
    }
    expect(stack).toHaveLength(ANNOTATION_UNDO_LIMIT);
    expect(stack.at(-1)?.created[0]?.id).toBe(String(ANNOTATION_UNDO_LIMIT + 9));
    expect(stack[0]?.created[0]?.id).toBe("10");
  });
});

describe("lessonNeighbours", () => {
  const lesson = (id: string) => ({ id, title: `Lesson ${id}`, question_count: 0 });
  const tree = {
    books: [
      {
        chapters: [
          {
            sub_chapters: [{ lessons: [lesson("a1")] }, { lessons: [lesson("a2"), lesson("a3")] }],
          },
          { sub_chapters: [{ lessons: [] }, { lessons: [lesson("a4")] }] },
        ],
      },
      { chapters: [{ sub_chapters: [{ lessons: [lesson("b1")] }] }] },
    ],
  };

  it("finds the lessons either side within a sub-chapter", () => {
    expect(lessonNeighbours(tree, "a2")).toEqual({
      previous: { id: "a1", title: "Lesson a1" },
      next: { id: "a3", title: "Lesson a3" },
    });
  });

  it("crosses into the next chapter, skipping empty sub-chapters", () => {
    expect(lessonNeighbours(tree, "a3").next).toEqual({ id: "a4", title: "Lesson a4" });
    expect(lessonNeighbours(tree, "a4").previous).toEqual({ id: "a3", title: "Lesson a3" });
  });

  it("stops at the ends of the book rather than running into another", () => {
    expect(lessonNeighbours(tree, "a1").previous).toBeNull();
    expect(lessonNeighbours(tree, "a4").next).toBeNull();
    expect(lessonNeighbours(tree, "b1")).toEqual({ previous: null, next: null });
  });

  it("gives nothing for a lesson the tree doesn't hold", () => {
    expect(lessonNeighbours(tree, "loose")).toEqual({ previous: null, next: null });
  });
});
