# Lecture PDF and ink annotation

A lesson can carry an **official reference PDF** alongside the admin-authored lecture text, rendered
client-side and drawn on with a finger or stylus. Each learner's ink is private to them and stored
per page.

## 1. Why

A lesson has always been one artifact: an admin uploads a PDF, `extract_pdf` turns it into
`DocumentVersion.extracted_content` blocks, and both clients render those blocks as text. That shape
is what makes highlights, margin notes and cloze deletion possible — they anchor to a `block_index`.

It also throws away the document. Diagrams, tables, equations and page layout do not survive
extraction, and `extract_pdf` outright rejects a scanned or image-only PDF. For a course built
around an official textbook, the book as printed _is_ the material, and a learner wants to annotate
it the way they would a paper copy.

So a lesson now has **two independent artifacts**, not one:

|                | lecture text (`DocumentVersion`)                     | lecture PDF (`LecturePdf`)       |
| -------------- | ---------------------------------------------------- | -------------------------------- |
| what it is     | admin-authored teaching text                         | the official book, as printed    |
| stored as      | extracted blocks, JSON                               | the PDF file, in Storage         |
| text-extracted | yes, `extract_pdf`                                   | **never**, only `validate_pdf`   |
| annotated with | highlights + margin notes, anchored to `block_index` | freehand ink, anchored to a page |
| replaced       | often, carrying annotations forward                  | rarely, wiping all ink           |
| scanned PDF ok | no, `extract_pdf` rejects it                         | **yes** — nothing reads the text |

The second column is why this is not "a flag on `DocumentVersion`". The two artifacts differ in
every row, including the one that matters most: what happens to user annotations when an admin
replaces them.

## 2. Decisions

| Decision                                                               | Rationale                                                                                                                                                                                                              |
| ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Separate `lecture_pdfs` table, not a `DocumentVersion` variant         | §1. No `extracted_content`, no versioning, no block anchors — it would be a `DocumentVersion` with half its columns permanently null.                                                                                  |
| One PDF per lesson, enforced by a unique FK                            | A lesson has one official book. Multiple editions would need an edition-picker in the reader that nothing asks for.                                                                                                    |
| Replacing the PDF wipes all ink, unconditionally                       | §3.                                                                                                                                                                                                                    |
| Replacing the lecture text carries annotations forward by content hash | §4. The opposite choice, and the asymmetry is the point.                                                                                                                                                               |
| Ink stored as a whole `Stroke[]` per page, replaced by PUT             | Matches `NotebookEntry.strokes`, already proven. Per-stroke rows would buy concurrent editing that one user on one page does not need — but see §6.5: full replace means the client must send a page's saves in order. |
| Word highlights stored beside the ink, as rectangles                   | §6.1. Same row, same lifecycle (per user, per page, wiped on replace); rectangles in page units so any client can draw them without a text layer.                                                                      |
| Stroke points normalized to `[0, 1]`                                   | Zoom-independent: the same array renders correctly at any scale and on any screen, which is also what lets web and mobile share one storage format.                                                                    |
| Ink in a writing margin stored _outside_ `[0, 1]`                      | §6.2. The page stays the coordinate system; a margin is a wider window onto it, so resizing the margins changes nothing already drawn.                                                                                 |
| `page_count` is the only page metadata stored                          | §5.                                                                                                                                                                                                                    |
| Page rendering: pdf.js on web, a backend-rendered image on mobile      | §6. Mobile had no renderer that could be zoomed with an overlay on it, so the API rasterizes a page on request (mobile-pdf-canvas.md §3.1). Web renders client-side, where pdf.js already works.                       |
| Ink is per `(pdf, page, user)`, never shared                           | Annotations are personal. There is no "class notes" mode and no sharing surface.                                                                                                                                       |

## 3. Replacing the PDF wipes all ink

`upsert_lecture_pdf` is a full wipe-and-recreate: the old row is deleted, `lesson_page_ink` cascades
away with it, and every learner's ink on that lesson is gone.

This is deliberate, and it is the one genuinely destructive operation in the feature. Ink anchors to
a **page number and nothing else**. A new edition of a book repaginates: page 240 of the second
edition is not page 240 of the first. There is no content hash to match on, because nothing reads
the PDF's text — that is the whole premise of §1. Carrying ink forward would therefore mean carrying
it to _arbitrary_ pages, which is worse than losing it: a learner would find their own annotations
scattered across unrelated pages with no way to tell which were misplaced.

Because it cannot be undone, the admin control requires a **two-step confirmation** naming the
consequence ("this permanently wipes every learner's ink on this lesson's PDF"), rather than a
generic "are you sure".

## 4. Replacing the lecture text does not

`replace_lecture_text` is the routine, expected-often operation, and it goes the other way:
highlights and margin notes on text blocks whose content did not change **survive**, even if the
block moved.

`app/documents/diffing.py` hashes each text block and runs `difflib.SequenceMatcher` over the hash
sequences, so a paragraph pushed down by an insertion above it still matches and its annotations are
re-pointed at the new `block_index`.

Two deliberate limits:

- **`autojunk=False` is required.** SequenceMatcher's default treats any value appearing in more than
  1% of a long sequence as noise and refuses to match it, which misfires badly on documents with many
  short repeated blocks (bullet headers, for instance).
