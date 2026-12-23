import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";

import type { PdfTool } from "./pdf-ink-edit";
import { clearPageImages } from "./pdf-page-images";
import { PdfReader, type PdfReaderHandle } from "./pdf-reader";
import { inkStrokeWidth } from "./pdf-ink-path";
import { documentLayout } from "./pdf-reader-geometry";

// Reanimated, mocked by hand and only here.
//
// The shipped mock imports the library's own initializers, which reach for
// a native module that is not here, and `react-native-reanimated/jest/
// resolver` -- which would substitute the web implementations -- replaces
// the resolver jest-expo relies on and breaks resolution across the suite.
// So: the symbols the reader uses, none of which import anything.
//
// It stays in this file rather than the global setup because
// gesture-handler takes its Reanimated path the moment the module
// resolves, and every other gesture test in this repo is written against
// the plain one.
//
// A shared value is a mutable box so a test can set the reader's zoom and
// re-render, and `useAnimatedReaction` runs as an effect -- once per
// dependency change rather than per frame -- because in the reader that
// hook is what tells React which pages to draw. The geometry it calls is
// tested directly in pdf-reader-geometry.test.ts.
jest.mock("react-native-reanimated", () => {
  // jest.mock()'s factory is hoisted above this module's imports, so it has
  // to reach for what it needs itself.
  /* eslint-disable @typescript-eslint/no-require-imports */
  const React = require("react");
  const { View } = require("react-native");
  /* eslint-enable @typescript-eslint/no-require-imports */

  const box = (initial: unknown) => {
    const held = {
      value: initial,
      get: () => held.value,
      set: (next: unknown) => {
        held.value = typeof next === "function" ? next(held.value) : next;
      },
    };
    return held;
  };

  const AnimatedView = React.forwardRef((props: Record<string, unknown>, ref: React.Ref<unknown>) =>
    React.createElement(View, { ...props, ref }),
  );
  AnimatedView.displayName = "Animated.View";

  return {
    __esModule: true,
    default: { View: AnimatedView, createAnimatedComponent: (c: unknown) => c },
    useSharedValue: (initial: unknown) => React.useRef(box(initial)).current,
    useDerivedValue: (compute: () => unknown) => ({ get: compute, value: compute() }),
    useAnimatedStyle: (compute: () => unknown) => compute(),
    useAnimatedReaction: (
      prepare: () => unknown,
      respond: (next: unknown, previous: unknown) => void,
      dependencies?: unknown[],
    ) => {
      React.useEffect(() => {
        respond(prepare(), null);
        // eslint-disable-next-line react-hooks/exhaustive-deps
      }, dependencies ?? []);
    },
    runOnJS: (fn: unknown) => fn,
    withTiming: (value: unknown) => value,
    // The real one animates to rest; a test only needs a number, and zero
    // is where an un-flung reader sits.
    withDecay: () => 0,
  };
});

// The gestures themselves are not driven here -- there is no two-finger
// primitive to drive them with, and what they compute is covered by
// pdf-reader-geometry.test.ts. Standing the detector down keeps
// gesture-handler off its Reanimated path, which the mock above would
// otherwise send it down.
jest.mock("react-native-gesture-handler", () => {
  const actual = jest.requireActual("react-native-gesture-handler");
  // Swapped through a proxy rather than a spread: spreading the module
  // reads every export, including the deprecated ones, which warn.
  return new Proxy(actual, {
    get: (target, name) =>
      name === "GestureDetector"
        ? ({ children }: { children: React.ReactNode }) => children
        : target[name as keyof typeof target],
  });
});

const mockGetPageInk = jest.fn();
const mockAuthHeaders = jest.fn();

jest.mock("@/lib/api-client", () => ({
  getApiClient: () => ({
    getPageInk: mockGetPageInk,
    authHeaders: mockAuthHeaders,
    pageImageUrl: (documentId: string, page: number, width: number) =>
      `http://api.test/v1/documents/${documentId}/pages/${page}/image?width=${width}`,
  }),
}));

