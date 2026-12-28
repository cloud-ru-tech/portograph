/**
 * A colour as a draw.io file writes it. draw.io in a dark UI inverts every colour that is not a
 * `light-dark(<light>,<dark>)` pair, also the page background; a pair it shows as given, and a pair with the same
 * value on both sides it shows as that value in either UI (measured with draw.io 32.8.8 and app.diagrams.net,
 * 2026-12-20). `dark` absent: the colour of a fixed theme, the same in both UIs. A value that is not a hex colour
 * (`none`, a pair already) is returned as it is.
 */
export function drawioColour(light: string, dark: string = light): string {
  return HEX.test(light) && HEX.test(dark) ? `light-dark(${light},${dark})` : light;
}

const HEX = /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i;

/**
 * A hex colour, or each colour of a pair, with an opacity of 0 to 1 as its last two digits (`#rrggbbaa`). `textOpacity` of
 * draw.io fades a text with its background; this fades the glyphs only (measured with draw.io 33.0.9, 2026-12-27).
 */
export function fadedColour(colour: string, opacity: number): string {
  if (opacity >= 1) return colour;
  const alpha = Math.round(Math.max(0, opacity) * 255).toString(16).padStart(2, '0');
  return colour.replace(/#([0-9a-f]{6}|[0-9a-f]{3})\b/gi, (_, hex: string) => `#${hex.length === 3 ? hex.replace(/./g, '$&$&') : hex}${alpha}`);
}

/**
 * The value a reader compares: a pair with one value on both sides is that value. A file exported before fixed
 * colours were pairs writes `#c` where a new export writes `light-dark(#c,#c)`; both draw the same.
 */
export function sameDrawioValue(a: string | undefined, b: string | undefined): boolean {
  return plain(a) === plain(b);
}

/** A hex colour in lower case; a pair of hex colours with any spacing as a pair, or as one value when both are equal. */
function plain(value: string | undefined): string | undefined {
  if (value === undefined) return value;
  const v = value.trim();
  if (HEX.test(v)) return v.toLowerCase();
  const pair = /^light-dark\(\s*([^,()\s]+)\s*,\s*([^,()\s]+)\s*\)$/.exec(v);
  if (!pair || !HEX.test(pair[1]!) || !HEX.test(pair[2]!)) return value;
  const [light, dark] = [pair[1]!.toLowerCase(), pair[2]!.toLowerCase()];
  return light === dark ? light : `light-dark(${light},${dark})`;
}
