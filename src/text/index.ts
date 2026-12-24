import { FONT_METRICS } from './font-metrics.js';

/**
 * The font list every renderer writes, with kerning and discretionary ligatures disabled.
 * Measurement always uses the checked-in Verdana advances. The fallbacks keep viewers without
 * Verdana on a sans-serif face; their metrics can differ.
 */
export const FONT_FAMILY = 'Verdana, DejaVu Sans, sans-serif';
export type FontWeight = 400 | 700;

export interface TextStyle {
  fontSize?: number;
  weight?: FontWeight;
}

export interface TextMeasurement {
  width: number;
  height: number;
  lineHeight: number;
  ascent: number;
  descent: number;
  /** Canonical lines for rendering: newlines normalized and tabs expanded to four spaces. */
  lines: string[];
  /** Unknown glyphs reserve one em each; callers can emit a font-coverage diagnostic. */
  unsupportedCharacters: string[];
}

/**
 * Measured text, kept by style and string. The measurement is a pure function of the two, and the
 * pipeline measures the same node label, description and port name many times over: once per stage
 * that sizes a node, reserves a gap or places a label. The cache is cleared whole when it fills,
 * because it holds a diagram's own vocabulary and never needs to be large. Callers receive their
 * own array copies, so nothing they do to the result can reach the next caller.
 */
const measured = new Map<string, TextMeasurement>();
const MEASUREMENT_CACHE_LIMIT = 8192;

/** Glyph advance measurement, without shaping; the checked-in table is shared in Node/browser. */
export function measureText(text: string, style: TextStyle = {}): TextMeasurement {
  const fontSize = style.fontSize ?? 12;
  if (!Number.isFinite(fontSize) || fontSize <= 0) throw new RangeError('fontSize must be positive and finite');
  return cachedMeasurement(text, style.weight ?? 400, fontSize);
}

/** A scale of one keeps glyph advances in integer font units. */
export function textAdvance(text: string, weight: FontWeight = 400): number {
  return cachedMeasurement(text, weight).width;
}

function cachedMeasurement(text: string, weight: FontWeight, sizeInPixels?: number): TextMeasurement {
  if (weight !== 400 && weight !== 700) throw new RangeError('Supported font weights are 400 and 700');
  const font = FONT_METRICS[weight];
  const fontSize = sizeInPixels ?? font.unitsPerEm;
  const at = `${weight}|${fontSize}|${text}`;
  const hit = measured.get(at);
  if (hit) return { ...hit, lines: [...hit.lines], unsupportedCharacters: [...hit.unsupportedCharacters] };
  const result = measurement(text, fontSize, font);
  if (measured.size >= MEASUREMENT_CACHE_LIMIT) measured.clear();
  measured.set(at, { ...result, lines: [...result.lines], unsupportedCharacters: [...result.unsupportedCharacters] });
  return result;
}

export const expandTabs = (text: string) => text.replace(/\t/g, '    ');

function measurement(text: string, fontSize: number, font: typeof FONT_METRICS[FontWeight]): TextMeasurement {
  const scale = fontSize / font.unitsPerEm;
  const ascent = font.ascent * scale;
  const descent = font.descent * scale;
  const lineHeight = Math.ceil((font.ascent + font.descent + font.lineGap) * scale);
  const lines = text === '' ? [] : expandTabs(text).split(/\r\n|\r|\n/);
  const unsupported = new Set<string>();
  let width = 0;
  for (const line of lines) {
    let advance = 0;
    for (const character of line) {
      const measured = font.advances[character];
      if (measured === undefined) unsupported.add(character);
      advance += measured ?? font.unitsPerEm;
    }
    width = Math.max(width, advance * scale);
  }
  const height = lines.length * lineHeight;
  if (![width, height, lineHeight, ascent, descent].every(Number.isFinite)) {
    throw new RangeError('Text measurement exceeds finite geometry');
  }
  return { width, height, lineHeight, ascent, descent, lines,
    unsupportedCharacters: [...unsupported] };
}

/** The step between the lines of a name with an authored size: the only step that draw.io paints for plain text.
 * It is up to 2 px less than the measured line, so the measured line stays the room of a single line. */
export const lineStep = (fontSize: number): number => Math.round(fontSize * 1.2);

/** The height of `lines` lines that stand `step` apart. The outer edges keep the room of a measured line. */
export const linesHeight = (lines: number, step: number, measuredLine: number): number =>
  lines ? (lines - 1) * step + Math.max(step, measuredLine) : 0;

/** Fonts for content that does not size a node or group. */
export const RENDER_FONTS = { link: { fontSize: 12, lineHeight: 16 }, title: { fontSize: 16, lineHeight: 20 } } as const;

/** Verdana regular, with the original 0.5.1 port line box in pixels. */
export const PORT_FONT = { fontSize: 9, lineHeight: 11 };

/** The same pill dimensions reserve node space and paint the port label. */
export function portPill(label: string, style = PORT_FONT,
  measure: (text: string, style: { fontSize: number; lineHeight: number }) => { width: number; height: number } = (text, font) => {
    const measured = measureText(text, font);
    return { width: measured.width, height: Math.max(1, measured.lines.length) * Math.max(measured.lineHeight, font.lineHeight) };
  }): { width: number; height: number } {
  const text = measure(label, style);
  return { width: Math.max(24, Math.ceil(text.width + 6)), height: Math.max(10, text.height) };
}

/** Link-label backdrop dimensions shared by channel sizing and painting. */
export function linkLabelSize(label: string): { width: number; height: number } {
  const text = measureText(label, RENDER_FONTS.link);
  return { width: text.width + 8, height: text.height + 4 };
}

/**
 * The text that a reader sees: SVG and the raster collapse each run of white space to one space and drop it at the
 * ends of a line. CR, CRLF and LF all break a line. Canonically equivalent spellings (`é` and `e` with a combining
 * acute) draw the same glyphs, and a zero-width space, a word joiner and a zero-width no-break space draw nothing and
 * change no glyph, so the display text is in NFC form without them. Other default-ignorable code points stay: a
 * zero-width non-joiner or joiner changes the shaping, and a direction mark or override changes the order of the
 * glyphs. Two strings with the same display text look the same.
 */
const INVISIBLE = /[\u200B\u2060\uFEFF]/g;
export function displayText(text: string): string {
  return text.replace(INVISIBLE, '').normalize('NFC').split(/\r\n|\r|\n/).map(line => line.replace(/\s+/g, ' ').trim()).join('\n').replace(/^\n+|\n+$/g, '');
}
