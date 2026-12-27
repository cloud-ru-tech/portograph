import { FONT_FAMILY, measureText, type FontWeight } from '../text/index.js';

/** How draw.io paints plain text (33.0.6, measured in its SVG export; the same in the 33.0.9 editor). Its export also
 * moves each shape, and no text, by 0.5 px. A spacing is cut to a whole number. A middle-aligned text moves by half of
 * its top spacing less half of its bottom one.
 *
 * `edgeText` holds the numbers, in px for a text of one `size`. The lines stand `step` apart. The mean baseline of a
 * middle-aligned text, of any number of lines, is `centred` under the middle of its cell. `top` and `bottom` are the base
 * spacing of a text at the top or the bottom of its cell: there the first baseline is `rise` under the start of the text,
 * and the last one is `drop` above its end. */
export const edgeText = {
  step: (size: number) => Math.round(size * 1.2), centred: (size: number) => size / 2 - 1,
  top: 5, bottom: 1, rise: (size: number) => size - 1, drop: 2,
} as const;
/** The text of a node name with an authored size stands this far right of and below its place in the SVG. That is the
 * middle between the two views, with and without the 0.5 px of the shapes. */
const MIDDLE = 0.25;

/** In draw.io, a centred label moves by half its top spacing. Align
 * the first baseline with the SVG, including on rotated ports. */
export function portTextStyle(text: string, size: number, weight: FontWeight = 400) {
  const m = measureText(text, { fontSize: size, weight });
  const lines = Math.max(1, m.lines.length);
  const height = size + (lines - 1) * edgeText.step(size);
  const baseline = edgeText.rise(size) - height / 2;
  return {
    fontFamily: FONT_FAMILY.split(',')[0]!, fontSize: size, fontStyle: weight === 700 ? 1 : 0,
    whiteSpace: 'nowrap', overflow: 'visible',
    // draw.io cuts the fraction, so the file states what it paints, and nothing for no spacing.
    spacingTop: Math.trunc(2 * (m.ascent - m.height / 2 - baseline)) || undefined,
  };
}

/** The first and the last baseline of a text that the SVG of a hand layout centres in `box`. */
export function boxBaselines(m: ReturnType<typeof measureText>, box: { y: number; h: number }) {
  const first = box.y + (box.h - m.height) / 2 + m.ascent;
  return { first, last: first + Math.max(0, m.lines.length - 1) * m.lineHeight };
}

/** The spacing that puts a frame title at the top or the bottom of its cell on the baseline of the SVG. draw.io cuts a spacing
 * to a whole number, so the title is up to 0.5 px off. */
export const titleTop = (size: number, first: number, top: number) => Math.round(first - top - edgeText.top - edgeText.rise(size));
export const titleBottom = (last: number, bottom: number) => Math.round(bottom - last - edgeText.bottom - edgeText.drop);

/** The top spacing of a port label with an authored size. `middle` is the mean baseline of the SVG lines from the centre
 * of the box, read along the text. The spacing is whole, so draw.io does not cut it: the middle is 0 to 0.5 px low. */
export const portSpacing = (size: number, middle: number): number => Math.ceil(2 * (middle - edgeText.centred(size)));

/** The place of a node name in a middle-aligned cell, which stays with the middle of its node on a resize. `middle` is
 * the mean baseline of the SVG lines from the middle of the node. A centred name has `aside`, the distance of its middle
 * from the middle of the node; a left-aligned one has `left`, the distance of its start from the left side. `room` is what
 * the ports need on the left and on the right: the larger side spacing that holds the name at its place. The spacings are
 * whole. `offset` moves the text by the part that they cannot hold, and by `MIDDLE`. */
export function namePlace(size: number, middle: number, at: { aside: number } | { left: number }, room: readonly [left: number, right: number]) {
  const down = 2 * (middle - edgeText.centred(size)), v = Math.round(down);
  const x = 'left' in at ? at.left : 2 * at.aside, h = Math.round(x);
  const spacingLeft = 'left' in at ? h : Math.max(room[0], room[1] + h);
  return {
    spacing: { ...(v < 0 ? { spacingBottom: -v } : { spacingTop: v }), spacingLeft, spacingRight: 'left' in at ? room[1] : spacingLeft - h },
    offset: { x: ('left' in at ? x - h : (x - h) / 2) + MIDDLE, y: (down - v) / 2 + MIDDLE },
  };
}
