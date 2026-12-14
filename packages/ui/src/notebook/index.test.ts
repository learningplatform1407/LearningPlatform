import { afterEach, beforeEach, expect, test, vi } from "vitest";

import { createAutosaver, type AutosaveStatus } from ".";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function setup(entryId: string | null = null) {
  const create = vi.fn(async () => ({ id: "e1" }));
  const update = vi.fn(async () => undefined);
  const onCreated = vi.fn();
  const statuses: AutosaveStatus[] = [];
  const saver = createAutosaver<number[]>({
    entryId,
    create,
    update,
    isEmpty: (value) => value.length === 0,
    onStatus: (status) => statuses.push(status),
    onCreated,
    delayMs: 100,
  });
  return { saver, create, update, onCreated, statuses };
}

test("waits for changes to pause, then creates once and updates after", async () => {
  const { saver, create, update, onCreated, statuses } = setup();

  saver.schedule([1]);
  saver.schedule([1, 2]);
  await vi.advanceTimersByTimeAsync(100);
  expect(create).toHaveBeenCalledTimes(1);
  expect(create).toHaveBeenCalledWith([1, 2]);
  expect(onCreated).toHaveBeenCalledWith("e1");

  saver.schedule([1, 2, 3]);
  await vi.advanceTimersByTimeAsync(100);
  expect(create).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith("e1", [1, 2, 3]);
  expect(statuses.at(-1)).toBe("saved");
});

test("a change made while the drawing is being created updates it, not a second one", async () => {
  const { saver, create, update } = setup();
  let finishCreate: (value: { id: string }) => void = () => {};
  create.mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        finishCreate = resolve;
      }),
  );

  saver.schedule([1]);
  const first = saver.flush();
  await vi.advanceTimersByTimeAsync(0);
  expect(create).toHaveBeenCalledWith([1]);

  saver.schedule([1, 2]);
  const second = saver.flush();
  finishCreate({ id: "e1" });
  await Promise.all([first, second]);

  expect(create).toHaveBeenCalledTimes(1);
  expect(update).toHaveBeenCalledWith("e1", [1, 2]);
});

test("an empty new drawing is never created", async () => {
  const { saver, create } = setup();

  saver.schedule([]);
  await saver.flush();

  expect(create).not.toHaveBeenCalled();
});

test("an existing drawing can be cleared", async () => {
  const { saver, update } = setup("e9");

  saver.schedule([]);
  await saver.flush();

  expect(update).toHaveBeenCalledWith("e9", []);
});

test("a failed save is retried on the next flush", async () => {
  const { saver, update, statuses } = setup("e9");
  update.mockRejectedValueOnce(new Error("offline"));

  saver.schedule([1]);
  await saver.flush();
  expect(statuses.at(-1)).toBe("error");

  await saver.flush();
  expect(update).toHaveBeenCalledTimes(2);
  expect(statuses.at(-1)).toBe("saved");
});
