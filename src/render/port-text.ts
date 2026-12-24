import { FONT_FAMILY, lineStep, type FontWeight } from '../text/index.js';

/** How draw.io paints plain text (33.0.6, measured in its SVG export): the lines stand `lineStep` apart, `spacingTop`
 * is cut to a whole number, a centred text moves by half of it, and a text at the top starts `TOP` px lower. Its
 * export also moves each shape, and no text, by 0.5 px. */
const TOP = 5;
/** A node name with an authored size stands this far right of and below its place in the SVG, in the middle of the two views: with and
 * without the 0.5 px of the shapes. */
const MIDDLE = 0.25;

/** The label of a port. `first` is the first baseline of the SVG from the centre of the box, read along the text.
 * With `whole` the spacing is a whole number, so draw.io does not cut it: the text is 0 to 0.5 px low. */
export function portTextStyle(label: { text: string; font: number; weight: FontWeight }, first: number, whole: boolean) {
  const size = label.font, lines = label.text.split('\n').length;
  const height = size + (lines - 1) * lineStep(size);
  const spacing = 2 * (first - (size - 1 - height / 2));
  return {
    fontFamily: FONT_FAMILY, fontSize: size, fontStyle: label.weight === 700 ? 1 : 0,
    whiteSpace: 'nowrap', overflow: 'visible',
    spacingTop: whole ? Math.ceil(spacing - 1e-6) : spacing,
  };
}

/** The place of a node name with an authored size: whole spacings, and the offset of the text for the part that they
 * cannot hold. `first` is the first baseline of the SVG from the top of the node; `left` and `right` are the
 * distances from the sides of the node to the text area. */
export function namePlace(size: number, first: number, left: number, right: number, align: 'left' | 'center') {
  const top = first - TOP - (size - 1);
  const [spacingTop, spacingLeft, spacingRight] = [Math.floor(top), Math.floor(left), Math.floor(right)];
  const x = align === 'left' ? left - spacingLeft : ((left - spacingLeft) - (right - spacingRight)) / 2;
  return { spacing: { spacingTop, spacingLeft, spacingRight }, offset: { x: x + MIDDLE, y: top - spacingTop + MIDDLE } };
}
