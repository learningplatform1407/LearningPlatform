import type { PageImageWidth } from "@lp/api-client";
import type { PageHighlight, PageWord, Stroke, StrokePoint } from "@lp/contracts";
import { clearHighlightRects, highlightIndex, pageColors, type PenSize } from "@lp/ui";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Image } from "expo-image";
import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  Alert,
  type LayoutChangeEvent,
  PixelRatio,
  Platform,
  ScrollView,
  type ScrollViewInstance,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";

import { getApiClient } from "@/lib/api-client";
import { DrawingCanvas } from "@/lib/notebook-drawing-canvas";
import {
  clampZoom,
  doubleTapZoom,
  MIN_ZOOM,
  pageBox,
  pageImageWidth,
  pageIndexAt,
  pageWindow,
  scrollAfterZoom,
  spacerChunks,
  type PageBox,
} from "@/lib/pdf-zoom";
import { charWidth } from "@/lib/text-letters";
import { fontSizes, shadows } from "@/lib/theme";
import { makeStyles, useThemeColors } from "@/lib/theme-context";
import { useI18n } from "@/lib/i18n";

// A4 until the first page's image reports its real size.
const DEFAULT_ASPECT = 1.414;
// Normalised hit radius when erasing highlights, as for strokes.
const ERASE_RADIUS = 0.02;

// Past this zoom a page is half again as wide as the column, so its edges --
// and the shadow and rounded corners that draw them -- are off the screen.
// Android redraws an elevation-12 shadow and a rounded clip for every visible
// card on every frame that moves it, which is a good part of what makes
// scrolling a zoomed page expensive, and none of it is on screen to be seen.
const FLAT_ABOVE_ZOOM = 1.5;

// How often the Authorization header the page images are fetched with is
// re-read. Supabase access tokens last an hour and `getSession` refreshes an
// expired one, so this only decides how long after a refresh the reader is
// still carrying the old one -- not the token's own life.
const AUTH_HEADER_STALE_MS = 5 * 60 * 1000;

// Temporary, dev-only, while this screen's frame rate is being chased.
//
// A line roughly once a second if something is re-rendering every frame, and
// silence if it is not -- which is exactly what separates JS cost from native
// drawing cost, and neither the FPS counter nor reading the code can tell
// them apart. Counted in an effect rather than in render so that nothing here
// depends on being called during one.
const beats: Record<string, number> = {};

function useRenderBeat(what: string) {
  useEffect(() => {
    if (!__DEV__) return;
    const next = (beats[what] ?? 0) + 1;
    beats[what] = next;
    if (next % 60 === 0) console.log(`[pdf-render] ${what}: ${next} renders`);
  });
}

/** A tool from the lesson's tool notch, as it applies to a PDF page. */
export type PdfTool =
  | { type: "highlight"; color: string }
  | { type: "pen"; color: string; size: PenSize }
  | { type: "eraser" }
  | null;

interface PdfLessonViewProps {
  documentId: string;
  /** The server's page count, known before any page has been drawn. */
  pageCount: number;
  tool: PdfTool;
  /** True while a pinch is zooming: the screen locks its scroll. */
  onZoomingChange?: (zooming: boolean) => void;
  /** Where the lesson should scroll to after a zoom, so the content under
   * the pinch stays under the pinch. */
  onZoomCommit?: (scrollTo: number) => void;
  /** How far the lesson has scrolled, in the same coordinates as this
   * view's own layout: it decides which page is being read, and so which
   * pages are mounted. Throttled by the lesson, which is fine for that. */
  viewportTop: number;
  /** The same, exact, read at the moment it is needed. A pinch commits a
   * scroll relative to where the reader actually is, and `viewportTop` can
   * be 200pt stale -- most of a page, which is how a zoom ends up on a
   * different one. */
  readViewportTop?: () => number;
  /** True while a highlight is being dragged: the screen locks its scroll. */
  onMarkingChange?: (marking: boolean) => void;
  /** A highlight or ink save failed. */
  onSaveError?: () => void;
}

// How long a finger has to rest on a page before a drag marks instead of
// scrolling, and how far it may drift while resting -- as in the text view.
const MARK_HOLD_MS = 250;
const MARK_SLOP = 10;

/**
 * Each word's box split into one box per letter, so a PDF highlight can
 * start and stop inside a word, as in the text view. The server gives word
 * boxes only, so each word's width is shared out between its letters by
 * their typical advance widths (lib/text-letters): exact at both ends of the
 * word, and within a letter of the print in between.
 */
export function lettersOfWords(words: PageWord[]): PageWord[] {
  const letters: PageWord[] = [];
  for (const word of words) {
    const chars = [...word.text].filter((ch) => !/\s/u.test(ch));
    if (chars.length === 0) continue;
    const [x0, y0, x1, y1] = word.box;
    const total = chars.reduce((sum, ch) => sum + charWidth(ch), 0);
    let at = x0;
    for (const ch of chars) {
      const next = at + ((x1 - x0) * charWidth(ch)) / total;
      letters.push({ text: ch, line: word.line, box: [at, y0, next, y1] });
      at = next;
    }
  }
  return letters;
}

/** One rectangle per run of words on a printed line, padded a little so the
 * mark covers the whole glyphs rather than their tight boxes. */
