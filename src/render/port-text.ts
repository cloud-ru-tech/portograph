import { FONT_FAMILY, measureText } from '../text/index.js';

/** In draw.io, a centred label moves by half its top spacing. Align
 * the first baseline with the SVG, including on rotated ports. */
export function portTextStyle(text: string, size: number) {
  const m = measureText(text, { fontSize: size });
  const lines = Math.max(1, m.lines.length);
  const height = size + (lines - 1) * Math.round(size * 1.2);
  const baseline = size - 1 - height / 2;
  return {
    fontFamily: FONT_FAMILY, fontSize: size, fontStyle: 0,
    whiteSpace: 'nowrap', overflow: 'visible',
    spacingTop: 2 * (m.ascent - m.height / 2 - baseline),
  };
}
