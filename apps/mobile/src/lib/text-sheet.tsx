import type { LessonTextInk, StrokePoint, TextStroke } from "@lp/contracts";
import {
  anchorStroke,
  PEN_SIZE_SCALE,
  placeStroke,
  SHEET_ERASER_RADIUS,
  SHEET_GUTTER,
  SHEET_PEN_WIDTH,
  SHEET_TYPE,
  SHEET_WIDTH,
  sheetScale,
  sheetStrokeHit,
  type PenSize,
  type SheetBlock as SheetBlockTop,
} from "@lp/ui";
import { Canvas, Path } from "@shopify/react-native-skia";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  createContext,
  useCallback,
  useContext,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { StyleSheet, View, type GestureResponderEvent } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { letterAtPoint, type TextLine } from "@/lib/text-letters";

/**
 * The lesson's Text view as a fixed sheet, on the phone
 * (docs/architecture/text-sheet.md).
 *
 * The web lays the sheet out at `SHEET_WIDTH` and scales it with a
 * transform. Here every size on the sheet -- type, line height, spacing,
 * width -- is multiplied by the scale instead, which breaks the lines in
 * the same places (layout is proportional) and keeps the type crisp, where
 * a scaled view would magnify a bitmap. Positions are divided back by the
 * scale to get sheet units, which is what the ink is stored in.
 */

const SheetContext = createContext<{
  scale: number;
  reportTop: (index: number, y: number) => void;
  reportLines: (index: number, lines: TextLine[]) => void;
} | null>(null);

/** The sheet's scale, or null outside a sheet (the Review tab, which keeps
 * its own text size). */
export function useSheetScale(): number | null {
  return useContext(SheetContext)?.scale ?? null;
}

/** For a paragraph on the sheet to hand over its measured lines, which the
 * eraser needs to find the letters under its path. */
export function useReportLines(index: number): ((lines: TextLine[]) => void) | undefined {
  const sheet = useContext(SheetContext);
  return useMemo(
    () => (sheet ? (lines: TextLine[]) => sheet.reportLines(index, lines) : undefined),
    [sheet, index],
  );
}

/** Body type on the sheet, at its scale. */
export function sheetBody(scale: number) {
  return { fontSize: SHEET_TYPE.bodySize * scale, lineHeight: SHEET_TYPE.bodyLine * scale };
}

/** A heading on the sheet: the first block has no rule or space above it. */
export function sheetHeading(scale: number, first: boolean) {
  return {
    fontSize: SHEET_TYPE.headingSize * scale,
    lineHeight: SHEET_TYPE.headingLine * scale,
    marginTop: first ? 0 : SHEET_TYPE.headingGapAbove * scale,
    paddingTop: first ? 0 : SHEET_TYPE.headingPadTop * scale,
    borderTopWidth: first ? 0 : 1,
  };
}

/** One block of the lesson on the sheet; it reports where it sits. */
export function SheetBlock({
  index,
  kind,
  onLayoutY,
  children,
}: {
  index: number;
  kind: "paragraph" | "heading" | "image";
  /** Where the block sits on the sheet, in screen units. */
  onLayoutY?: (y: number) => void;
  children: ReactNode;
}) {
  const sheet = useContext(SheetContext);
  const scale = sheet?.scale ?? 1;
  const gap =
    kind === "heading"
      ? SHEET_TYPE.headingGapBelow
      : kind === "image"
        ? SHEET_TYPE.imageGap
        : SHEET_TYPE.paragraphGap;
  return (
    <View
      testID={`sheet-block-${index}`}
      style={{ marginBottom: gap * scale }}
      onLayout={(event) => {
        sheet?.reportTop(index, event.nativeEvent.layout.y);
        onLayoutY?.(event.nativeEvent.layout.y);
      }}
    >
      {children}
    </View>
  );
}

export type SheetInkTool =
  { kind: "pen"; color: string; size: PenSize } | { kind: "eraser"; size: PenSize };

const ZOOM_MIN = 75;
const ZOOM_MAX = 200;

/** Ink path data in screen units, for Skia. */
function pathData(points: StrokePoint[], scale: number): string {
  if (points.length === 0) return "";
  let data = "";
  points.forEach((point, index) => {
    data += `${index === 0 ? "M" : " L"}${point.x * scale},${point.y * scale}`;
  });
  // A dot is a stroke that goes nowhere; give it a length so it is drawn.
  if (points.length === 1) data += ` L${points[0]!.x * scale + 0.01},${points[0]!.y * scale}`;
  return data;
}

