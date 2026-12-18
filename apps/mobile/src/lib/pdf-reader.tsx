import type { PageImageWidth } from "@lp/api-client";
import type { LessonPageInk, PageHighlight, PageWord, Stroke, StrokePoint } from "@lp/contracts";
import { clearHighlightRects, highlightIndex, pageColors, PEN_SIZE_SCALE } from "@lp/ui";
import { Canvas, Group, Image as SkiaImage, Path, RoundedRect } from "@shopify/react-native-skia";
import { useQueries, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  memo,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
  type Ref,
} from "react";
import { Alert, PixelRatio, type LayoutChangeEvent, View } from "react-native";
import { Gesture, GestureDetector } from "react-native-gesture-handler";
import Animated, {
  runOnJS,
  useAnimatedReaction,
  useAnimatedStyle,
  useDerivedValue,
  useSharedValue,
  withDecay,
  withTiming,
} from "react-native-reanimated";

import { getApiClient } from "@/lib/api-client";
import { useI18n } from "@/lib/i18n";
import {
  ERASER_RADIUS,
  eraseStrokesAtPoint,
  pushUndo,
  STROKE_WIDTH,
  type PdfTool,
  type UndoStep,
} from "@/lib/pdf-ink-edit";
import { saveInkInOrder } from "@/lib/pdf-ink-save";
import { inkPathData, inkStrokeWidth } from "@/lib/pdf-ink-path";
import {
  hitsHighlight,
  lettersOfWords,
  MARK_HOLD_MS,
  rectsForWords,
  runOf,
  wordAt,
} from "@/lib/pdf-words";
import { usePageImages } from "@/lib/pdf-page-images";
import {
  clampTransform,
  documentLayout,
  type DocumentLayout,
  offsetBounds,
  pageTop,
  pointOnPage,
  pointToPage,
  visibleRange,
  zoomAbout,
} from "@/lib/pdf-reader-geometry";
import { doubleTapZoom, pageImageWidth } from "@/lib/pdf-zoom";
import { makeStyles, useThemeColors } from "@/lib/theme-context";

/**
 * The lecture reader: every page drawn into one canvas, moved by one
 * transform.
 *
 * Zoom is not a layout here. Pinching changes three numbers on the UI
 * thread and Skia redraws; React is not told, nothing is measured again, no
 * page is re-rasterised, and the scroll offset does not have to be
 * reconciled with anything -- which is the whole of what the scrolling
 * reader spent five pieces of state doing. React hears about the view only
 * when the answer to "which pages, at which sharpness" changes, which is a
 * handful of times a gesture rather than once a frame.
 *
 * Ink is vector all the way down: a stroke is a path, stroked at whatever
 * the current scale is, so it is crisp at 3x and cannot be left unpainted
 * by a surface that was resized. See docs/architecture/mobile-pdf-canvas.md.
 */
export interface PdfReaderProps {
  documentId: string;
  pageCount: number;
  /**
   * The height the lesson gives the reader. The reader scrolls inside it,
   * so this is a viewport and not the document's height.
   */
  height: number;
  /** The lesson's tool notch, as it applies to a page. */
  tool: PdfTool;
  /** A mark was made and could not be saved. */
  onSaveError?: () => void;
  /** Whether there is a change to step back from, as that changes. */
  onUndoChange?: (canUndo: boolean) => void;
  ref?: Ref<PdfReaderHandle>;
}

export interface PdfReaderHandle {
  /** Reverts the last change to any page; false when there is none. */
  undo: () => boolean;
}

/** A4 until the first page's image says otherwise. */
const DEFAULT_ASPECT = 1.414;
/** How long a double tap takes to settle. */
const ZOOM_MS = 220;
/** The page's corner, in points on the glass at any zoom. */
const PAGE_RADIUS = 4;
/** Re-read the page images' token this often; a lesson outlasts an hour. */
const AUTH_HEADER_STALE_MS = 5 * 60 * 1000;
/**
 * How long a stored stroke keeps its live line after the cache was written.
 * Nine frames at 60Hz -- not a measurement of anything, just comfortably more
 * than a commit and a paint, including in a debug build where both are slower.
 * Overshooting is invisible (the same line, drawn twice), undershooting is the
 * flicker, so it is set to overshoot.
 */
const LIVE_HANDOVER_MS = 150;

/**
 * One stored stroke, as a path -- memoised on the stroke's identity.
 *
 * `inkPathData` walks every point in a stroke to build its path string, and
 * this used to be inline in the page loop, so every render rebuilt every path
 * on every visible page. That is most of what made erasing slow: one point
 * rubbed out re-rendered the reader, and the reader rebuilt the lot.
 *
 * The memo only pays off because `eraseStrokesAtPoint` hands untouched strokes
 * back as themselves -- the two changes are one change, and separating them
 * puts the cost straight back.
 */