- **Image blocks are excluded.** Matching them would mean re-downloading the old image bytes from
  Storage just to hash them. Annotations on an image block die with the old version.

Flashcards, cloze cards and question-bank questions are untouched by either path — they key on
`document_id` alone, not on a version or a block.

## 5. `page_count`, and where validation lives

`validate_pdf` confirms the file opens and has at least one page, and returns the count. Note it does
**not** run text extraction: a scanned, image-only PDF is perfectly valid here, and `extract_pdf`
would reject it.

That count is the only page metadata stored, and it exists for two reasons: a client can label
"page 1 of N" before the file has finished downloading, and the server can bound which `page_number`
is allowed to carry ink. Without it, `page_number` was any integer a client cared to send —
negatives and 2³¹ included — each one eligible for its own row.

The bound is **asymmetric, on purpose**:

- `page_number >= 1` is enforced on both read and write, in the router. Pages are 1-based on both
  clients; 0 and negatives are nonsense either way.
- `page_number <= page_count` is enforced on **write only**, in the service. pymupdf counted
  `page_count` server-side while pdf.js counts its own. The two agree for any PDF both can open, but
  if they ever disagreed on a real document, refusing the _read_ would blank a page the user can
  plainly see, whereas refusing the _write_ only fails the save. Reads of an out-of-range page
  return `[]` and cost nothing.

A page image is the exception: a page past the end is a `404` there, because there is no empty
image to answer with and a client asking for one is asking for a page that does not exist.

Web clamps navigation to `min(nativePageCount, page_count)`, so a user is never offered a page they
could draw on but not save. Mobile has no count of its own any more — it lays out exactly
`page_count` pages — so the two cannot disagree there at all.

## 6. Clients

Read and draw are **one mode on both platforms**.

On web, pdf.js renders into a `<canvas>` the app owns, so the app knows the page's exact pixel
geometry at all times and can position a transparent ink overlay on top of it. Zoom is the app's own
state, so the overlay follows it.

On mobile there is **no PDF renderer in the app at all** any more. A page is an image rendered by
the API (`GET /v1/documents/{id}/pages/{n}/image?width=`), with the highlights and the ink laid over
it in the same page coordinates — the same composition the web makes from pdf.js and SVG, so the
app knows the page's exact geometry on both platforms.

That replaced a `react-native-pdf` view per page, which could not get further: it reported the
current scale but **no pan offset at all** (verified against the installed `index.d.ts`), so an
overlay could never follow a panned page; and it reloaded its pdfium document on every prop update
while recycling it on every unmount, racing its own render thread —
`RuntimeException: Get page pdf document null`, on a real device, after the page-index windowing
that was supposed to stop it. [`mobile-pdf-canvas.md`](./mobile-pdf-canvas.md) is the whole account.

Like the web, mobile shows a **column of page cards**. Only the page being read and a couple either
side hold an image (fewer the further the reader has zoomed in, since each image costs more memory);
the rest are the space they take in the column and nothing else — a 400-page book would otherwise
mount four hundred cards, labels and overlay layers at once. Each page asks for the rung of the
API's width ladder that matches its size on screen, so zooming in fetches more pixels rather than
magnifying the ones already there; only the page being read takes the zoomed rung, and the ones
either side sharpen as the reader reaches them. `mobile-pdf-canvas.md` §3.6 has the rest of what a
mounted page costs, which is what Android notices and an older phone notices more.

The tools in the lesson's tool notch (markers, pen, eraser) work on a page directly. While the pen
or eraser is up, a drag draws or erases, so the lesson stops scrolling until the tool is put down —
and a pinch is offered only with no tool in hand, by the same rule.

**The pen and the eraser are both sized**, by the same three names and the same `PEN_SIZE_SCALE`
(`packages/ui/src/tokens/colors.ts`). Each surface keeps its own base measurement and the size scales
it, so `medium` is what each one already was: the nib's `STROKE_WIDTH`, mobile's `ERASER_RADIUS`
(a fraction of the page), and web's `ERASER_POINTS` (PDF points). That vocabulary is the only thing
the two readers share here — neither the radius nor the tool type is shared, and there is no need for
them to be as long as the names are. The sizes appear in the notch only while that tool is in hand,
which is also what stops the notch carrying six size buttons at once, and the chosen size is
remembered while the tool is put down.

On mobile the eraser's radius also sets how often the gesture asks the page anything at all: it
re-checks once the finger has moved a quarter of that radius, so a thick eraser asks in longer
strides than a thin one rather than four times too often.

### 6.1 Highlights on PDF pages

Web PDF mode also has the reader's word-level marker. pdf.js's `getTextContent()` gives runs of text
with positions; `pdf-geometry.ts` splits them into word boxes, and a drag snaps to whole words.

What is stored is the result, not the words: `lesson_page_ink.highlights` holds `{ color, rects }`,
one rectangle per run of words on a line, in `[0, 1]` page units like stroke points. That keeps the
same three properties the ink has: zoom-independent, renderable by any client (mobile can draw them
with no text layer at all), and stable across a pdf.js upgrade that segments text differently.

Two rules keep the clients from treading on each other:

- **`highlights` is optional on the PUT.** Omitted, the stored highlights are left alone; a list,
  even an empty one, replaces them. A strokes-only save (an older mobile build) never wipes them.