export function rectsForWords(words: PageWord[]): PageHighlight["rects"] {
  const rects: PageHighlight["rects"] = [];
  let line: number | null = null;
  for (const { box, line: wordLine } of words) {
    const last = rects[rects.length - 1];
    if (last && wordLine === line) {
      last[0] = Math.min(last[0], box[0]);
      last[1] = Math.min(last[1], box[1]);
      last[2] = Math.max(last[2], box[2]);
      last[3] = Math.max(last[3], box[3]);
    } else {
      rects.push([...box]);
    }
    line = wordLine;
  }
  const pad = 0.002;
  return rects.map(([x0, y0, x1, y1]) => [
    Math.max(0, x0 - pad),
    Math.max(0, y0 - pad),
    Math.min(1, x1 + pad),
    Math.min(1, y1 + pad),
  ]);
}

/** The word (or letter) under a point, or failing that the closest one on
 * the same line height -- a point between two of them still means one. */
export function wordAt(words: PageWord[], x: number, y: number): number | null {
  let best: number | null = null;
  let bestDistance = 0.05;
  words.forEach(({ box: [x0, y0, x1, y1] }, index) => {
    if (y < y0 - 0.01 || y > y1 + 0.01) return;
    const distance = x < x0 ? x0 - x : x > x1 ? x - x1 : 0;
    if (distance < bestDistance) {
      best = index;
      bestDistance = distance;
    }
  });
  return best;
}

function hitsHighlight(highlight: PageHighlight, { x, y }: StrokePoint): boolean {
  return highlight.rects.some(
    ([x0, y0, x1, y1]) =>
      x >= x0 - ERASE_RADIUS &&
      x <= x1 + ERASE_RADIUS &&
      y >= y0 - ERASE_RADIUS &&
      y <= y1 + ERASE_RADIUS,
  );
}

/**
 * The lecture PDF as a column of pages, like the web (design.md §8): each
 * page a card of its own, scrolled with the lesson, marked with the same
 * tools from the tool notch as the text view.
 *
 * A page is an **image of the page** from the API, with the highlights and
 * ink laid over it in page coordinates -- the same composition the web makes
 * from pdf.js and SVG, and the reason this file no longer holds a native PDF
 * renderer. docs/architecture/mobile-pdf-canvas.md has the why: a native
 * `<Pdf>` per page reloaded its document on every prop change and recycled
 * it on every unmount, racing its own render thread ("Get page pdf document
 * null"), and reported no pan offset, so nothing drawn on top could follow
 * it once it zoomed.
 *
 * Zoom is one pinch gesture over the whole column, through
 * react-native-gesture-handler, which reports the scale and the focal point
 * so that nothing here counts touches. Counting them by hand is what crashed
 * on iOS, where a gesture the system takes away arrives with no touch list
 * at all.
 */
