import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { PixelRatio } from "react-native";
import type { PinchGestureHandler, TapGestureHandler } from "react-native-gesture-handler";
import { GestureHandlerRootView, State } from "react-native-gesture-handler";
import {
  createGestureController,
  fireGestureHandler,
  getByGestureTestId,
} from "react-native-gesture-handler/jest-utils";

import { SPACER_CHUNK } from "./pdf-zoom";
import {
  lettersOfWords,
  PdfLessonView,
  type PdfTool,
  rectsForWords,
  wordAt,
} from "./pdf-lesson-view";

const mockGetPageInk = jest.fn();
const mockGetPageWords = jest.fn();
const mockUpdatePageInk = jest.fn();
const mockAuthHeaders = jest.fn();

jest.mock("@/lib/api-client", () => ({
  getApiClient: () => ({
    getPageInk: mockGetPageInk,
    getPageWords: mockGetPageWords,
    updatePageInk: mockUpdatePageInk,
    // The page images are fetched by the image view rather than by the
    // client, so what it hands over is an address and a header.
    pageImageUrl: (documentId: string, page: number, width: number) =>
      `http://api.test/v1/documents/${documentId}/pages/${page}/image?width=${width}`,
    authHeaders: mockAuthHeaders,
  }),
}));

// "Hello world" on one line, "Next" on the line below.
const WORDS = [
  { text: "Hello", box: [0.1, 0.1, 0.3, 0.14] as [number, number, number, number], line: 1 },
  { text: "world", box: [0.32, 0.1, 0.5, 0.14] as [number, number, number, number], line: 1 },
  { text: "Next", box: [0.1, 0.2, 0.25, 0.24] as [number, number, number, number], line: 2 },
];

type ViewProps = Partial<Parameters<typeof PdfLessonView>[0]>;