- **Creating highlights needs the page's words**, and a scanned page (no text) says so instead of
  failing silently.

A page image carries no text, so mobile gets the words from the server:
`GET /v1/documents/{id}/pages/{n}/words` returns each word with its box in the same page units and a
`line` id, read with pymupdf (`page.get_text("words")`, turned by the page's rotation matrix into the
page as displayed). Mobile marks by two taps, the first word and the last, and joins the words of
each line into one rectangle, the same shape the web stores. The PDF's bytes are kept in a small
in-process cache by storage path, so reading page after page doesn't download the file each time.

Nothing new is needed on PDF replace: the highlights are in the same row as the ink, and §3's
cascade takes both.

### 6.2 Writing margins

Every page has a strip either side to write notes in, on both platforms, with
no way to turn them off. Web used to have a toggle in the tool notch (`M`), off
by default, on the reasoning that it was a reader's preference rather than a
property of the PDF. It went because the thing it protected readers from —
margins costing the page a quarter of its width — is no longer true on web:
**the margins now hang in the gutter beside the reading column, and the page
keeps the size it has without them.** A toggle that costs nothing to leave on
is a button that only ever asks a question. §6.2.1 is why mobile never had one.

**Web sizes its margins from the window, not from the page.** The tool notch is
a fixed 42px strip down the left edge, and the left margin begins 10px clear of
it; the right margin mirrors it, which works because the reading column is
centred, so the room beside it is the same on both sides. The margin therefore
grows with the window — nothing at 1024px, 128px at 1280px, 208px at 1440px —
and stops at `MARGIN_FRACTION` of the page, which it reaches around 1484px.

**And it is measured against wherever the notch currently is.** The notch slides
`TOC_WIDTH` right when the contents drawer opens, so the left margin gives way
to it and the right mirrors the retreat: 230px becomes 168px at 1920px, and
below about 1600px there is no room left between a 280px drawer, the notch and
the page, so the margins go to nothing until the drawer closes.

The first version froze the measurement at the notch's resting position, on the
theory that resizing the margins would disturb the ink in them. It does not —
the ink layer's viewBox and the row it draws into scale together, so a stroke
sits at `marginWidth + x · pageWidth` whatever the margin is, and a narrower
margin shows less of itself rather than moving what it holds. What the frozen
position did cause was the drawer opening across the first ten pixels or so of
the left margin, hiding ink written there. The page never moves either way: the
row is centred in a box that is the column plus both margins, so the page's left
edge stays on the column's whatever the margins do.

The cap is not tidiness. An `x` is stored as a fraction of the **page**, so an
uncapped margin would be 49% of the page at 1920px and 83% at 2560px, and a
note written out at `-0.8` would fall outside the margin on every narrower
screen and far off the page on mobile, which stops at `MARGIN_FRACTION`. Both
platforms capping at the same fraction is what keeps "the same place on either
platform" true. Past that width the surplus stays empty gutter.

Mobile still divides its column, because it has no gutter to put a margin in
and no tool notch to measure against; a phone page permanently wider than the
screen would mean panning sideways just to read. So the two platforms share the
_ceiling_ on the fraction rather than the fraction itself.

**The page remains the coordinate system.** A margin is 25% of the page's
width, and ink in the left one lands at an `x` between `-0.25` and `0`, in the
right one between `1` and `1.25`. `y` stays in `[0, 1]`, because the margins
are exactly as tall as the page. That single decision is what makes the
feature cheap:

- Every stroke drawn before margins existed renders exactly where it did.
  Nothing migrates, and no stored array is rewritten on load.
- A note written beside the text on the phone appears in the same place on the
  web, since both platforms use the same fraction and the same units.
- The eraser, the undo stack and the save payload need no changes at all — a
  margin stroke is a stroke.
- The backend needed no change either: `StrokePoint.x` was never bounded (only
  **highlights** are clamped to `[0, 1]`, in `app/ink/schemas.py`, and they
  stay that way because they anchor to words on the page).

The page shrinks to make room rather than the column growing, so turning
margins on at 100% zoom never introduces a sideways scroll. The margins are
rounded to whole pixels first and the page takes the remainder, so the three
add up to exactly the width available — rounding the page instead left it a
fraction of a pixel too wide, which is a scrollbar. The clients derive the
margin's size in page units from that rounded pixel width rather than from the
nominal 25%, so a point on the page maps to the coordinate it always had.

**The rounding happens once, at fit-width, and zoom scales the result.** Both
readers divide the column's own width and then multiply page, margins and gap
by the zoom, rather than re-dividing the zoomed width at each step. Web used to
do the latter, which left the column only _nearly_ proportional: a 900px column
gives a 449px page at 75% against 600px at 100%, 1.3px more than the ratio, and
twenty pages of that is a 37px error in any scroll offset scaled by the ratio —
which is exactly what §6.2.3 scales. It also moved `marginFraction` slightly
per zoom level, so the same stored `x` landed in a slightly different place
depending on how far the reader had zoomed in.

**One definition, not two.** The fraction and the page/margin division live in
`packages/ui/src/learn/pdf-layout.ts` (`MARGIN_FRACTION`, `pdfPageLayout`), which
both readers import. They used to be a literal in each client with a comment
saying it mirrored the other — a promise nothing enforced, and one the
compiler cannot keep. Since the fraction is what a stored `x` is read back
against, the two drifting apart would not misalign a layout so much as move
every margin note on one platform relative to the page it was written beside.
Widening the margins was a one-line change because of it.