export function TextSheet({
  availableWidth,
  strokes,
  inkTool,
  onStrokes,
  onEraseLetters,
  children,
}: {
  /** The width the sheet is fitted to. */
  availableWidth: number;
  strokes: TextStroke[];
  /** The pen or eraser, while in hand: touches draw instead of scrolling. */
  inkTool: SheetInkTool | null;
  onStrokes: (next: TextStroke[], before: TextStroke[]) => void;
  /** An eraser pass crossed these letters of a paragraph. */
  onEraseLetters?: (blockIndex: number, start: number, end: number) => void;
  children: ReactNode;
}) {
  // A pinch sets the zoom when the fingers lift: laying the whole lesson out
  // again on every frame of a pinch would stutter.
  const [zoom, setZoom] = useState(100);
  const scale = sheetScale(availableWidth, zoom);
  const [tops, setTops] = useState<ReadonlyMap<number, number>>(new Map());
  const topsRef = useRef(new Map<number, number>());
  const linesRef = useRef(new Map<number, TextLine[]>());
  const [height, setHeight] = useState(0);
  const gesture = useRef<{
    startX: number;
    startY: number;
    pageX: number;
    pageY: number;
    points: StrokePoint[];
    kept: TextStroke[];
    letters: Map<number, { start: number; end: number }>;
  } | null>(null);
  const [draft, setDraft] = useState<StrokePoint[] | null>(null);
  const [erasing, setErasing] = useState<TextStroke[] | null>(null);

  const reportTop = useCallback(
    (index: number, y: number) => {
      const top = y / scale;
      if (topsRef.current.get(index) === top) return;
      topsRef.current.set(index, top);
      setTops(new Map(topsRef.current));
    },
    [scale],
  );
  const reportLines = useCallback((index: number, lines: TextLine[]) => {
    linesRef.current.set(index, lines);
  }, []);
  const context = useMemo(
    () => ({ scale, reportTop, reportLines }),
    [scale, reportTop, reportLines],
  );

  const sorted: SheetBlockTop[] = useMemo(
    () => [...tops].map(([index, top]) => ({ index, top })).sort((a, b) => a.top - b.top),
    [tops],
  );
  const shown = erasing ?? strokes;
  const placed = useMemo(
    () => shown.map((stroke) => placeStroke(stroke, tops)).filter((s) => s !== null),
    [shown, tops],
  );

  const penWidth =
    inkTool?.kind === "pen" ? SHEET_PEN_WIDTH * PEN_SIZE_SCALE[inkTool.size] : SHEET_PEN_WIDTH;

  function eraseAt(base: TextStroke[], point: StrokePoint): TextStroke[] {
    const radius = SHEET_ERASER_RADIUS * PEN_SIZE_SCALE[inkTool?.size ?? "medium"];
    const next = base.filter((stroke) => {
      const at = placeStroke(stroke, tops);
      return !at || !sheetStrokeHit(at.points, at.width, point.x, point.y, radius);
    });
    return next.length === base.length ? base : next;
  }

  /** The letters under the eraser, per paragraph, widened as it moves. */
  function eraseLettersAt(point: StrokePoint) {
    const g = gesture.current;
    if (!g || !onEraseLetters) return;
    for (const block of sorted) {
      const lines = linesRef.current.get(block.index);
      if (!lines) continue;
      const letter = letterAtPoint(lines, point.x * scale, (point.y - block.top) * scale);
      if (!letter) continue;
      const seen = g.letters.get(block.index);
      g.letters.set(block.index, {
        start: Math.min(seen?.start ?? letter.start, letter.start),
        end: Math.max(seen?.end ?? letter.end, letter.end),
      });
    }
  }

  function pointOf(event: GestureResponderEvent): StrokePoint {
    const g = gesture.current!;
    // Moves are reported against whatever is under the finger, so the point
    // is tracked from where the touch started (as MarkableParagraph does).
    return {
      x: (g.startX + (event.nativeEvent.pageX - g.pageX)) / scale,
      y: (g.startY + (event.nativeEvent.pageY - g.pageY)) / scale,
      pressure: null,
    };
  }

  function begin(event: GestureResponderEvent) {
    const { locationX, locationY, pageX, pageY } = event.nativeEvent;
    gesture.current = {
      startX: locationX,
      startY: locationY,
      pageX,
      pageY,
      points: [],
      kept: strokes,
      letters: new Map(),
    };
    step(event);
  }

  function step(event: GestureResponderEvent) {
    const g = gesture.current;
    if (!g || !inkTool) return;
    const point = pointOf(event);
    if (inkTool.kind === "pen") {
      g.points.push(point);
      setDraft([...g.points]);
    } else {
      const next = eraseAt(g.kept, point);
      if (next !== g.kept) {
        g.kept = next;
        setErasing(next);
      }
      eraseLettersAt(point);
    }
  }

  function finish(commit: boolean) {
    const g = gesture.current;
    gesture.current = null;
    setDraft(null);
    setErasing(null);
    if (!g || !commit || !inkTool) return;
    if (inkTool.kind === "pen") {
      const stroke = anchorStroke(g.points, penWidth, inkTool.color, sorted);
      if (stroke) onStrokes([...strokes, stroke], strokes);
      return;
    }
    if (g.kept.length !== strokes.length) onStrokes(g.kept, strokes);
    for (const [blockIndex, range] of g.letters)
      onEraseLetters?.(blockIndex, range.start, range.end);
  }

  // Two fingers on the sheet: a pinch. Claimed in the capture phase, so
  // neither the scroll view nor a paragraph takes it; the zoom is set when
  // the fingers lift.
  const pinch = useRef<{ start: number; ratio: number } | null>(null);
  function spread(event: GestureResponderEvent): number | null {
    const [a, b] = event.nativeEvent.touches;
    if (!a || !b) return null;
    return Math.hypot(a.pageX - b.pageX, a.pageY - b.pageY);
  }
  const pinchHandlers = {
    onStartShouldSetResponderCapture: (event: GestureResponderEvent) =>
      event.nativeEvent.touches.length === 2,
    onMoveShouldSetResponderCapture: (event: GestureResponderEvent) =>
      event.nativeEvent.touches.length === 2,
    onResponderGrant: (event: GestureResponderEvent) => {
      const distance = spread(event);
      pinch.current = distance ? { start: distance, ratio: 1 } : null;
    },
    onResponderMove: (event: GestureResponderEvent) => {
      const distance = spread(event);
      if (!distance) return;
      if (!pinch.current) pinch.current = { start: distance, ratio: 1 };
      else pinch.current.ratio = distance / pinch.current.start;
    },
    onResponderRelease: () => {
      const ratio = pinch.current?.ratio ?? 1;
      pinch.current = null;
      if (Math.abs(ratio - 1) < 0.05) return;
      setZoom(
        (current) => Math.round(Math.min(ZOOM_MAX, Math.max(ZOOM_MIN, current * ratio)) / 5) * 5,
      );
    },
    onResponderTerminationRequest: () => false,
  };

  return (
    <SheetContext.Provider value={context}>
      <View
        testID="text-sheet"
        {...pinchHandlers}
        collapsable={false}
        style={{
          width: SHEET_WIDTH * scale,
          paddingRight: SHEET_GUTTER * scale,
          alignSelf: "center",
        }}
        onLayout={(event) => setHeight(event.nativeEvent.layout.height)}
      >
        {children}
        <Canvas
          pointerEvents="none"
          style={[styles.overlay, { width: SHEET_WIDTH * scale, height }]}
        >
          {placed.map((stroke, i) => (
            <Path
              key={i}
              path={pathData(stroke.points, scale)}
              color={stroke.color}
              style="stroke"
              strokeWidth={Math.max(1, stroke.width * scale)}
              strokeCap="round"
              strokeJoin="round"
            />
          ))}
          {draft && inkTool?.kind === "pen" && (
            <Path
              path={pathData(draft, scale)}
              color={inkTool.color}
              style="stroke"
              strokeWidth={Math.max(1, penWidth * scale)}
              strokeCap="round"
              strokeJoin="round"
            />
          )}
        </Canvas>
        {inkTool && (
          <View
            testID="text-ink-surface"
            style={styles.overlay}
            onStartShouldSetResponder={() => true}
            onMoveShouldSetResponder={() => true}
            onResponderTerminationRequest={() => false}
            onResponderGrant={begin}
            onResponderMove={step}
            onResponderRelease={() => finish(true)}
            onResponderTerminate={() => finish(false)}
          />
        )}
      </View>
    </SheetContext.Provider>
  );
}

const styles = StyleSheet.create({
  overlay: { position: "absolute", left: 0, top: 0, right: 0, bottom: 0 },
});

/**
 * The reader's ink on this lesson's Text sheet, and a save that replaces
 * it -- shown at once, saved in the order the edits were made.
 */
export function useTextInk(documentId: string, enabled: boolean, onSaveError: () => void) {
  const queryClient = useQueryClient();
  const queue = useRef<Promise<void>>(Promise.resolve());
  const { data } = useQuery({
    queryKey: ["text-ink", documentId],
    queryFn: () => getApiClient().getTextInk(documentId),
    enabled,
  });
  const save = useCallback(
    (strokes: TextStroke[]) => {
      const key = ["text-ink", documentId];
      queryClient.setQueryData<LessonTextInk>(key, { strokes });
      queue.current = queue.current.then(async () => {
        try {
          await getApiClient().updateTextInk(documentId, { strokes });
        } catch {
          onSaveError();
          void queryClient.invalidateQueries({ queryKey: key });
        }
      });
    },
    [documentId, queryClient, onSaveError],
  );
  return { strokes: data?.strokes ?? NO_STROKES, save };
}

const NO_STROKES: TextStroke[] = [];
