import { Skia, type SkImage } from "@shopify/react-native-skia";
import { useEffect, useMemo, useReducer } from "react";

/**
 * Page images, decoded for the canvas.
 *
 * Fetched by hand rather than through Skia's `useImage`, which takes a URL
 * but no headers -- and every page image needs an `Authorization` one. That
 * turns out to be the better place to be anyway: the reader decides what it
 * keeps.
 *
 * **What is held, and why that bounds the memory.** `MakeFromEncoded` keeps
 * the *encoded* JPEG -- a few hundred kilobytes -- and lets Skia decode it
 * when it is drawn. Skia then holds the expensive part, the decoded texture,
 * in a cache of its own: 128MB at most, least recently drawn evicted first,
 * and anything not drawn for ten seconds released. So this map can be
 * generous while the real cost stays capped by the renderer, which is
 * exactly what the scrolling reader could not do -- there, three mounted
 * pages at 3x meant ~63MB of decoded bitmap held by three image views for
 * as long as they were mounted.
 *
 * A page image's URL is immutable: one rung of the width ladder is one
 * image, forever (see pageImageUrl and the API's ETag). So a hit is a hit,
 * with nothing to revalidate.
 */

/**
 * How many encoded page images to keep. A screenful is at most three pages,
 * five with the overscan either side, and each may be held at two rungs
 * while a sharper one loads -- so ten is the working set and this is a
 * little over it.
 */
const MAX_IMAGES = 12;

/** Insertion-ordered, so the first key is the least recently used. */
const images = new Map<string, SkImage>();
/**
 * In-flight loads, so two pages wanting the same image fetch it once.
 *
 * The same mistake as the API's `lru_cache`, which downloaded the whole PDF
 * once per concurrent page request until a lock was put round it: a cache
 * that only dedupes *completed* work does not dedupe a stampede.
 */
const loading = new Map<string, Promise<SkImage | null>>();

/** The image for a URL if it is already decoded, moved to most-recent. */
export function pageImage(url: string): SkImage | null {
  const image = images.get(url);
  if (!image) return null;
  images.delete(url);
  images.set(url, image);
  return image;
}

/** Fetches and decodes one page image, or returns null if it cannot. */
export async function loadPageImage(
  url: string,
  headers: Record<string, string>,
): Promise<SkImage | null> {
  const hit = pageImage(url);
  if (hit) return hit;
  const already = loading.get(url);
  if (already) return already;

  const work = (async () => {
    try {
      const response = await fetch(url, { headers });
      if (!response.ok) return null;
      const data = Skia.Data.fromBytes(new Uint8Array(await response.arrayBuffer()));
      const image = Skia.Image.MakeImageFromEncoded(data);
      if (!image) return null;
      images.set(url, image);
      while (images.size > MAX_IMAGES) {
        const oldest = images.keys().next().value;
        if (oldest === undefined) break;
        images.delete(oldest);
      }
      return image;
      // A page that will not load is not cached as a failure: the reader
      // asks again next time it is scrolled to, which is the behaviour
      // somebody on a flaky connection wants.
    } catch {
      return null;
    } finally {
      loading.delete(url);
    }
  })();
  loading.set(url, work);
  return work;
}

/** Only for tests: forget everything. */
export function clearPageImages(): void {
  images.clear();
  loading.clear();
}

/**
 * Keeps the given page images loaded, and hands back the ones that are
 * ready.
 *
 * The images themselves are never held in React state -- only a counter is.
 * Holding them would quietly defeat the eviction above: a reference kept by
 * a component outlives the map that was supposed to be the only thing
 * keeping the image alive. So this reads the cache during render and is
 * re-run when a load lands, which is also when the recency order should be
 * touched: what is being drawn is what has just been read.
 */
export function usePageImages(
  urls: readonly string[],
  headers: Record<string, string> | undefined,
): ReadonlyMap<string, SkImage> {
  const [arrivals, loaded] = useReducer((count: number) => count + 1, 0);
  // The urls are the dependency; joined, because the array itself is a
  // fresh one on every render.
  const wanted = urls.join("\n");

  useEffect(() => {
    if (!headers) return;
    let alive = true;
    for (const url of wanted === "" ? [] : wanted.split("\n")) {
      if (pageImage(url)) continue;
      void loadPageImage(url, headers).then((image) => {
        if (alive && image) loaded();
      });
    }
    return () => {
      alive = false;
    };
  }, [wanted, headers, loaded]);

  return useMemo(() => {
    const ready = new Map<string, SkImage>();
    for (const url of wanted === "" ? [] : wanted.split("\n")) {
      const image = pageImage(url);
      if (image) ready.set(url, image);
    }
    return ready;
    // `arrivals` is not read in here, and that is the point: it is the
    // signal that the cache changed under us, and dropping it would leave a
    // page that has just loaded undrawn until something else happened to
    // re-render the reader.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, arrivals]);
}