What stays on the page: highlights (word-anchored), quiz-source paint, the
heading flash, and the press-and-hold mark gesture, which measures touches
against the page's own width. What spans the margins: the ink layer and the
pointer surface that draws into it.

The ink layer spans the margins but still sits **inside** `.book-page`, the
element carrying dark mode's `invert(.9) hue-rotate(180deg)` (design.md §13),
so page and ink invert as one unit as they always did. Widening that layer
without moving the filter with it left ink its drawn colour over a page that
had flipped — graphite on a now-dark page. The margin tints are deliberately
left outside the filter: they are theme colours that already follow the
theme, and inverting them a second time would undo that. Mobile is unaffected
either way, since React Native has no equivalent filter and never inverted
pages. Margin strips are tinted only while the
pen or the eraser is in hand — a faint panel beside every page of a 400-page
book is noise, but at the moment the pen comes out it is the only thing that
says "you can write here".

**Turning margins off (web) hides their ink, it never deletes it.** Both ink
layers clip to the page and its margins, so with the margins gone that box is
only the page and a stroke beside it falls outside. The same clip is what
keeps ink drawn past mobile's margins — nothing does today, since both
platforms use the same fraction — out of the gutter beside the page. The strokes stay in
`lesson_page_ink.strokes` and every later edit still saves them, because both
clients build a save from the full stored array rather than from what is on
screen; turning margins back on brings them back exactly where they were. The
web layer had to stop being `overflow-visible` for this — it was letting
margin ink paint into the gutter beside the page instead of disappearing with
the margins it was drawn in. Nor can new margin ink be made while they are
off: the pointer's x is clamped to the margins that exist, which is none.

One thing the margins did **not** cause, found while testing them: with the
pen in hand the mobile tool notch holds fourteen buttons, which at 34pt
apiece ran from 30% down the screen to past the bottom of it -- and the
bottom tab bar sits over that, so the last of them (the rule and `Aa`) could
be neither seen nor tapped. It is now capped at 58% of the screen and
scrolls, which with the 30% offset always leaves room below for the tab bar
and the safe area. Latent since the notch gained the pen's nib sizes; the
margins only made it somewhere people linger.

#### 6.2.1 Why mobile has no toggle

Toggling margins resizes every page. When a page was a native `<Pdf>`, that
meant, in one frame: a new `style` width and height on every mounted view, so
every visible page re-rendered its bitmap; and a shorter page, so more fit on
screen and several more instances mounted, each opening the same file.

AndroidPdfViewer renders bitmaps on its own `HandlerThread` and recycles the
`PdfDocument` when a view detaches, without cancelling the jobs already queued
against it. A burst like the above reliably landed one of those jobs on a
recycled document:

```
java.lang.RuntimeException: Get page pdf document null
  io.legere.pdfiumandroid.PdfDocument.nativeLoadPage
  io.legere.pdfiumandroid.PdfiumCore.renderPageBitmap
  com.github.barteksc.pdfviewer.RenderingHandler.handleMessage
```

That race was the library's and was never ours to fix. What was ours was not
to put a button on it.

**That reason has expired**, and the toggle is now gone from web too, so there
is nothing left to bring back. There is no `<Pdf>` and no pdfium document to
recycle: a page is an image in a box, and a page changing size is the ordinary
case — zoom does it on every pinch. What remains is the cost mobile still pays:
a page about two thirds of the column's width whether or not anyone writes
beside it, because a phone has no gutter to hang a margin in.

Giving mobile a narrower margin to claw some of that back is still **not** a
free change — the fraction is what the stored `x` range means, so the two
platforms would stop agreeing on where a margin note sits. Web's window-sized
margin is capped at the same fraction for exactly this reason (§6.2).

#### 6.2.2 Pinch to zoom

Every visible page is drawn into one Skia canvas and moved by one transform
— `{ scale, tx, ty }` in three Reanimated shared values
(`apps/mobile/src/lib/pdf-reader.tsx`, geometry in `pdf-reader-geometry.ts`),
under the `GestureHandlerRootView` that `app/_layout.tsx` mounts, without
which a `GestureDetector` throws rather than quietly doing nothing. **Zoom is
not a layout**: a pinch changes three numbers on the UI thread and Skia
redraws, so nothing is measured again and no page is re-rasterised. See the
canvas doc §3.2 for why it stopped being one, and what that cost.

The ink that follows is unchanged by any of it: a stroke is still points as
fractions of the page, and a width as a fraction of the page's width.

What follows describes the reader this replaced, kept because the reasoning
still holds and because it is one constant away (`CANVAS_READER`):

- **The library owns the touch maths.** It reports the scale and the focal
  point. Nothing in the app counts touches or measures the distance between
  them, which is what the first attempt did — and what crashed on iOS, where a
  gesture the system takes away arrives through `onResponderTerminate` with no
  touch list at all: `TypeError: Cannot convert undefined value to object`.
  `onFinalize` covers that case, and it is where the lesson's scroll is
  unlocked, so a gesture that is taken away cannot leave the screen frozen.
