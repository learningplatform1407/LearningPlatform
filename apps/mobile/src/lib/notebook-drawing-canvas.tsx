import { HIGHLIGHT_COLOR_NAMES, PEN_SIZES, PEN_SIZE_SCALE, pageColors, type PenSize } from "@lp/ui";
import type { Stroke, StrokePoint } from "@lp/contracts";
import { useState } from "react";
import {
  Pressable,
  Text,
  View,
  type GestureResponderEvent,
  type LayoutChangeEvent,
} from "react-native";
import { Canvas, Path } from "@shopify/react-native-skia";
import Svg, { Polyline } from "react-native-svg";

import { radii, spacing } from "@/lib/theme";
import { makeStyles } from "@/lib/theme-context";
import { useI18n } from "@/lib/i18n";

// Every stroke's points are normalized to [0, 1] relative to this fixed
// aspect ratio so a drawing looks the same regardless of what size box it's
// rendered into — matches the same 4:3 box the web DrawingCanvas uses and
// the aspectRatio already used for extracted lesson images.
export const NOTEBOOK_CANVAS_ASPECT_RATIO = 4 / 3;

// Deliberately not named `value` — Reanimated's Babel plugin heuristically
// treats a `.value` member access inside a `style` prop as a SharedValue
// read and instruments it accordingly, which both pulls in the real
// worklets runtime (crashing under Jest, which has no native module to back
// it) and just isn't what's happening here.
// Graphite ink, then the design's five pen colours -- the same palette as
// the web notebook and the lesson's pen.
export const NOTEBOOK_PEN_COLORS = [
  { name: "graphite" as const, hex: "#1D1F23" },
  ...HIGHLIGHT_COLOR_NAMES.map((name, index) => ({ name, hex: pageColors.pens[index]! })),
];

// The medium nib; the chosen size scales it.
const STROKE_WIDTH = 0.006;

// Normalized [0,1] hit radius for the eraser -- a touch point within this
// distance of an existing stroke point removes it. Matches the web
// DrawingCanvas's ERASER_RADIUS so the two feel the same.
const ERASER_RADIUS = 0.02;

/** The x range, in stored units, that the canvas's width covers. The whole
 * surface by default; a PDF page with writing margins passes a wider span,
 * so ink beside the page keeps page coordinates (see pdf-lesson-view). */
export interface XSpan {
  from: number;
  to: number;
}

const FULL_SPAN: XSpan = { from: 0, to: 1 };

function strokePath(stroke: Stroke, width: number, height: number, span: XSpan): string {
  const scale = width / (span.to - span.from);
  return stroke.points
    .map(
      (point, index) =>
        `${index === 0 ? "M" : "L"}${(point.x - span.from) * scale},${point.y * height}`,
    )
    .join(" ");
}

// Removes every point within `radius` of `point` from every stroke, then
// splits each stroke's remaining points into separate strokes wherever a
// removal broke a run -- erasing the middle of a stroke yields two shorter
// strokes rather than one that jumps across the gap. A run of fewer than 2
// points is dropped (a single point can't render a line).
function eraseStrokesAtPoint(strokes: Stroke[], point: StrokePoint, radius: number): Stroke[] {
  const result: Stroke[] = [];
  for (const stroke of strokes) {
    let run: StrokePoint[] = [];
    for (const p of stroke.points) {
      const dx = p.x - point.x;
      const dy = p.y - point.y;
      const hit = dx * dx + dy * dy <= radius * radius;
      if (hit) {
        if (run.length >= 2) result.push({ ...stroke, points: run });
        run = [];
      } else {
        run.push(p);
      }
    }
    if (run.length >= 2) result.push({ ...stroke, points: run });
  }
  return result;
}

interface DrawingCanvasProps {
  strokes: Stroke[];
  onChange?: (strokes: Stroke[]) => void;
  readOnly?: boolean;
  /** Explicit pixel size, set by a parent that owns zoom (e.g. a PDF page
   * rendered at a live scale) so the overlay always matches the rendered
   * content exactly. When omitted, falls back to the fixed-aspect-ratio
   * onLayout sizing the standalone notebook drawing box uses. */
  width?: number;
  height?: number;
  /** Identifies which surface is being drawn on, for parents that reuse one
   * canvas across several (e.g. the pages of a PDF). Undo history and any
   * in-flight gesture are scoped to a single surface, so both are discarded
   * when this changes; pen colour and tool are user preferences and
   * survive. Without it, pressing Undo after a page turn pushed the
   * *previous* page's strokes onto the page now showing. */
  pageKey?: string | number;
  /** Set by a parent that owns the tools (the lesson's tool notch on a PDF
   * page): pen or eraser and the pen colour come from it, and the canvas's
   * own toolbar is hidden. */
  tool?: "pen" | "eraser";
  penColor?: string;
  penSize?: PenSize;
  /** Each point the eraser passes over, for a parent that erases more than
   * strokes there (a PDF page's highlights). */
  onErasePoint?: (point: StrokePoint) => void;
  /** The x range this canvas's width covers, in stored units. Defaults to
   * the whole surface; a PDF page with writing margins widens it so a
   * stroke in a margin is stored at an x outside [0, 1]. */
  xSpan?: XSpan;
  /** After a finished draw or erase gesture, once `onChange` has run. */
  onGestureEnd?: () => void;
}

