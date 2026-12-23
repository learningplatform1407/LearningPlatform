"use client";

import * as pdfjsLib from "pdfjs-dist";
import type { PDFDocumentProxy, PDFPageProxy, RenderTask } from "pdfjs-dist";
import {
  useCallback,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type Ref,
} from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";

import type { LessonPageInk, PageHighlight, Stroke, StrokePoint } from "@lp/contracts";
import {
  clearHighlightRects,
  highlightIndex,
  MARGIN_FRACTION,
  pageColors,
  PEN_SIZE_SCALE,
  zoomAnchoredOffset,
} from "@lp/ui";

import { useToast } from "@/components/toast";
import { scrollBehavior } from "@/lib/use-media-query";
import { getBrowserApiClient } from "@/lib/api-client.browser";
import { createClient } from "@/lib/supabase/client";
import { useI18n } from "@/lib/i18n";

import { colorName, type LessonTool } from "./lesson-tools";
import { TOC_WIDTH } from "./toc-drawer";
import {
  highlightHit,
  rectsForRange,
  strokeHit,
  strokePath,
  wordAt,
  lettersFromTextItems,
  wordsForQuote,
  wordsFromTextItems,
  type MeasureText,
  type PageWord,
} from "./pdf-geometry";

// The worker script is a static copy of pdfjs-dist's build output in
// public/ (see apps/web/public/pdf.worker.min.mjs) rather than a bundler
// `new URL(..., import.meta.url)` reference -- that pattern isn't reliably
// supported across both Turbopack and webpack, whereas a plain absolute URL
// the browser fetches directly works the same under either. Re-copy that
// file from node_modules/pdfjs-dist/build/ whenever the pdfjs-dist version
// bumps.
if (typeof window !== "undefined") {
  pdfjsLib.GlobalWorkerOptions.workerSrc = "/pdf.worker.min.mjs";
}

// pdf.js range-fetches the file lazily for the whole life of the document,
// not just during the initial load, so this URL has to outlive the reading
// session -- on a shorter TTL an expired token surfaces hours in as pages
// that silently refuse to render. Paired with `staleTime: Infinity` below so
// exactly one URL is minted per mount and never swapped out from under a
// document that's already loaded.
const SIGNED_URL_TTL_SECONDS = 8 * 60 * 60;

/** Pages within this distance of the viewport are rendered; further ones
 * release their canvas, so a 400-page book doesn't hold 400 bitmaps. */
const RENDER_MARGIN = "1200px 0px";

/** The gap below each page at 100%, matching `--spacing-md`. An inline style
 * rather than `mb-md` because it scales with the zoom. */
const PAGE_GAP = 16;

/** The tool notch is a fixed strip down the window's left edge, `w-[42px]`
 * wide (tool-notch.tsx), and the writing margins start `NOTCH_GAP` clear of
 * it -- wherever it currently is. It slides `TOC_WIDTH` right when the table
 * of contents opens, and the margins give way to it.
 *
 * They used to be measured against the notch's resting position instead, on
 * the theory that resizing them would disturb the ink in them. It does not:
 * the ink layer's viewBox and the row it is drawn into scale together, so a
 * stroke's position is `marginWidth + x * pageWidth` whatever the margin is --
 * a narrower margin shows less of itself, it does not move what it holds. What
 * the frozen position did cause was the drawer opening across the first few
 * pixels of the left margin, covering ink written there. */
const NOTCH_WIDTH = 42;
const NOTCH_GAP = 10;

const UNDO_LIMIT = 80;
const TWO_FINGER_TAP_MS = 380;
const TWO_FINGER_TAP_SLOP = 10;
/** Medium pen width in PDF points (design.md §10), converted per page and
 * scaled by the chosen size. */
const PEN_POINTS = 1.3;
const ERASER_POINTS = 4;

type PageInk = Pick<LessonPageInk, "strokes" | "highlights">;
const EMPTY_INK: PageInk = { strokes: [], highlights: [] };

export interface PdfOutlineItem {
  id: string;
  label: string;
  page: number;
  /** Where on the page the heading sits, [0, 1] from the top, if known. */
  y: number | null;
}

export interface PdfLessonHandle {
  /** Reverts the last change to any page; false when there's none. */
  undo: () => boolean;
  jumpTo: (outlineId: string) => void;
}

interface PdfLessonViewProps {
  documentId: string;
  storagePath: string;
  /** The server's own page count for this PDF, from `lecture_pdf`. */
  pageCount: number;
  tool?: LessonTool;
  /** Page width as a percentage of the reading column. */
  zoom?: number;
  /** Whether the contents drawer is open, which is what the tool notch -- and
   * so the writing margins beside it -- stands clear of. */
  tocOpen?: boolean;
  onUndoChange?: (canUndo: boolean) => void;
  onOutline?: (items: PdfOutlineItem[]) => void;
  /** Passages to paint in the quiz-source orange ("See in lesson"). */
  sourceQuotes?: string[] | null;
  /** Called once the passages were searched for: whether any was found. */
  onSourcesShown?: (found: boolean) => void;
  ref?: Ref<PdfLessonHandle>;
}

/**
 * The lecture PDF as a continuous column of book pages (design.md §8): each
 * a white sheet with a soft shadow, the ink and highlights drawn straight
 * on it, inverted as one unit in dark mode.
 */
