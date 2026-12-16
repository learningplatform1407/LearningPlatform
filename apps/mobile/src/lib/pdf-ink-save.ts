import type { LessonPageInk } from "@lp/contracts";

/**
 * One save in flight per page, with the newest ink waiting behind it.
 *
 * Two PUTs in flight for the same page race on the server, whose write is a
 * full replace of the page with no version check (ink doc §2): whichever
 * commits *last* decides what is stored, so an older one landing late takes a
 * stroke with it for good. Draw two strokes quickly and that is reachable.
 * Sending them in order is the fix, and because every save carries the whole
 * page a newer one supersedes an older outright -- so coalescing what is
 * waiting is lossless, and costs fewer requests rather than more.
 *
 * Keyed by document and page rather than held in the reader: a reader that
 * unmounts mid-save -- a tab switch, the text view -- would otherwise come
 * back with an empty queue that knows nothing of the PUT still in flight, and
 * the two would race on one device. Nothing cancels it either; the api client
 * takes no AbortController.
 */
interface InkSaveSlot {
  pending: LessonPageInk | null;
  put: (ink: LessonPageInk) => Promise<unknown>;
  fail: () => void;
  draining: boolean;
}

const slots = new Map<string, InkSaveSlot>();

/** Forgets every queue. For tests, which share this module between them --
 * the same reason `clearPageImages` exists. */
export function clearInkSaves(): void {
  slots.clear();
}

/** How many pages have a save in flight. For tests: a queue that has finished
 * should leave nothing behind. */
export function inkSaveCount(): number {
  return slots.size;
}

/**
 * Queues `ink` as the next thing to store for `key`, behind whatever is
 * already in flight for it. Resolves once the queue is empty; `fail` is told
 * about the first error and clears what was waiting, since a later edit will
 * start the queue again from the state on screen.
 *
 * `put` and `fail` are kept on the slot rather than closed over by the drain,
 * so a queue that is still running uses the newest pair rather than the ones
 * belonging to whichever edit happened to start it.
 */
export async function saveInkInOrder(
  key: string,
  ink: LessonPageInk,
  put: (ink: LessonPageInk) => Promise<unknown>,
  fail: () => void,
): Promise<void> {
  let slot = slots.get(key);
  if (!slot) {
    slot = { pending: null, put, fail, draining: false };
    slots.set(key, slot);
  }
  slot.pending = ink;
  slot.put = put;
  slot.fail = fail;
  if (slot.draining) return;
  slot.draining = true;
  try {
    while (slot.pending) {
      const next = slot.pending;
      slot.pending = null;
      await slot.put(next);
    }
  } catch {
    slot.pending = null;
    slot.fail();
  } finally {
    slot.draining = false;
    // Nothing waiting and nothing in flight: the slot has no more to say, and
    // keeping it would hold this reader's callbacks for every page ever drawn
    // on. A later edit makes a new one. Only a slot that is still draining
    // carries anything a second reader needs to know about.
    if (!slot.pending) slots.delete(key);
  }
}