const EMPTY = { strokes: [], highlights: [] };
const WIDTH = 300;
const HEIGHT = 800;
const layout = documentLayout(WIDTH, 1.414, 8);

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });
let queries = client();

function reader(
  pageCount = 8,
  tool: PdfTool = null,
  extra: Partial<React.ComponentProps<typeof PdfReader>> = {},
) {
  return (
    // A GestureDetector outside a root view throws: nothing below one would
    // ever be offered a gesture. The app mounts it in src/app/_layout.tsx.
    <GestureHandlerRootView>
      <QueryClientProvider client={queries}>
        <PdfReader documentId="d1" pageCount={pageCount} height={HEIGHT} tool={tool} {...extra} />
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}

function renderReader(pageCount = 8, tool: PdfTool = null) {
  queries = client();
  return render(reader(pageCount, tool));
}

/** Gives the reader its width, which is what gives a page a size. */
async function layOut(width = WIDTH) {
  fireEvent(screen.getByTestId("pdf-reader"), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width, height: HEIGHT } },
  });
  await waitFor(() => expect(mockAuthHeaders).toHaveBeenCalled());
}

beforeEach(() => {
  clearPageImages();
  mockGetPageInk.mockResolvedValue(EMPTY);
  mockAuthHeaders.mockResolvedValue({ Authorization: "Bearer t" });
  globalThis.fetch = jest.fn(async () => ({
    ok: true,
    arrayBuffer: async () => new ArrayBuffer(8),
  })) as unknown as typeof fetch;
});

test("the pages on screen are drawn, and the rest of the book is not", async () => {
  renderReader();
  await layOut();

  // 800pt of canvas over 329pt pages shows three, plus one overscanned.
  await waitFor(() => expect(screen.getByTestId("pdf-page-1")).toBeTruthy());
  expect(screen.getByTestId("pdf-page-4")).toBeTruthy();
  expect(screen.queryByTestId("pdf-page-6")).toBeNull();
  expect(screen.queryByTestId("pdf-page-8")).toBeNull();
});

test("a page carries its number for a screen reader", async () => {
  renderReader();
  await layOut();

  await waitFor(() => expect(screen.getByLabelText("Page 2")).toBeTruthy());
});

test("every page is placed at its own depth in the document", async () => {
  renderReader();
  await layOut();

  await waitFor(() => expect(screen.getByTestId("pdf-page-3")).toBeTruthy());
  expect(screen.getByTestId("pdf-page-1").props.style.top).toBe(0);
  expect(screen.getByTestId("pdf-page-3").props.style.top).toBeCloseTo(2 * layout.stride, 5);
  expect(screen.getByTestId("pdf-page-1").props.style.width).toBe(layout.pageWidth);
});

test("at fit-width the pages are fetched at the rung that covers them, once", async () => {
  renderReader();
  await layOut();

  await waitFor(() => expect(globalThis.fetch).toHaveBeenCalled());
  const urls = (globalThis.fetch as jest.Mock).mock.calls.map(([url]) => url as string);
  // 220pt of page at a density of 2 wants 440 device pixels: the 640 rung.
  expect(urls).toContain("http://api.test/v1/documents/d1/pages/1/image?width=640");
  expect(new Set(urls).size).toBe(urls.length);
  expect(urls.some((url) => url.includes("width=1920"))).toBe(false);
});

test("each page asks the API for its own ink", async () => {
  renderReader();
  await layOut();

  await waitFor(() => expect(mockGetPageInk).toHaveBeenCalledWith("d1", 1));
  expect(mockGetPageInk).toHaveBeenCalledWith("d1", 4);
  expect(mockGetPageInk).not.toHaveBeenCalledWith("d1", 7);
});

test("stored ink is drawn as a stroked path, in the page's own coordinates", async () => {
  mockGetPageInk.mockImplementation(async (_documentId: string, page: number) =>
    page === 1
      ? {
          strokes: [
            {
              color: "#1D1F23",
              width: 0.006,
              points: [
                { x: 0, y: 0 },
                { x: 1, y: 1 },
              ],
            },
          ],
          highlights: [],
        }
      : EMPTY,
  );
  renderReader();
  await layOut();

  await waitFor(() => expect(screen.getAllByTestId("skia-path")).toHaveLength(1));
  const path = screen.getAllByTestId("skia-path")[0]!;
  expect(path.props.path).toBe(`M50,0 L250,${layout.pageHeight}`);
  expect(path.props.color).toBe("#1D1F23");
  expect(path.props.style).toBe("stroke");
});

