/** Saving a notebook drawing as it's drawn, with no Save button.
 *
 * Platform-neutral so the web and mobile editors share one set of rules:
 * - each change is saved a moment after the last one, not on every stroke;
 * - saves run one at a time, in order, so the first save of a new drawing
 *   creates it exactly once and every later save updates that entry;
 * - an empty new drawing is never created;
 * - a failed save is kept and retried with the next change or `flush`.
 */

export type AutosaveStatus = "idle" | "saving" | "saved" | "error";

export const AUTOSAVE_DELAY_MS = 800;

export interface AutosaverOptions<T> {
  /** The entry being edited, or null for a new one not created yet. */
  entryId: string | null;
  create: (value: T) => Promise<{ id: string }>;
  update: (id: string, value: T) => Promise<unknown>;
  /** A new entry is only created once this is false. */
  isEmpty: (value: T) => boolean;
  onStatus: (status: AutosaveStatus) => void;
  onCreated: (id: string) => void;
  delayMs?: number;
}

export interface Autosaver<T> {
  /** Records a change; it's saved once changes pause. */
  schedule: (value: T) => void;
  /** Saves any change waiting now (leaving the editor, say). */
  flush: () => Promise<void>;
  /** The entry's id once it exists. */
  readonly id: string | null;
}

export function createAutosaver<T>(options: AutosaverOptions<T>): Autosaver<T> {
  let id = options.entryId;
  let pending: { value: T } | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let chain: Promise<void> = Promise.resolve();

  async function saveLatest() {
    if (!pending) return;
    const { value } = pending;
    pending = null;
    if (id === null && options.isEmpty(value)) return;
    options.onStatus("saving");
    try {
      if (id === null) {
        const created = await options.create(value);
        id = created.id;
        options.onCreated(created.id);
      } else {
        await options.update(id, value);
      }
      options.onStatus(pending ? "saving" : "saved");
    } catch {
      // Keep it for the next try, unless something newer already replaced it.
      pending ??= { value };
      options.onStatus("error");
    }
  }

  function flush() {
    clearTimeout(timer);
    timer = undefined;
    chain = chain.then(saveLatest);
    return chain;
  }

  return {
    schedule(value) {
      pending = { value };
      clearTimeout(timer);
      timer = setTimeout(() => void flush(), options.delayMs ?? AUTOSAVE_DELAY_MS);
    },
    flush,
    get id() {
      return id;
    },
  };
}