export function PdfLessonView({
  documentId,
  pageCount,
  tool,
  viewportTop,
  readViewportTop,
  onMarkingChange,
  onZoomingChange,
  onZoomCommit,
  onSaveError,
}: PdfLessonViewProps) {
  useRenderBeat("column");
  const { t } = useI18n();
  const styles = useStyles();
  const [width, setWidth] = useState(0);
  const [top, setTop] = useState(0);
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  // Committed zoom: it sizes the layout, so it changes once per pinch rather
  // than once per frame.
  const [zoom, setZoom] = useState(MIN_ZOOM);
  // What the pinch has reached since, as a factor on top of `zoom`. Applied
  // as a transform on the column, so the fingers get an answer immediately
  // without anything being laid out underneath; it returns to 1 in the same
  // render that commits `zoom`, so the handover costs one frame, not two.
  const [live, setLive] = useState(1);
  // Where that transform is anchored: the midpoint between the fingers, in
  // the pages' own content coordinates. Scaling about the top-left instead
  // is what made zooming feel like it dragged the page away from you.
  const [liveOrigin, setLiveOrigin] = useState<{ x: number; y: number } | null>(null);
  const [pinching, setPinching] = useState(false);
  const panRef = useRef<ScrollViewInstance>(null);
  // How far the pages are panned sideways. A ref rather than state: it is
  // read when a pinch lands, and a re-render per scroll event would cost
  // every mounted page a render for nothing.
  const panX = useRef(0);
  // Where a zoom wants the pages panned to, applied once they are that wide.
  const pendingPanX = useRef<number | null>(null);
  // The pinch's anchor: the midpoint between the fingers, in the pages' own
  // content coordinates. Taken on the gesture's first *update* -- see the
  // gesture below for why not at its start -- and held for the rest of it: a
  // midpoint re-read as the fingers drift would slide the page under them.
  // The same point anchors the live transform and the scrolls committed
  // afterwards, which is why the handover from one to the other moves
  // nothing.
  const focal = useRef<{ x: number; y: number } | null>(null);

  // The header the page images are fetched with. expo-image does the
  // fetching -- and the caching, by URL -- so what it needs is the token,
  // not the client.
  const { data: token } = useQuery({
    queryKey: ["api-auth-headers"],
    queryFn: () => getApiClient().authHeaders(),
    staleTime: AUTH_HEADER_STALE_MS,
    // Re-read while the reader is open, because a lesson outlasts a token:
    // an hour in, a page mounting with the one read at the start would 401,
    // and a 401 is cached as a broken image. react-query's structural
    // sharing means an unchanged token hands back the same object, so the
    // images are not disturbed by this.
    refetchInterval: AUTH_HEADER_STALE_MS,
  });
  // An empty object means there was no token to be had. That should not
  // happen behind the session guard, but an image fetched without one gets a
  // 401, and a 401 is cached as a broken image -- so treat it as "not yet"
  // and let the page keep waiting.
  const authHeaders = token && Object.keys(token).length > 0 ? token : undefined;

  // Everything from outside that a callback needs to read when it fires,
  // held in one ref and refreshed every render.
  //
  // This is what lets the gesture object and the pages' props stay the same
  // objects for the life of the screen, and both matter:
  //
  // - a gesture rebuilt mid-pinch can be swapped out from under the pinch in
  //   flight, so its own `onEnd` and `onFinalize` never run -- and since
  //   those are what release the lesson's scroll lock, the reader is left
  //   unable to scroll *or* zoom until the screen is left;
  // - the lesson screen re-renders on every scroll report and its handlers
  //   are plain functions, so passing them straight down defeats `memo` on
  //   every mounted page -- which, during a pinch, is every page re-rendering
  //   sixty times a second for nothing.
  const latest = useRef({
    zoom,
    top,
    viewportTop,
    readViewportTop,
    onZoomCommit,
    onZoomingChange,
    onMarkingChange,
    onSaveError,
  });
  useEffect(() => {
    latest.current = {
      zoom,
      top,
      viewportTop,
      readViewportTop,
      onZoomCommit,
      onZoomingChange,
      onMarkingChange,
      onSaveError,
    };
  });
  const markingChanged = useCallback(
    (marking: boolean) => latest.current.onMarkingChange?.(marking),
    [],
  );
  const saveFailed = useCallback(() => latest.current.onSaveError?.(), []);

  // The column's shape comes from the first page image that loads, whichever
  // page that happens to be, and never changes after.
  //
  // Not page 1 specifically: only the pages around the reader are mounted, so
  // a reader who arrives anywhere but the top -- a restored position, a deep
  // link -- would never mount page 1 and would read a whole book laid out as
  // A4. First-one-wins also keeps the column uniform, which is what the
  // stride arithmetic needs.
  const aspectTaken = useRef(false);
  const pageLoaded = useCallback((size: { width: number; height: number }) => {
    if (aspectTaken.current || size.width <= 0 || size.height <= 0) return;
    aspectTaken.current = true;
    setAspect(size.height / size.width);
  }, []);

  // Two ways the scroll lock can be stranded that no gesture callback covers:
  // a tool coming up disables the pinch, which cancels one in flight, and the
  // screen can be left altogether. Clearing it on the way out of either costs
  // nothing when it was already clear.
  //
  // Read through the ref rather than closing over the prop: keyed on the
  // prop's identity, an unstable `onZoomingChange` from the lesson would run
  // this cleanup on every one of its renders -- and release the lock in the
  // middle of a pinch.
  useEffect(() => () => latest.current.onZoomingChange?.(false), [tool]);

  function handleLayout(event: LayoutChangeEvent) {
    setWidth(event.nativeEvent.layout.width);
    setTop(event.nativeEvent.layout.y);
  }

  /**
   * A pinch has landed: commit the zoom it reached, and move both scrolls so
   * the content that was under the fingers is still under them.
   *
   * Stable for the life of the screen -- everything it needs is read from
   * `latest` when it runs -- so the gesture that calls it never has to be
   * rebuilt.
   */
  const landPinch = useCallback((scale: number, anchor: { x: number; y: number }) => {
    const { zoom, top, viewportTop, readViewportTop, onZoomCommit, onZoomingChange } =
      latest.current;
    const reached = clampZoom(zoom * scale);
    // `live` returns to 1 in the same render that commits `zoom`, so the
    // transform hands over to the layout in one frame rather than one of
    // them snapping back to fit-width first. Both are React state for
    // exactly that reason; see the note on the gesture below.
    setLive(1);
    setLiveOrigin(null);
    setPinching(false);
    onZoomingChange?.(false);
    if (reached === zoom) return;
    setZoom(reached);
    // Back into the lesson's own coordinates: `viewportTop` is its absolute
    // scroll offset, `top` is where this column sits in its content, and
    // what it scrolls to has to be absolute again.
    // Where the reader *is*, not where the throttled copy says: the error
    // would otherwise be up to 200pt, which at these ratios is another page.
    const scrolledBy = (readViewportTop?.() ?? viewportTop) - top;
    // Clamped here, in the lesson's coordinates, where zero really is the top.
    const scrollTo = Math.max(0, top + scrollAfterZoom(scrolledBy, anchor.y, zoom, reached));
    if (__DEV__) {
      // Temporary while the pinch is being settled on devices: one line per
      // gesture, which is what turns "it jumps" into numbers.
      console.log(
        `[pdf-zoom] ${zoom.toFixed(2)}->${reached.toFixed(2)} anchor=${Math.round(anchor.y)} ` +
          `scrolledBy=${Math.round(scrolledBy)} scrollTo=${Math.round(scrollTo)}`,
      );
    }
    onZoomCommit?.(scrollTo);
    // Held until the pages have been laid out wider: a scrollTo now would be
    // clamped against the content as it still is.
    pendingPanX.current = Math.max(0, scrollAfterZoom(panX.current, anchor.x, zoom, reached));
  }, []);

  /**
   * Zoom, as one pinch gesture over the whole column.
   *
   * The live phase is React state, deliberately, and it should stay that
   * way. Moving it to a Reanimated shared value looks like the obvious cure
   * for the per-frame cost and is a trap: `useAnimatedStyle` picks up a
   * changed closure value in a passive `useEffect`
   * (`react-native-reanimated/src/hook/useAnimatedStyle.native.ts:57-131`),
   * and its Fabric commit hook re-applies the props it already holds over
   * each React commit (`Fabric/ReanimatedCommitHook.cpp:88-110`), deferring
   * its own correction until after mount (`ReanimatedMountHook.cpp:67-74`).
   * The frame that grows the layout would therefore still carry the old
   * factor -- a 1x-to-2x pinch showing one frame at about 4x before
   * snapping back. Two pieces of React state land together; a shared value
   * and a layout cannot.
   */
  const pinch = useMemo(
    () =>
      Gesture.Pinch()
        .withTestId("pdf-pinch")
        // Offered only with no tool in hand -- the same "put the tool down"
        // rule the pen and the eraser already follow.
        .enabled(tool === null)
        // The callbacks set React state, so they belong on the JS thread.
        // Recognising the gesture is still native work.
        .runOnJS(true)
        // A gesture callback runs on a touch, never while rendering; the
        // rule below cannot see that, because the gesture is *built* during
        // render. The same applies to onUpdate and onEnd.
        // eslint-disable-next-line react-hooks/refs
        .onStart(() => {
          // The anchor is deliberately not taken here. On Android this
          // event carries the position of whichever finger landed *first*,
          // not the midpoint: `PinchGestureHandler.kt` seeds the focal point
          // with the first pointer (`initialize`, "as NaN causes the event
          // not to arrive") and calls `begin()` on ACTION_POINTER_DOWN
          // before the ScaleGestureDetector's focus has been recomputed.
          // Anchoring on that is what used to scale the page about a corner.
          focal.current = null;
          setPinching(true);
          latest.current.onZoomingChange?.(true);
        })
        // eslint-disable-next-line react-hooks/refs
        .onUpdate((event) => {
          const { zoom } = latest.current;
          if (!focal.current) {
            // By now the detector has a real centroid. `focalY` is a content
            // coordinate already -- the gesture is attached to the column,
            // whose own top is what the lesson has scrolled past -- while
            // `focalX` is a viewport one, since the column does not scroll
            // sideways itself; the pages inside it do.
            const anchor = { x: panX.current + event.focalX, y: event.focalY };
            focal.current = anchor;
            setLiveOrigin(anchor);
          }
          setLive(clampZoom(zoom * event.scale) / zoom);
        })
        // eslint-disable-next-line react-hooks/refs
        .onEnd((event, success) => {
          if (!success) return;
          // The anchor is normally the first update's. A pinch that
          // activated and ended without one in between -- possible, since
          // activation is itself a state change rather than an update --
          // falls back to this event's midpoint, which by then is current
          // on both platforms.
          const anchor = focal.current ?? { x: panX.current + event.focalX, y: event.focalY };
          landPinch(event.scale, anchor);
        })
        // Always runs, a gesture the system takes away included: the lesson
        // must never be left with its scroll locked.
        // eslint-disable-next-line react-hooks/refs
        .onFinalize(() => {
          focal.current = null;
          setLive(1);
          setLiveOrigin(null);
          setPinching(false);
          latest.current.onZoomingChange?.(false);
        }),
    [tool, landPinch],
  );

  // Memoised because it is every page's prop, as are the handlers above: a
  // fresh object each render would re-render every mounted page on every
  // frame of a pinch, and `memo` on a page is only as good as the least
  // stable thing handed to it.
  /**
   * Double tap to toggle between fit-width and DOUBLE_TAP_ZOOM, anchored
   * where the tap landed.
   *
   * `landPinch` takes a ratio, so this reuses the whole commit path -- the
   * same anchoring, the same deferred scrolls -- and the two gestures cannot
   * disagree about where the reader ends up.
   */
  const doubleTap = useMemo(
    () =>
      Gesture.Tap()
        .withTestId("pdf-double-tap")
        .enabled(tool === null)
        .numberOfTaps(2)
        .runOnJS(true)
        // eslint-disable-next-line react-hooks/refs
        .onEnd((event, success) => {
          if (!success) return;
          const { zoom } = latest.current;
          const to = doubleTapZoom(zoom);
          if (to === zoom) return;
          landPinch(to / zoom, { x: panX.current + event.x, y: event.y });
        }),
    [tool, landPinch],
  );

  // A single detector: a double tap has no second finger, so neither gesture
  // can be mistaken for the other, and single taps still fall through to the
  // layers underneath.
  const gestures = useMemo(() => Gesture.Race(pinch, doubleTap), [pinch, doubleTap]);

  const box = useMemo(() => pageBox(width, aspect, zoom), [width, aspect, zoom]);
  // Which page is being read, rather than which pages' pixels meet the
  // viewport: an index window moves by one page as you scroll, where a span
  // window re-windows several the moment a page grows.
  const currentPage = pageIndexAt(viewportTop - top, box.stride, pageCount);
  // Everything outside this range is two spacer views (below): a 400-page
  // book would otherwise mount 400 rows and 400 cards, and view count is
  // what Android pays for on every traversal.
  const { first, last } = pageWindow(currentPage, pageCount, zoom);
  // Android redraws an elevation-12 shadow for every visible card on every
  // frame of an animating parent transform. Dropped for the duration of a
  // pinch, where it is pure cost; iOS composites it cheaply, so it keeps it.
  const flatten = (pinching && Platform.OS === "android") || zoom > FLAT_ABOVE_ZOOM;
  // Zoomed in, a page is wider than the column and has to be pannable. At
  // fit-width it is exactly the column, so this stays inert rather than
  // competing with the lesson's own scroll for every drag.
  const pannable = box.rowWidth > width + 1;
  // Two rungs of the API's width ladder: the one this zoom asks for, and the
  // fit-width one already on the device. A page shows the second while the
  // first arrives, so zooming sharpens rather than blinks.
  const pixelRatio = PixelRatio.get();
  const fitPageWidth = box.width / clampZoom(zoom);
  const imageWidth = pageImageWidth(fitPageWidth, zoom, pixelRatio);
  const baseImageWidth = pageImageWidth(fitPageWidth, MIN_ZOOM, pixelRatio);

  return (
    // The gesture is attached to the column, not to the pan ScrollView
    // inside it, and that is not arbitrary: gesture-handler reports the
    // focal point in its own view's coordinates, and for a scroll view iOS
    // and Android disagree about what those are. iOS uses
    // `locationInView:`, which for a UIScrollView is already *content*
    // space -- its bounds origin is the content offset -- while Android
    // reports viewport space. Adding the pan offset, as the maths below
    // must, then double-counts it on iOS as soon as a zoomed page has been
    // panned sideways. A view that does not scroll has only one answer.
    <GestureDetector gesture={gestures}>
      <View onLayout={handleLayout} testID="pdf-column">
        <ScrollView
          ref={panRef}
          horizontal
          testID="pdf-pan"
          // With a tool in hand, drags belong to the tool -- the rule the
          // pen already followed for the lesson's own scroll, and the pinch
          // for zoom. Without it, a sideways stroke on a zoomed page was
          // taken by this scroll view and the stroke was discarded.
          scrollEnabled={pannable && !pinching && tool === null}
          showsHorizontalScrollIndicator={pannable && !pinching && tool === null}
          scrollEventThrottle={32}
          onScroll={(event) => {
            panX.current = event.nativeEvent.contentOffset.x;
          }}
          onContentSizeChange={() => {
            const x = pendingPanX.current;
            if (x === null) return;
            pendingPanX.current = null;
            panRef.current?.scrollTo({ x, animated: false });
          }}
          contentContainerStyle={styles.column}
        >
          <View
            testID="pdf-pages"
            // The live factor is a transform, never a layout: it answers
            // the fingers at once and commits to `zoom` when they lift.
            // Anchored at the fingers' midpoint, so the page grows around
            // what is being read rather than out of the column's corner.
            //
            // No flex `gap` here: each row carries its own bottom margin
            // instead, so a page costs exactly one `stride` and a spacer
            // standing in for n pages is exactly `n * stride` -- gaps it
            // does not contain would otherwise have to be reasoned about.
            style={
              live === 1 || !liveOrigin
                ? undefined
                : {
                    transform: [{ scale: live }],
                    transformOrigin: [liveOrigin.x, liveOrigin.y, 0],
                  }
            }
          >
            {width > 0 && (
              <>
                {spacerChunks(first * box.stride).map((height, chunk) => (
                  <View key={`before-${chunk}`} testID="pdf-pages-before" style={{ height }} />
                ))}
                {Array.from({ length: Math.max(0, last - first + 1) }, (_, offset) => {
                  const index = first + offset;
                  const page = index + 1;
                  return (
                    <PdfPage
                      key={page}
                      documentId={documentId}
                      page={page}
                      box={box}
                      // Only the page being read is fetched at the zoomed
                      // rung: the ones kept ready either side stay at
                      // fit-width, where they cost a fraction of the memory,
                      // and sharpen when the reader arrives at them.
                      imageWidth={index === currentPage ? imageWidth : baseImageWidth}
                      baseImageWidth={baseImageWidth}
                      authHeaders={authHeaders}
                      // The page being read is fetched ahead of the ones kept
                      // ready either side of it, which is what a reader
                      // notices on a slow connection.
                      priority={index === currentPage ? "high" : "low"}
                      flat={flatten}
                      tool={tool}
                      onMarkingChange={markingChanged}
                      onSaveError={saveFailed}
                      onLoaded={pageLoaded}
                    />
                  );
                })}
                {spacerChunks((pageCount - 1 - last) * box.stride).map((height, chunk) => (
                  <View key={`after-${chunk}`} testID="pdf-pages-after" style={{ height }} />
                ))}
              </>
            )}
          </View>
        </ScrollView>
        {width > 0 && pageCount > 0 && !authHeaders && (
          <Text style={styles.hint}>{t("lesson.pdfView.loading")}</Text>
        )}
      </View>
    </GestureDetector>
  );
}

