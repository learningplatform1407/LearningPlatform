# Mobile PDF reader: one canvas, one transform

It replaced the mobile lecture-PDF reader — `react-native-pdf` with React
Native views positioned on top of it — with the shape every serious
reader-and-annotate app uses: **page and ink in one coordinate space, under
one transform.**

**Status: phases 0–3 are built** (§4). `react-native-pdf` is gone from the
app; a page is an image rendered by the API and composited with the ink and
highlight layers, and zoom is one `react-native-gesture-handler` pinch over
the column. Phases 4 (stylus) and 5 (tiling) are not built, and §3.2 records
where the implementation deliberately diverged from this plan.

Read [`lecture-pdf-ink.md`](./lecture-pdf-ink.md) first. Everything about
_what_ is stored stays true; this changed only how mobile draws it.

## 1. Why the old reader could not get there

Each page was its own fixed-size native `<Pdf>`, with React Native views
(highlights, ink, the mark layer) absolutely positioned over it in screen
points. That design had three ceilings, and the first two were structural
rather than bugs to be fixed:

| Ceiling                              | Why                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Zoom goes soft                       | The page is a bitmap rendered once at fit-width and transform-scaled. Past about 2× it is magnified pixels.                                                                                                                                                                                                                                     |
| Overlays cannot follow a panned page | `react-native-pdf` reports `scale` but **no pan offset**, so anything drawn on top can only guess where the content went. This is why its own gestures are turned off.                                                                                                                                                                          |
| It crashes                           | `PdfManager.onAfterUpdateTransaction` posts `drawPdf()` unconditionally, and `drawPdf()` → `Configurator.load()` → `recycle()` closes the pdfium document while the render thread may still be drawing it. Detaching a view recycles too. Upstream fix [#1053](https://github.com/wonday/react-native-pdf/pull/1053) is open and in no release. |

The third looked survivable with a vendored patch. It was not: windowing the
pages by index (phase 0) cut the churn down and the crash still arrived on a
device, from the ordinary case of a mounted page's props changing. Every prop
update on any `<Pdf>` posts `drawPdf()`, and `drawPdf()` reloads the document
whether or not anything about the file changed. The first two ceilings were
never survivable at all: they are what the library _is_.

## 2. What the good ones do

Consistent across GoodNotes, Notability, PDF Expert, Apple Books and Acrobat:

1. **One coordinate space — the page.** Ink is vectors in page coordinates,
   never screen pixels. _We already do this_, and it is why none of what
   follows needs a data migration.
2. **One transform over page and ink together.** No screen-positioned
   overlay. Where two scroll views must be stacked (PDFKit's `PDFView` and
   PencilKit's `PKCanvasView` are both `UIScrollView`s), the accepted fix is
   to synchronise `zoomScale` and `contentOffset` between them. Our drift is
   exactly the failure that synchronisation prevents.
3. **The page is re-rasterised at the current zoom, in tiles.** Nobody
   bitmap-scales a page; that is the blur. Vector ink is re-stroked at the new
   scale, so it stays crisp at any zoom.
4. **Pencil and finger are different inputs.** Pencil draws, finger pans and
   zooms, with no mode switch.

Point 4 is worth the most to this product: a tablet-and-Pencil study app
should not make anyone put a tool down to scroll. Our **web** reader already
does it right (`pointerType === "pen"`, the `penSeen` rule); mobile is the
platform that doesn't.

## 3. The design

### 3.1 Page images come from the backend

An endpoint renders a page with pymupdf, which the API **already depended on**
and already used for `GET /pages/{n}/words`:

```
GET /v1/documents/{document_id}/pages/{page_number}/image?width={640|960|1280|1600|1920}
    → image/jpeg
```

- `page.get_pixmap(matrix=pymupdf.Matrix(scale, scale))` with
  `scale = width / page.rect.width`. The PDF bytes are already held in an
  `lru_cache(maxsize=4)` by storage path
  (`app/ink/service.py::_lecture_pdf_bytes`), so the file is not re-downloaded
  per page, and the rendered images are themselves kept in a second
  `lru_cache(maxsize=16)`.
- **A width ladder, not an arbitrary zoom.** A client asks for the smallest
  rung that covers the device pixels it is about to fill
  (`pdf-zoom.ts::pageImageWidth`); a width off the ladder is a 422 rather
  than a cache entry of its own. The rungs are close together because
  overshooting is paid for twice — in bytes, and in the decoded bitmap held
  for every mounted page. A coarse ladder overshoots badly: a phone needing
  about 800 pixels took 1280 (324KB, 8MB decoded) where 960 (222KB, 4MB) has
  a pixel for every pixel on screen. That one rung is most of the difference
  in what a page costs a device. That makes a page image immutable for a
  given `(lecture_pdf, page, width)`, so it carries
  `Cache-Control: private, max-age=31536000, immutable` and an `ETag`, and a
  client that revalidates anyway gets a 304 instead of a re-render.
- **Pixels rather than a zoom multiplier**, which is where this diverged from
  the plan. A `scale` relative to 72dpi tells the client nothing about how
  many device pixels it will get without knowing the page's size in points
  first; a width in pixels is the thing the client actually needs to decide,
  and it handles a document of mixed page sizes without the client learning
  anything about any of them.
- **JPEG, not WebP**: pymupdf 1.28's `Pixmap.tobytes` has no `webp` writer
  (checked, not assumed — the formats are png, pnm, pgm, ppm, pbm, pam, tga,
  tpic, psd, ps, jpg, jpeg). Of the two that remain, PNG is smaller and
  lossless on a page of type and ruinous on a scan, and a lecture PDF is as
  likely to be scans as type, so one format for both: JPEG at quality 80.
- Same auth as the words endpoint: any signed-in reader. The image view does
  its own fetching, so the client hands it an `Authorization` header
  (`api-client::authHeaders`) alongside the URL.
- **Two locks, and they are not optional.** A screenful of pages arrives as
  several concurrent requests, because these are sync endpoints and FastAPI
  runs them in a threadpool:
  - the PDF's bytes are fetched under one lock, because `lru_cache` does not
    deduplicate concurrent misses — the logs showed the same 476KB file
    downloaded twice in the same millisecond, and a five-page window is five
    downloads;
  - **all MuPDF work is serialised** (`app/common/mupdf.py`), because
    PyMuPDF puts MuPDF into single-threaded mode the moment it is imported
    (`mupdf.reinit_singlethreaded()`), which turns MuPDF's own locking off.
    Several threads rendering pages through it is a crash waiting for load. A
    test holds four renders against each other and asserts only one is ever
    inside. Rendering is CPU-bound and the GIL serialises most of it anyway,
    so the cost is small — but **never hold that lock across I/O**: the
    download happens first, and no thread holds both.
- Rotation is handled by `get_pixmap`, which renders the page as displayed.
  The image's aspect is therefore `page.rect`'s, which is also what
  `get_page_words` normalises its boxes by — so the words still land on the
  page, which is what highlights depend on.

This was the pivotal choice, so the alternative deserves stating. A native
rasteriser (`react-native-pdf-renderer`, or Android `PdfRenderer` / iOS
PDFKit directly) keeps the bytes on the device and costs no bandwidth, but
keeps a native PDF dependency and a second rendering implementation to keep
matched against the web's. Rendering server-side **deleted
`react-native-pdf`**, reuses code we already run, and makes mobile composite
a page image with vector layers — exactly what the web reader already does
with pdf.js and SVG. One design, two clients.

**Measured** (a dense A4 page of text, JPEG q80), KB and ms to render:
640 → 119/18, 960 → 222/31, 1280 → 324/51, 1600 → 447/76, 1920 → 578/105. A
scan-like page at 1920 is 1.3MB as JPEG against 2.1MB as PNG, which is what
settled the format; 2560 measured 938KB, which is what settled the top rung.

960 is the common case — a phone's page is about 265pt wide, which at a 3×
pixel ratio is 795 device pixels — so reading fifty pages costs about 11MB.
That is **less** than the old reader, which downloaded the whole file (tens
of MB for a textbook) before it could draw page 1, and it arrives page by
page instead of all at once.

### 3.2 Page and ink in one layout — not one Skia canvas

The plan called for `@shopify/react-native-skia`, one `<Canvas>` per page
drawing the page image, the highlights and the ink together. **It was not
installed, and the reader does not use it.**

What replaced it is the property Skia was wanted for, reached without a new
native dependency: the page image and the overlays are **laid out at the same
size, in the same box**, and that size is what zoom changes. Not a transform
over a fixed layout — the layout itself. So:

- the page image fills the box, and asks the API for a rung of the ladder
  that matches it (§3.1), which is the re-rasterisation §2 point 3 is about;
- the highlights are views positioned by the page-unit rectangles already
  stored, against that same box;
- the ink is `react-native-svg` (installed, already used by the notebook),
  re-stroked at the box's size, so it is vector at every zoom.

The one place a transform still appears is _during_ a pinch, over the whole
column, as the preview that answers the fingers. It is anchored at the
midpoint between them — `transformOrigin`, in the pages' own content
coordinates — so the page grows around what is being read rather than out of
the column's corner, which is what the first version did and what made
zooming feel like it dragged the page away. The same anchor then places the
scrolls when the zoom commits, so nothing moves at the handover, and it
returns to 1 in the same render that commits the new zoom to the layout, so
that costs one frame. Skia would buy a single draw call per page instead of a handful of
views, which is a performance argument we have no measurement to support —
and it would cost a `prebuild` and a dev-client rebuild, which on this
project also means re-pinning four native settings (ink doc §8). If a page
ever draws too slowly, this is where to look first.

### 3.3 One gesture surface

`react-native-gesture-handler`'s `Gesture.Pinch()`, over the whole column,
mounted under a `GestureHandlerRootView` in `src/app/_layout.tsx` — without
which a `GestureDetector` throws, because nothing below it would ever be
offered a gesture.

- **The library owns the touch maths.** It reports the scale and the focal
  point; nothing in the app counts touches, measures distances between them
  or tracks how many are down. Doing that by hand is what crashed on iOS: a
  gesture the system takes away arrives through `onResponderTerminate` with
  no touch list at all, and `touchDistance` destructured it
  (`TypeError: Cannot convert undefined value to object`). `onFinalize` is
  the library's answer to that case, and it is where the lesson's scroll is
  unlocked, so a gesture that is taken away cannot leave the screen frozen.
- **The gesture object is built once**, with everything mutable read from a
  ref when a callback fires. Not tidiness: its `useMemo` deps used to include
  the committed zoom and the lesson's scroll offset and callbacks, so it was
  rebuilt mid-pinch — and a handler swapped out from under an active gesture
  never delivers its own `onEnd` or `onFinalize`. Since those release the
  lesson's scroll lock, that left the reader unable to scroll _or_ zoom until
  the screen was left, which is exactly what was reported. The lock is also
  cleared by an effect cleanup, so leaving the screen or picking up a tool
  cannot strand it either.
- **The anchor is taken on the gesture's first _update_, not at its start.**
  On Android the start event carries the position of whichever finger landed
  **first**, not the midpoint: `PinchGestureHandler.kt` seeds the focal point
  with the first pointer in `initialize()` ("as NaN causes the event not to
  arrive") and calls `begin()` on `ACTION_POINTER_DOWN` before the
  `ScaleGestureDetector`'s focus has been recomputed; activation happens
  inside `onScale`, again before that pass writes it. Anchoring on that is
  what made a pinch occasionally scale the page about a corner — the
  reported "zooms in a weird place, like top left". By the first update the
  detector has a real centroid. It is then held for the rest of the gesture:
  re-reading it as the fingers drift would slide the page under them.
- **The detector is attached to the column, not to the pan `ScrollView`
  inside it.** Gesture-handler reports the focal point in its own view's
  coordinates, and for a scroll view the platforms disagree about what those
  are: iOS uses `[recognizer locationInView:]`, which on a `UIScrollView` is
  already _content_ space because its `bounds.origin` is the content offset,
  while Android reports viewport space. The maths has to add the pan offset,
  so on iOS it was double-counted the moment a zoomed page had been panned
  sideways. A view that does not scroll has only one answer.
- **Focal-point zoom**: the content under the fingers stays under the
  fingers, on both axes (`pdf-zoom.ts::scrollAfterZoom`), during the pinch
  and after it. Three things had to be true for that to hold, and none was
  at first:
  - **the lesson's `ScrollView` has to carry its ref.** It never did —
    `ref={scrollRef}` was missing, so all three `scrollRef.current?.scrollTo`
    calls in the lesson had always been no-ops, swallowed by the optional
    call. The zoom committed, the pages grew, and nothing moved to
    compensate: the content under the fingers slid by `anchor × (ratio − 1)`,
    which is thousands of points — several pages. It also meant the way back
    from "see in lesson" and jumping to a quoted passage had never worked.
  - **the offset has to be the live one.** `viewportTop` is throttled to
    200pt because it decides which pages are mounted, and that tolerates
    staleness; a pinch does not, 200pt being half a page. The lesson keeps
    the exact offset in a ref, updated every scroll event with no re-render,
    and the reader reads it through `readViewportTop` when the fingers lift.
  - **the scroll has to wait for the pages to be that size.** A `ScrollView`
    clamps a `scrollTo` against its _current_ content, so scrolling on the
    next frame after a zoom landed short — at 1× to 3×, ten pages short near
    the end of a book. Both axes now scroll from `onContentSizeChange`, the
    first moment the target is reachable.
- **Double tap toggles** fit-width and 2×, anchored where the tap landed and
  committed through the same path as a pinch (`doubleTapZoom`). Not a
  flourish: pinching _back_ out is fiddly by nature, because Android's
  `ScaleGestureDetector` abandons the gesture once the fingers are within
  about 27mm and halving a zoom means halving the span.
- **Pan stays a `ScrollView`.** Sideways panning of a zoomed page is the
  horizontal `ScrollView` the pages already sat in, enabled once a page is
  wider than the column **and no tool is in hand** (§5 of the ink doc has why
  that second condition is not optional). A one-finger drag is therefore
  still a scroll, which is why PDF mode could stay inside the lesson's
  vertical `ScrollView` — the structural change this plan expected to need,
  and did not.

#### 3.3.1 Reanimated is a dead end here, and not for the obvious reason

The live phase of a pinch is React state (`live`), committed to the layout
(`zoom`) when the fingers lift. Moving it to a Reanimated shared value is the
obvious cure for the per-frame cost, and it was tried on paper and rejected
with the source open. Recorded so nobody spends the afternoon again:

- `useAnimatedStyle` takes the worklet's `__closure` as its dependency list
  and starts the mapper **inside a passive `useEffect`**
  (`react-native-reanimated/src/hook/useAnimatedStyle.native.ts:57-58,68,99-131`).
  A value captured from React state therefore reaches the UI thread _after_
  the commit that used it, and the mapper runs on a later frame.
- The `dependencies` argument is ignored on native, with a dev warning
  (`:50-55`) — it is a web-only escape hatch.
- Reanimated's Fabric commit hook re-applies the props it already holds
  **over** each React commit
  (`Common/cpp/reanimated/Fabric/ReanimatedCommitHook.cpp:88-110`,
  `ShadowTreeCloner.cpp:34-38`) and defers its own correction until after
  mount (`ReanimatedMountHook.cpp:67-74`).

So the frame that grows the layout would still carry the old factor: a
1×-to-2× pinch showing a frame at about 4× before snapping back. **The
current design is atomic precisely because both halves are React state and
the pages container has no Reanimated-owned props** — there is nothing to
layer back over the commit. A shared value would introduce a tear that does
not exist today. If the JS thread ever becomes the binding constraint again,
the least-bad shape is to commit the zoom in rungs _during_ the pinch, so the
unavoidable out-of-band frame is a small error rather than a 2-4× pop.

### 3.4 Pencil and finger — not built

Verified available: `react-native-gesture-handler@3.3.0` exports
`PointerType.STYLUS`, and every gesture event carries `pointerType`.

- stylus → draw or erase, whatever tool is in hand;
- touch → pan and zoom, always.

Which retires "put the tool down to scroll" on mobile. Until a stylus has
been seen, a finger should still draw, exactly as the web decides it
(design.md §10) — otherwise a phone with no pencil could not annotate at all.

### 3.5 What does not change

**Nothing stored.** Strokes stay page-normalised with margin ink outside
`[0, 1]`; highlights stay rectangles in page units; `lesson_page_ink` is
untouched. No migration, and ink written on web keeps landing in the right
place on mobile. That is the dividend of having got the coordinate space
right the first time.

Margins are still unconditional on mobile (ink doc §6.2.1), but the reason
has evaporated: with no `<Pdf>` there is no `recycle()` to race, and a page
changing size is now ordinary — zoom does it on every pinch. Restoring the
toggle is a UI change with nothing standing in its way, and it is the one
piece of phase 3 that was not done.

### 3.6 What a page costs

Found on a Galaxy Z Fold4 next to an iPhone 16, where the same build felt
noticeably heavier on Android. All of it is about **what is mounted and what
is re-rendered** rather than how fast anything draws, and all of it pays off
on an older phone with less memory to spare:

- **A pinch re-renders no pages.** This was the whole per-frame cost, and it
  was a memoisation bug rather than the state update: the page list passed an
  inline `onLoaded` arrow, a fresh closure every render, which defeated
  `memo` on `PdfPage`. Every mounted page — each with two react-query hooks
  and its overlay views — therefore re-rendered on every frame of a pinch.
  All the handlers a page gets are now stable for the life of the screen,
  held in a ref so that the lesson re-rendering (it does, on every scroll
  report) cannot disturb them. `pdf-lesson-view.test.tsx` pins it: a pinch
  frame must leave a page's own `onLoad` identity untouched.
- **Everything outside the window is two spacer views.** A 400-page book used
  to mount 400 rows and 400 cards; now it mounts the window and two spacers
  of `n * stride`. View count is what Android pays for on every traversal,
  and it is why the first layout of a long book was slow. The column's height
  is unchanged, so `pageIndexAt` and the anchor maths are untouched. For the
  arithmetic to be local, the container's flex `gap` became a `marginBottom`
  on each row — a page then costs exactly one `stride`, and a spacer standing
  in for n pages is exactly `n * stride`.
- **No card shadow while pinching, on Android.** `shadows.card` is
  `elevation: 12`, and Android recomputes that shadow (and the rounded clip)
  for every visible card on every frame of an animating parent transform. It
  is dropped for the duration of a pinch and back at rest; iOS composites it
  cheaply and keeps it throughout.
- **No drawing canvas for a page with nothing on it.** `DrawingCanvas` is a
  native drawing surface the size of a page, and one was mounted per page in
  the window — five of them, empty, on every lesson nobody had written in.
- **Only the page being read is fetched at the zoomed rung**, and it is
  fetched first (`priority`). The pages either side stay at fit-width, where
  they cost a quarter of the memory at 2×, and sharpen when the reader
  arrives at them.

What remains unexplained is the report that the screen feels heavy while
**scrolling** and while **idle**, which no pinch-time cost accounts for.
Nothing in `apps/mobile/src` greps as an idle culprit — no blur or glass
views, no animation loops, both `ActivityIndicator`s behind pending states —
so the next pass starts by measuring the PDF view against the same lesson's
text view and against another screen, rather than guessing again.

## 4. Phases

Each leaves the app working and is reviewable alone.

| Phase | What                                                                                                                                                                        | State                                                                            |
| ----- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------- |
| **0** | Stop the crashing on what existed: window pages by **index** (current ± N) rather than by pixel span, so a zoom or a margins change cannot re-window several pages at once. | **Done, and not enough** — the pdfium race survived it (§1), which forced 1–3.   |
| **1** | The page-image endpoint and its cache, with tests. Measure bytes per page per width.                                                                                        | **Done** (§3.1), with the measurements.                                          |
| **2** | A page is an image plus the highlight and ink layers, in one box, inside today's `ScrollView`. Parity: a mark made before the change sits where it sat.                     | **Done** (§3.2), without Skia and without a flag — the old reader was the crash. |
| **3** | One gesture surface: focal-point pinch, pan, page-index windowing. `react-native-pdf` and `pdf-lesson-view.web.tsx` deleted.                                                | **Done** (§3.3), except the margins toggle (§3.5).                               |
| **4** | Stylus draws, finger pans. Retire "put the tool down to scroll" on mobile.                                                                                                  | Not built. Nothing blocks it now; it needs an iPad and a pencil to call it done. |
| **5** | Tiling, **only if measured as needed**: whole-page images at 3× may be perfectly affordable, and tiles are a lot of machinery to add on a guess.                            | Not built, and §3.1's numbers say it is not needed yet.                          |

## 5. Risks, and what came of them

| Risk                                             | Where it landed                                                                                                                                                                                                                                                      |
| ------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Skia is a new native dependency                  | Avoided: it was not needed (§3.2), so no `prebuild` and no dev-client rebuild. The reader's own native dependencies are now gesture-handler, reanimated and expo-image, all of which were already installed and built into the dev client.                           |
| Bandwidth and storage for page images            | Measured (§3.1): 324KB for a typical page at the usual rung, fetched per page instead of a whole file up front. Nothing is stored server-side; the ladder keeps the client's cache and the render cache small.                                                       |
| Memory on a zoomed page                          | New, and handled three ways (§3.6): the window narrows as the zoom grows (`pdf-zoom.ts::windowPages`), only the page being read takes the zoomed rung, and the ladder tops out at 1920px so no single decoded page is unbounded.                                     |
| How heavy a mounted page is on Android           | Measured by feel on a Fold4 against an iPhone 16, and addressed by mounting less of one (§3.6): no card, label or layers for a page nobody is near, no drawing surface for a page with nothing on it, and no page re-rendered by a pinch.                            |
| Taking PDF mode out of the lesson's `ScrollView` | Did not arise: pan stayed a `ScrollView`, so the lesson keeps owning the vertical scroll (§3.3).                                                                                                                                                                     |
| Skia under Jest                                  | Moot. What needed a mock instead was `expo-image` (a plain View, which also lets a test say "this image loaded, at this size"), and gesture-handler ships `jestSetup` plus `fireGestureHandler`, so the pinch is driven in tests rather than asserted on indirectly. |
| Gesture arbitration                              | Still the thing jsdom cannot answer, and still where the last attempts went wrong. The pinch is now the library's problem rather than ours, which is the point, but a device is the only proof — Android **and** an iPad.                                            |
| Big change to the riskiest file                  | Taken in one step rather than behind a flag, because the reader being replaced was the one that crashed; the tests around it (28 in `pdf-lesson-view.test.tsx`, 26 in `pdf-zoom.test.ts`) are what stands in for the flag.                                           |

## 6. What this does not do

- **Web is untouched.** pdf.js renders client-side and works; it gains
  nothing from a server-rendered page. The two readers converge in _design_ —
  page image plus vector layers — not in implementation.
- **No re-anchoring of marks across a lecture-text replace.** Still the
  separate, shared problem it was (ink doc §4).
- **Not a commercial SDK.** Nutrient or Apryse would hand us all four
  properties of §2, including pencil separation, for money and a loss of
  control over the reader's design. If these phases start slipping, that is
  the honest fallback rather than a failure.
