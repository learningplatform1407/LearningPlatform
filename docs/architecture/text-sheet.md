# The Text view as a fixed sheet you can draw on

The lesson's Text view used to reflow: its type followed a text-size
control and its lines broke wherever the window was wide enough. That makes
drawing on it impossible, since a stroke over a word on a laptop would land
somewhere else on a phone. So the Text view is now laid out like a printed
page.

## The sheet

All the numbers live once, in `packages/ui/src/learn/text-sheet.ts`:

- The sheet is `SHEET_WIDTH` (420) units wide. Text runs across 392 of them,
  and the last `SHEET_GUTTER` (28) stays clear on the right, for the
  explanation bulbs.
- The type is fixed: body Figtree Medium 15 on a 24 line, headings 19 on 24.
  Spacing goes only _below_ a block (`SHEET_TYPE`), so the web's margin
  collapsing and React Native's lack of it lay out the same.
- The sheet is fitted to the column (`sheetScale`), capped at 1.25 on a wide
  window, with the reader's zoom on top.
  - **Web** lays the sheet out at 420 and scales it with a CSS transform.
  - **Mobile** multiplies every size on the sheet by the scale instead, which
    breaks lines in the same places and keeps the type crisp.

The text-size control ("Aa") is gone from the Lesson tab and stays on
Review, where nothing is drawn. The Text view zooms instead: the − / + dots
on the web, a pinch on the phone (applied when the fingers lift).

## Ink

`lesson_text_ink` holds one row per lesson per user, with the whole stroke
array as JSON. It is replaced by `PUT /v1/documents/{id}/text-ink` and read
by `GET`, the same convention as page ink.

Each stroke carries a `block_index`, the paragraph, heading or image its
first point landed on. Its points and width are relative to that block's
top-left corner, in fractions of the sheet's width (`anchorStroke`,
`placeStroke`). So a stroke rides with its paragraph:

- A tiny difference in line breaks between two devices can't add up down
  the page.
- A block that moves, because an image loaded or an explanation opened
  above it, takes its strokes with it. Each point follows the block it lies
  over, so a stroke that runs on into the next block follows that block too.

The pen and eraser work beside the sheet as well as on it, out to the
window's edges, so a line may start in the margin:

- **Web:** an inner frame is pulled out to both edges, as on the PDF.
- **Phone:** the sheet's frame takes the side padding.

Points there are stored just outside 0 to 1 across. A narrower screen may
not show the whole of a stroke drawn far out in a wide window's margin.

When an admin replaces the lesson's text, strokes on unchanged blocks are
moved to their blocks' new indices with the same hash matching annotations
use (`repoint_text_ink`). Strokes on changed or removed blocks are dropped.

The pen and eraser work in Text mode on both apps. While either is in hand
the lesson doesn't scroll. The eraser rubs out strokes and, as before,
clears highlights along its path. Undo covers ink and marks in one history.

## Known limits

- An extracted image is drawn at its own size on the web and at 4:3 on the
  phone, so a stroke drawn _on_ an image can sit differently over it. Strokes
  anchored to other blocks aren't affected.
- Line breaks are the same in practice, not by construction. Browsers and
  phones measure the same font at the same size, but a rare rounding
  difference can move one word to the next line. Anchoring per block keeps
  that local.