const PdfPage = memo(function PdfPage({
  documentId,
  page,
  box,
  imageWidth,
  baseImageWidth,
  authHeaders,
  priority,
  flat,
  tool,
  onMarkingChange,
  onLoaded,
  onSaveError,
}: {
  documentId: string;
  page: number;
  /** The page's size at the current zoom (pdf-zoom.ts). */
  box: PageBox;
  /** The rung of the width ladder this zoom asks for, and the fit-width rung
   * that stands in until it has arrived. */
  imageWidth: PageImageWidth;
  baseImageWidth: PageImageWidth;
  /** Undefined until the access token has been read. */
  authHeaders: Record<string, string> | undefined;
  /** How urgently this page's image is wanted. */
  priority: "high" | "low";
  /** Drop the card's shadow: it is being transformed (see `flatten`). */
  flat: boolean;
  tool: PdfTool;
  onMarkingChange: (marking: boolean) => void;
  /** One stable handler for every page: the first size to arrive wins. */
  onLoaded: (size: { width: number; height: number }) => void;
  onSaveError: () => void;
}) {
  useRenderBeat(`page ${page}`);
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();
  const queryClient = useQueryClient();
  const inkKey = ["page-ink", documentId, page];

  const { data: ink } = useQuery({
    queryKey: inkKey,
    queryFn: () => getApiClient().getPageInk(documentId, page),
  });
  const marking = tool?.type === "highlight";
  const { data: words } = useQuery({
    queryKey: ["page-words", documentId, page],
    queryFn: () => getApiClient().getPageWords(documentId, page),
    enabled: marking,
    staleTime: Infinity,
  });

  const save = useMutation({
    mutationFn: (body: { strokes: Stroke[]; highlights?: PageHighlight[] }) =>
      getApiClient().updatePageInk(documentId, page, body),
    onMutate: (body) => {
      // Shown at once; the server's answer replaces it.
      queryClient.setQueryData(inkKey, {
        strokes: body.strokes,
        highlights: body.highlights ?? ink?.highlights ?? [],
      });
    },
    onSuccess: (result) => queryClient.setQueryData(inkKey, result),
    onError: () => {
      queryClient.invalidateQueries({ queryKey: inkKey });
      onSaveError?.();
    },
    // Either way the cache is now the truth -- the server's answer, or the
    // refetch a failure asks for -- so the local copy steps aside.
    onSettled: () => setSavingStrokes(null),
  });

  // The ink as the canvas last left it, held until the save has landed.
  //
  // This is what stopped a finished line from flickering. The canvas drops
  // the stroke it was drawing the moment the finger lifts and hands it over
  // through `onChange`; that used to write it to a ref, so nothing
  // re-rendered and the line vanished until react-query ran the mutation's
  // onMutate a tick later and put it in the cache. One frame with neither
  // copy on screen is exactly the blink that was reported.
  const [savingStrokes, setSavingStrokes] = useState<Stroke[] | null>(null);
  const strokes = savingStrokes ?? ink?.strokes ?? [];
  const highlights = ink?.highlights ?? [];
  // One erase gesture's results, saved together when the finger lifts.
  const [erasedHighlights, setErasedHighlights] = useState<PageHighlight[] | null>(null);
  const pendingStrokes = useRef<Stroke[] | null>(null);

  function finishGesture() {
    const nextStrokes = pendingStrokes.current;
    const nextHighlights =
      erasedHighlights && erasedHighlights.length !== highlights.length
        ? erasedHighlights
        : undefined;
    pendingStrokes.current = null;
    setErasedHighlights(null);
    if (nextStrokes || nextHighlights) {
      save.mutate({ strokes: nextStrokes ?? strokes, highlights: nextHighlights });
    }
  }

  const letters = useMemo(() => (words ? lettersOfWords(words.words) : null), [words]);
  // Read when the hold timer fires, not when it was set: words that arrive
  // while a finger is already down still let that hold start a mark.
  const lettersRef = useRef(letters);
  useEffect(() => {
    lettersRef.current = letters;
  }, [letters]);
  // A highlight being dragged: from the letter held to the one under the
  // finger, by index into `letters`.
  const gesture = useRef<{
    x: number;
    y: number;
    pageX: number;
    pageY: number;
    timer: ReturnType<typeof setTimeout>;
    anchor: number | null;
    current: number | null;
  } | null>(null);
  const [preview, setPreview] = useState<[number, number] | null>(null);

  function runOf(a: number, b: number): PageWord[] {
    return (letters ?? []).slice(Math.min(a, b), Math.max(a, b) + 1);
  }

  function beginMark() {
    const g = gesture.current;
    const letters = lettersRef.current;
    if (!g || tool?.type !== "highlight" || !letters) return;
    if (letters.length === 0) {
      gesture.current = null;
      Alert.alert(t("lesson.pdfView.noTextTitle"), t("lesson.pdfView.noTextScan"));
      return;
    }
    const index = wordAt(letters, g.x / width, g.y / height);
    if (index === null) return;
    g.anchor = index;
    g.current = index;
    setPreview([index, index]);
    onMarkingChange?.(true);
  }

  function finishMark(commit: boolean) {
    const g = gesture.current;
    gesture.current = null;
    if (!g) return;
    clearTimeout(g.timer);
    if (g.anchor === null || g.current === null) return;
    setPreview(null);
    onMarkingChange?.(false);
    if (commit && tool?.type === "highlight") {
      const rects = rectsForWords(runOf(g.anchor, g.current));
      // Cut out of the marks already there before adding this one: a page's
      // fills are translucent, so two left on top of each other mix into a
      // colour that is in no swatch instead of the second replacing the
      // first (clearHighlightRects).
      save.mutate({
        strokes,
        highlights: [...clearHighlightRects(highlights, rects), { color: tool.color, rects }],
      });
    }
  }

  // Also temporary: whether the ink vanishing on a zoom is the data going
  // away or the surface not painting. If `strokes` is still there while
  // nothing is drawn, it is paint.
  useEffect(() => {
    if (__DEV__) console.log(`[pdf-ink] page ${page}: ${strokes.length} strokes, ink=${!!ink}`);
  }, [page, strokes.length, ink]);

  const shownHighlights = erasedHighlights ?? highlights;
  const previewRects = preview ? rectsForWords(runOf(...preview)) : [];

  const inkTool = tool?.type === "pen" || tool?.type === "eraser";
  const { width, height, marginWidth } = box;
  // The margins' real size in page units, from their rounded point width --
  // not the nominal MARGIN_FRACTION -- so a touch on the page maps to the
  // coordinate it always had, to the point. A ratio, so zoom cancels out.
  const marginFraction = width > 0 ? marginWidth / width : 0;

  // Before the token arrives: the space the page takes, and the card it will
  // be. An image fetched without one would 401, and a 401 is cached as a
  // broken image.
  if (!authHeaders) {
    return (
      <View
        style={[styles.pageRow, { width: width + 2 * marginWidth, height, marginBottom: box.gap }]}
        testID={`pdf-page-row-${page}`}
      >
        <View style={[styles.page, { width, height, left: marginWidth }]} />
      </View>
    );
  }

  return (
    // The page and its writing margins.
    <View
      style={[styles.pageRow, { width: width + 2 * marginWidth, height, marginBottom: box.gap }]}
      testID={`pdf-page-row-${page}`}
    >
      {inkTool && (
        <>
          {/* Tinted only while the pen or eraser is in hand: a faint panel
              beside every page of a 400-page book would be noise, but at
              the moment the pen comes out it is the only thing that says
              "you can write here". */}
          <View style={[styles.margin, { width: marginWidth, left: 0 }]} />
          <View style={[styles.margin, { width: marginWidth, right: 0 }]} />
        </>
      )}

      <View
        style={[styles.page, flat && styles.pageFlat, { width, height, left: marginWidth }]}
        accessibilityLabel={t("lesson.pdfView.page", { number: page })}
        testID={`pdf-page-${page}`}
      >
        <PageImage
          documentId={documentId}
          page={page}
          imageWidth={imageWidth}
          baseImageWidth={baseImageWidth}
          authHeaders={authHeaders}
          priority={priority}
          onLoaded={onLoaded}
        />

        <View style={styles.layer} pointerEvents="none">
          {shownHighlights.flatMap((highlight, h) =>
            highlight.rects.map(([x0, y0, x1, y1], r) => (
              <View
                key={`${h}-${r}`}
                testID="pdf-highlight"
                style={{
                  position: "absolute",
                  left: x0 * width,
                  top: y0 * height,
                  width: (x1 - x0) * width,
                  height: (y1 - y0) * height,
                  backgroundColor: colors[`highlight${highlightIndex(highlight.color)}`],
                }}
              />
            )),
          )}
          {previewRects.map(([x0, y0, x1, y1], r) => (
            <View
              key={`preview-${r}`}
              testID="pdf-mark-preview"
              style={[
                styles.preview,
                {
                  left: x0 * width,
                  top: y0 * height,
                  width: (x1 - x0) * width,
                  height: (y1 - y0) * height,
                },
              ]}
            />
          ))}
        </View>

        {/* Press and hold, then drag, to mark -- the text view's gesture. A
            quick swipe still scrolls the lesson; the scroll is locked only
            once a mark is under way. Inside the page, because it measures
            touches against the page's own width. */}
        {marking && (
          <View
            style={styles.layer}
            testID={`pdf-mark-layer-${page}`}
            accessibilityLabel={t("lesson.pdfView.markWords", { number: page })}
            onStartShouldSetResponder={() => true}
            onResponderGrant={(event) => {
              const { locationX, locationY, pageX, pageY } = event.nativeEvent;
              gesture.current = {
                x: locationX,
                y: locationY,
                pageX,
                pageY,
                timer: setTimeout(beginMark, MARK_HOLD_MS),
                anchor: null,
                current: null,
              };
            }}
            onResponderMove={(event) => {
              const g = gesture.current;
              if (!g) return;
              const x = g.x + (event.nativeEvent.pageX - g.pageX);
              const y = g.y + (event.nativeEvent.pageY - g.pageY);
              if (g.anchor === null) {
                if (Math.hypot(x - g.x, y - g.y) > MARK_SLOP) clearTimeout(g.timer);
                return;
              }
              const index = letters ? wordAt(letters, x / width, y / height) : null;
              if (index === null || index === g.current) return;
              g.current = index;
              setPreview([g.anchor, index]);
            }}
            onResponderTerminationRequest={() => gesture.current?.anchor == null}
            onResponderRelease={() => finishMark(true)}
            onResponderTerminate={() => finishMark(false)}
          />
        )}
      </View>

      {/* Ink last, over the page *and* its margins: the canvas covers the
          whole row but keeps page coordinates, so a stroke in a margin is
          stored at an x outside [0, 1] and every stroke made before margins
          existed lands exactly where it did. While a highlight is being
          dragged this layer takes no touches, so they reach the mark layer
          on the page beneath it.

          Mounted only when there is something to draw or something to draw
          with. It is a native drawing surface the size of the page, and one
          per mounted page -- five of them, empty, on every lesson nobody has
          written in -- which is a real cost on Android for nothing at all. */}
      {(inkTool || strokes.length > 0) && (
        <View style={styles.inkLayer} pointerEvents={inkTool ? "auto" : "none"}>
          <DrawingCanvas
            // Remounted when the page changes size rather than resized.
            // react-native-svg leaves a resized surface blank until something
            // else invalidates it, which is why ink vanished on a zoom and
            // came back on the next touch; a fresh surface draws itself. The
            // canvas's own undo history resets with it, as it already does on
            // a page turn.
            key={Math.round(width)}
            strokes={strokes}
            width={width + 2 * marginWidth}
            height={height}
            xSpan={{ from: -marginFraction, to: 1 + marginFraction }}
            pageKey={page}
            readOnly={!inkTool}
            tool={tool?.type === "eraser" ? "eraser" : "pen"}
            penColor={tool?.type === "pen" ? tool.color : undefined}
            penSize={tool?.type === "pen" ? tool.size : undefined}
            onChange={(next) => {
              pendingStrokes.current = next;
              setSavingStrokes(next);
            }}
            onErasePoint={(point) =>
              setErasedHighlights((current) =>
                (current ?? highlights).filter((highlight) => !hitsHighlight(highlight, point)),
              )
            }
            onGestureEnd={finishGesture}
          />
        </View>
      )}
    </View>
  );
});

