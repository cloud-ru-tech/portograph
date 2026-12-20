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
 * The value a reader compares: a pair with one value on both sides is that value. A file exported before fixed
 * colours were pairs writes `#c` where a new export writes `light-dark(#c,#c)`; both draw the same.
 */
export function sameDrawioValue(a: string | undefined, b: string | undefined): boolean {
  const plain = (v: string | undefined) => v === undefined ? v : /^light-dark\(([^,()]+),\1\)$/.exec(v)?.[1] ?? v;
  return plain(a) === plain(b);
}
