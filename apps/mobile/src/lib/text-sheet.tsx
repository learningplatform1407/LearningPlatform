import type { Explanation, LessonTextInk, StrokePoint, TextStroke } from "@lp/contracts";
import {
  anchorStroke,
  closedY,
  lineOfOffset,
  panelShift,
  SHEET_TEXT_WIDTH,
  splitOffsets,
  type OpenPanel,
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
import { Alert, Pressable, StyleSheet, Text, View, type GestureResponderEvent } from "react-native";

import { getApiClient } from "@/lib/api-client";
import { ExplanationBody, ExplanationPanel, type ExplanationDraft } from "@/lib/explanations";
import { useI18n } from "@/lib/i18n";
import { letterAtPoint, type TextLine } from "@/lib/text-letters";
import { fontWeights } from "@/lib/theme";
import { makeStyles } from "@/lib/theme-context";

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

interface SheetContextValue {
  scale: number;
  reportTop: (index: number, y: number) => void;
  reportLines: (index: number, lines: TextLine[]) => void;
  /** Where a paragraph is cut for open explanation panels (offsets, and the
   * line each cut follows), and the panels. */
  cutsFor: (index: number) => { cuts: number[]; lines: number[]; panels: ReactNode[] } | null;
  /** The paragraph's lines with no panel open (what letters are found in). */
  linesFor: (index: number) => TextLine[] | undefined;
  /** A point's offset into a block with panels open, back to closed; and
   * how far panels in the block push a closed offset down. */
  closedYIn: (index: number, y: number) => number;
  shiftIn: (index: number, y: number) => number;
  /** An admin is choosing a line: tapping a letter picks it. */
  picking: boolean;
  pick: (index: number, offset: number) => void;
}

const SheetContext = createContext<SheetContextValue | null>(null);

/** The paragraph's part in the sheet's explanations, for its component. */
export function useSheetParagraph(index: number) {
  const sheet = useContext(SheetContext);
  if (!sheet) return null;
  return {
    split: sheet.cutsFor(index),
    closedLines: sheet.linesFor(index),
    closedY: (y: number) => sheet.closedYIn(index, y),
    shift: (y: number) => sheet.shiftIn(index, y),
    picking: sheet.picking,
    pick: (offset: number) => sheet.pick(index, offset),
    report: (lines: TextLine[]) => sheet.reportLines(index, lines),
    scale: sheet.scale,
  };
}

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
  explanations = NO_EXPLANATIONS,
  isAdmin = false,
  explainTool = false,
  onSaveExplanation,
  onDeleteExplanation,
  onPlaceExplanation,
  onPickImage,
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
  /** The lesson's explanations (orphaned ones too, for an admin). */
  explanations?: Explanation[];
  isAdmin?: boolean;
  /** The admin's explanation tool is in hand: a tap on a letter adds one. */
  explainTool?: boolean;
  onSaveExplanation?: (draft: ExplanationDraft) => Promise<boolean>;
  onDeleteExplanation?: (explanation: Explanation) => void;
  onPlaceExplanation?: (explanation: Explanation, blockIndex: number, charOffset: number) => void;
  onPickImage?: () => Promise<string | null>;
  children: ReactNode;
}) {
  const { t } = useI18n();
  const themed = useThemedStyles();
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
  // Lines are kept in a ref (the eraser reads them mid-gesture) and in
  // state, which the bulbs and cuts are rendered from.
  const [lineMap, setLineMap] = useState<ReadonlyMap<number, TextLine[]>>(new Map());
  const reportLines = useCallback((index: number, lines: TextLine[]) => {
    linesRef.current.set(index, lines);
    setLineMap((previous) => {
      const before = previous.get(index);
      const same =
        before?.length === lines.length &&
        before.every((l, k) => l.text === lines[k]!.text && l.y === lines[k]!.y);
      return same ? previous : new Map(previous).set(index, lines);
    });
  }, []);

  // Explanations: which are open (this visit only), the editor, the orphan
  // being placed, and each open panel's height in sheet units.
  const [openIds, setOpenIds] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<ExplanationDraft | null>(null);
  const [placing, setPlacing] = useState<Explanation | null>(null);
  const [panelHeights, setPanelHeights] = useState<ReadonlyMap<string, number>>(new Map());
  const placedExplanations = explanations.filter((e) => !e.orphaned);
  const orphans = isAdmin ? explanations.filter((e) => e.orphaned) : NO_EXPLANATIONS;

  /** A paragraph's lines as character ranges (RN's line texts, in order). */
  function charLines(index: number): { start: number; end: number }[] {
    const lines = lineMap.get(index) ?? [];
    let at = 0;
    return lines.map((line) => {
      const range = { start: at, end: at + line.text.length };
      at = range.end;
      return range;
    });
  }
  const lineOf = (index: number, offset: number) => lineOfOffset(charLines(index), offset) ?? 0;

  const cutsByBlock = new Map<number, { offset: number; line: number; key: string }[]>();
  const openPanels: OpenPanel[] = [];
  {
    const anchors = new Map<number, number[]>();
    for (const e of placedExplanations) {
      if (openIds.has(e.id))
        anchors.set(e.block_index, [...(anchors.get(e.block_index) ?? []), e.char_offset]);
    }
    if (editing) {
      anchors.set(editing.block_index, [
        ...(anchors.get(editing.block_index) ?? []),
        editing.char_offset,
      ]);
    }
    for (const [index, offsets] of anchors) {
      const lines = charLines(index);
      const cuts = splitOffsets(
        lines.length ? lines : [{ start: 0, end: Number.MAX_SAFE_INTEGER }],
        offsets,
      ).map((cut) => ({ ...cut, key: `${index}:${cut.line}` }));
      cutsByBlock.set(index, cuts);
      for (const cut of cuts) {
        openPanels.push({
          blockIndex: index,
          splitY: (cut.line + 1) * SHEET_TYPE.bodyLine,
          height: panelHeights.get(cut.key) ?? 0,
        });
      }
    }
  }
  const shift = (index: number, y: number) => panelShift(openPanels, index, y);
  const close = (index: number, y: number) => closedY(openPanels, index, y);

  function panelFor(index: number, line: number, key: string) {
    const here = placedExplanations.filter(
      (e) => e.block_index === index && openIds.has(e.id) && lineOf(index, e.char_offset) === line,
    );
    const draftHere =
      editing && editing.block_index === index && lineOf(index, editing.char_offset) === line
        ? editing
        : null;
    return (
      <ExplanationPanel
        key={key}
        panelKey={key}
        explanations={here}
        draft={draftHere}
        isAdmin={isAdmin}
        scale={scale}
        onLayoutHeight={(h) =>
          setPanelHeights((previous) => {
            const units = h / scale + 12;
            if (previous.get(key) === units) return previous;
            return new Map(previous).set(key, units);
          })
        }
        onEdit={(e) =>
          setEditing({
            id: e.id,
            block_index: e.block_index,
            char_offset: e.char_offset,
            body: e.body,
          })
        }
        onDelete={(e) => onDeleteExplanation?.(e)}
        onSaveDraft={async (body) => {
          if (!editing || !onSaveExplanation) return false;
          const ok = await onSaveExplanation({ ...editing, body });
          if (ok) {
            if (editing.id) setOpenIds((ids) => new Set(ids).add(editing.id!));
            setEditing(null);
          }
          return ok;
        }}
        onCancelDraft={() => setEditing(null)}
        onPickImage={onPickImage ?? (async () => null)}
      />
    );
  }

  const picking = explainTool || placing !== null;
  function pick(index: number, offset: number) {
    if (placing) {
      onPlaceExplanation?.(placing, index, offset);
      setOpenIds((ids) => new Set(ids).add(placing.id));
      setPlacing(null);
    } else if (explainTool) {
      setEditing({ block_index: index, char_offset: offset, body: "" });
    }
  }

  const context: SheetContextValue = {
    scale,
    reportTop,
    reportLines,
    cutsFor: (index) => {
      const cuts = cutsByBlock.get(index);
      if (!cuts?.length) return null;
      return {
        cuts: cuts.map((cut) => cut.offset),
        lines: cuts.map((cut) => cut.line),
        panels: cuts.map((cut) => panelFor(index, cut.line, cut.key)),
      };
    },
    linesFor: (index) => lineMap.get(index),
    closedYIn: close,
    shiftIn: shift,
    picking,
    pick,
  };

  // A bulb per line that has explanations, in the gutter beside it.
  const bulbs: { key: string; top: number; ids: string[] }[] = [];
  {
    const byLine = new Map<string, { index: number; line: number; ids: string[] }>();
    for (const e of placedExplanations) {
      const line = lineOf(e.block_index, e.char_offset);
      const key = `${e.block_index}:${line}`;
      const entry = byLine.get(key) ?? { index: e.block_index, line, ids: [] };
      entry.ids.push(e.id);
      byLine.set(key, entry);
    }
    for (const [key, entry] of byLine) {
      const top = tops.get(entry.index);
      if (top === undefined) continue;
      const y = entry.line * SHEET_TYPE.bodyLine;
      bulbs.push({ key, top: top + y + shift(entry.index, y), ids: entry.ids });
    }
  }

  const panelsKey = openPanels.map((p) => `${p.blockIndex}:${p.splitY}:${p.height}`).join("|");
  const sorted: SheetBlockTop[] = useMemo(
    () => [...tops].map(([index, top]) => ({ index, top })).sort((a, b) => a.top - b.top),
    [tops],
  );
  const shown = erasing ?? strokes;
  const placed = useMemo(
    () => shown.map((stroke) => placeStroke(stroke, tops, shift)).filter((s) => s !== null),
    // `shift` follows the open panels, spelled out by `panelsKey`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [shown, tops, panelsKey],
  );

  const penWidth =
    inkTool?.kind === "pen" ? SHEET_PEN_WIDTH * PEN_SIZE_SCALE[inkTool.size] : SHEET_PEN_WIDTH;

  function eraseAt(base: TextStroke[], point: StrokePoint): TextStroke[] {
    const radius = SHEET_ERASER_RADIUS * PEN_SIZE_SCALE[inkTool?.size ?? "medium"];
    const next = base.filter((stroke) => {
      const at = placeStroke(stroke, tops, shift);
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
      const y = close(block.index, point.y - block.top);
      const letter = letterAtPoint(lines, point.x * scale, y * scale);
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
      const stroke = anchorStroke(g.points, penWidth, inkTool.color, sorted, close);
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
        {bulbs.map((bulb) => {
          const open = bulb.ids.every((id) => openIds.has(id));
          return (
            <Pressable
              key={bulb.key}
              testID={`bulb-${bulb.key}`}
              accessibilityRole="button"
              accessibilityLabel={t("lesson.explanations.open")}
              accessibilityState={{ expanded: open }}
              onPress={() =>
                setOpenIds((ids) => {
                  const next = new Set(ids);
                  for (const id of bulb.ids) {
                    if (open) next.delete(id);
                    else next.add(id);
                  }
                  return next;
                })
              }
              hitSlop={8}
              style={[
                themed.bulb,
                open && themed.bulbOpen,
                {
                  left: (SHEET_TEXT_WIDTH + 4) * scale,
                  top: (bulb.top + 2) * scale,
                  width: 20 * scale,
                  height: 20 * scale,
                  borderRadius: 10 * scale,
                },
              ]}
            >
              <Text style={{ fontSize: 11 * scale }}>💡</Text>
            </Pressable>
          );
        })}
      </View>
      {orphans.length > 0 && (
        <View style={themed.orphans} accessibilityLabel={t("lesson.explanations.unplacedTitle")}>
          <Text style={themed.orphansTitle}>{t("lesson.explanations.unplacedTitle")}</Text>
          <Text style={themed.orphansHint}>
            {placing ? t("lesson.explanations.placeHint") : t("lesson.explanations.unplacedHint")}
          </Text>
          {orphans.map((orphan) => (
            <View key={orphan.id} style={themed.orphan}>
              <ExplanationBody body={orphan.body} />
              <View style={themed.orphanActions}>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("lesson.explanations.place")}
                  accessibilityState={{ selected: placing?.id === orphan.id }}
                  onPress={() => setPlacing(placing?.id === orphan.id ? null : orphan)}
                >
                  <Text style={themed.orphanAction}>{t("lesson.explanations.place")}</Text>
                </Pressable>
                <Pressable
                  accessibilityRole="button"
                  accessibilityLabel={t("lesson.explanations.delete")}
                  onPress={() =>
                    Alert.alert(t("lesson.explanations.deleteConfirm"), undefined, [
                      { text: t("lesson.explanations.cancel"), style: "cancel" },
                      {
                        text: t("lesson.explanations.delete"),
                        style: "destructive",
                        onPress: () => onDeleteExplanation?.(orphan),
                      },
                    ])
                  }
                >
                  <Text style={themed.orphanAction}>{t("lesson.explanations.delete")}</Text>
                </Pressable>
              </View>
            </View>
          ))}
        </View>
      )}
    </SheetContext.Provider>
  );
}

const NO_EXPLANATIONS: Explanation[] = [];

const useThemedStyles = makeStyles((colors) => ({
  bulb: {
    position: "absolute",
    alignItems: "center",
    justifyContent: "center",
    backgroundColor: "#FFF4C2",
  },
  bulbOpen: { backgroundColor: "#F5C400" },
  orphans: {
    marginTop: 24,
    padding: 12,
    gap: 8,
    borderWidth: 1,
    borderStyle: "dashed",
    borderColor: colors.border,
    borderRadius: 8,
  },
  orphansTitle: { fontSize: 14, fontWeight: fontWeights.extrabold, color: colors.foreground },
  orphansHint: { fontSize: 12, color: colors.mutedForeground },
  orphan: { padding: 8, borderRadius: 6, backgroundColor: colors.recessed, gap: 4 },
  orphanActions: { flexDirection: "row", gap: 12 },
  orphanAction: {
    fontSize: 12,
    fontWeight: fontWeights.bold,
    color: colors.foreground,
    textDecorationLine: "underline",
  },
}));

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