test("a highlight is drawn over the page, under the ink", async () => {
  mockGetPageInk.mockImplementation(async (_documentId: string, page: number) =>
    page === 1
      ? { strokes: [], highlights: [{ color: "yellow", rects: [[0, 0.1, 0.5, 0.2]] }] }
      : EMPTY,
  );
  renderReader();
  await layOut();

  // Three rects per page are the page and its two margins; the highlight
  // is one more, half the page wide, on page 1 only.
  await waitFor(() =>
    expect(
      screen
        .getAllByTestId("skia-roundedrect")
        .some((rect) => rect.props.width === 0.5 * layout.pageWidth),
    ).toBe(true),
  );
  const highlight = screen
    .getAllByTestId("skia-roundedrect")
    .find((rect) => rect.props.width === 0.5 * layout.pageWidth)!;
  expect(highlight.props.x).toBe(layout.marginWidth);
  expect(highlight.props.y).toBeCloseTo(0.1 * layout.pageHeight, 5);
});

test("a reader with no width draws nothing at all", () => {
  renderReader();

  expect(screen.queryByTestId("skia-canvas")).toBeNull();
  expect(screen.queryByTestId("pdf-page-1")).toBeNull();
});

test("the stroke being drawn exists only while a tool is in hand", async () => {
  renderReader(8, null);
  await layOut();
  await waitFor(() => expect(screen.getByTestId("pdf-page-1")).toBeTruthy());

  // Nothing on any page, and no live stroke either: reading costs no paths.
  expect(screen.queryAllByTestId("skia-path")).toHaveLength(0);

  screen.rerender(reader(8, { type: "pen", color: "#D93636", size: "medium" }));
  await waitFor(() => expect(screen.getAllByTestId("skia-path")).toHaveLength(1));

  const live = screen.getAllByTestId("skia-path")[0]!;
  expect(live.props.color).toBe("#D93636");
  expect(live.props.style).toBe("stroke");
  // Empty until the pen moves, and already the pen's own width.
  expect(live.props.strokeWidth).toBeCloseTo(inkStrokeWidth(0.006, layout), 5);
});

test("a fresh reader has nothing to step back from", async () => {
  const onUndoChange = jest.fn();
  const handle = { current: null as PdfReaderHandle | null };
  render(reader(8, null, { onUndoChange, ref: handle }));
  await layOut();

  expect(handle.current?.undo()).toBe(false);
  // Asked and answered: nothing to undo, so nothing was reported as
  // undoable either.
  expect(onUndoChange).not.toHaveBeenCalledWith(true);
});

test("a reader that goes away says so, because the stack goes with it", async () => {
  const onUndoChange = jest.fn();
  const view = render(reader(8, null, { onUndoChange }));
  await layOut();

  view.unmount();

  // Otherwise the tool notch would go on offering a step back into a
  // reader that is no longer there.
  expect(onUndoChange).toHaveBeenLastCalledWith(false);
});

test("a page coming back does not re-read ink the reader already has", async () => {
  queries = client();
  const first = render(reader());
  await layOut();
  await waitFor(() => expect(mockGetPageInk).toHaveBeenCalledWith("d1", 1));
  const reads = mockGetPageInk.mock.calls.length;

  // A page leaving the window and coming back, which is what scrolling a
  // lesson does all day -- the same query client throughout.
  first.unmount();
  render(reader());
  await layOut();
  await waitFor(() => expect(screen.getByTestId("pdf-page-1")).toBeTruthy());

  // `staleTime: Infinity`: this client is the only writer of a page's ink, so
  // a refetch could only hand back what is already here, or -- the bug --
  // the state from before a save still in flight, which is the flash.
  expect(mockGetPageInk).toHaveBeenCalledTimes(reads);
});