const InkStroke = memo(function InkStroke({
  stroke,
  layout,
}: {
  stroke: Stroke;
  layout: DocumentLayout;
}) {
  return (
    <Path
      path={inkPathData(stroke, layout)}
      color={stroke.color}
      style="stroke"
      strokeWidth={inkStrokeWidth(stroke.width, layout)}
      strokeCap="round"
      strokeJoin="round"
    />
  );
});

/** What the canvas has to be told about, and only when it changes. */
interface ReaderView {
  /** 0-based, inclusive. */
  first: number;
  last: number;
  /** Which rung of the width ladder the pages are worth fetching at. */
  rung: PageImageWidth;
}

export function PdfReader({
  documentId,
  pageCount,
  height,
  tool,
  onSaveError,
  onUndoChange,
  ref,
}: PdfReaderProps) {
  const { t } = useI18n();
  const styles = useStyles();
  const colors = useThemeColors();

  const [width, setWidth] = useState(0);
  const [aspect, setAspect] = useState(DEFAULT_ASPECT);
  const layout = useMemo(
    () => documentLayout(width, aspect, pageCount),
    [width, aspect, pageCount],
  );
  const density = PixelRatio.get();
  const fitRung = useMemo(
    () => pageImageWidth(layout.pageWidth, 1, density),
    [layout.pageWidth, density],
  );

  // Where the reader is looking. Three numbers on the UI thread; the only
  // state the gestures touch.
  const scale = useSharedValue(1);
  const tx = useSharedValue(0);
  const ty = useSharedValue(0);
  const [view, setView] = useState<ReaderView>({ first: 0, last: -1, rung: fitRung });

  const transform = useDerivedValue(() => [
    { translateX: tx.get() },
    { translateY: ty.get() },
    { scale: scale.get() },
  ]);
  // Page chrome that should not grow with the page: a 4pt corner is 4pt at
  // every zoom, which is what makes it read as a sheet of paper rather than
  // a picture of one.
  const radius = useDerivedValue(() => PAGE_RADIUS / scale.get());

  // React is told which pages to fetch and how sharply -- and nothing else.
  // Both are quantised, so this fires a few times a gesture.
  useAnimatedReaction(
    () => {
      const current = { scale: scale.get(), tx: tx.get(), ty: ty.get() };
      const range = visibleRange(current, layout, height);
      return {
        first: range.first,
        last: range.last,
        rung: pageImageWidth(layout.pageWidth, current.scale, density),
      };
    },
    (next, previous) => {
      if (
        previous !== null &&
        next.first === previous.first &&
        next.last === previous.last &&
        next.rung === previous.rung
      ) {
        return;
      }
      runOnJS(setView)(next);
    },
    // Reanimated 4 ignores this on native and says so in the console
    // ("Dependencies should only be used on the web"). It stays because the
    // suite's hand-written Reanimated mock keys its effect off it, and is
    // what makes the reaction run again once `onLayout` has given the reader
    // a width -- without it no page renders at all and nine tests fail. A
    // faithful mock would have to carry the previous value too, since the
    // guard above leans on it to stop; the warning is the cheaper of the two.
    [layout, height, density],
  );

  // A viewport that changes under a zoomed reader -- a fold opening, a
  // rotation, or the first page's image correcting the page's shape -- can
  // leave the transform outside the document it is looking at. Put it back
  // inside rather than wait for the next gesture to notice.
  useEffect(() => {
    const next = clampTransform(
      { scale: scale.get(), tx: tx.get(), ty: ty.get() },
      layout,
      width,
      height,
    );
    scale.set(next.scale);
    tx.set(next.tx);
    ty.set(next.ty);
  }, [layout, width, height, scale, tx, ty]);

  // The header the images are fetched with. react-query's structural
  // sharing hands back the same object while the token is unchanged, so
  // this does not disturb anything that depends on it.
  const { data: token } = useQuery({
    queryKey: ["api-auth-headers"],
    queryFn: () => getApiClient().authHeaders(),
    staleTime: AUTH_HEADER_STALE_MS,
    refetchInterval: AUTH_HEADER_STALE_MS,
  });
  // An empty object means there was no token to be had: treat that as "not
  // yet" rather than fetching a page image that will 401.
  const headers = token && Object.keys(token).length > 0 ? token : undefined;

  /** The pages to draw, 1-based as the API numbers them. */
  const pages = useMemo(() => {
    const list: number[] = [];
    for (let page = view.first; page <= view.last; page += 1) list.push(page + 1);
    return list;
  }, [view.first, view.last]);

  const sources = useMemo(() => {
    const client = getApiClient();
    return pages.map((page) => ({
      page,
      sharp: client.pageImageUrl(documentId, page, view.rung),
      fit: client.pageImageUrl(documentId, page, fitRung),
    }));
  }, [pages, documentId, view.rung, fitRung]);

  const images = usePageImages(
    useMemo(
      () => sources.flatMap(({ sharp, fit }) => (sharp === fit ? [fit] : [fit, sharp])),
      [sources],
    ),
    headers,
  );

  const marking = tool?.type === "highlight";
  const words = useQueries({
    queries: pages.map((page) => ({
      queryKey: ["page-words", documentId, page],
      queryFn: () => getApiClient().getPageWords(documentId, page),
      enabled: marking,
      // A page's words do not change; the lecture PDF is immutable.
      staleTime: Infinity,
    })),
  });

  const ink = useQueries({
    queries: pages.map((page) => ({
      queryKey: ["page-ink", documentId, page],
      queryFn: () => getApiClient().getPageInk(documentId, page),
      // This client is the only writer of a page's ink -- it is per user and
      // per page, and nothing else touches it -- so a refetch can only return
      // what is already on screen, or something older than a save in flight.
      // Under the default staleTime of 0, every page that left the window and
      // came back refetched, and an answer that landed mid-save put the page
      // back to before it: the flash. `gcTime` still evicts a page left alone
      // for five minutes, which is the one case worth re-reading.
      staleTime: Infinity,
    })),
  });

  const pinch = Gesture.Pinch().onChange((event) => {
    // Scaled about where the fingers are *now*, by how much they moved
    // since the last event. Incremental, so this composes with the pan
    // below without either having to know about the other -- and so a
    // first event with a focal point Android has not worked out yet costs
    // one frame instead of the whole gesture (which is what anchoring on
    // the gesture's start used to do).
    const next = zoomAbout(
      { scale: scale.get(), tx: tx.get(), ty: ty.get() },
      event.focalX,
      event.focalY,
      scale.get() * event.scaleChange,
      layout,
      width,
      height,
    );
    scale.set(next.scale);
    tx.set(next.tx);
    ty.set(next.ty);
  });

  const pan = Gesture.Pan()
    .onChange((event) => {
      const next = clampTransform(
        { scale: scale.get(), tx: tx.get() + event.changeX, ty: ty.get() + event.changeY },
        layout,
        width,
        height,
      );
      tx.set(next.tx);
      ty.set(next.ty);
    })
    .onEnd((event) => {
      // The same limits a drag was held to, so momentum cannot carry the
      // reader somewhere a finger could not.
      const bounds = offsetBounds(layout, scale.get(), width, height);
      ty.set(
        withDecay({
          velocity: event.velocityY,
          clamp: [bounds.minTy, bounds.maxTy],
          rubberBandEffect: true,
        }),
      );
      tx.set(
        withDecay({
          velocity: event.velocityX,
          clamp: [bounds.minTx, bounds.maxTx],
          rubberBandEffect: true,
        }),
      );
    });

  const doubleTap = Gesture.Tap()
    .numberOfTaps(2)
    .onEnd((event) => {
      // Still worth having with a pinch this good: Android's
      // ScaleGestureDetector abandons a pinch once the fingers come within
      // about 27mm, so pinching back *out* to fit-width is fiddly in a way
      // spreading them is not.
      const next = zoomAbout(
        { scale: scale.get(), tx: tx.get(), ty: ty.get() },
        event.x,
        event.y,
        doubleTapZoom(scale.get()),
        layout,
        width,
        height,
      );
      scale.set(withTiming(next.scale, { duration: ZOOM_MS }));
      tx.set(withTiming(next.tx, { duration: ZOOM_MS }));
      ty.set(withTiming(next.ty, { duration: ZOOM_MS }));
    });

  const queryClient = useQueryClient();
  const inkTool = tool?.type === "pen" || tool?.type === "eraser";
  const penColor = tool?.type === "pen" ? tool.color : "#1D1F23";
  const penWidth = tool?.type === "pen" ? STROKE_WIDTH * PEN_SIZE_SCALE[tool.size] : STROKE_WIDTH;
  // How far the eraser reaches, scaled by its size the way the nib above is.
  // `medium` is exactly the radius the eraser had before it had sizes.
  const eraserRadius =
    tool?.type === "eraser" ? ERASER_RADIUS * PEN_SIZE_SCALE[tool.size] : ERASER_RADIUS;

  // The stroke being drawn: the page it started on, and its points so far
  // in that page's units. Both on the UI thread, so the line follows the
  // finger at the display's rate without React hearing about it.
  const strokePage = useSharedValue(-1);
  const strokePoints = useSharedValue<StrokePoint[]>([]);
  const erased = useSharedValue(false);
  /** Where the eraser last actually asked the page a question. */
  const lastErase = useSharedValue({ x: 0, y: 0 });
  // Which stroke the two values above are holding, counted up as each one
  // starts. The JS side clears them once it has stored the stroke it was
  // handed, and this is how it knows it is clearing that stroke rather than a
  // second one begun while it was storing the first.
  const liveStroke = useSharedValue(0);

  const inkKey = useCallback((page: number) => ["page-ink", documentId, page], [documentId]);

  /**
   * Stores a page, after anything already going out for it.
   *
   * The server's answer is deliberately *not* written back. It did repair one
   * race -- a page that left the window and came back mid-save refetched and
   * got the state from before it -- but the ink query no longer refetches on
   * its own (staleTime above), so there is nothing left to repair, and a
   * second writer to the same key is a second thing that can land out of
   * order. What is on screen was written before the request went out and is
   * already the newest state there is.
   */
  const saveInk = useCallback(
    (page: number, ink: LessonPageInk) =>
      void saveInkInOrder(
        `${documentId}:${page}`,
        ink,
        (next) =>
          getApiClient().updatePageInk(documentId, page, {
            strokes: next.strokes,
            highlights: next.highlights,
          }),
        // A save that fails has to take the change off the screen again, or
        // the mark sits there looking stored and is gone the next time the
        // lesson is opened. Refetching is how the page gets back to the truth.
        () => {
          void queryClient.invalidateQueries({ queryKey: inkKey(page) });
          onSaveError?.();
        },
      ),
    [documentId, inkKey, onSaveError, queryClient],
  );

  /**
   * A page's ink as it stands, or `undefined` for a page whose ink has not
   * arrived yet -- which is **not** the same as a page with no ink, and the
   * difference matters: a change saved against an empty page replaces
   * whatever is stored for it. An edit waits for it rather than guessing
   * (`editPage`); the eraser, which has a gesture's worth of state of its own,
   * stands down instead.
   */
  const read = useCallback(
    (page: number) => queryClient.getQueryData<LessonPageInk>(inkKey(page)),
    [inkKey, queryClient],
  );

  /** Shown at once, saved behind it. Every change to ink goes through here. */
  const write = useCallback(
    (page: number, ink: LessonPageInk) => {
      queryClient.setQueryData(inkKey(page), ink);
      saveInk(page, ink);
    },
    [inkKey, queryClient, saveInk],
  );

  // One stack for the reader, each step naming its page -- the web's design
  // (ink doc §6.4). A stack per page would undo the wrong page's last
  // change as soon as somebody had scrolled.
  const undoStack = useRef<UndoStep[]>([]);

  /** Every change to a page goes through here, which is what makes it
   * undoable without each kind of edit knowing how to reverse itself. */
  const edit = useCallback(
    (page: number, before: LessonPageInk, after: LessonPageInk) => {
      undoStack.current = pushUndo(undoStack.current, { page, before });
      onUndoChange?.(true);
      write(page, after);
    },
    [onUndoChange, write],
  );

  /**
   * The same, for an edit that is simply "this page, changed" -- which is
   * every edit except the eraser's, whose before is from earlier in the
   * gesture. The guard lives here so no edit can forget it.
   */
  const editPage = useCallback(
    async (page: number, change: (ink: LessonPageInk) => LessonPageInk) => {
      // A page whose ink has not landed is not a page with no ink, and a
      // change saved against an empty page replaces whatever is stored. This
      // used to refuse and report, which threw away the stroke the finger had
      // just finished -- the gesture clears its live points on finalize
      // either way, so there was nothing left to retry from. Waiting for the
      // GET costs a moment on the one page somebody draws on the instant it
      // scrolls in, and keeps the mark.
      if (!read(page)) {
        try {
          await queryClient.ensureQueryData({
            queryKey: inkKey(page),
            queryFn: () => getApiClient().getPageInk(documentId, page),
          });
        } catch {
          onSaveError?.();
          return false;
        }
      }
      // Read again rather than use what the fetch returned: another stroke
      // finished while this one waited would otherwise be computed away,
      // since every change is worked out from a whole page.
      const before = read(page);
      if (!before) {
        onSaveError?.();
        return false;
      }
      edit(page, before, change(before));
      // Stored, and so written to the cache -- which is what tells a caller
      // that React has been given something to draw, and that a render is
      // coming. `addStroke` waits for it.
      return true;
    },
    [documentId, edit, inkKey, onSaveError, queryClient, read],
  );

  const undo = useCallback(() => {
    const last = undoStack.current.pop();
    onUndoChange?.(undoStack.current.length > 0);
    if (!last) return false;
    write(last.page, last.before);
    return true;
  }, [onUndoChange, write]);

  useImperativeHandle(ref, () => ({ undo }), [undo]);

  // Leaving the reader -- a tab switch, the text view, the screen itself --
  // takes the stack with it, so the notch must stop offering a step back
  // into a reader that is no longer there.
  useEffect(() => () => onUndoChange?.(false), [onUndoChange]);

  /** Takes the finished line off the UI thread -- but only if it is still the
   * line that was handed over. A second stroke begun while this one was being
   * stored has taken these values for itself, and clearing them would rub it
   * out. */
  const clearLive = useCallback(
    (id: number) => {
      if (liveStroke.get() !== id) return;
      strokePage.set(-1);
      strokePoints.set([]);
    },
    [liveStroke, strokePage, strokePoints],
  );

  // Every timer still waiting to let a stored stroke's live line go, so that
  // leaving the reader does not leave one running.
  const handovers = useRef(new Set<ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = handovers.current;
    return () => {
      for (const timer of timers) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  // A finished stroke. `onEnd` hands it over and `onFinalize` leaves the live
  // line standing on purpose, because clearing it there runs on the UI thread
  // frames before `runOnJS` arrives here: the stroke blinked out and came
  // back, and on a page still waiting for its ink it stayed gone for the
  // whole of the GET `editPage` sits through. Web has no such gap, both
  // halves of that swap being one React commit there.
  const addStroke = useCallback(
    (page: number, points: StrokePoint[], color: string, width: number, id: number) => {
      if (page < 0 || points.length < 2) {
        clearLive(id);
        return;
      }
      void (async () => {
        let stored = false;
        try {
          stored = await editPage(page + 1, (ink) => ({
            ...ink,
            strokes: [...ink.strokes, { color, width, points }],
          }));
        } catch {
          stored = false;
        }
        // Refused: nothing is coming to be drawn in its place, so there is
        // nothing to wait for. `onSaveError` reports it rather than leaving it
        // on screen looking as though it were saved.
        if (!stored) {
          clearLive(id);
        } else {
          // Stored, so a render is on its way. The live line goes once it has
          // certainly been drawn over -- and a timer is what makes that
          // certain, because it runs on the JS thread and therefore *cannot*
          // run before the React work `setQueryData` has already queued ahead
          // of it. A frame callback can: it is the UI thread's clock, not
          // this queue's, which is how the last two attempts at this still
          // left a gap.
          //
          // So the only unknown left is commit-to-paint, and the wait is
          // deliberately far longer than that rather than exactly it. The
          // cost of waiting too long is the stroke drawn twice, in the same
          // place and the same colour, which is invisible; the cost of too
          // short is the flicker. There is no API that reports "painted", so
          // generosity is the whole technique here.
          const timer = setTimeout(() => {
            handovers.current.delete(timer);
            clearLive(id);
          }, LIVE_HANDOVER_MS);
          handovers.current.add(timer);
        }
      })();
    },
    [clearLive, editPage],
  );

  // Erasing shows its work as the finger moves and saves once, when it
  // lifts: a stroke erased in pieces is one edit, not twenty.
  const eraseAt = useCallback(
    (page: number, x: number, y: number) => {
      const key = inkKey(page + 1);
      const ink = queryClient.getQueryData<LessonPageInk>(key);
      if (!ink) return;
      const strokes = eraseStrokesAtPoint(ink.strokes, { x, y }, eraserRadius);
      // The eraser takes marks with it, as it always has, and reaches as far
      // over them as it does over ink.
      const kept = ink.highlights.filter((one) => !hitsHighlight(one, { x, y }, eraserRadius));
      // The same array back when nothing was rubbed out of it, for the reason
      // the strokes come back the same: a fresh array redraws marks that did
      // not change.
      const highlights = kept.length === ink.highlights.length ? ink.highlights : kept;
      // Identity, not arithmetic: `eraseStrokesAtPoint` hands back the array it
      // was given when it rubbed nothing out. This used to total up every point
      // on the page twice over to answer the same question, once per touch
      // event, on top of the pass the eraser itself had just made -- three
      // walks of the whole page per event, for an event that usually changes
      // nothing at all.
      if (strokes === ink.strokes && highlights === ink.highlights) {
        return;
      }
      erased.set(true);
      queryClient.setQueryData(key, { strokes, highlights });
    },
    [erased, eraserRadius, inkKey, queryClient],
  );

  /** The page's ink when the eraser landed: one step back per gesture,
   * not per point rubbed out. */
  const eraseFrom = useRef<LessonPageInk | null>(null);

  const startErase = useCallback(
    (page: number, x: number, y: number) => {
      eraseFrom.current = read(page + 1) ?? null;
      eraseAt(page, x, y);
    },
    [eraseAt, read],
  );

  const commitErase = useCallback(
    (page: number) => {
      const before = eraseFrom.current;
      eraseFrom.current = null;
      if (page < 0 || !erased.get() || !before) return;
      erased.set(false);
      const after = read(page + 1);
      if (after) edit(page + 1, before, after);
    },
    [edit, erased, read],
  );

  const draw = Gesture.Pan()
    // With a tool in hand a one-finger drag belongs to the tool; two
    // fingers are still a zoom, because maxPointers lets this stand down.
    .enabled(inkTool)
    .maxPointers(1)
    // A pen starts marking the instant it touches down, not after it has
    // moved far enough to prove it is not a scroll.
    .minDistance(0)
    // The eraser's snapshot lives in a ref: it is taken when the finger
    // lands and read when it lifts, across the re-renders the preview
    // causes in between.
    // eslint-disable-next-line react-hooks/refs
    .onStart((event) => {
      const at = pointToPage(
        event.x,
        event.y,
        { scale: scale.get(), tx: tx.get(), ty: ty.get() },
        layout,
      );
      strokePage.set(at.page);
      liveStroke.set(liveStroke.get() + 1);
      if (tool?.type === "eraser") {
        erased.set(false);
        // The eraser does not draw a live line, and a pen stroke still being
        // stored has left its points here: `strokePage` above has just been
        // moved to where the eraser landed, so leaving them would redraw that
        // line on this page until the stroke's continuation cleared them.
        strokePoints.set([]);
        lastErase.set({ x: at.u, y: at.v });
        runOnJS(startErase)(at.page, at.u, at.v);
        return;
      }
      strokePoints.set([{ x: at.u, y: at.v }]);
    })
    .onUpdate((event) => {
      const page = strokePage.get();
      if (page < 0) return;
      // Mapped onto the page the stroke *started* on, so drawing off the
      // bottom of one page keeps writing on it instead of jumping to the
      // top of the next.
      const on = pointOnPage(
        event.x,
        event.y,
        page,
        { scale: scale.get(), tx: tx.get(), ty: ty.get() },
        layout,
      );
      if (tool?.type === "eraser") {
        // Asking costs a pass over every point on the page, so don't ask again
        // until the eraser has moved far enough to be over ink it has not
        // already considered -- a quarter of its own radius. A finger reports
        // dozens of events across a few points of travel, and all but the
        // first of them were finding exactly what the one before found.
        const last = lastErase.get();
        const dx = on.x - last.x;
        const dy = on.y - last.y;
        // A quarter of the radius it actually has, not of the one it used to
        // have: a thick eraser covers new ink in longer strides, and asking at
        // the thin eraser's interval would be asking four times too often.
        const step = eraserRadius / 4;
        if (dx * dx + dy * dy < step * step) return;
        lastErase.set({ x: on.x, y: on.y });
        runOnJS(eraseAt)(page, on.x, on.y);
        return;
      }
      strokePoints.modify((points) => {
        points.push({ x: on.x, y: on.y });
        return points;
      });
    })
    // The eraser's snapshot lives in a ref: it is taken when the finger
    // lands and read when it lifts, across the re-renders the preview
    // causes in between.
    // eslint-disable-next-line react-hooks/refs
    .onEnd(() => {
      const page = strokePage.get();
      if (tool?.type === "eraser") {
        runOnJS(commitErase)(page);
        return;
      }
      runOnJS(addStroke)(page, strokePoints.get(), penColor, penWidth, liveStroke.get());
    })
    .onFinalize((_event, success) => {
      // A pen stroke that finished is cleared by `addStroke` instead, once
      // what it drew is in the cache to replace it. Everything else is
      // cleared here, so nothing is left half-drawn: the eraser, which shows
      // its work as it goes and has nothing waiting on a round trip, and a
      // stroke cancelled by a system gesture or by the screen being left,
      // which is never handed over at all.
      if (success && tool?.type !== "eraser") return;
      strokePage.set(-1);
      strokePoints.set([]);
    });

  // What the finger has covered so far, as the rectangles that will be
  // stored. Rectangles rather than word indexes, so drawing the preview
  // needs nothing but this -- the letters themselves are worked out once,
  // when a mark begins, and held for the drag.
  const [preview, setPreview] = useState<{ page: number; rects: PageHighlight["rects"] } | null>(
    null,
  );
  const marked = useRef<{ page: number; letters: PageWord[]; from: number; to: number } | null>(
    null,
  );

  const mark = Gesture.Pan()
    .enabled(marking)
    .maxPointers(1)
    // Hold, then drag, as in the text view: a drag that starts straight
    // away is a scroll, and this gesture never gets to activate. One call
    // for what the scrolling reader needed a timer and a slop radius for.
    .activateAfterLongPress(MARK_HOLD_MS)
    // Nothing here animates, and all of it reads React's data, so it runs
    // where that data lives rather than hopping per frame.
    .runOnJS(true)
    // The selection lives in a ref because a drag re-renders this
    // component -- each word covered is a new preview -- and the gesture
    // in flight has to keep reading the same one.
    // eslint-disable-next-line react-hooks/refs
    .onStart((event) => {
      const at = pointToPage(
        event.x,
        event.y,
        { scale: scale.get(), tx: tx.get(), ty: ty.get() },
        layout,
      );
      const index = pages.indexOf(at.page + 1);
      const page = words[index]?.data;
      const letters = page ? lettersOfWords(page.words) : [];
      if (letters.length === 0) {
        Alert.alert(t("lesson.pdfView.noTextTitle"), t("lesson.pdfView.noTextScan"));
        return;
      }
      const word = wordAt(letters, at.u, at.v);
      if (word === null) return;
      marked.current = { page: at.page, letters, from: word, to: word };
      setPreview({ page: at.page, rects: rectsForWords([letters[word]!]) });
    })
    // The selection lives in a ref because a drag re-renders this
    // component -- each word covered is a new preview -- and the gesture
    // in flight has to keep reading the same one.
    // eslint-disable-next-line react-hooks/refs
    .onUpdate((event) => {
      const held = marked.current;
      if (!held) return;
      const on = pointOnPage(
        event.x,
        event.y,
        held.page,
        { scale: scale.get(), tx: tx.get(), ty: ty.get() },
        layout,
      );
      const word = wordAt(held.letters, on.x, on.y);
      if (word === null || word === held.to) return;
      held.to = word;
      setPreview({
        page: held.page,
        rects: rectsForWords(runOf(held.letters, held.from, held.to)),
      });
    })
    // The selection lives in a ref because a drag re-renders this
    // component -- each word covered is a new preview -- and the gesture
    // in flight has to keep reading the same one.
    // eslint-disable-next-line react-hooks/refs
    .onEnd(() => {
      const held = marked.current;
      if (!held || tool?.type !== "highlight") return;
      const rects = rectsForWords(runOf(held.letters, held.from, held.to));
      // Cut out of the marks already there before adding this one: the
      // fills are translucent, so two left on top of each other mix into a
      // colour that is in no swatch instead of replacing one another.
      void editPage(held.page + 1, (ink) => ({
        ...ink,
        highlights: [...clearHighlightRects(ink.highlights, rects), { color: tool.color, rects }],
      }));
    })
    // The selection lives in a ref because a drag re-renders this
    // component -- each word covered is a new preview -- and the gesture
    // in flight has to keep reading the same one.
    // eslint-disable-next-line react-hooks/refs
    .onFinalize(() => {
      marked.current = null;
      setPreview(null);
    });

  // A race rather than a priority order: each of these activates on
  // something the others do not, so none of them has to wait for another
  // to fail first. Waiting is what makes a pen feel late.
  const gesture = Gesture.Simultaneous(pinch, Gesture.Race(draw, mark, doubleTap, pan));

  /** Page-local, so the same rectangle clips every page -- and the stroke
   * being drawn on one, which is what keeps ink off the gap below it. */
  const pageClip = useMemo(
    () => ({ x: 0, y: 0, width: layout.contentWidth, height: layout.pageHeight }),
    [layout.contentWidth, layout.pageHeight],
  );
  const liveTransform = useDerivedValue(() => [
    { translateY: pageTop(Math.max(0, strokePage.get()), layout) },
  ]);
  const livePath = useDerivedValue(() => {
    const points = strokePoints.get();
    if (strokePage.get() < 0 || points.length === 0) return "";
    return inkPathData({ color: penColor, width: penWidth, points }, layout);
  });

  // How tall a page is, from the first image that arrives -- whichever page
  // it belongs to, and deliberately not page 1. The scrolling reader keyed
  // this to page 1 and a reader that opened part-way into a book never
  // mounted it, so the whole column stayed A4 for ever; that was a review
  // finding there and it is the same mistake here.
  //
  // Taken once. A document is laid out from one aspect, and changing it
  // later moves every page under the reader.
  const measured = useMemo(() => {
    for (const { sharp, fit } of sources) {
      const image = images.get(sharp) ?? images.get(fit);
      if (image && image.width() > 0) return image.height() / image.width();
    }
    return null;
  }, [sources, images]);
  if (measured !== null && aspect === DEFAULT_ASPECT && measured !== aspect) setAspect(measured);

  // The accessibility tree the canvas cannot provide: one node per page,
  // laid out in document space and carried by the same transform, so it
  // costs no React work per frame and stays where the page is.
  const overlay = useAnimatedStyle(() => ({
    transform: [{ translateX: tx.get() }, { translateY: ty.get() }, { scale: scale.get() }],
  }));

  return (
    <GestureDetector gesture={gesture}>
      <View
        testID="pdf-reader"
        style={[styles.viewport, { height }]}
        onLayout={(event: LayoutChangeEvent) => setWidth(event.nativeEvent.layout.width)}
      >
        {width > 0 && (
          <Canvas style={{ width, height }}>
            <Group transform={transform}>
              {sources.map(({ page, sharp, fit }, index) => {
                const image = images.get(sharp) ?? images.get(fit);
                const page_ = ink[index]?.data;
                return (
                  <Group
                    key={page}
                    transform={[{ translateY: pageTop(page - 1, layout) }]}
                    clip={pageClip}
                  >
                    {/* The writing margins, tinted only while there is
                        something to write with: a faint panel beside every
                        page of a 400-page book is noise, but the moment the
                        pen comes out it is the only thing that says you can
                        write here. */}
                    {inkTool && (
                      <>
                        <RoundedRect
                          x={0}
                          y={0}
                          width={layout.marginWidth}
                          height={layout.pageHeight}
                          r={radius}
                          color={colors.muted}
                        />
                        <RoundedRect
                          x={layout.marginWidth + layout.pageWidth}
                          y={0}
                          width={layout.marginWidth}
                          height={layout.pageHeight}
                          r={radius}
                          color={colors.muted}
                        />
                      </>
                    )}
                    <RoundedRect
                      x={layout.marginWidth}
                      y={0}
                      width={layout.pageWidth}
                      height={layout.pageHeight}
                      r={radius}
                      color="#FFFFFF"
                    />
                    {image && (
                      <SkiaImage
                        image={image}
                        x={layout.marginWidth}
                        y={0}
                        width={layout.pageWidth}
                        height={layout.pageHeight}
                        fit="fill"
                      />
                    )}
                    {page_?.highlights.flatMap((highlight, h) =>
                      highlight.rects.map(([x0, y0, x1, y1], r) => (
                        <RoundedRect
                          key={`${h}-${r}`}
                          x={layout.marginWidth + x0 * layout.pageWidth}
                          y={y0 * layout.pageHeight}
                          width={(x1 - x0) * layout.pageWidth}
                          height={(y1 - y0) * layout.pageHeight}
                          r={0}
                          color={colors[`highlight${highlightIndex(highlight.color)}`]}
                        />
                      )),
                    )}
                    {/* The run being dragged, in the neutral selection tint
                        the scrolling reader and the text view both use --
                        not the highlighter's own colour. `tool.color` is a
                        colour *name* here ("green"), which is what the
                        stored mark is keyed by, so drawing with it directly
                        would be both the wrong value and the wrong design:
                        a selection is a selection until it is committed. */}
                    {preview?.page === page - 1 &&
                      preview.rects.map(([x0, y0, x1, y1], r) => (
                        <RoundedRect
                          key={`preview-${r}`}
                          x={layout.marginWidth + x0 * layout.pageWidth}
                          y={y0 * layout.pageHeight}
                          width={(x1 - x0) * layout.pageWidth}
                          height={(y1 - y0) * layout.pageHeight}
                          r={0}
                          color={pageColors.noteSelection}
                        />
                      ))}
                    {page_?.strokes.map((stroke, index_) => (
                      <InkStroke key={index_} stroke={stroke} layout={layout} />
                    ))}
                  </Group>
                );
              })}

              {/* The stroke under the finger, drawn above the pages and
                  clipped to the one it belongs to. Built on the UI thread
                  from the same arithmetic as a stored stroke, so it does
                  not move when it becomes one -- and mounted only with a
                  tool in hand, so reading costs nothing. */}
              {inkTool && (
                <Group transform={liveTransform} clip={pageClip}>
                  <Path
                    path={livePath}
                    color={penColor}
                    style="stroke"
                    strokeWidth={inkStrokeWidth(penWidth, layout)}
                    strokeCap="round"
                    strokeJoin="round"
                  />
                </Group>
              )}
            </Group>
          </Canvas>
        )}

        <Animated.View style={[styles.overlay, overlay]} pointerEvents="none">
          {(width > 0 ? sources : []).map(({ page }) => (
            <View
              key={page}
              testID={`pdf-page-${page}`}
              accessible
              accessibilityLabel={t("lesson.pdfView.page", { number: page })}
              style={{
                position: "absolute",
                left: layout.marginWidth,
                top: pageTop(page - 1, layout),
                width: layout.pageWidth,
                height: layout.pageHeight,
              }}
            />
          ))}
        </Animated.View>
      </View>
    </GestureDetector>
  );
}

const useStyles = makeStyles((colors) => ({
  viewport: {
    width: "100%",
    overflow: "hidden",
    backgroundColor: colors.background,
  },
  // Laid out in document space and moved by the reader's own transform,
  // which on a plain view means saying where the origin is: RN scales about
  // a view's centre, Skia about its origin.
  overlay: {
    position: "absolute",
    left: 0,
    top: 0,
    transformOrigin: "0 0",
  },
}));
