import type { LessonPageInk } from "@lp/contracts";

import { clearInkSaves, inkSaveCount, saveInkInOrder } from "./pdf-ink-save";

/** A page holding `count` one-point strokes, so a payload says which edit it
 * came from just by its length. */
function ink(count: number): LessonPageInk {
  return {
    strokes: Array.from({ length: count }, () => ({
      color: "#000",
      width: 0.006,
      points: [{ x: 0, y: 0 }],
    })),
    highlights: [],
  };
}

/** A `put` that resolves only when the test says so, oldest first. */
function gatedPut() {
  const gates: (() => void)[] = [];
  const sent: number[] = [];
  const put = (page: LessonPageInk) => {
    sent.push(page.strokes.length);
    return new Promise<void>((resolve) => gates.push(resolve));
  };
  return { put, sent, release: () => gates.shift()?.() };
}

beforeEach(() => {
  clearInkSaves();
});

test("a save waits for the one already in flight for that page", async () => {
  const { put, sent, release } = gatedPut();
  const fail = jest.fn();

  void saveInkInOrder("d1:1", ink(1), put, fail);
  expect(sent).toEqual([1]);

  // The second edit must not go out alongside the first: two PUTs in flight
  // race on a server that replaces the whole page.
  void saveInkInOrder("d1:1", ink(2), put, fail);
  expect(sent).toEqual([1]);

  release();
  await Promise.resolve();
  await Promise.resolve();
  expect(sent).toEqual([1, 2]);
  expect(fail).not.toHaveBeenCalled();
});

test("only the newest state waiting is sent, because a save carries the whole page", async () => {
  const { put, sent, release } = gatedPut();
  const fail = jest.fn();

  void saveInkInOrder("d1:1", ink(1), put, fail);
  void saveInkInOrder("d1:1", ink(2), put, fail);
  void saveInkInOrder("d1:1", ink(3), put, fail);
  void saveInkInOrder("d1:1", ink(4), put, fail);

  release();
  await Promise.resolve();
  await Promise.resolve();

  // Four edits, two requests: the three that queued behind the first
  // collapse into the last of them, which already contains the others.
  expect(sent).toEqual([1, 4]);
});

test("a different page is not held up by another page's save", () => {
  const { put, sent } = gatedPut();
  const fail = jest.fn();

  void saveInkInOrder("d1:1", ink(1), put, fail);
  void saveInkInOrder("d1:2", ink(9), put, fail);

  // Pages are separate rows; nothing is gained by serialising across them.
  expect(sent).toEqual([1, 9]);
});

test("the same page in a different document is a queue of its own", () => {
  const { put, sent } = gatedPut();
  const fail = jest.fn();

  void saveInkInOrder("d1:1", ink(1), put, fail);
  void saveInkInOrder("d2:1", ink(7), put, fail);

  expect(sent).toEqual([1, 7]);
});

test("a failed save reports once and drops what was waiting behind it", async () => {
  const fail = jest.fn();
  const sent: number[] = [];
  const put = (page: LessonPageInk) => {
    sent.push(page.strokes.length);
    return Promise.reject(new Error("offline"));
  };

  await saveInkInOrder("d1:1", ink(1), put, fail);

  expect(sent).toEqual([1]);
  // Whatever was queued is abandoned rather than retried: the screen is put
  // back to the server's truth, and the next edit starts from there.
  expect(fail).toHaveBeenCalledTimes(1);
});

test("a queue that failed still accepts the next edit", async () => {
  const fail = jest.fn();
  let failing = true;
  const sent: number[] = [];
  const put = (page: LessonPageInk) => {
    sent.push(page.strokes.length);
    return failing ? Promise.reject(new Error("offline")) : Promise.resolve();
  };

  await saveInkInOrder("d1:1", ink(1), put, fail);
  failing = false;
  await saveInkInOrder("d1:1", ink(2), put, fail);

  expect(sent).toEqual([1, 2]);
  expect(fail).toHaveBeenCalledTimes(1);
});

test("a queue still running picks up the newest sender, not the one that started it", async () => {
  const first = gatedPut();
  const second = gatedPut();
  const fail = jest.fn();

  // A reader that unmounts mid-save and comes back hands over a new pair of
  // callbacks for the same page; the running queue must use those.
  void saveInkInOrder("d1:1", ink(1), first.put, fail);
  void saveInkInOrder("d1:1", ink(2), second.put, fail);

  first.release();
  await Promise.resolve();
  await Promise.resolve();

  expect(first.sent).toEqual([1]);
  expect(second.sent).toEqual([2]);
});

test("a finished queue is forgotten, so it holds no reader's callbacks", async () => {
  const fail = jest.fn();
  const put = () => Promise.resolve();

  await saveInkInOrder("d1:1", ink(1), put, fail);

  // Nothing observable from outside, so this asserts it the way the next
  // save would see it: a fresh slot, which is only correct once the old one
  // is gone. (A slot still draining is deliberately kept -- that is what a
  // reader coming back mid-save needs to find.)
  expect(inkSaveCount()).toBe(0);

  const gated = gatedPut();
  void saveInkInOrder("d1:1", ink(2), gated.put, fail);
  expect(inkSaveCount()).toBe(1);
  gated.release();
  await Promise.resolve();
  await Promise.resolve();
  expect(inkSaveCount()).toBe(0);
});