- **Zoom is a layout change, committed once per gesture.** During the pinch
  the fingers get a transform on the column, anchored at the midpoint
  between them — answered immediately, nothing laid out underneath — and on
  release the zoom commits, in the same render that returns the transform
  to 1. The page, its margins, the highlights, the
  mark layer and the ink canvas are then all laid out at the new size, so
  everything stays crisp and keeps sitting exactly where it sat; the page
  image asks for a sharper rung of the width ladder to fill its box, and the
  fit-width image stays up until that has loaded.
- **The content under the fingers stays under the fingers**, on both axes
  (`scrollAfterZoom`): the lesson is told where to scroll to, and the
  horizontal pan scrolls itself. The same anchor places the live transform
  and those scrolls, so nothing jumps when one hands over to the other.
  Anchoring the column's corner instead — the first version of this — makes a
  zoom feel like it drags the page away from you, and so does trusting the
  focal point the gesture reports at its _start_, which on Android is the
  first finger down rather than the midpoint. Both are written up in
  [`mobile-pdf-canvas.md`](./mobile-pdf-canvas.md) §3.3, along with why the
  live phase stays React state.
- **A pinch is two fingers and no tool in hand**; one finger is still a
  scroll, and sideways panning of a zoomed page is the horizontal
  `ScrollView` the pages already sat in, inert at fit-width **and whenever a
  tool is up** — see §6.3.
- **A double tap toggles fit-width and 2×**, anchored where it landed, and
  commits through the same path as a pinch. Zooming out by pinch is fiddly on
  Android by construction — its scale detector abandons the gesture once the
  fingers are within about 27mm — so there has to be another way back.

Stored ink is a fraction of the page either way, so nothing about zoom reaches
the server and a stroke drawn at 3× is in the same place at 1×.

The ceiling is the ladder: it tops out at 1920px, about three times the pixels
a phone's column has at fit-width, which is where `MAX_ZOOM` comes from. Past
that a reader would be magnifying an image again.
[`mobile-pdf-canvas.md`](./mobile-pdf-canvas.md) §4 has what is left — pencil
against finger, and tiling if the numbers ever call for it.

#### 6.2.3 Zoom on the web, and the corner it used to walk into

The web reader has no pinch: zoom is a percentage from the lesson's notch
(`ZOOM_STEPS`, 50–300), and it _is_ a layout. Pages are laid out at
`columnWidth × zoom`, inside a column that scrolls sideways once they outgrow
it, so a zoom step re-lays out the column and nothing is magnified.

