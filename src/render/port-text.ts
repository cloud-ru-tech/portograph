import { FONT_FAMILY, measureText, type FontWeight } from '../text/index.js';

/** How draw.io paints plain text (33.0.6, measured in its SVG export): the lines stand `step` apart, `spacingTop` is cut
 * to a whole number, a centred text moves by half of it, and a text at the top starts lower (`edgeText`). Its export also
 * moves each shape, and no text, by 0.5 px. */
const step = (size: number) => Math.round(size * 1.2);
/** Where draw.io puts a text at the top or the bottom of its cell, in px (measured in the 33.0.9 editor). `top` and
 * `bottom` are its base spacing there. The first baseline is `rise` px under the start of the text, and the last one is
 * `drop` px above its end. */
export const edgeText = { top: 5, bottom: 1, rise: (size: number) => size - 1, drop: 2 } as const;
/** The text of a node name with an authored size stands this far right of and below its place in the SVG. That is the
 * middle between the two views, with and without the 0.5 px of the shapes. */
const MIDDLE = 0.25;

/** In draw.io, a centred label moves by half its top spacing. Align
 * the first baseline with the SVG, including on rotated ports. */
export function portTextStyle(text: string, size: number, weight: FontWeight = 400) {
  const m = measureText(text, { fontSize: size, weight });
  const lines = Math.max(1, m.lines.length);
  const height = size + (lines - 1) * step(size);
  const baseline = size - 1 - height / 2;
  return {
    fontFamily: FONT_FAMILY, fontSize: size, fontStyle: weight === 700 ? 1 : 0,
    whiteSpace: 'nowrap', overflow: 'visible',
    spacingTop: 2 * (m.ascent - m.height / 2 - baseline),
  };
}

/** The top spacing of a port label with an authored size. `middle` is the mean baseline of the SVG lines from the centre
 * of the box, read along the text. The spacing is whole, so draw.io does not cut it: the middle is 0 to 0.5 px low. */
export const portSpacing = (size: number, middle: number): number => Math.ceil(2 * (middle + 1) - size);

/** The place of a node name with an authored size: whole spacings, and the offset of the text for the part that they
 * cannot hold. `middle` is the mean baseline of the SVG lines from the top of the node; `left` and `right` are the
 * distances from the sides of the node to the text area. */
export function namePlace(size: number, lines: number, middle: number, left: number, right: number, align: 'left' | 'center') {
  const top = middle - (lines - 1) * step(size) / 2 - edgeText.top - edgeText.rise(size);
  const [spacingTop, spacingLeft, spacingRight] = [Math.floor(top), Math.floor(left), Math.floor(right)];
  const x = align === 'left' ? left - spacingLeft : ((left - spacingLeft) - (right - spacingRight)) / 2;
  return { spacing: { spacingTop, spacingLeft, spacingRight }, offset: { x: x + MIDDLE, y: top - spacingTop + MIDDLE } };
}