export function DrawingCanvas({
  strokes,
  onChange,
  readOnly = false,
  width,
  height,
  pageKey,
  tool: toolProp,
  penColor,
  penSize: penSizeProp,
  onErasePoint,
  onGestureEnd,
  xSpan = FULL_SPAN,
}: DrawingCanvasProps) {
  const { t } = useI18n();
  const styles = useStyles();
  const explicitSize = width !== undefined && height !== undefined;
  const [autoSize, setAutoSize] = useState({ width: 0, height: 0 });
  const size = explicitSize ? { width, height } : autoSize;
  const [ownColor, setColor] = useState<string>(NOTEBOOK_PEN_COLORS[0]!.hex);
  const [ownTool, setTool] = useState<"pen" | "eraser">("pen");
  const controlled = toolProp !== undefined;
  const tool = toolProp ?? ownTool;
  const color = penColor ?? ownColor;
  const [ownPenSize, setPenSize] = useState<PenSize>("medium");
  const strokeWidth = STROKE_WIDTH * PEN_SIZE_SCALE[penSizeProp ?? ownPenSize];
  const [drawingStroke, setDrawingStroke] = useState<StrokePoint[] | null>(null);
  const [erasingPreview, setErasingPreview] = useState<Stroke[] | null>(null);
  const [eraseBase, setEraseBase] = useState<Stroke[] | null>(null);
  // A stack of full Stroke[] snapshots, one per completed draw or erase, so
  // both are undoable step by step -- not just "pop the last whole stroke".
  const [history, setHistory] = useState<Stroke[][]>([]);

  // Discard surface-scoped state the moment `pageKey` changes, rather than
  // in an effect: an effect runs *after* the render that already showed the
  // new page, leaving one frame in which Undo would apply the old page's
  // history to it. Setting state during render is the supported way to
  // adjust state on a prop change, as long as it's guarded like this.
  const [trackedPageKey, setTrackedPageKey] = useState(pageKey);
  if (pageKey !== trackedPageKey) {
    setTrackedPageKey(pageKey);
    setHistory([]);
    setDrawingStroke(null);
    setErasingPreview(null);
    setEraseBase(null);
  }

  function handleLayout(event: LayoutChangeEvent) {
    if (explicitSize) return;
    const { width: w } = event.nativeEvent.layout;
    setAutoSize({ width: w, height: w / NOTEBOOK_CANVAS_ASPECT_RATIO });
  }

  function pointFromEvent(event: GestureResponderEvent): StrokePoint {
    const { locationX, locationY, force } = event.nativeEvent;
    const alongX = size.width > 0 ? locationX / size.width : 0;
    return {
      x: Math.min(xSpan.to, Math.max(xSpan.from, xSpan.from + alongX * (xSpan.to - xSpan.from))),
      y: size.height > 0 ? Math.min(1, Math.max(0, locationY / size.height)) : 0,
      pressure: force || undefined,
    };
  }

  function commitChange(previous: Stroke[], next: Stroke[]) {
    setHistory((h) => [...h, previous]);
    onChange?.(next);
  }

  function handleUndo() {
    if (history.length === 0) return;
    const previous = history[history.length - 1]!;
    setHistory((h) => h.slice(0, -1));
    onChange?.(previous);
  }

  function handleClear() {
    if (strokes.length === 0) return;
    commitChange(strokes, []);
  }

  // Wired directly to the low-level Responder System props (rather than via
  // PanResponder.create) since we only need each touch's raw location/force,
  // not PanResponder's derived gesture state (dx/dy/velocity) — which is the
  // only thing its wrapper needs real native touch-history bookkeeping for.
  // The in-progress stroke lives in `drawingStroke` state rather than a ref —
  // every move already triggers a re-render for live feedback, so state adds
  // no extra re-renders here.
  // Returns true: on Android that tells the native side to keep a parent
  // ScrollView from taking the drag over as a scroll halfway through a line.
  function handleResponderGrant(event: GestureResponderEvent) {
    const point = pointFromEvent(event);
    if (tool === "eraser") {
      onErasePoint?.(point);
      setEraseBase(strokes);
      setErasingPreview(eraseStrokesAtPoint(strokes, point, ERASER_RADIUS));
      return true;
    }
    setDrawingStroke([point]);
    return true;
  }

  function handleResponderMove(event: GestureResponderEvent) {
    const point = pointFromEvent(event);
    if (tool === "eraser") {
      onErasePoint?.(point);
      setErasingPreview((prev) => (prev ? eraseStrokesAtPoint(prev, point, ERASER_RADIUS) : prev));
      return;
    }
    setDrawingStroke((prev) => (prev ? [...prev, point] : [point]));
  }

  function handleResponderRelease() {
    if (tool === "eraser") {
      const base = eraseBase;
      const result = erasingPreview;
      setEraseBase(null);
      setErasingPreview(null);
      if (base && result && JSON.stringify(base) !== JSON.stringify(result)) {
        commitChange(base, result);
      }
      onGestureEnd?.();
      return;
    }
    const points = drawingStroke ?? [];
    setDrawingStroke(null);
    if (points.length >= 2) {
      commitChange(strokes, [...strokes, { color, width: strokeWidth, points }]);
    }
    onGestureEnd?.();
  }

  function handleResponderTerminate() {
    setDrawingStroke(null);
    setEraseBase(null);
    setErasingPreview(null);
    onGestureEnd?.();
  }

  const displayStrokes = erasingPreview ?? strokes;
  // A stroke's width is a fraction of one unit of x (the page), not of this
  // canvas, so widening the span must not thicken the ink.
  const unitWidth = size.width / (xSpan.to - xSpan.from);

  return (
    <View style={explicitSize ? styles.containerOverlay : styles.container}>
      {!readOnly && !controlled && (
        <View
          style={[styles.toolbar, explicitSize && styles.toolbarOverlay]}
          accessibilityRole="toolbar"
        >
          {NOTEBOOK_PEN_COLORS.map((swatch) => (
            <Pressable
              key={swatch.name}
              onPress={() => setColor(swatch.hex)}
              accessibilityRole="button"
              accessibilityLabel={t("notebook.penColor", { color: t(`colors.${swatch.name}`) })}
              accessibilityState={{ selected: color === swatch.hex }}
              style={[
                styles.swatch,
                { backgroundColor: swatch.hex },
                color === swatch.hex && styles.swatchActive,
              ]}
            />
          ))}
          {PEN_SIZES.map((nib) => (
            <Pressable
              key={nib}
              onPress={() => setPenSize(nib)}
              accessibilityRole="button"
              accessibilityLabel={t("notebook.penSize", { size: t(`penSizes.${nib}`) })}
              accessibilityState={{ selected: ownPenSize === nib }}
              style={[styles.sizeButton, ownPenSize === nib && styles.sizeButtonActive]}
            >
              <View
                style={[
                  styles.sizeDot,
                  { width: 4 * PEN_SIZE_SCALE[nib], height: 4 * PEN_SIZE_SCALE[nib] },
                ]}
              />
            </Pressable>
          ))}
          <Pressable
            onPress={() => setTool("pen")}
            accessibilityRole="button"
            accessibilityState={{ selected: tool === "pen" }}
            style={[styles.toolButton, tool === "pen" && styles.toolButtonActive]}
          >
            <Text style={styles.toolButtonText}>{t("notebook.pen")}</Text>
          </Pressable>
          <Pressable
            onPress={() => setTool("eraser")}
            accessibilityRole="button"
            accessibilityState={{ selected: tool === "eraser" }}
            style={[styles.toolButton, tool === "eraser" && styles.toolButtonActive]}
          >
            <Text style={styles.toolButtonText}>{t("notebook.eraser")}</Text>
          </Pressable>
          <Pressable
            onPress={handleUndo}
            disabled={history.length === 0}
            accessibilityRole="button"
            style={[styles.toolButton, history.length === 0 && styles.toolButtonDisabled]}
          >
            <Text style={styles.toolButtonText}>{t("notebook.undo")}</Text>
          </Pressable>
          <Pressable
            onPress={handleClear}
            disabled={strokes.length === 0}
            accessibilityRole="button"
            style={[styles.toolButton, strokes.length === 0 && styles.toolButtonDisabled]}
          >
            <Text style={styles.toolButtonText}>{t("notebook.clear")}</Text>
          </Pressable>
        </View>
      )}
      <View
        onLayout={handleLayout}
        style={explicitSize ? [styles.canvasBoxOverlay, { width, height }] : styles.canvasBox}
        accessibilityRole="image"
        accessibilityLabel={t("notebook.canvas")}
        {...(readOnly
          ? {}
          : {
              onStartShouldSetResponder: () => true,
              onMoveShouldSetResponder: () => true,
              onResponderGrant: handleResponderGrant,
              onResponderMove: handleResponderMove,
              onResponderRelease: handleResponderRelease,
              onResponderTerminate: handleResponderTerminate,
              onResponderTerminationRequest: () => false,
            })}
      >
        {/* Skia rather than react-native-svg, because an SVG surface does
            not reliably paint itself: a resized one stays blank until
            something else invalidates it, and remounting it on every size
            change -- which is what `key` used to do in the lecture reader
            -- turned out to leave a *fresh* surface blank too. Measured on
            a Fold4: a page logging "37 strokes" showed none of them after a
            zoom-out, and scrolling past pages with ink halved the frame
            rate, 120fps to 60. Skia draws the same paths, from the same
            strokePath string, into one canvas it repaints itself. */}
        {size.width > 0 && (
          <Canvas style={{ width: size.width, height: size.height }}>
            {displayStrokes.map((stroke, index) => (
              <Path
                key={index}
                path={strokePath(stroke, size.width, size.height, xSpan)}
                color={stroke.color}
                style="stroke"
                strokeWidth={Math.max(1, stroke.width * unitWidth)}
                strokeCap="round"
                strokeJoin="round"
              />
            ))}
            {drawingStroke && drawingStroke.length > 0 && (
              <Path
                path={strokePath(
                  { color, width: strokeWidth, points: drawingStroke },
                  size.width,
                  size.height,
                  xSpan,
                )}
                color={color}
                style="stroke"
                strokeWidth={Math.max(1, strokeWidth * unitWidth)}
                strokeCap="round"
                strokeJoin="round"
              />
            )}
          </Canvas>
        )}
      </View>
    </View>
  );
}