Which is where the bug was. Laying out wider pages starts at the column's
top-left corner, and both scroll offsets stayed where they were, so zooming in
marched that corner into view and carried whatever was being read off the
bottom-right — the same mistake mobile made and wrote up a paragraph earlier
("anchoring the column's corner instead ... makes a zoom feel like it drags the
page away from you"). It reads as zooming into the corner of the page rather
than into the page.

Both axes are now re-anchored about the centre of the viewport
(`zoomAnchoredOffset`, shared): `scrollLeft` within the column, and the window
for the vertical, since the pages sit in the document's own flow and it is the
window that scrolls them. The correction is a **layout** effect — the pages are
already their new size by then, since their width and height are inline styles
from the same render, and writing the offsets before paint is what keeps it
from being a visible jump. Mobile anchors the pinch's focal point instead,
because it has one; the centre of the screen is the web's nearest equivalent to
"what the reader is looking at".

### 6.3 With a tool in hand, drags belong to the tool — and a JS responder cannot enforce that

Reported as: on an iPhone, a stroke only starts if the first movement is
**vertical**; begin it sideways and nothing is drawn. Two different native
recognisers were taking the touch, and the canvas had no way to stop either.

**Why it cannot defend itself.** `DrawingCanvas` claims the responder on
touch-down and refuses every hand-over request
(`onResponderTerminationRequest: () => false`), but that is only consulted
during _JS_ responder negotiation. A UIKit recogniser does not ask — it
cancels the touch, which arrives as `onResponderTerminate`, and the canvas
drops the stroke it was drawing. The `return true` from its
`onResponderGrant` (RN's `blockNativeResponder`) does not help either: on
Fabric it reduces to `setIsJSResponder`, whose only consumer walks
**upwards** from the scroll view, and the canvas is a _descendant_ of both
scroll views, never an ancestor. So `scrollEnabled` is the only thing that
actually protects a stroke — and it was set on one axis only.

1. **The sideways pan had no tool guard.** The pinch was `enabled(tool ===
null)` but the horizontal `ScrollView` was only
   `pannable && !pinching`. A `UIScrollView`'s pan recogniser begins only
   along an axis it can actually scroll, which is exactly why the _direction_
   of the first movement decided the outcome: zoomed in, a sideways drag with
   the pen down belonged to the scroll view. It now carries `tool === null`
   too — one rule, the one the pen already followed for the lesson's own
   scroll.
2. **iOS's interactive back-swipe was live over the writing margin.** The
   `learn/_layout.tsx` stack never set `gestureEnabled`, so
   react-native-screens left the pop gesture on, and the ink canvas spans the
   page **and both margins** — the left one sitting directly over the screen
   edge that gesture owns. A left-to-right stroke started there was eaten by
   navigation. The lesson screen now renders
   `<Stack.Screen options={{ gestureEnabled: activeTool === null }} />`: the
   edge swipe works while reading and stands down while a tool is up.

The cost is deliberate and the same one the pen already imposed: with a tool
in hand you cannot pan a zoomed page sideways, or swipe back, until you put it
down. Stylus-vs-finger ([`mobile-pdf-canvas.md`](./mobile-pdf-canvas.md) §3.4)
is what retires the whole rule.

### 6.4 Three gotchas worth keeping

**The pdf.js worker is a vendored static file.** `apps/web/public/pdf.worker.min.mjs` is a committed
copy of pdfjs-dist's build output, loaded from an absolute URL rather than a bundler
`new URL(..., import.meta.url)` reference, which is not reliably supported across both Turbopack and
webpack. Two consequences: **re-copy it whenever `pdfjs-dist` is bumped** (a version mismatch between
API and worker is a hard failure), and `proxy.ts` must exclude `.mjs` from the session check — the
worker is fetched as a plain subresource, and a redirect hands it an HTML login page it cannot parse.

**A pdf.js render must be cancelled, not just abandoned.** pdf.js tracks in-use canvases in a
module-level set and throws `Cannot use the same canvas during multiple render() operations` if a
second render starts before the first finishes. A `cancelled` boolean checked after the `await` is
not enough — the in-flight render keeps going. Hold the `RenderTask` and `.cancel()` it in effect
cleanup, and treat `RenderingCancelledException` as the normal path. Two quick Zoom clicks is enough
to hit this, and the symptom is a blank page with no error.

**Every undo step names its page.** On web, every page now has its own ink layer (the pages scroll
as one column), but undo is one stack for the whole lesson, and each entry records the page it
belongs to and that page's previous `{ strokes, highlights }`. Undoing writes that snapshot back to
_that_ page. An undo that only remembered the strokes would put them on whichever page is in view.
On mobile the notebook's `DrawingCanvas` is still reused across pages, and its `pageKey` prop guards
the same mistake by discarding its history on a page turn.

**Undo is in the notch on both platforms, in two shapes.** Over a PDF page a step is a whole page's
ink (`UndoStep{page, before}`, bounded at eighty) — which is what lets every kind of edit become
undoable through one function instead of each learning to reverse itself. In the text view a step is
instead the set an edit made and the set it took away (`AnnotationUndoOp{created, removed}`, shared
in `packages/ui/src/learn/`), because annotations are one list for the whole lesson and have no
restore endpoint: undoing deletes what the step created and re-POSTs what it removed, keeping the
anchor and losing only the row's id. Marking a word for review and editing a note's text are
undoable on neither platform. (This paragraph used to record the opposite — that neither mobile
reader had undo at all, via `DrawingCanvas`'s unreachable toolbar. That gap was closed for the PDF
page first and the text view after.)

### 6.5 A page's saves go out in order, and nothing re-reads ink behind them

Two bugs lived here, reported together as "the ink flashes, and sometimes it doesn't all save".

**A page's ink was refetched while a save was in flight.** The `page-ink` queries carried no
`staleTime`, so under react-query's default of `0` every page that left the render window and came
back was refetched — which, mid-save, hands back the state from _before_ the save. The mutation's
`onSuccess` wrote the server's answer back specifically to repair that, which left two unordered
writers for one key and a third when a background refetch landed: whichever settled last won, so a
response for an older save could revert the page from `[A,B]` to `[A]`. That is the flash.

The fix is to stop the refetch rather than repair it: `staleTime: Infinity` on the ink query. This
client is the only writer of a page's ink — it is per user and per page — so a refetch can only ever
return what is already on screen, or something staler. With the refetch gone, the write-back has
nothing left to repair and is gone too. `gcTime` still evicts a page left alone for five minutes,
which is the one case worth re-reading. The error path is unchanged: a failed save still invalidates,
because a mark that could not be stored must not sit there looking stored.

**The live stroke was let go before the stored one arrived.** A third cause of the same report, and
the one still left after the two above — on mobile only. The line under the finger is drawn from
shared values on the UI thread, and `onFinalize` cleared them the instant the gesture ended, while
the stroke itself was still on its way to the JS thread through `runOnJS(addStroke)`. In between,
nobody was drawing it: the mark blinked out and came back a frame or more later, and on a page whose
ink had not yet arrived it stayed gone for the whole of the GET `editPage` waits on — a second or so,
which is how it was reported. Web never had this. There the live stroke is React state, so letting it
go and writing the stored one are a single commit; of the three this is the one that could only
happen on the platform with a UI thread of its own.

`onFinalize` now leaves a finished pen stroke standing, and `addStroke` clears it once `editPage` has
settled — stored or refused, since a stroke that could not be saved is reported through `onSaveError`
rather than left on screen looking as though it were. The eraser and a cancelled stroke are still
cleared in `onFinalize`, having nothing to wait for. Each stroke carries the count `liveStroke` held
when it began, and clearing is skipped if that no longer matches, so a second stroke begun while the
first was still being stored is not rubbed out by the first one's continuation.

**And that was still not enough: writing the cache is not the same as having drawn from it.** The
flicker survived, shorter. Clearing the live line is a shared value set from the JS thread, applied
on the next UI frame; drawing the stored one needs a React commit and then a frame for Skia to paint
it. Nothing orders those two, so the set still won often enough to leave a frame with the line drawn
by nobody — the same gap as before, one frame wide instead of a second.

The hand-over is therefore tied to the render rather than to the save: `editPage` reports whether it
stored anything, `addStroke` leaves the stroke's id in a ref when it did, and an effect **with no
dependency array** — so that it runs after every commit, including the one that drew the stored
stroke — lets the live line go one `requestAnimationFrame` later. A frame with the stroke drawn twice,
in the same place and the same colour, cannot be seen; a frame with it drawn neither way can. The ref
is cleared inside that frame and not by the effect that scheduled it: a render landing inside the
frame cancels it on the way out, and a ref still set is what makes the next run ask again. Clearing
it earlier would let such a render swallow the hand-over and strand the live line on top of its
stored twin — invisible, until a change of pen colour repainted it as a ghost. A refused save skips
all of this and clears at once, there being no render coming to replace anything.

**Two saves for one page could race on the server.** `upsert_ink` is a read-mutate-commit full
replace with no version or `If-Match` check (§2), so two PUTs in flight for the same row race purely
on commit order — and if the one carrying `[A]` commits after the one carrying `[A,B]`, stroke B is
gone from the database, not merely off screen. Drawing two strokes quickly was enough to reach it.

`apps/mobile/src/lib/pdf-ink-save.ts` keeps at most one PUT in flight per `(document, page)`, with
the newest state waiting behind it. Because every save carries the whole page, a newer one supersedes
an older outright, so coalescing what is waiting is lossless and costs _fewer_ requests. The queue is
keyed outside the component deliberately: a reader that unmounts mid-save — a tab switch, the text
view — would otherwise come back with an empty queue that knows nothing of the request still in
flight, and the two would race on a single device. Nothing cancels it either; the api client takes no
`AbortController`.

**No server-side guard, and the reason.** An optimistic lock is the wrong shape for a full-array
replace: a rejected stale PUT leaves the client with "refetch, re-apply, retry", which is what the
queue already does without a round trip, and handling a 409 _well_ would need merge semantics for two
stroke arrays — not a defined operation here. The concurrency it would guard is also near
unreachable, since the row is `UNIQUE (lecture_pdf_id, page_number, user_id)` and only its owner may
write it: a second writer means the same person on two devices on the same page inside one request's
flight time. **The queue orders one client's writes, not two clients'.** If multi-device ink ever
matters, the honest upgrade is per-stroke append-only rows — §2's rejected option, which makes
concurrent writes commutative — not an `If-Match` bolted onto this.

**An edit no longer waits on a page whose ink has not arrived.** Reading tells "no ink" from "not
known yet", because a change saved against an assumed-empty page would replace whatever is stored.
That guard used to _refuse_ the edit and report a failure, which threw away the stroke the finger had
just finished — the gesture clears its live points on finalize either way, so there was nothing left
to retry from. It now waits for the GET and applies the change on top, re-reading the cache after the
wait so a stroke that landed meanwhile is not computed away.

## 7. Status and `error_message`

Processing happens inline, so `PUT /v1/documents/{id}/pdf` returns `200` with `status: "failed"` and
a reason in `error_message` when a PDF does not validate — it is not an HTTP error.

Both ends of that have to be read, or the failure is silent at both:

- The **learner-facing toggle renders only for `status: "ready"`.** A failed PDF offering a PDF mode
  that cannot load dead-ends the learner, and the text lesson is still perfectly readable.
- The **admin upload control checks the returned status**, not just the HTTP code, and surfaces
  `error_message` — otherwise the admin who uploaded a corrupt file sees success while learners
  silently never get the toggle.

## 8. Mobile runs on a dev client

`react-native-pdf` and `react-native-blob-util` are **removed**. What draws a page now is
`@shopify/react-native-skia`, `react-native-gesture-handler` and `react-native-reanimated`; of
those, only Skia was added, at 2.14.0 — the version Expo pins for SDK 58, and one that happens to
be in Expo Go, though this app runs its own dev client. Nothing here needs an Expo config plugin,
and because `android/` and `ios/` already existed, **autolinking picked Skia up without a
`prebuild`** — so none of §8.1's settings had to be re-pinned for it. A rebuild was still needed,
since a dev client only contains the native modules that were in `package.json` when it was built.

The app is still developed and shipped as a custom dev client for its other native modules:

```bash
cd apps/mobile
npx expo prebuild        # generates ios/ and android/
npx expo run:android     # or run:ios -- both have been run; see §8.3
```

### 8.1 What `prebuild` alone does not get you

Three things sit between "prebuild succeeded" and a rendered page. All found the hard way.

**A page image is fetched with an `Authorization` header, not a signed URL.** `expo-image` does the
fetching and caches what it loads by URL, so the client hands it the address and the token
(`api-client::pageImageUrl` and `authHeaders`); a page waits rather than requesting without one,
since a `401` would be cached as a broken image. The ladder's discrete widths are what make that
cache worth anything — one URL means one image, kept for a year.

**One screenful is several concurrent requests, and the server has to expect that** — one download
and one MuPDF thread at a time, both covered in
[`mobile-pdf-canvas.md`](./mobile-pdf-canvas.md) §3.1.

While reading those logs: `app/core/logging.py` puts the **root** logger at DEBUG in development, so
`httpcore` narrated every TLS handshake, header and body chunk — which buries the app's own lines
and costs a synchronous write per chunk on the request path. `httpx`, `httpcore` and `urllib3` are
pinned to WARNING regardless of the app's level.

(Historical, and no longer reachable: `react-native-pdf` defaulted `trustAllCerts` to `true`, which
routed the download through react-native-blob-util's `getUnsafeOkHttpClient` and threw
`IllegalStateException: Use of own trust manager but none defined` on every HTTPS PDF. Both packages
are gone; the lesson that survives is that a library's default can be both broken and insecure.)

**`ANDROID_HOME` must be set, and the SDK must be current.** Gradle reports `SDK location not found`
without it, and `spawn emulator ENOENT` has the same cause. Separately, Expo SDK 58's own modules
require **`compileSdk 37`**: `checkDebugAarMetadata` fails naming 20+ dependencies
(`expo.modules.router`, `expo.modules.image`, AndroidX Compose…) if you compile against 36. Pinning
lower through `expo-build-properties` does not work — 37 is a floor, not a default worth overriding.
An Android Studio more than a release or two old will not list API 37 at all, which makes it look
preview-only when it is not.

**`EXPO_PUBLIC_API_URL` must be reachable from the device.** On a physical phone that is the host's
LAN IP; on an emulator, `10.0.2.2` is the host alias. `localhost` means the device itself. The
backend must also bind `--host 0.0.0.0`, as uvicorn's default `127.0.0.1` is unreachable either way.
Login works regardless — it talks to Supabase directly — so a wrong API URL presents as "logged in,
every lesson fails", which points away from the real cause.

### 8.2 Overlay geometry

Each page card's size comes from the first page image's own dimensions (its aspect ratio, reported by
`expo-image`'s `onLoad`) and the column's own **measured** width (`onLayout`), times the zoom.
Deriving the width from the window minus an assumed parent padding looks equivalent and silently
misaligns the ink as soon as that padding changes or the device rotates.

The margins are rounded to whole points **first** and the page takes the remainder, so page plus
margins is exactly the column at fit-width; rounding the page instead left it a fraction of a point
too wide, which is a scrollbar on every lesson.

Verified on an Android emulator: ink drawn on web renders in the right place on the device, and ink
drawn on the device renders in the right place on web. That round-trip in both directions is the real
test of the `[0, 1]` normalisation in §2 — two renderers, one storage format, no conversion layer.

### 8.3 iOS

**Everything here was confirmed on Android first.** iOS has since found two things this file did not
predict, and both are now gone with the library that caused them:

- **PDFKit swallowed every drag.** `scrollEnabled={false}` stopped the native viewer from scrolling
  but not from _claiming_ the gesture, so dragging on the lesson scrolled nothing and only the gaps
  beside the pages worked. A `pointerEvents="none"` layer around the page fixed it, and the page
  image keeps that layer — it wants no touches either, since zoom belongs to the column's pinch and
  marking and ink are sibling layers above it. Android tolerated the same markup, which is why
  Android testing never surfaced it.
- **A hand-rolled pinch crashed.** §6.2.2. iOS terminates a responder without a touch list; the
  gesture library is the fix, and the reason that code no longer exists.
- **The system back-swipe ate strokes.** §6.3. The interactive pop gesture was live over the page's
  left writing margin, and a native recogniser beats a JS responder every time, so a stroke started
  there was cancelled and discarded. It now stands down while a tool is in hand. Android has no
  equivalent edge gesture here, which is why this was an iPhone-only report.

Building it needs **full Xcode**, not just the Command Line Tools — `xcode-select -p` pointing at
`/Library/Developer/CommandLineTools` means `xcodebuild` does not exist and `expo run:ios` cannot
work. CocoaPods is a separate prerequisite and is not sufficient on its own.

Three things are known to differ, and none of them have been exercised:

- **Overlay geometry** (§8.2) depends on the size `expo-image` reports on load and what the
  container measures via `onLayout`. Both are shared code now, where the old native view was not,
  so this is far less exposed — but misalignment between ink and page is still the thing to look
  for first.
- **Safe-area insets.** `edgeToEdgeEnabled` is an Android Gradle property, so the specific mechanism
  in HARDEN-9 does not apply. `app/_layout.tsx` now pads every screen by `insets.top`, and
  `ThemeProvider` paints the window behind the root view with the theme's background
  (`expo-system-ui`) — without that, the strip under the notch showed the platform's own window
  colour, a shade off the page in light mode and the wrong colour entirely in dark. A notch or
  Dynamic Island still makes iOS more likely to clip the reader's top control row than Android.
- **Session storage.** `LargeSecureStore` keeps its AES key in `expo-secure-store`, which is the iOS
  Keychain rather than the Android Keystore. The pattern is cross-platform but has only run against
  the Keystore.

## 9. Storage cleanup never fails the caller

Both replace paths discard superseded objects from Storage _after_ their database commit, via
`_discard_object`, which catches `Exception` broadly and logs.

This is the same contract `app/feed/service.py::_discard_image` documents, and it is worth restating
because the narrow version has now been written twice. `delete_object` raises `RuntimeError` when
Storage is unconfigured and httpx `ConnectError`/`ReadTimeout` from the transport; none of these
subclass `StorageError`. A guard that enumerates failure types means re-deriving httpx's hierarchy
correctly forever, and getting it wrong means a request whose database work already committed returns
a 500 for work that in fact succeeded. An orphaned object in Storage is benign. The contract is
simply **never fail the caller**.