function renderView(tool: PdfTool, props: ViewProps = {}) {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  // The root view is not decoration: a GestureDetector outside one throws,
  // because nothing below it would ever be offered a gesture. The app mounts
  // it once, in src/app/_layout.tsx.
  const tree = (withTool: PdfTool) => (
    <GestureHandlerRootView>
      <QueryClientProvider client={queryClient}>
        <PdfLessonView documentId="d1" pageCount={3} tool={withTool} viewportTop={0} {...props} />
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
  const result = render(tree(tool));
  return { ...result, setTool: (next: PdfTool) => result.rerender(tree(next)) };
}

/**
 * Lays the column out at `width`, which is what gives the pages a size, and
 * waits for the token the page images are fetched with.
 *
 * `top` is where the column sits inside the lesson's scroll content -- below
 * its header, title and dots in the real screen. Left at 0 it hides any
 * confusion between lesson-absolute and column-relative offsets, which is
 * exactly the bug it was left at 0 for.
 */
async function layOutColumn(width = 300, top = 0) {
  fireEvent(await screen.findByTestId("pdf-column"), "layout", {
    nativeEvent: { layout: { x: 0, y: top, width, height: 1000 } },
  });
  // Whichever pages are near the one being read -- not page 1, which is not
  // drawn at all when the reader is further down the book.
  await waitFor(() => expect(screen.getAllByTestId(/^pdf-page-image-\d+$/)).not.toHaveLength(0));
}

/** The address a page's image was asked for at. */
function imageUrl(testID: string): string {
  return screen.getByTestId(testID).props.source.uri;
}

/** One flat style object from whatever nesting a style prop arrived in. */
function flatten(style: unknown): Record<string, number> {
  return Object.assign({}, ...[style].flat(5).filter(Boolean));
}

/** The stand-in space under one testID, which is several views so that none
 * of them is taller than a platform will draw. */
function spacerHeight(testID: string): number {
  return screen
    .queryAllByTestId(testID)
    .reduce((total, piece) => total + (flatten(piece.props.style).height ?? 0), 0);
}

/**
 * A pinch, as the gesture handler reports one: a scale and the midpoint
 * between the fingers, in the column's own coordinates. Nothing here counts
 * touches, which is the point -- that is what the library is for.
 */
function pinch(scale: number, focal: { x: number; y: number } = { x: 0, y: 0 }) {
  const at = { focalX: focal.x, focalY: focal.y };
  act(() =>
    fireGestureHandler<PinchGestureHandler>(getByGestureTestId("pdf-pinch"), [
      { state: State.BEGAN, scale: 1, ...at },
      // Activation is a state change, so it arrives as onStart; the frame
      // after it is the first update, and that is where the anchor is taken.
      { state: State.ACTIVE, scale: 1, ...at },
      { state: State.ACTIVE, scale, ...at },
      { state: State.END, scale, ...at },
    ]),
  );
}

/** A double tap at a point in the column's own coordinates. */
function doubleTap(at: { x: number; y: number }) {
  act(() =>
    fireGestureHandler<TapGestureHandler>(getByGestureTestId("pdf-double-tap"), [
      { state: State.BEGAN, x: at.x, y: at.y },
      { state: State.ACTIVE, x: at.x, y: at.y },
      { state: State.END, x: at.x, y: at.y },
    ]),
  );
}

beforeEach(() => {
  // The reader logs one line per committed zoom in dev, which is noise here.
  jest.spyOn(console, "log").mockImplementation(() => {});
  // A phone: a 220pt page at three device pixels each is 660 across, so the
  // fit-width rung of the ladder is 960, and zooming to 2x reaches for 1600.
  jest.spyOn(PixelRatio, "get").mockReturnValue(3);
  mockAuthHeaders.mockReset().mockResolvedValue({ Authorization: "Bearer test-token" });
  mockGetPageInk.mockReset().mockResolvedValue({ strokes: [], highlights: [] });
  mockGetPageWords.mockReset().mockResolvedValue({ words: WORDS });
  mockUpdatePageInk
    .mockReset()
    .mockImplementation((_d, _p, body) => Promise.resolve({ highlights: [], ...body }));
});

test("words on one line join into one rectangle, a new line starts another", () => {
  const rects = rectsForWords(WORDS);
  expect(rects).toHaveLength(2);
  expect(rects[0]![0]).toBeCloseTo(0.098);
  expect(rects[0]![2]).toBeCloseTo(0.502);
});

test("a tap between two words picks the nearer one", () => {
  expect(wordAt(WORDS, 0.2, 0.12)).toBe(0);
  expect(wordAt(WORDS, 0.315, 0.12)).toBe(1);
  expect(wordAt(WORDS, 0.9, 0.5)).toBeNull();
});

test("each word splits into letters, by their typical widths, ending where the word does", () => {
  const letters = lettersOfWords(WORDS);
  expect(letters.map((l) => l.text).join("")).toBe("HelloworldNext");
  const hello = letters.slice(0, 5);
  expect(hello[0]!.box[0]).toBeCloseTo(0.1);
  expect(hello[4]!.box[2]).toBeCloseTo(0.3);
  // An "l" is narrower than an "H".
  const width = (box: number[]) => box[2]! - box[0]!;
  expect(width(hello[2]!.box)).toBeLessThan(width(hello[0]!.box));
  // Letters keep their word's line, so a run of them joins per line.
  expect(letters[10]!.line).toBe(2);
});

describe("drawing the pages", () => {
  test("every page is its own card, and the ones near it are drawn", async () => {
    renderView(null);
    await layOutColumn(300);

    expect(screen.getByTestId("pdf-page-1")).toBeTruthy();
    expect(screen.getByTestId("pdf-page-3")).toBeTruthy();
    // Three pages, all within the window around the one being read.
    expect(screen.getByTestId("pdf-page-image-2")).toBeTruthy();
    expect(screen.getByTestId("pdf-page-image-3")).toBeTruthy();
  });

  test("a page is asked for by page number, at a width off the API's ladder", async () => {
    renderView(null);
    await layOutColumn(300);

    expect(imageUrl("pdf-page-image-fit-1")).toBe(
      "http://api.test/v1/documents/d1/pages/1/image?width=640",
    );
    expect(imageUrl("pdf-page-image-fit-2")).toContain("/pages/2/image?width=640");
  });

  test("nothing is fetched before the token to fetch it with has arrived", async () => {
    let handOverToken = (_headers: Record<string, string>) => {};
    mockAuthHeaders.mockReturnValue(
      new Promise<Record<string, string>>((resolve) => {
        handOverToken = resolve;
      }),
    );
    renderView(null);
    fireEvent(await screen.findByTestId("pdf-column"), "layout", {
      nativeEvent: { layout: { x: 0, y: 0, width: 300, height: 1000 } },
    });

    // An image fetched without one would 401, and a 401 is cached as a
    // broken image; so the page waits and says it is loading.
    expect(screen.queryByTestId("pdf-page-image-1")).toBeNull();
    expect(screen.getByText("Loading PDF...")).toBeTruthy();

    await act(async () => handOverToken({ Authorization: "Bearer test-token" }));

    expect(await screen.findByTestId("pdf-page-image-1")).toBeTruthy();
  });

  test("the column takes its shape from the page that loaded, not from A4", async () => {
    renderView(null);
    await layOutColumn(300);
    const height = (page: number) =>
      Object.assign({}, ...[screen.getByTestId(`pdf-page-${page}`).props.style].flat(5)).height;

    // A4 until a page says otherwise: 200 * 1.414.
    expect(height(1)).toBeCloseTo(282.8, 1);

    // A landscape page, as the image view reports it on load.
    act(() =>
      fireEvent(screen.getByTestId("pdf-page-image-fit-1"), "load", {
        source: { width: 960, height: 480 },
      }),
    );

    expect(height(1)).toBe(100); // 200 * 0.5
  });

  test("pages nobody is near are stand-in space, not four hundred cards", async () => {
    // View count is what Android pays for on every traversal, so everything
    // outside the window is the space it takes and nothing else -- cut into
    // pieces no taller than a platform will draw (SPACER_CHUNK).
    renderView(null, { pageCount: 20 });
    await layOutColumn(300);

    // Reading page 1, so there is nothing above and 17 pages below: at a
    // 200pt page on a 300pt column, a stride is 282.8 + 18.
    expect(screen.queryAllByTestId("pdf-pages-before")).toHaveLength(0);
    expect(screen.queryByTestId("pdf-page-row-12")).toBeNull();
    expect(spacerHeight("pdf-pages-after")).toBeCloseTo(17 * (200 * 1.414 + 18), 1);
    // And none of those pieces is one enormous view.
    for (const piece of screen.getAllByTestId("pdf-pages-after")) {
      expect(flatten(piece.props.style).height).toBeLessThanOrEqual(SPACER_CHUNK);
    }
  });

  test("the stand-in space keeps every page where the arithmetic says it is", async () => {
    // The column's height has to be the same as if every page were mounted,
    // or the scroll offset would stop meaning the page it means.
    renderView(null, { pageCount: 20, viewportTop: 9 * (200 * 1.414 + 18) });
    await layOutColumn(300);
    const stride = 200 * 1.414 + 18;

    // Reading page 10 (index 9), so pages 8-12 are mounted: seven stand in
    // above, eight below, and each mounted row carries its own gap -- so the
    // two spacers plus five strides are exactly the twenty-page column.
    expect(spacerHeight("pdf-pages-before")).toBeCloseTo(7 * stride, 1);
    expect(spacerHeight("pdf-pages-after")).toBeCloseTo(8 * stride, 1);
    expect(flatten(screen.getByTestId("pdf-page-row-10").props.style).marginBottom).toBeCloseTo(
      18,
      6,
    );
    expect(7 * stride + 5 * stride + 8 * stride).toBeCloseTo(20 * stride, 6);
  });

  test("a page with nothing drawn on it mounts no drawing canvas", async () => {
    // One canvas is one native drawing surface the size of a page, and most
    // pages of most books have nothing on them.
    renderView(null);
    await layOutColumn(300);

    expect(screen.queryAllByLabelText("Drawing canvas")).toHaveLength(0);
  });

  test("a page with ink on it does mount one, tool or no tool", async () => {
    mockGetPageInk.mockResolvedValue({
      strokes: [{ color: "#1D1F23", width: 0.006, points: [{ x: 0.2, y: 0.2 }] }],
      highlights: [],
    });
    renderView(null);
    await layOutColumn(300);

    expect(await screen.findAllByLabelText("Drawing canvas")).not.toHaveLength(0);
  });

  test("the shape comes from the first page that loads, whichever page that is", async () => {
    // Only the pages around the reader are mounted, so a reader who arrives
    // anywhere but the top never mounts page 1 -- and keying the column's
    // shape to page 1 would lay a whole book out as A4.
    renderView(null);
    await layOutColumn(300);
    const height = (page: number) =>
      Object.assign({}, ...[screen.getByTestId(`pdf-page-${page}`).props.style].flat(5)).height;

    act(() =>
      fireEvent(screen.getByTestId("pdf-page-image-fit-2"), "load", {
        source: { width: 1280, height: 640 },
      }),
    );

    expect(height(1)).toBe(100); // 200 * 0.5, from page 2's size

    // And the first size to arrive wins: a later page of a different shape
    // must not re-lay out the column under the reader.
    act(() =>
      fireEvent(screen.getByTestId("pdf-page-image-fit-3"), "load", {
        source: { width: 1000, height: 3000 },
      }),
    );

    expect(height(1)).toBe(100);
  });

  test("one page failing to load does not take the lesson down with it", async () => {
    renderView(null);
    await layOutColumn(300);
    jest.spyOn(console, "warn").mockImplementation(() => {});

    act(() => fireEvent(screen.getByTestId("pdf-page-image-fit-2"), "error", { error: "404" }));

    expect(screen.queryByTestId("pdf-page-image-fit-2")).toBeNull();
    expect(screen.getByTestId("pdf-page-image-fit-1")).toBeTruthy();
    expect(screen.getByTestId("pdf-page-image-fit-3")).toBeTruthy();
  });
});

test("with a marker up, press and hold, then drag, saves a highlight letter by letter", async () => {
  const onMarkingChange = jest.fn();
  renderView({ type: "highlight", color: "blue" }, { onMarkingChange });
  await layOutColumn(300);
  await waitFor(() => expect(mockGetPageWords).toHaveBeenCalledWith("d1", 1));
  // Letters exist once the page's words have arrived.
  await act(() => mockGetPageWords.mock.results[0]!.value);
  const layer = screen.getByTestId("pdf-mark-layer-1");
  // In a 300pt column the page is 200pt wide -- it makes room for a margin
  // either side (MARGIN_FRACTION) -- and 200 * 1.414 tall. The mark layer
  // sits on the page, so a touch is measured against the page, not the row.
  const width = 300 - 2 * 50;
  const height = width * 1.414;
  const from = { x: 0.2 * width, y: 0.12 * height }; // the "e" of "Hello"
  const to = { x: 0.12 * width, y: 0.22 * height }; // the "N" of "Next"

  fireEvent(layer, "responderGrant", {
    nativeEvent: { locationX: from.x, locationY: from.y, pageX: from.x, pageY: from.y },
  });
  // The hold, waited on rather than slept through: a busy CI runner can fire
  // the timer late.
  await waitFor(() => expect(onMarkingChange).toHaveBeenLastCalledWith(true));
  expect(screen.getAllByTestId("pdf-mark-preview")).toHaveLength(1);

  fireEvent(layer, "responderMove", { nativeEvent: { pageX: to.x, pageY: to.y } });
  // Across two printed lines: one preview rectangle per line.
  expect(screen.getAllByTestId("pdf-mark-preview")).toHaveLength(2);
  fireEvent(layer, "responderRelease", { nativeEvent: {} });

  expect(onMarkingChange).toHaveBeenLastCalledWith(false);
  await waitFor(() =>
    expect(mockUpdatePageInk).toHaveBeenCalledWith("d1", 1, {
      strokes: [],
      highlights: [{ color: "blue", rects: rectsForWords(lettersOfWords(WORDS).slice(1, 11)) }],
    }),
  );
});

test("a quick swipe on a page is a scroll, not a mark", async () => {
  renderView({ type: "highlight", color: "blue" });
  await layOutColumn(300);
  await waitFor(() => expect(mockGetPageWords).toHaveBeenCalledWith("d1", 1));
  const layer = await screen.findByTestId("pdf-mark-layer-1");

  fireEvent(layer, "responderGrant", {
    nativeEvent: { locationX: 60, locationY: 50, pageX: 60, pageY: 50 },
  });
  fireEvent(layer, "responderMove", { nativeEvent: { pageX: 60, pageY: 120 } });
  await act(() => new Promise((resolve) => setTimeout(resolve, 300)));
  fireEvent(layer, "responderRelease", { nativeEvent: {} });

  expect(screen.queryByTestId("pdf-mark-preview")).toBeNull();
  expect(mockUpdatePageInk).not.toHaveBeenCalled();
});

describe("writing margins", () => {
  /** The page's own box, and the row holding it and its margins. */
  function widths(page = 1): { page: number; row: number } {
    const flatten = (style: unknown): Record<string, number> =>
      Object.assign({}, ...[style].flat(5).filter(Boolean));
    return {
      page: flatten(screen.getByTestId(`pdf-page-${page}`).props.style).width!,
      row: flatten(screen.getByTestId(`pdf-page-row-${page}`).props.style).width!,
    };
  }

  test("every page leaves room for a margin either side", async () => {
    renderView(null);
    await layOutColumn(300);

    // A quarter of the page each side, rounded to whole points, with the
    // page taking the rest -- so the three add up to the column exactly and
    // no page overflows it.
    const { page, row } = widths();
    expect(row).toBe(300);
    expect(page).toBe(200); // 300 - 2 * round(300 * 0.25 / 1.5)
    expect(page + 2 * 50).toBe(300);
  });

  test("picking up the pen tints the margins without resizing anything", async () => {
    renderView({ type: "pen", color: "#1D1F23", size: "medium" });
    await layOutColumn(300);
    const before = widths();

    await act(() => mockGetPageInk.mock.results[0]!.value);
    expect(widths()).toEqual(before);
  });

  test("ink drawn in a margin is stored outside the page, and keeps its width", async () => {
    renderView({ type: "pen", color: "#1D1F23", size: "medium" });
    await layOutColumn(300);

    // One canvas per page; page 1's is the first.
    const canvas = (await screen.findAllByLabelText("Drawing canvas"))[0]!;
    // A short stroke in the left margin: 30pt in from the row's left edge,
    // which is behind the page's own left edge.
    fireEvent(canvas, "responderGrant", { nativeEvent: { locationX: 30, locationY: 100 } });
    fireEvent(canvas, "responderMove", { nativeEvent: { locationX: 34, locationY: 140 } });
    fireEvent(canvas, "responderRelease", { nativeEvent: {} });

    await waitFor(() => expect(mockUpdatePageInk).toHaveBeenCalled());
    const [, , body] = mockUpdatePageInk.mock.calls[0]!;
    const stroke = body.strokes[0]!;
    // -0.18 at the row's left edge, 0 at the page's: 30pt in lands between.
    expect(stroke.points[0]!.x).toBeLessThan(0);
    expect(stroke.points[0]!.x).toBeGreaterThan(-0.18);
    // Widths are a fraction of the page, not of the wider row, so ink in a
    // margin is exactly as thick as ink on the page.
    expect(stroke.width).toBeCloseTo(0.006, 4);
  });

  test("ink already on a page is not rewritten when it loads", async () => {
    const stroke = {
      color: "#1D1F23",
      width: 0.006,
      points: [
        { x: 0.2, y: 0.2 },
        { x: 0.4, y: 0.3 },
      ],
    };
    mockGetPageInk.mockResolvedValue({ strokes: [stroke], highlights: [] });

    renderView({ type: "pen", color: "#1D1F23", size: "medium" });
    await layOutColumn(300);

    // The stored points are still the stored points, which is what keeps a
    // mark where it was drawn.
    await waitFor(() => expect(mockGetPageInk).toHaveBeenCalledWith("d1", 1));
    expect(mockUpdatePageInk).not.toHaveBeenCalled();
  });

  test("drawing on the page keeps the ink already in the margins", async () => {
    renderView({ type: "pen", color: "#1D1F23", size: "medium" });
    await layOutColumn(300);
    const canvas = (await screen.findAllByLabelText("Drawing canvas"))[0]!;

    // Drawn through the UI rather than seeded through the fetch, so there is
    // no "has the stored ink landed yet?" to race: the canvas keeps the
    // finished stroke locally until the save comes back.
    fireEvent(canvas, "responderGrant", { nativeEvent: { locationX: 30, locationY: 100 } });
    fireEvent(canvas, "responderMove", { nativeEvent: { locationX: 34, locationY: 140 } });
    fireEvent(canvas, "responderRelease", { nativeEvent: {} });
    await waitFor(() => expect(mockUpdatePageInk).toHaveBeenCalledTimes(1));

    // Now one on the page itself.
    fireEvent(canvas, "responderGrant", { nativeEvent: { locationX: 90, locationY: 100 } });
    fireEvent(canvas, "responderMove", { nativeEvent: { locationX: 120, locationY: 140 } });
    fireEvent(canvas, "responderRelease", { nativeEvent: {} });
    await waitFor(() => expect(mockUpdatePageInk).toHaveBeenCalledTimes(2));

    const [, , body] = mockUpdatePageInk.mock.calls[1]!;
    expect(body.strokes).toHaveLength(2);
    // The margin one is still there, outside the page, and the new one is on it.
    expect(body.strokes[0]!.points[0]!.x).toBeLessThan(0);
    expect(body.strokes[1]!.points[0]!.x).toBeGreaterThan(0);
  });

  test("the ink layer clips to the page and its margins", async () => {
    // Which is what keeps web-drawn ink beyond this platform's margins out
    // of the gutter, rather than painting it beside the page.
    renderView({ type: "pen", color: "#1D1F23", size: "medium" });
    await layOutColumn(300);

    const flatten = (style: unknown): Record<string, unknown> =>
      Object.assign({}, ...[style].flat(5).filter(Boolean));
    const layer = screen.getByTestId("pdf-page-row-1").props.children.at(-1);
    expect(flatten(layer.props.style).overflow).toBe("hidden");
  });
});

describe("pinch to zoom", () => {
  /** The row's width: the page and its margins, at this zoom. */
  function rowWidth(page = 1): number {
    const style = Object.assign(
      {},
      ...[screen.getByTestId(`pdf-page-row-${page}`).props.style].flat(5).filter(Boolean),
    );
    return style.width;
  }

  test("two fingers spreading zoom the page, and it commits when they lift", async () => {
    renderView(null);
    await layOutColumn(300);
    expect(rowWidth()).toBe(300);

    pinch(2);

    expect(rowWidth()).toBe(600);
  });

  test("the page is laid out larger -- and asks for a sharper image to fill it", async () => {
    // The whole point of rendering pages server-side: zooming in fetches
    // more pixels rather than magnifying the ones already on screen.
    renderView(null);
    await layOutColumn(300);
    expect(screen.queryByTestId("pdf-page-image-sharp-1")).toBeNull();

    pinch(2);

    expect(imageUrl("pdf-page-image-sharp-1")).toContain("width=1280");
    // The fit-width image stays up until the sharper one has loaded, so the
    // page sharpens instead of blinking.
    expect(imageUrl("pdf-page-image-fit-1")).toContain("width=640");
    act(() =>
      fireEvent(screen.getByTestId("pdf-page-image-sharp-1"), "load", {
        source: { width: 1600, height: 2262 },
      }),
    );
    expect(screen.queryByTestId("pdf-page-image-fit-1")).toBeNull();
  });

  test("a double tap zooms in, and the next one returns to fit-width", async () => {
    // Pinching back out is fiddly by nature: Android's scale detector gives
    // up once the fingers are within about 27mm, and halving a zoom means
    // halving the span. A tap is the way out, and it goes through the same
    // commit path as a pinch.
    const onZoomCommit = jest.fn();
    renderView(null, { pageCount: 20, viewportTop: 800, readViewportTop: () => 800, onZoomCommit });
    await layOutColumn(300);
    expect(rowWidth()).toBe(300);

    doubleTap({ x: 0, y: 1000 });

    expect(rowWidth()).toBe(600);
    // Anchored where the tap landed: content 1000 doubles to 2000 and has to
    // stay 200 below the top of the viewport.
    expect(onZoomCommit).toHaveBeenLastCalledWith(1800);

    doubleTap({ x: 0, y: 1500 });

    expect(rowWidth()).toBe(300);
  });

  test("a zoomed page drops its shadow and rounded corners", async () => {
    // Android redraws both for every visible card on every frame that moves
    // it, and past 1.5x the page's edges are off the screen, so there is
    // nothing there to see.
    renderView(null);
    await layOutColumn(300);
    expect(flatten(screen.getByTestId("pdf-page-1").props.style).elevation).toBe(12);

    pinch(2);

    const style = flatten(screen.getByTestId("pdf-page-1").props.style);
    expect(style.elevation).toBe(0);
    expect(style.borderRadius).toBe(0);
  });

  test("it does not zoom past three times, however hard you pull", async () => {
    renderView(null);
    await layOutColumn(300);

    pinch(50);

    expect(rowWidth()).toBe(900);
  });

  test("with a tool in hand the touch belongs to the tool", async () => {
    // Same rule the pen already follows: put it down to scroll -- and now,
    // to zoom.
    renderView({ type: "pen", color: "#1D1F23", size: "medium" });
    await layOutColumn(300);

    pinch(2);

    expect(rowWidth()).toBe(300);
  });

  test("the lesson is told to stop scrolling while a pinch is under way", async () => {
    const onZoomingChange = jest.fn();
    renderView(null, { onZoomingChange });
    await layOutColumn(300);

    pinch(1.4);

    // Locked as the fingers go down, unlocked as they lift -- in that order.
    expect(onZoomingChange.mock.calls[0]).toEqual([true]);
    expect(onZoomingChange).toHaveBeenLastCalledWith(false);
  });

  test("a pinch the system takes away still unlocks the lesson", async () => {
    // The iOS crash was in this path: a gesture that ends without a release.
    const onZoomingChange = jest.fn();
    const onZoomCommit = jest.fn();
    renderView(null, { onZoomingChange, onZoomCommit });
    await layOutColumn(300);

    act(() =>
      fireGestureHandler<PinchGestureHandler>(getByGestureTestId("pdf-pinch"), [
        { state: State.BEGAN, scale: 1 },
        { state: State.ACTIVE, scale: 2 },
        { state: State.CANCELLED, scale: 2 },
      ]),
    );

    expect(onZoomingChange).toHaveBeenLastCalledWith(false);
    // Nothing committed, and the layout is back where it started.
    expect(onZoomCommit).not.toHaveBeenCalled();
    expect(rowWidth()).toBe(300);
  });

  /** The style on the container every page sits in, while a pinch is live. */
  function pagesStyle(): Record<string, unknown> {
    return Object.assign(
      {},
      ...[screen.getByTestId("pdf-pages").props.style].flat(5).filter(Boolean),
    );
  }

  test("the live zoom is anchored at the fingers, not at the column's corner", async () => {
    // The reported bug: the page used to grow out of the top-left corner
    // while the fingers were still down, so it slid away from under them.
    renderView(null, { pageCount: 20 });
    await layOutColumn(300);
    const pinching = createGestureController(getByGestureTestId("pdf-pinch"));

    act(() => {
      pinching.begin({ scale: 1, focalX: 150, focalY: 900 });
      pinching.activate({ scale: 1, focalX: 150, focalY: 900 });
      pinching.update({ scale: 2, focalX: 150, focalY: 900 });
    });

    expect(pagesStyle().transform).toEqual([{ scale: 2 }]);
    expect(pagesStyle().transformOrigin).toEqual([150, 900, 0]);
  });

  test("a frame of a pinch re-renders no pages", async () => {
    renderView(null, { pageCount: 20 });
    await layOutColumn(300);
    // A handler on a page's own image: its identity changes if that page
    // re-rendered.
    const before = screen.getByTestId("pdf-page-image-fit-1").props.onLoad;
    const pinching = createGestureController(getByGestureTestId("pdf-pinch"));

    act(() => {
      pinching.begin({ scale: 1, focalX: 0, focalY: 0 });
      pinching.activate({ scale: 1, focalX: 0, focalY: 0 });
      pinching.update({ scale: 1.5, focalX: 0, focalY: 400 });
    });

    // The live factor arrived...
    expect(pagesStyle().transform).toEqual([{ scale: 1.5 }]);
    // ...and not one page re-rendered for it. Every prop a page is given is
    // stable, so `memo` holds; five pages re-rendering sixty times a second
    // is the whole frame budget, and it is what made the pinch lag.
    expect(screen.getByTestId("pdf-page-image-fit-1").props.onLoad).toBe(before);
  });

  test("the anchor is the first midpoint reported, not the first finger down", async () => {
    // Android's begin event carries the position of whichever finger landed
    // first rather than the midpoint between them -- which is what used to
    // scale the page about a corner. The anchor comes from the first update,
    // and the fingers drifting after that does not move it.
    const onZoomCommit = jest.fn();
    renderView(null, { pageCount: 20, viewportTop: 800, onZoomCommit });
    await layOutColumn(300);
    const pinching = createGestureController(getByGestureTestId("pdf-pinch"));

    act(() => {
      pinching.begin({ scale: 1, focalX: 0, focalY: 0 }); // the corner: ignored
      pinching.activate({ scale: 1, focalX: 0, focalY: 0 });
      pinching.update({ scale: 1.2, focalX: 0, focalY: 900 }); // the real midpoint
      pinching.update({ scale: 2, focalX: 0, focalY: 1500 }); // drift: ignored
      pinching.end({ scale: 2, focalX: 0, focalY: 1500 });
    });

    // Anchored on 900, which doubles to 1800 and has to stay 100 below the
    // top of the viewport: 1700. Neither the corner nor the drift gets a say.
    expect(onZoomCommit).toHaveBeenCalledWith(1700);
    // And the transform is handed back in the same render that commits it.
    expect(pagesStyle().transform).toBeUndefined();
  });

  test("with a tool in hand the sideways pan stands down as well", async () => {
    // The pinch is already off with a tool up; this is the other half of the
    // same rule. Without it, a sideways stroke on a zoomed page was taken by
    // the pan and the stroke discarded -- so drawing only worked vertically.
    const view = renderView(null);
    await layOutColumn(300);
    pinch(2);
    expect(screen.getByTestId("pdf-pan").props.scrollEnabled).toBe(true);

    view.setTool({ type: "pen", color: "#1D1F23", size: "medium" });

    expect(screen.getByTestId("pdf-pan").props.scrollEnabled).toBe(false);
  });

  test("panning sideways is only offered once a page is wider than the column", async () => {
    renderView(null);
    await layOutColumn(300);
    expect(screen.getByTestId("pdf-pan").props.scrollEnabled).toBe(false);

    pinch(2);

    expect(screen.getByTestId("pdf-pan").props.scrollEnabled).toBe(true);
  });
});

describe("where a zoom leaves the reader", () => {
  test("the content under the fingers stays under the fingers", async () => {
    const onZoomCommit = jest.fn();
    renderView(null, { viewportTop: 2000, onZoomCommit, pageCount: 20 });
    await layOutColumn(300);

    // Fingers 400pt below the top of the viewport, so on content 2400.
    pinch(2, { x: 0, y: 2400 });

    // That content moves to 4800, and has to stay 400 below the top.
    expect(onZoomCommit).toHaveBeenCalledWith(4400);
  });

  test("it commits from where the reader is, not from the lesson's throttled copy", async () => {
    // The lesson only re-reads its scroll offset every 200pt, because that
    // decides which pages are mounted and tolerates being stale. A pinch
    // does not: 200pt is most of a page at fit-width, and the zoom lands
    // that far from where the fingers were -- which reads as being thrown
    // onto another page.
    const onZoomCommit = jest.fn();
    renderView(null, {
      pageCount: 20,
      viewportTop: 800, // what the lesson's state still says
      readViewportTop: () => 1000, // where it has actually scrolled to
      onZoomCommit,
    });
    await layOutColumn(300);

    pinch(2, { x: 0, y: 1200 });

    // The anchor is 200pt below the top of the viewport; doubled it sits at
    // 2400, so the lesson has to end up at 2200 to leave it there. Taking
    // the stale 800 would have asked for 2000 -- 200pt out.
    expect(onZoomCommit).toHaveBeenCalledWith(2200);
  });

  test("what it scrolls to is in the lesson's coordinates, not the column's", async () => {
    // The column sits 240pt down the lesson's content, below the header,
    // title and dots. Handing back a column-relative offset would jump the
    // lesson up by the header.
    const onZoomCommit = jest.fn();
    renderView(null, { viewportTop: 2000, onZoomCommit, pageCount: 20 });
    await layOutColumn(300, 240);

    // The fingers at the top of the viewport: 1760 into the column.
    pinch(2, { x: 0, y: 1760 });

    expect(onZoomCommit).toHaveBeenCalledWith(240 + 2 * 1760);
  });
});

describe("which pages are mounted", () => {
  /** The pages with an image in them, rather than a placeholder. */
  function drawnPages(of: number) {
    const pages: number[] = [];
    for (let page = 1; page <= of; page += 1) {
      if (screen.queryByTestId(`pdf-page-image-${page}`)) pages.push(page);
    }
    return pages;
  }

  test("the page being read and two either side, at fit-width", async () => {
    renderView(null, { pageCount: 20 });
    await layOutColumn(300);

    expect(drawnPages(20)).toEqual([1, 2, 3]);
  });

  test("fewer the further in the reader has zoomed, where each image costs more", async () => {
    renderView(null, { pageCount: 20 });
    await layOutColumn(300);

    pinch(3);

    // One either side at 3x, where a page fills the screen by itself.
    expect(drawnPages(20)).toEqual([1, 2]);
  });

  test("the pages around the one being read, wherever that is", async () => {
    renderView(null, { pageCount: 20, viewportTop: 5 * (311.08 + 18) });
    await layOutColumn(300);

    expect(drawnPages(20)).toEqual([4, 5, 6, 7, 8]);
  });
});