/**
 * The page itself: an image from the API, filling the page box.
 *
 * Two layers while the reader is zoomed in, which is how readers hide the
 * cost of re-rasterising a page: the fit-width image is already on the
 * device, so it goes up immediately and the sharper one replaces it once it
 * has loaded. The fit-width layer is then dropped, so a mounted page holds
 * one decoded image rather than two.
 */
function PageImage({
  documentId,
  page,
  imageWidth,
  baseImageWidth,
  authHeaders,
  priority,
  onLoaded,
}: {
  documentId: string;
  page: number;
  imageWidth: PageImageWidth;
  baseImageWidth: PageImageWidth;
  authHeaders: Record<string, string>;
  priority: "high" | "low";
  onLoaded: (size: { width: number; height: number }) => void;
}) {
  const { t } = useI18n();
  const styles = useStyles();
  // Which rung has actually loaded, rather than a flag to reset: a zoom that
  // asks for a different one is simply not this one, so there is nothing to
  // keep in step.
  const [loadedWidth, setLoadedWidth] = useState<PageImageWidth | null>(null);
  // Which address failed, not a flag: a different one -- a refreshed token,
  // a sharper rung -- is a new attempt, so a page that lost one request does
  // not sit showing an error for as long as the reader stays on it.
  const [failedUri, setFailedUri] = useState<string | null>(null);
  const sharper = imageWidth !== baseImageWidth;
  const sharpLoaded = loadedWidth === imageWidth;

  const client = getApiClient();
  const sourceFor = (width: PageImageWidth) => ({
    uri: client.pageImageUrl(documentId, page, width),
    headers: authHeaders,
  });
  const baseSource = sourceFor(baseImageWidth);

  if (failedUri === baseSource.uri) {
    return <Text style={styles.error}>{t("lesson.pdfView.loadFailed")}</Text>;
  }

  return (
    // The page image takes no touches: zoom belongs to the column's pinch,
    // and marking and ink are the sibling layers above it.
    <View style={styles.layer} pointerEvents="none" testID={`pdf-page-image-${page}`}>
      {(!sharper || !sharpLoaded) && (
        <Image
          source={baseSource}
          testID={`pdf-page-image-fit-${page}`}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          // No cross-fade: a page dissolving into itself at every zoom step
          // reads as a flicker rather than as sharpening.
          transition={0}
          cachePolicy="memory-disk"
          priority={priority}
          accessibilityLabel={t("lesson.pdfView.page", { number: page })}
          onLoad={(event) => onLoaded(event.source)}
          onError={(event) => {
            // Logged because the view's own message is the only account of
            // what went wrong; the learner sees the generic one.
            console.warn("[lecture-pdf] page image failed:", page, event.error);
            setFailedUri(baseSource.uri);
          }}
        />
      )}
      {sharper && (
        <Image
          source={sourceFor(imageWidth)}
          style={StyleSheet.absoluteFill}
          contentFit="contain"
          transition={0}
          cachePolicy="memory-disk"
          priority={priority}
          testID={`pdf-page-image-sharp-${page}`}
          onLoad={() => setLoadedWidth(imageWidth)}
          // A failure here leaves the fit-width image up, which is worth
          // keeping: the page is still readable, just not sharper.
          onError={(event) =>
            console.warn("[lecture-pdf] sharper page image failed:", page, event.error)
          }
        />
      )}
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  column: {
    flexDirection: "column",
  },
  // The page and its writing margins, side by side. The page is placed
  // absolutely inside it, so the margins are beside the page rather than
  // taking width off it.
  pageRow: {
    position: "relative",
  },
  margin: {
    position: "absolute",
    top: 0,
    bottom: 0,
    backgroundColor: colors.muted,
    borderRadius: 4,
  },
  page: {
    position: "absolute",
    top: 0,
    backgroundColor: "#FFFFFF",
    borderRadius: 4,
    overflow: "hidden",
    alignItems: "center",
    justifyContent: "center",
    ...shadows.card,
  },
  // While the column is being transformed: Android recomputes an
  // elevation-12 shadow for every visible card, every frame.
  pageFlat: {
    elevation: 0,
    shadowOpacity: 0,
    borderRadius: 0,
  },
  layer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  // Clipped to the page and its margins, which is what hides margin ink
  // again when the margins are turned off: the strokes are still stored, and
  // still saved by every later edit, but this box is then only the page and
  // they fall outside it.
  inkLayer: {
    position: "absolute",
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    overflow: "hidden",
  },
  // The mark under way, before it is saved: the text view's preview tint.
  preview: {
    position: "absolute",
    backgroundColor: pageColors.noteSelection,
  },
  hint: {
    fontSize: fontSizes.sm,
    color: colors.mutedForeground,
  },
  error: {
    fontSize: fontSizes.sm,
    color: colors.danger,
  },
}));
