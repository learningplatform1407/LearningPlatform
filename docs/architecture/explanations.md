# Explanations under a line of the text

An admin can hang an explanation under any line of a lesson's Text view. A
💡 bulb in the sheet's right gutter (`SHEET_GUTTER`, see
[`text-sheet.md`](./text-sheet.md)) marks the line. Tapping it opens the
explanation in a darker, recessed panel under that line. Everyone can read
explanations, and only admins write them. A panel only shows its content:
nobody draws, marks or edits on it.

## Data

The `lesson_explanations` table (migration `d7e2b4c9a1f3`, module
`services/api/app/explanations/`):

- `document_id`: the lesson. Deleting the lesson deletes its explanations.
- `block_index` and `char_offset`: the paragraph, and a character in it. The
  explanation opens under **the line that holds that character**. Each app
  finds that line in its own layout, so the web and the phone agree even if
  their lines were to break differently.
- `section_id`: the section the paragraph belongs to (`section_for_block`).
- `body`: markdown-lite text. It allows paragraphs, `**bold**`, `- ` bullets
  and `![](storage path)` images on their own line. `parseExplanation` in
  `@lp/ui` reads it for both apps.
- `created_by`, `updated_by`.

Images go in the private `documents` bucket under
`explanations/{document_id}/`:

- An admin asks `POST /v1/documents/{id}/explanations/image-upload-url` for
  a signed upload. The allowed types are JPEG, PNG and WebP, up to 5 MB.
- The body may only point at paths under that lesson's prefix. Anything else
  is rejected with `invalid_image`.
- Readers load the images through signed URLs, the same way they load
  extracted images.

## API

| Method | Path                                               | Who                                    |
| ------ | -------------------------------------------------- | -------------------------------------- |
| GET    | `/v1/documents/{id}/explanations`                  | everyone                               |
| POST   | `/v1/documents/{id}/explanations`                  | admin                                  |
| PATCH  | `/v1/documents/{id}/explanations/{eid}`            | admin (sending `block_index` moves it) |
| DELETE | `/v1/documents/{id}/explanations/{eid}`            | admin                                  |
| POST   | `/v1/documents/{id}/explanations/image-upload-url` | admin                                  |

An anchor must point at a paragraph and stay within its text. Otherwise the
API returns 422 with the code `invalid_anchor`.

## When the admin replaces the text

`replace_lecture_text` matches the old blocks to the new ones by their text,
the same match it already uses for annotations and ink.

- An explanation on an unchanged paragraph follows it to its new place.
- One whose paragraph was removed is **deleted with it**. A rewritten
  paragraph counts as removed, because blocks are matched by their text. So
  editing a paragraph's wording also drops its explanations.

Migration `e5b1c7d3a9f2` drops the earlier `orphaned` flag. It deletes any
rows that were still orphaned.

## Opening a panel without moving the words

The paragraph is cut at the start of the line after the anchor
(`splitOffsets`). It is drawn as separate parts, with the panel between
them. The sheet text is left-aligned with no indent, so each part wraps
exactly as the whole paragraph did. The lines don't reflow; the panel only
pushes them down.

Ink is always stored as though every panel were closed (`OpenPanel`,
`panelShift` and `closedY` in `@lp/ui`):

- Every point of a stroke is placed by the block it lies over, which need
  not be the block it is stored against. It moves down by the heights of all
  open panels above it, in that block or any earlier one. A line drawn from
  a heading down into an explained paragraph moves with the paragraph.
- A stroke drawn while panels are open is converted back to the closed
  layout before it is saved, point by point in the same way.

Nothing is drawn on a panel:

- **The pen.** A pen line taken across an open panel is saved as the pieces
  off it (`runsOffPanels`, with the bands from `panelBands`). A line can't
  start on a panel.
- **Strokes already drawn.** A stroke that crosses a line whose panel opens
  is drawn in two pieces, one on each side of the panel (`placeStroke`'s
  `pieces`).
- **Stacking.** On the web, the panel also sits above the ink layer.
- **The phone.** Panels stay open while a tool is in hand, so the ink around
  them stays put.

Which panels are open is kept only while the page is open.

## Writing (admins)

The admin tool "Add explanation" is in the tool notch, in Text mode only.
With it in hand, a click or tap on a letter opens the editor under that
letter's line. The editor has Bold, Bullet and Add image buttons, a live
preview, and Save and Cancel. An open panel shows Edit and Delete to admins.
The API enforces admin-only writes; the apps only hide the buttons.

Known limit: the phone shows images at 4:3, while the web shows them at their
natural size.