export function DrawingThumbnail({ strokes }: { strokes: Stroke[] }) {
  const { t } = useI18n();
  const styles = useStyles();
  return (
    <View
      style={styles.thumbnailBox}
      accessibilityRole="image"
      accessibilityLabel={t("notebook.preview")}
    >
      <Svg viewBox="0 0 1 1" preserveAspectRatio="none" width="100%" height="100%">
        {strokes.map((stroke, index) => (
          <Polyline
            key={index}
            points={stroke.points.map((point) => `${point.x},${point.y}`).join(" ")}
            fill="none"
            stroke={stroke.color}
            strokeWidth={Math.max(0.004, stroke.width)}
            strokeLinecap="round"
            strokeLinejoin="round"
          />
        ))}
      </Svg>
    </View>
  );
}

const useStyles = makeStyles((colors) => ({
  container: {
    gap: spacing.sm,
  },
  // Overlay mode (explicit size, e.g. a PDF page) has no fixed size of its
  // own -- its only sized child is canvasBoxOverlay, and the toolbar is
  // pulled out of flow (position: "absolute") so it floats over the
  // canvas's top-left corner instead of pushing it down and misaligning it
  // with whatever it's drawn on top of.
  containerOverlay: {
    position: "relative",
  },
  toolbar: {
    flexDirection: "row",
    alignItems: "center",
    gap: spacing.xs,
    flexWrap: "wrap",
  },
  toolbarOverlay: {
    position: "absolute",
    top: 0,
    left: 0,
    zIndex: 10,
    backgroundColor: colors.background,
    opacity: 0.95,
    padding: spacing.xs,
    borderBottomRightRadius: 8,
  },
  swatch: {
    height: 28,
    width: 28,
    borderRadius: 14,
    borderWidth: 1,
    borderColor: colors.border,
  },
  sizeButton: {
    width: 28,
    height: 28,
    borderRadius: radii.full,
    alignItems: "center",
    justifyContent: "center",
  },
  sizeButtonActive: {
    backgroundColor: colors.muted,
    borderWidth: 1,
    borderColor: colors.foreground,
  },
  sizeDot: {
    borderRadius: radii.full,
    backgroundColor: colors.foreground,
  },
  swatchActive: {
    borderWidth: 3,
    borderColor: colors.primary,
  },
  toolButton: {
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    paddingVertical: spacing.xs,
    paddingHorizontal: spacing.sm,
  },
  toolButtonActive: {
    backgroundColor: colors.border,
  },
  toolButtonDisabled: {
    opacity: 0.5,
  },
  toolButtonText: {
    fontSize: 12,
    color: colors.foreground,
  },
  canvasBox: {
    width: "100%",
    aspectRatio: NOTEBOOK_CANVAS_ASPECT_RATIO,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 8,
    overflow: "hidden",
    backgroundColor: colors.paper,
  },
  // Overlay mode must stay fully transparent except for the ink itself --
  // it sits on top of whatever it's drawn over (a PDF page), unlike the
  // notebook's standalone box which needs its own visible background/border.
  canvasBoxOverlay: {
    overflow: "hidden",
  },
  thumbnailBox: {
    width: "100%",
    aspectRatio: NOTEBOOK_CANVAS_ASPECT_RATIO,
    borderWidth: 1,
    borderColor: colors.border,
    borderRadius: 6,
    overflow: "hidden",
    backgroundColor: colors.paper,
  },
}));
