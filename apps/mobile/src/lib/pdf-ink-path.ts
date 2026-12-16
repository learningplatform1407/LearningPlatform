import type { Stroke } from "@lp/contracts";

import type { DocumentLayout } from "./pdf-reader-geometry";

/**
 * Stored ink, as a path the canvas can stroke.
 *
 * A stroke is held the way both platforms have always held it -- points as
 * fractions of the page, `width` as a fraction of the page's width -- and
 * this turns one into page-local points, in the coordinates a page is drawn
 * in: x from the left edge of the left writing margin, y from the top of the
 * page. So a point in a margin has an x below `marginWidth`, which is the
 * same thing as the stored x being outside [0, 1].
 *
 * An SVG path string rather than a built-up `SkPath`, for two reasons: Skia
 * parses one natively (`Skia.Path.MakeFromSVGString`), and a string is
 * something a test can read without a canvas or a native module. It is also
 * exactly what `strokePath` in notebook-drawing-canvas.tsx produces for the
 * same stroke, so ink does not move when the renderer changes.
 */
export function inkPathData(stroke: Stroke, layout: DocumentLayout): string {
  // A worklet: the stroke under the finger is built on the UI thread, as
  // it is drawn, by exactly the same arithmetic as a stored one.
  "worklet";
  let data = "";
  for (let index = 0; index < stroke.points.length; index += 1) {
    const point = stroke.points[index]!;
    const x = layout.marginWidth + point.x * layout.pageWidth;
    const y = point.y * layout.pageHeight;
    data += `${index === 0 ? "M" : " L"}${x},${y}`;
  }
  return data;
}

/**
 * How wide to stroke it, in the same page-local units.
 *
 * The matrix scales this with everything else, which is the whole reason
 * ink stays crisp: one path, stroked at whatever the zoom is, instead of a
 * surface rasterised at one size and then magnified.
 *
 * The one-point floor is kept from the SVG renderer so nothing gets thinner
 * than a hairline. It cannot bite in practice -- the thinnest nib on the
 * narrowest phone is already about 1.3pt at fit-width, and fit-width is as
 * far out as the reader goes -- but a floor that scales with the page is
 * the wrong floor, and this is the right place to say so.
 */
export function inkStrokeWidth(width: number, layout: DocumentLayout): number {
  return Math.max(1, width * layout.pageWidth);
}