export function PdfLessonView({
  documentId,
  storagePath,
  pageCount,
  tool = null,
  zoom = 100,
  tocOpen = false,
  onUndoChange,
  onOutline,
  sourceQuotes = null,
  onSourcesShown,
  ref,
}: PdfLessonViewProps) {
  const { t } = useI18n();
  const queryClient = useQueryClient();
  const toast = useToast();
  const columnRef = useRef<HTMLDivElement>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  // The reading column's own width, and the room left over beside it once the
  // tool notch is cleared -- which is what the writing margins are given.
  const [box, setBox] = useState({ width: 0, gutter: 0 });
  const [pdfDoc, setPdfDoc] = useState<PDFDocumentProxy | null>(null);
  const [firstAspect, setFirstAspect] = useState(1.414);
  // Both failures record *what* failed rather than a bare boolean, so each is
  // derived by comparing against what's current -- a boolean would need
  // clearing in the retrying effect's body, which react-hooks rejects.
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const [flash, setFlash] = useState<{ page: number; y: number; at: number } | null>(null);
  // Keyed by the quotes they were found for, so clearing the quotes clears
  // them without an effect having to reset state.
  const [sources, setSources] = useState<{
    key: string;
    rects: Map<number, PageHighlight["rects"]>;
  } | null>(null);
  const sourcesKey = sourceQuotes?.length ? sourceQuotes.join("\u0000") : null;
  const undoStack = useRef<{ page: number; before: PageInk }[]>([]);
  const outlineRef = useRef<PdfOutlineItem[]>([]);
  // Once a stylus has touched any page, fingers only scroll (design.md §10).
  const [penSeen, setPenSeen] = useState(false);
  const markPenSeen = useCallback(() => setPenSeen(true), []);

  const {
    data: signedUrl,
    isPending: urlPending,
    isError: urlError,
  } = useQuery({
    queryKey: ["lecture-pdf-url", storagePath],
    queryFn: async () => {
      const supabase = createClient();
      const { data, error } = await supabase.storage
        .from("documents")
        .createSignedUrl(storagePath, SIGNED_URL_TTL_SECONDS);
      if (error) throw error;
      return data.signedUrl;
    },
    // Under react-query's defaults (staleTime 0, refetchOnWindowFocus true)
    // every window focus re-minted this URL. Supabase returns a fresh token
    // each call, so the string changed, which tore down the loaded document
    // and re-downloaded the entire PDF -- once per focus.
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  // The document is a disposable handle holding a worker connection, not
  // plain data, so this effect owns its whole lifecycle rather than a
  // useQuery: it has to be destroyed when the URL changes or the component
  // unmounts, and a cache that may hand the same proxy back afterwards can't
  // safely be the thing that decides when to do that.
  useEffect(() => {
    if (!signedUrl) return;
    let cancelled = false;
    const loadingTask = pdfjsLib.getDocument({ url: signedUrl });
    loadingTask.promise.then(
      async (doc) => {
        if (cancelled) return;
        const first = await doc.getPage(1);
        const viewport = first.getViewport({ scale: 1 });
        if (cancelled) return;
        setFirstAspect(viewport.height / viewport.width);
        setPdfDoc(doc);
      },
      () => {
        if (!cancelled) setFailedUrl(signedUrl);
      },
    );
    return () => {
      cancelled = true;
      setPdfDoc(null);
      // Destroys the document as well, and aborts the load if still in flight.
      void loadingTask.destroy();
    };
  }, [signedUrl]);

  useLayoutEffect(() => {
    const column = columnRef.current;
    if (!column) return;
    const measure = () => {
      const rect = column.getBoundingClientRect();
      const width = rect.width;
      // Everything to the left of the page that neither the notch nor the
      // drawer behind it is using. The column is centred, so the same room
      // exists on the right, which is what lets one number size both margins.
      //
      // Floored, never rounded: rounding up claims half a pixel the gutter
      // does not have, and the row is then wider than the box it sits in --
      // which is a horizontal scrollbar on every lesson at 100%.
      const notchRight = (tocOpen ? TOC_WIDTH : 0) + NOTCH_WIDTH;
      const gutter = Math.max(0, Math.floor(rect.left - (notchRight + NOTCH_GAP)));
      // Compared rather than set blindly: a ResizeObserver fires for its own
      // reasons, and a fresh object every time would re-render the whole
      // column of pages for no change.
      setBox((current) =>
        current.width === width && current.gutter === gutter ? current : { width, gutter },
      );
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(column);
    // The column stops growing at its max width, so past that a wider window
    // changes the gutter without changing the column -- which observing the
    // column alone would never see.
    observer.observe(document.documentElement);
    return () => observer.disconnect();
    // `tocOpen` is in here because opening the drawer resizes nothing -- it is
    // an overlay -- so neither observer would fire, yet the notch has moved
    // and the gutter with it.
  }, [pdfDoc, tocOpen]);

  // Zoom keeps the middle of the screen still.
  //
  // Wider pages are laid out from the column's top-left corner, so on their
  // own the two scroll offsets leave the reader pinned there: zooming in
  // marched the page's top-left corner into view and carried whatever was
  // being read off the bottom-right. Both axes are re-anchored about the
  // centre of the viewport -- `scrollLeft` inside the column, the window for
  // the vertical, since the pages are in the document's own flow and it is
  // the window that scrolls them.
  //
  // A layout effect, not an effect: the pages are already their new size by
  // the time this runs (their width and height are inline styles from the
  // same render), and writing the offsets before paint is what keeps the
  // correction from being a visible jump.
  const zoomRef = useRef(zoom);
  useLayoutEffect(() => {
    const previous = zoomRef.current;
    zoomRef.current = zoom;
    const column = columnRef.current;
    const scroller = scrollRef.current;
    if (!column || !scroller || previous === zoom) return;
    const ratio = zoom / previous;

    // The scroller, not the column: the column measures the page's width and
    // never scrolls, while the scroller is the one widened into the gutters.
    scroller.scrollLeft = zoomAnchoredOffset(scroller.scrollLeft, scroller.clientWidth, ratio);

    // Measured rather than remembered: everything above the column (the
    // notch, the title) keeps its height through a zoom, but a re-render
    // between two zooms could have changed it, and reading it is cheap.
    const columnTop = column.getBoundingClientRect().top + window.scrollY;
    const into = window.scrollY - columnTop;
    // Only once the column is what's on screen. Zooming while the header is
    // still in view should not yank the reader down into page one.
    if (into + window.innerHeight / 2 <= 0) return;
    window.scrollTo({
      top: columnTop + zoomAnchoredOffset(into, window.innerHeight, ratio),
      behavior: "instant",
    });
  }, [zoom]);

  // The PDF's own outline feeds the table of contents in PDF mode.
  useEffect(() => {
    if (!pdfDoc || !onOutline) return;
    let cancelled = false;
    void outlineOf(pdfDoc).then((items) => {
      if (cancelled) return;
      outlineRef.current = items;
      onOutline(items);
    });
    return () => {
      cancelled = true;
    };
  }, [pdfDoc, onOutline]);

  const save = useCallback(
    async (page: number, ink: PageInk) => {
      const key = ["page-ink", documentId, page];
      queryClient.setQueryData(key, ink);
      try {
        const saved = await getBrowserApiClient().updatePageInk(documentId, page, ink);
        queryClient.setQueryData(key, saved);
      } catch {
        toast(t("lesson.saveFailed"));
        void queryClient.invalidateQueries({ queryKey: key });
      }
    },
    [documentId, queryClient, toast, t],
  );

  const edit = useCallback(
    (page: number, before: PageInk, after: PageInk) => {
      undoStack.current = [...undoStack.current.slice(-(UNDO_LIMIT - 1)), { page, before }];
      onUndoChange?.(true);
      void save(page, after);
    },
    [save, onUndoChange],
  );

  const undo = useCallback(() => {
    const last = undoStack.current.pop();
    onUndoChange?.(undoStack.current.length > 0);
    if (!last) return false;
    void save(last.page, last.before);
    return true;
  }, [save, onUndoChange]);

  const latestSourcesShown = useRef(onSourcesShown);
  useEffect(() => {
    latestSourcesShown.current = onSourcesShown;
  });

  useEffect(() => {
    if (!pdfDoc || !sourcesKey || !sourceQuotes) return;
    let cancelled = false;
    void findSources(pdfDoc, Math.min(pdfDoc.numPages, pageCount), sourceQuotes).then((rects) => {
      if (cancelled) return;
      setSources({ key: sourcesKey, rects });
      latestSourcesShown.current?.(rects.size > 0);
      // The first passage sits one third down the viewport (design.md §12).
      const first = [...rects.keys()].sort((a, b) => a - b)[0];
      const element = first ? document.getElementById(pageElementId(first)) : null;
      const top = first ? Math.min(...rects.get(first)!.map(([, y0]) => y0)) : 0;
      if (element) {
        const y = element.getBoundingClientRect().top + window.scrollY + top * element.offsetHeight;
        window.scrollTo({ top: y - window.innerHeight / 3, behavior: scrollBehavior() });
      }
    });
    return () => {
      cancelled = true;
    };
    // sourceQuotes is read through sourcesKey, its stable identity.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pdfDoc, sourcesKey, pageCount]);

  const sourceRects = sources && sources.key === sourcesKey ? sources.rects : null;

  useImperativeHandle(
    ref,
    () => ({
      undo,
      jumpTo: (outlineId) => {
        const item = outlineRef.current.find((o) => o.id === outlineId);
        if (!item) return;
        const page = document.getElementById(pageElementId(item.page));
        if (!page) return;
        const y = page.getBoundingClientRect().top + window.scrollY;
        const offset = item.y === null ? 0 : item.y * page.offsetHeight;
        window.scrollTo({ top: y + offset - window.innerHeight / 3, behavior: scrollBehavior() });
        if (item.y !== null) setFlash({ page: item.page, y: item.y, at: Date.now() });
      },
    }),
    [undo],
  );

  const loadFailed = signedUrl !== undefined && failedUrl === signedUrl;

  if (urlError || loadFailed) {
    return (
      <p role="alert" className="text-sm text-danger">
        {t("lesson.pdfView.loadFailed")}
      </p>
    );
  }

  if (urlPending || !pdfDoc) {
    return <p className="text-sm text-muted-foreground">{t("lesson.pdfView.loading")}</p>;
  }

  // The lower of what pdf.js parsed and what the server counted. The ink
  // endpoint refuses a write past the server's page_count, so offering a
  // page beyond it would mean drawing that can't be saved.
  const numPages = Math.min(pdfDoc.numPages, pageCount);
  // Ink in a margin is stored in the same page-normalised coordinates as ink
  // on the page, just outside [0, 1] -- so a stroke beside the text keeps its
  // place next to the words at every zoom, and resizing the margins moves
  // nothing already drawn. A narrower window shows less of the margin rather
  // than putting its ink somewhere else; the cap below is what bounds how much
  // can fall outside the view. Only highlights stay clamped to the sheet,
  // because they anchor to words.
  // The page is the reading column itself -- the size it has with no margins
  // at all -- and the margins hang in the gutter either side rather than
  // being cut out of it. Turning them on used to shrink the page, which is
  // the one thing a reader never asked for.
  //
  // Laid out **once at fit-width** and then scaled, which is how mobile's
  // `pageBox` does it, rather than re-dividing at each zoom step: that keeps
  // the column exactly proportional, so the re-anchoring above is exact, and
  // keeps `marginFraction` identical at every zoom, so a stored `x` maps to
  // the same place whatever the reader has zoomed to.
  const scale = zoom / 100;
  // Floored for the same reason as the gutter: a column measured at 919.5px
  // must not become a 920px page.
  const fitPageWidth = Math.floor(box.width);
  // The gutter decides the margin, but only up to MARGIN_FRACTION of the page.
  // Without the cap a 1920px window gives each margin 448px against a 920px
  // page -- 49% of it, and 83% at 2560px -- which is most of the screen turned
  // into blank margin. Worse, the cap is what keeps a margin note portable: an
  // `x` is stored as a fraction of the page, so ink written at -0.8 on a wide
  // monitor would sit outside the margin on every narrower screen and far off
  // the page on mobile, whose margin stops at MARGIN_FRACTION. Capping both
  // platforms at the same fraction is what makes "the same place on either
  // platform" true again. Past that width the surplus just stays empty gutter.
  const fitMarginWidth = Math.min(box.gutter, Math.floor(MARGIN_FRACTION * fitPageWidth));
  const pageWidth = fitPageWidth * scale;
  const marginWidth = fitMarginWidth * scale;
  // The gap scales with the pages for the same reason: one that stayed 16px
  // while they grew would put the column's stride off the ratio again.
  const gap = PAGE_GAP * scale;

  return (
    // Two elements, because they measure and scroll different boxes. The
    // outer one *is* the reading column: it is what the page is sized from,
    // so it must stay exactly the column's width. The inner one is pulled out
    // into both gutters by a negative margin, so the margins have somewhere
    // to sit outside the column and the row still fits without a scrollbar at
    // 100%. The pull is the margin at *fit-width*, unscaled: zooming in should
    // fill that box and then scroll inside it, not drag the row further left
    // with every step.
    <div ref={columnRef} className="w-full">
      {/* Zoomed past the gutters, the pages scroll sideways in here rather
        than pushing the whole document wider. `overscroll-x-contain` keeps a
        flick that reaches either end inside the column, rather than letting
        the browser read it as a back/forward navigation out of the lesson --
        a zoomed page is wide enough to reach an end often. */}
      <div
        ref={scrollRef}
        style={{ marginLeft: -fitMarginWidth, marginRight: -fitMarginWidth }}
        // Deliberately not transitioned to match the notch's 250ms slide. The
        // page rows take their new width in the same render, so an animating
        // box around already-resized content is briefly narrower than what it
        // holds while the drawer *closes* -- which is a horizontal scrollbar
        // appearing and vanishing for a quarter of a second on any platform
        // that draws them in the layout. The page itself never moves either
        // way (the row is centred, so its left edge stays at the column's),
        // so what snaps is an all-but-empty strip beside it.
        className="overflow-x-auto overscroll-x-contain"
      >
        {pageWidth > 0 &&
          Array.from({ length: numPages }, (_, i) => (
            <PdfPage
              key={i + 1}
              pdfDoc={pdfDoc}
              documentId={documentId}
              pageNumber={i + 1}
              width={pageWidth}
              marginWidth={marginWidth}
              gap={gap}
              defaultAspect={firstAspect}
              tool={tool}
              penSeen={penSeen}
              onPenSeen={markPenSeen}
              flashY={flash?.page === i + 1 ? flash : null}
              sourceRects={sourceRects?.get(i + 1) ?? null}
              onEdit={edit}
              onUndo={undo}
            />
          ))}
      </div>
    </div>
  );
}

/** A page's words -- or, with `letters`, its letters -- with their boxes,
 * in page units (pdf-geometry). Words find quoted passages; letters are
 * what a highlight is marked by. */
async function pageWords(page: PDFPageProxy, letters = false): Promise<PageWord[]> {
  const base = page.getViewport({ scale: 1 });
  const content = await page.getTextContent();
  const items = content.items.flatMap((item) =>
    "str" in item
      ? [
          {
            str: item.str,
            transform: pdfjsLib.Util.transform(base.transform, item.transform),
            width: item.width,
            ascent: content.styles[item.fontName]?.ascent,
            descent: content.styles[item.fontName]?.descent,
            fontName: item.fontName,
            fontFamily: content.styles[item.fontName]?.fontFamily,
          },
        ]
      : [],
  );
  const boxes = letters ? lettersFromTextItems : wordsFromTextItems;
  return boxes(items, base.width, base.height, measureText);
}

let measureContext: CanvasRenderingContext2D | null | undefined;

/** Measures in the PDF's own font where pdf.js has loaded it into the
 * page (it registers each under its internal name once a page using it is
 * drawn), else in the generic family it reports -- either way far closer
 * to the real glyph widths than an even share per character. */
const measureText: MeasureText = (text, item) => {
  if (measureContext === undefined) {
    measureContext = document.createElement("canvas").getContext("2d");
  }
  if (!measureContext) return 0;
  const fallback = item.fontFamily || "sans-serif";
  measureContext.font = `100px ${item.fontName ? `"${item.fontName}", ` : ""}${fallback}`;
  return measureContext.measureText(text).width;
};

/** Where each quoted passage falls, page by page. Searches every page --
 * the passage could be anywhere, and pages far from the reader haven't
 * loaded their words yet. */
async function findSources(
  pdfDoc: PDFDocumentProxy,
  numPages: number,
  quotes: string[],
): Promise<Map<number, PageHighlight["rects"]>> {
  const found = new Map<number, PageHighlight["rects"]>();
  for (let n = 1; n <= numPages; n += 1) {
    const words = await pageWords(await pdfDoc.getPage(n));
    for (const quote of quotes) {
      const range = wordsForQuote(words, quote);
      if (range) found.set(n, [...(found.get(n) ?? []), ...rectsForRange(words, ...range)]);
    }
  }
  return found;
}

function pageElementId(page: number) {
  return `pdf-page-${page}`;
}

async function outlineOf(doc: PDFDocumentProxy): Promise<PdfOutlineItem[]> {
  const outline = await doc.getOutline().catch(() => null);
  if (!outline) return [];
  const items: PdfOutlineItem[] = [];
  // Two levels: chapters and their sections. Deeper trees make a TOC drawer
  // too long to scan.
  const walk = async (nodes: typeof outline, depth: number) => {
    for (const node of nodes) {
      try {
        const dest =
          typeof node.dest === "string" ? await doc.getDestination(node.dest) : node.dest;
        if (dest && dest[0]) {
          const pageIndex = await doc.getPageIndex(
            dest[0] as Parameters<PDFDocumentProxy["getPageIndex"]>[0],
          );
          const page = await doc.getPage(pageIndex + 1);
          const [, , , pageTop] = page.view;
          // XYZ destinations carry the top in PDF units, measured from the
          // bottom of the page.
          const top = dest[1] && (dest[1] as { name?: string }).name === "XYZ" ? dest[3] : null;
          items.push({
            id: `outline-${items.length}`,
            label: node.title,
            page: pageIndex + 1,
            y:
              typeof top === "number" && pageTop
                ? Math.min(1, Math.max(0, 1 - top / pageTop))
                : null,
          });
        }
      } catch {
        // An outline entry pointing nowhere is skipped, not fatal.
      }
      if (depth < 1 && node.items.length > 0) await walk(node.items, depth + 1);
    }
  };
  await walk(outline, 0);
  return items;
}

interface Gesture {
  kind: "pen" | "highlight" | "eraser";
  pointerId: number;
  before: PageInk;
  points: StrokePoint[];
  width: number;
  anchor: PageWord | null;
  current: PageWord | null;
  erased: PageInk | null;
}

function PdfPage({
  pdfDoc,
  documentId,
  pageNumber,
  width,
  marginWidth,
  gap,
  defaultAspect,
  tool,
  penSeen,
  onPenSeen,
  flashY,
  sourceRects,
  onEdit,
  onUndo,
}: {
  pdfDoc: PDFDocumentProxy;
  documentId: string;
  pageNumber: number;
  width: number;
  /** Each margin's width in pixels; 0 when the window is too narrow to
   * leave any room beside the page. */
  marginWidth: number;
  /** The gap below this page, scaled by the zoom like everything else. */
  gap: number;
  defaultAspect: number;
  tool: LessonTool;
  penSeen: boolean;
  onPenSeen: () => void;
  flashY: { y: number; at: number } | null;
  sourceRects: PageHighlight["rects"] | null;
  onEdit: (page: number, before: PageInk, after: PageInk) => void;
  onUndo: () => boolean;
}) {
  const { t } = useI18n();
  const toast = useToast();
  const sheetRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [near, setNear] = useState(false);
  const [page, setPage] = useState<PDFPageProxy | null>(null);
  const [letters, setLetters] = useState<PageWord[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [draft, setDraft] = useState<{ points: StrokePoint[]; width: number } | null>(null);
  const [preview, setPreview] = useState<PageHighlight["rects"] | null>(null);
  const [erasing, setErasing] = useState<PageInk | null>(null);
  const gesture = useRef<Gesture | null>(null);
  const touches = useRef(new Map<number, { x: number; y: number; at: number }>());
  const twoFinger = useRef<{ at: number; moved: boolean } | null>(null);

  const viewport = page?.getViewport({ scale: 1 });
  const aspect = viewport ? viewport.height / viewport.width : defaultAspect;
  const height = Math.round(width * aspect);
  const pointsWide = viewport?.width ?? 600;
  const totalWidth = width + 2 * marginWidth;
  // The margins' real size in page units (pageLayout), which is what ink in
  // them is stored in.
  const marginFraction = width > 0 ? marginWidth / width : 0;

  useEffect(() => {
    const sheet = sheetRef.current;
    if (!sheet || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      ([entry]) => setNear(entry?.isIntersecting ?? false),
      {
        rootMargin: RENDER_MARGIN,
      },
    );
    observer.observe(sheet);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!near || page) return;
    let cancelled = false;
    void pdfDoc.getPage(pageNumber).then((loaded) => {
      if (!cancelled) setPage(loaded);
    });
    return () => {
      cancelled = true;
    };
  }, [near, page, pdfDoc, pageNumber]);

  // Render at device resolution; release the bitmap when scrolled far away.
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || !page) return;
    if (!near) {
      canvas.width = 0;
      canvas.height = 0;
      return;
    }
    const ratio = window.devicePixelRatio || 1;
    const scaled = page.getViewport({
      scale: (width * ratio) / page.getViewport({ scale: 1 }).width,
    });
    canvas.width = Math.floor(scaled.width);
    canvas.height = Math.floor(scaled.height);
    let renderTask: RenderTask | null = page.render({ canvas, viewport: scaled });
    renderTask.promise.catch((error: { name?: string }) => {
      // Cancelling in the cleanup below rejects the task's promise. That's
      // the expected path on a fast zoom or scroll, not a failure.
      if (error?.name !== "RenderingCancelledException") setFailed(true);
    });
    return () => {
      // pdf.js tracks in-use canvases in a module-level set and throws
      // "Cannot use the same canvas during multiple render() operations" if
      // a second render starts before the first finishes or is cancelled.
      renderTask?.cancel();
      renderTask = null;
    };
  }, [page, near, width]);

  // Letter boxes, for letter-level highlighting. Loaded once per page.
  useEffect(() => {
    if (!near || !page || letters) return;
    let cancelled = false;
    void pageWords(page, true).then((found) => {
      if (!cancelled) setLetters(found);
    });
    return () => {
      cancelled = true;
    };
  }, [near, page, letters]);

  const { data: ink = EMPTY_INK } = useQuery({
    queryKey: ["page-ink", documentId, pageNumber],
    queryFn: () => getBrowserApiClient().getPageInk(documentId, pageNumber),
    enabled: near,
  });

  /** A pointer position in page units, measured off the sheet so a point on
   * the page keeps the coordinates it always had. The margins extend the x
   * range either side; y stays on the page, since the margins are exactly
   * as tall as it is. */
  function pointOf(event: { clientX: number; clientY: number }): StrokePoint {
    const rect = sheetRef.current!.getBoundingClientRect();
    return {
      x: Math.min(
        1 + marginFraction,
        Math.max(-marginFraction, (event.clientX - rect.left) / rect.width),
      ),
      y: Math.min(1, Math.max(0, (event.clientY - rect.top) / rect.height)),
    };
  }

  function eraseAt(base: PageInk, point: StrokePoint): PageInk {
    // Scaled by the eraser's size, as the nib is by the pen's. `medium` is
    // `ERASER_POINTS` exactly, so this is the reach it has always had unless
    // somebody chooses otherwise.
    const size = tool?.kind === "eraser" ? tool.size : "medium";
    const radius = (ERASER_POINTS * PEN_SIZE_SCALE[size]) / pointsWide;
    return {
      strokes: base.strokes.filter((s) => !strokeHit(s, point.x, point.y, radius, aspect)),
      highlights: base.highlights.filter((h) => !highlightHit(h, point.x, point.y)),
    };
  }

  function handlePointerDown(event: ReactPointerEvent<HTMLDivElement>) {
    if (!tool || tool.kind === "note") return;
    const { pointerType } = event;
    if (pointerType === "pen" && !penSeen) onPenSeen();

    if (pointerType === "touch") {
      touches.current.set(event.pointerId, { x: event.clientX, y: event.clientY, at: Date.now() });
      // A second finger within the tap window: this is a two-finger tap
      // (undo), not a stroke -- drop whatever the first finger started.
      if (touches.current.size === 2) {
        const first = [...touches.current.values()][0]!;
        if (Date.now() - first.at < TWO_FINGER_TAP_MS) {
          twoFinger.current = { at: first.at, moved: false };
          gesture.current = null;
          setDraft(null);
          setPreview(null);
          setErasing(null);
        }
        return;
      }
      // Once a stylus has been seen, fingers only scroll.
      if (penSeen) return;
    }

    event.preventDefault();
    event.currentTarget.setPointerCapture?.(event.pointerId);
    const point = pointOf(event);
    const before = { strokes: ink.strokes, highlights: ink.highlights };

    if (tool.kind === "pen") {
      const pressure = pointerType === "pen" && event.pressure > 0 ? event.pressure : null;
      const widthPoints =
        (pressure === null ? PEN_POINTS : 1 + pressure * 0.7) * PEN_SIZE_SCALE[tool.size];
      const width = widthPoints / pointsWide;
      gesture.current = {
        kind: "pen",
        pointerId: event.pointerId,
        before,
        points: [point],
        width,
        anchor: null,
        current: null,
        erased: null,
      };
      setDraft({ points: [point], width });
      return;
    }

    if (tool.kind === "eraser") {
      const erased = eraseAt(before, point);
      gesture.current = {
        kind: "eraser",
        pointerId: event.pointerId,
        before,
        points: [],
        width: 0,
        anchor: null,
        current: null,
        erased,
      };
      setErasing(erased);
      return;
    }

    if (!letters || letters.length === 0) {
      toast(letters ? t("lesson.pdfView.noText") : t("lesson.pdfView.stillReading"));
      return;
    }
    const letter = wordAt(letters, point.x, point.y);
    if (!letter) return;
    gesture.current = {
      kind: "highlight",
      pointerId: event.pointerId,
      before,
      points: [],
      width: 0,
      anchor: letter,
      current: letter,
      erased: null,
    };
    setPreview(rectsForRange(letters, letter.index, letter.index));
  }

  function handlePointerMove(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch" && twoFinger.current) {
      const start = touches.current.get(event.pointerId);
      if (
        start &&
        Math.hypot(event.clientX - start.x, event.clientY - start.y) > TWO_FINGER_TAP_SLOP
      ) {
        twoFinger.current.moved = true;
      }
      return;
    }
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    // Coalesced events keep fast strokes smooth: the browser batches pointer
    // moves per frame, and the batch holds every sample in between.
    const native = event.nativeEvent as PointerEvent;
    const samples = native.getCoalescedEvents?.() ?? [native];

    if (current.kind === "pen") {
      for (const sample of samples.length ? samples : [native])
        current.points.push(pointOf(sample));
      setDraft({ points: [...current.points], width: current.width });
    } else if (current.kind === "eraser" && current.erased) {
      let next = current.erased;
      for (const sample of samples.length ? samples : [native])
        next = eraseAt(next, pointOf(sample));
      if (next !== current.erased) {
        current.erased = next;
        setErasing(next);
      }
    } else if (current.kind === "highlight" && letters && current.anchor) {
      const point = pointOf(event);
      const letter = wordAt(letters, point.x, point.y);
      if (letter && letter.index !== current.current?.index) {
        current.current = letter;
        setPreview(rectsForRange(letters, current.anchor.index, letter.index));
      }
    }
  }

  function handlePointerUp(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.pointerType === "touch") {
      touches.current.delete(event.pointerId);
      const tap = twoFinger.current;
      if (tap && touches.current.size === 0) {
        twoFinger.current = null;
        if (!tap.moved && Date.now() - tap.at < TWO_FINGER_TAP_MS && !onUndo()) {
          toast(t("lesson.nothingToUndo"));
        }
        return;
      }
    }
    const current = gesture.current;
    if (!current || current.pointerId !== event.pointerId) return;
    gesture.current = null;

    if (current.kind === "pen") {
      setDraft(null);
      if (!tool || tool.kind !== "pen") return;
      const stroke: Stroke = {
        color: pageColors.pens[tool.color],
        width: current.width,
        points: current.points,
      };
      onEdit(pageNumber, current.before, {
        strokes: [...current.before.strokes, stroke],
        highlights: current.before.highlights,
      });
    } else if (current.kind === "eraser") {
      setErasing(null);
      const after = current.erased;
      // A gesture that changed nothing isn't recorded (design.md §10).
      if (
        after &&
        (after.strokes.length !== current.before.strokes.length ||
          after.highlights.length !== current.before.highlights.length)
      ) {
        onEdit(pageNumber, current.before, after);
      }
    } else if (current.kind === "highlight" && letters && current.anchor && current.current) {
      setPreview(null);
      if (!tool || tool.kind !== "highlight") return;
      const rects = rectsForRange(letters, current.anchor.index, current.current.index);
      if (rects.length === 0) return;
      onEdit(pageNumber, current.before, {
        strokes: current.before.strokes,
        // Cut out of what is already there before this one goes on top: the
        // fills are translucent, so two marks left over the same words mix
        // into a colour that is in neither swatch (clearHighlightRects).
        highlights: [
          ...clearHighlightRects(current.before.highlights, rects),
          { color: colorName(tool.color), rects },
        ],
      });
    }
  }

  const shown = erasing ?? ink;
  const marking = tool !== null && tool.kind !== "note";

  // Tinted only while the pen or eraser is in hand: a faint panel beside
  // every page of a 400-page book would be noise, but at the moment the pen
  // comes out it is the only thing that says "you can write here".
  const inkTool = tool?.kind === "pen" || tool?.kind === "eraser";

  return (
    // The page and its margins. Margins off (marginWidth 0) makes this
    // exactly the sheet, as it was before they existed.
    <div
      style={{ width: totalWidth, height, marginBottom: gap }}
      className="relative mx-auto select-none [-webkit-touch-callout:none]"
    >
      {marginWidth > 0 && inkTool && (
        <>
          {/* Decorative: the page beside them carries the accessible name,
              and the ink itself is not something a screen reader can read. */}
          <div
            aria-hidden="true"
            style={{ width: marginWidth }}
            className="pointer-events-none absolute top-0 left-0 h-full rounded-l-sm bg-muted/60"
          />
          <div
            aria-hidden="true"
            style={{ width: marginWidth }}
            className="pointer-events-none absolute top-0 right-0 h-full rounded-r-sm bg-muted/60"
          />
        </>
      )}

      {/* The page and the ink on it, inverted as one unit in dark mode
          (design.md §13). The ink has to be inside this, not beside it:
          `.book-page` is what carries the filter, and ink left outside it
          stayed its drawn colour while the page under it flipped --
          graphite on a now-dark page. The margin tints are deliberately
          outside, because they are theme colours that already follow the
          theme and must not be inverted a second time. */}
      <div className="book-page absolute inset-0">
        <div
          id={pageElementId(pageNumber)}
          ref={sheetRef}
          role="img"
          aria-label={t("lesson.pdfView.page", { number: pageNumber })}
          style={{ width, height, left: marginWidth }}
          className="absolute top-0 bg-white shadow-page"
        >
          <canvas ref={canvasRef} className="pointer-events-none absolute inset-0 h-full w-full" />
          {failed && (
            <p className="absolute inset-0 flex items-center justify-center text-sm text-[#c8372d]">
              This page couldn&apos;t be drawn.
            </p>
          )}

          {/* Highlights, positioned in page units so they scale with the page
            for free. Word-anchored, so they never leave the sheet. */}
          <div className="pointer-events-none absolute inset-0">
            {shown.highlights.map((highlight, h) =>
              highlight.rects.map(([x0, y0, x1, y1], r) => (
                <i
                  key={`${h}-${r}`}
                  className={`absolute rounded-[1px] mix-blend-multiply ${HIGHLIGHT_FILL[highlightIndex(highlight.color)]}`}
                  style={rectStyle(x0, y0, x1, y1)}
                />
              )),
            )}
            {/* Quiz sources: orange fill with an underline (design.md §1). */}
            {sourceRects?.map(([x0, y0, x1, y1], r) => (
              <i
                key={`s${r}`}
                data-source=""
                className="absolute rounded-[1px] bg-[rgba(255,140,0,0.22)] shadow-[inset_0_-2px_#ff7a00]"
                style={rectStyle(x0, y0, x1, y1)}
              />
            ))}
            {preview?.map(([x0, y0, x1, y1], r) => (
              <i
                key={`p${r}`}
                className="absolute rounded-[1px] bg-[rgba(47,111,159,0.16)]"
                style={rectStyle(x0, y0, x1, y1)}
              />
            ))}
            {flashY && (
              <i
                key={flashY.at}
                className="absolute right-[4%] left-[4%] h-[3%] animate-[heading-flash_1.6s_ease_forwards] rounded-[3px] bg-[rgba(255,200,0,0.5)]"
                style={{ top: `${Math.max(0, flashY.y * 100 - 1)}%` }}
              />
            )}
          </div>
        </div>

        {/* Ink over the page *and* its margins: the viewBox starts a margin's
          width to the left of the page and ends one to the right, so a
          stroke keeps page coordinates wherever it was drawn and every
          stroke made before margins existed lands exactly where it did.

          Clipped to that box (SVG's default), which is what keeps margin ink
          inside the margin it was drawn in: on a window too narrow to give the
          margins their full width, a stroke written out near their edge on a
          wider screen is simply not shown. It is still stored, and still saved
          by every later edit. `overflow-visible` instead let such strokes
          paint into the page's own gutter, beside a margin that had no room
          for them. */}
        <svg
          viewBox={`${-1000 * marginFraction} 0 ${1000 * (1 + 2 * marginFraction)} ${1000 * aspect}`}
          preserveAspectRatio="none"
          className="pointer-events-none absolute inset-0 h-full w-full"
          aria-hidden="true"
        >
          {shown.strokes.map((stroke, i) => (
            <path
              key={i}
              d={strokePath(stroke.points, 1000, 1000 * aspect)}
              fill="none"
              stroke={stroke.color}
              strokeWidth={stroke.width * 1000}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          ))}
          {draft && tool?.kind === "pen" && (
            <path
              d={strokePath(draft.points, 1000, 1000 * aspect)}
              fill="none"
              stroke={pageColors.pens[tool.color]}
              strokeWidth={draft.width * 1000}
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          )}
        </svg>
      </div>

      {marking && (
        <div
          onPointerDown={handlePointerDown}
          onPointerMove={handlePointerMove}
          onPointerUp={handlePointerUp}
          onPointerCancel={handlePointerUp}
          // Until a stylus shows up, a finger draws, so the page mustn't
          // scroll under it; after that, fingers scroll and only the pen draws.
          style={{ touchAction: penSeen ? "pan-x pan-y pinch-zoom" : "none" }}
          className="absolute inset-0 cursor-crosshair"
        />
      )}
    </div>
  );
}

const HIGHLIGHT_FILL = [
  "bg-highlight0",
  "bg-highlight1",
  "bg-highlight2",
  "bg-highlight3",
  "bg-highlight4",
] as const;

function rectStyle(x0: number, y0: number, x1: number, y1: number): React.CSSProperties {
  return {
    left: `${x0 * 100}%`,
    top: `${y0 * 100}%`,
    width: `${(x1 - x0) * 100}%`,
    height: `${(y1 - y0) * 100}%`,
  };
}
