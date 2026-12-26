import { hasScreenSizes, screenSizes } from '../class-style.js';
import { endpointText } from '../link-id.js';
import type { InputDocument, Port } from '../schema.js';
import { svgCanvas, type ExportOptions } from './render.js';
import type { AutoTheme } from './snack.js';
import type { Drawing } from './types.js';

/** A warning that names too small on the screen of `sheet.viewport` give. It never changes a drawing. */
export type ViewportWarning = { severity: 'warning'; path: string; message: string } & (
  | { code: 'VIEWPORT_MISSING' }
  | {
    code: 'VIEWPORT_TEXT_SMALL';
    class: string;
    field: 'title' | 'portLabel';
    /** The smallest font among the names that miss, in px of the drawing; `reachedPx` is its size too. */
    fontSize: number;
    /** Its size on the screen, in CSS px. */
    reachedPx: number;
    minScreenPx: number;
    /** `fontSize`: the drawing fits at its own size, and the font itself is below `minScreenPx`. */
    limit: 'width' | 'height' | 'fontSize';
    names: number;
    /** The largest SVG that would be enough. Absent when no size is: the font is below `minScreenPx`. */
    enough?: { width: number; height: number };
  });

interface Miss { class: string; field: 'title' | 'portLabel'; min: number; font: number; names: number }

/** One decimal. A size just below the wanted one is rounded down, so it never reads as equal to it. */
const shown = (px: number, min: number) => {
  const nearest = Math.round(px * 10) / 10;
  return nearest < min ? nearest : Math.floor(px * 10) / 10;
};

/** `min` has at most three decimals, so both sides of the comparison of a fit are whole but for the SVG side. */
const thousandths = (min: number) => Math.round(min * 1000);

/** The relative room of a fit: an SVG side is a computed double, so an exact comparison refuses a side that is the
 * ratio itself. It is far above the rounding error of a double (2e-16). A whole side that does not fit exceeds the
 * limit by 1 part in `font x screen x 1000` or more, which is at least 1 / (72 x 16384 x 1000) = 8.5e-10. */
const FIT_TOLERANCE = 1e-10;

/** Whether a font reaches `min` when an SVG side of `side` px fits a screen side. The one boundary of a fit. */
export const fits = (side: number, font: number, screen: number, min: number) =>
  side * thousandths(min) <= font * screen * 1000 * (1 + FIT_TOLERANCE);

/** The largest whole side that fits: the size that the advice names. */
const largest = (font: number, screen: number, min: number) => Math.floor(font * screen * 1000 / thousandths(min));

/** A side of the SVG root in a message, to one decimal. A side that does not fit is rounded up, so it reads as
 * above the advice; a side that fits is rounded to the nearest tenth. `fit` is the answer of `fits` for it. */
const shownSide = (px: number, fit: boolean) => (fit ? Math.round(px * 10) : Math.ceil(px * 10)) / 10;

/**
 * The warnings for `minScreenPx`: one for each class and field that misses. The screen shows the exported SVG,
 * made smaller to fit `sheet.viewport` and never enlarged: the SVG root has its own width and height, so a
 * viewer can show it at that size. A PNG scale changes pixels and not this size.
 */
export function viewportWarnings(drawing: Drawing, doc: InputDocument,
  options: ExportOptions & { theme?: AutoTheme } = {}): ViewportWarning[] {
  const viewport = doc.sheet?.viewport;
  if (!viewport) return !hasScreenSizes(doc) ? [] : [{ severity: 'warning', code: 'VIEWPORT_MISSING', path: '$.sheet.viewport',
    message: 'minScreenPx is not checked: the sheet has no sheet.viewport. Add sheet.viewport: {width, height} in CSS px.' }];
  const wanted = screenSizes(doc);
  const items = new Map(drawing.items.map(b => [b.id, b])), pins = new Map(drawing.pins.map(p => [p.id, p]));
  const found: Omit<Miss, 'names'>[] = [];
  const ports = (owner: { node: string } | { group: string }, list: readonly Port[], holder: { class?: string }) => {
    const seen = new Map<string, number>();
    for (const port of list) {
      const ordinal = (seen.get(port.name) ?? 0) + 1;
      seen.set(port.name, ordinal);
      const label = pins.get(endpointText({ ...owner, port: port.name, ordinal }))?.label, own = wanted.port(holder, port);
      if (own && label?.text) found.push({ class: own.name, field: 'portLabel', min: own.min, font: label.font });
    }
  };
  for (const [id, node] of Object.entries(doc.nodes)) {
    const title = items.get(id)?.title, name = wanted.title(node);
    if (name && title?.text) found.push({ class: name.name, field: 'title', min: name.min, font: title.font });
    ports({ node: id }, node.ports, node);
  }
  for (const [id, group] of Object.entries(doc.groups)) ports({ group: id }, group.ports ?? [], group);
  if (!found.length) return [];

  const { w, h } = svgCanvas(drawing, options.theme, options, doc);
  const scale = Math.min(1, viewport.width / w, viewport.height / h);
  const limit = scale === 1 ? 'fontSize' : viewport.width / w <= viewport.height / h ? 'width' : 'height';
  const misses = new Map<string, Miss>();
  for (const { class: name, field, min, font } of found) {
    if (font >= min && fits(w, font, viewport.width, min) && fits(h, font, viewport.height, min)) continue;
    const key = `${name} ${field}`, miss = misses.get(key);
    if (miss) { miss.font = Math.min(miss.font, font); miss.names++; }
    else misses.set(key, { class: name, field, min, font, names: 1 });
  }
  // The keys are unique, and their order does not depend on the order of the input.
  return [...misses.keys()].sort().map(key => {
    const { class: name, field, min, font, names } = misses.get(key)!;
    const size = (px: number) => ({ width: largest(px, viewport.width, min), height: largest(px, viewport.height, min) });
    const enough = font < min ? undefined : size(font);
    const reachedPx = shown(font * scale, min);
    const root = (px: number, screen: number) => shownSide(px, fits(px, font, screen, min));
    const what = field === 'title' ? 'Node names' : 'Port labels';
    const why = limit === 'fontSize' ? 'the font is smaller, and the picture is never enlarged' : `limited by the ${limit}`;
    const least = Math.ceil(min), fit = size(least);
    const advice = enough
      ? `A drawing of at most ${enough.width}x${enough.height} px would be enough; this SVG is ${root(w, viewport.width)}x${root(h, viewport.height)} px.`
      : `No drawing size is enough for it: set the effective fontSize of each of these names to at least ${least} px`
        + `${field === 'portLabel' ? ', port classes included' : ''}`
        + `, and keep the drawing within ${fit.width}x${fit.height} px after that change, because a larger font can enlarge it.`;
    return { severity: 'warning', code: 'VIEWPORT_TEXT_SMALL', path: `$.classes.${name}.${field}.minScreenPx`,
      class: name, field, fontSize: font, reachedPx, minScreenPx: min, limit, names, ...(enough ? { enough } : {}),
      message: `${what} of class ${name}: ${names} ${names === 1 ? 'name' : 'names'} below minScreenPx ${min} on a `
        + `${viewport.width}x${viewport.height} screen. The smallest font is ${font} px and reaches ${reachedPx} px: ${why}. ${advice}` };
  });
}
