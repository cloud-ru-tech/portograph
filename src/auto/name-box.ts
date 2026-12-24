import { lineStep, linesHeight, measureText } from '../text/index.js';
import { center } from './place.js';
import { compactLabel, defaultLabel } from './port-label.js';
import { isDot, turnedLabel, visibleTerminal } from './terminal.js';
import type { Body, Caption, Item, Rect, Terminal } from './types.js';

/** Where a name is painted, and whether its text fits there. The exports and stage 5 (`evaluate`)
 * read the same boxes (CODING_STANDARDS R1). All sizes in px. */

export const card = { tile: 24, gap: 8 } as const;
export const stack = { tile: 16, gap: 4 } as const;
export const subtitleGap = 2;
/** A left-aligned text (`contentStyle: card`) starts this far inside its box. */
export const startInset = 2;

/** The present default font of a node name. */
export const NAME_FONT = { size: 11, weight: 700 } as const;

/** Whether the name of a node has an authored size (ADR-0032). A body of an old layout has no `contentStyle`. */
export const sizedName = (b: Pick<Item, 'kind' | 'contentStyle' | 'title'>) =>
  b.kind === 'node' && b.contentStyle !== undefined && b.title.font !== NAME_FONT.size;

/** The height of the lines of a caption, with its stored line step. */
function captionHeight(c: Caption, lines: number) {
  return linesHeight(lines, c.lineHeight, measureText('', { fontSize: c.font, weight: c.weight }).lineHeight);
}

/** The parts of the measured title block of a body: its name, its icon tile and its description. */
export function content(b: Body): { box: Rect; tile?: Rect; subtitle?: Rect } {
  const block=b.titleBox, c=center(block);
  const shift=b.cardIcon ? card.tile+card.gap : 0;
  const tile=b.cardIcon ? {x:block.x,y:c.y-card.tile/2,w:card.tile,h:card.tile}
    : b.stackedIcon ? {x:c.x-stack.tile/2,y:block.y,w:stack.tile,h:stack.tile} : undefined;
  const area={...block,x:block.x+shift,w:block.w-shift};
  if(b.kind!=='node'||!b.contentStyle) return {box:area,tile};
  const h=b.title.text ? captionHeight(b.title,b.title.text.split('\n').length) : 0;
  const extra=b.description ? b.description.h+(h?subtitleGap:0) : 0;
  const y=b.stackedIcon ? block.y+stack.tile+stack.gap : c.y-(h+extra)/2;
  const box={...area,y,h};
  const subtitle=b.description && {...area,y:y+h+(h?subtitleGap:0),h:b.description.h};
  return {box,tile,subtitle};
}

/** The baselines of a text whose line block has its centre at `y`, with the stored line step. `tight`
 * puts the ascent at the top of the first line, as compact port labels and notes have it; otherwise
 * the glyphs are centred in the room of the first line. The SVG export paints these lines, and the draw.io
 * export puts its own lines there. */
export function textLines(c: Caption, y: number, tight: boolean) {
  const m = measureText(c.text, { fontSize: c.font, weight: c.weight });
  const lines = m.lines.length ? m.lines : [''];
  const top = y - linesHeight(lines.length, c.lineHeight, m.lineHeight) / 2;
  const inset = m.ascent + (tight ? 0 : (Math.max(c.lineHeight, m.lineHeight) - (m.ascent + m.descent)) / 2);
  return { lines, baselines: lines.map((_, i) => top + i * c.lineHeight + inset), ascent: m.ascent, descent: m.descent };
}

/** Whether every painted line stands inside a box of height `h`: the stored line step can be wrong (R5).
 * A step below the one of draw.io is refused, so the lines run down in reading order and do not overlap. */
function linesFit(c: Caption, h: number, tight: boolean, tolerance: number) {
  const { baselines, ascent, descent } = textLines(c, 0, tight);
  return Number.isFinite(c.lineHeight) && c.lineHeight >= lineStep(c.font) &&
    baselines.every(y => y - ascent >= -h / 2 - tolerance && y + descent <= h / 2 + tolerance);
}

/** Whether the text itself, measured again from its font, is at most `w` by `h`. The box that
 * the caption claims is not read (R5), and no padding is asked: a short name has none. */
function textFits(c: Caption, w: number, h: number, tolerance: number) {
  const m = measureText(c.text, { fontSize: c.font, weight: c.weight });
  return m.width <= w + tolerance && linesHeight(m.lines.length, c.lineHeight, m.lineHeight) <= h + tolerance;
}

/** The painted box of a port name, read along its text. */
function readBox(t: Terminal) {
  const { w, h } = visibleTerminal(t);
  return turnedLabel(t) ? { w: h, h: w } : { w, h };
}

/** Whether the name of a port fits its painted box, read along the turn of the text.
 *
 * One style is exempt: the present default, 9 px regular with no marker. Its reservation comes from
 * the 10 px bold size, as in 0.7.3, and `:` and `;` are 0.06 px wider in 9 px regular than in 10 px
 * bold. So a very long row of them (160 colons) is wider than its box, and that drawing and its saved
 * layout stay valid. Every other style is checked: a marked label, or another font. */
export function portNameFits(t: Terminal, tolerance: number): boolean {
  if (isDot(t) || !t.label || defaultLabel(t)) return true; // the label of a dot is a tooltip
  const { w, h } = readBox(t);
  return textFits(t.label, w, h, tolerance);
}

/** Whether the painted lines of a port name, of any style, stand inside its painted box. */
export function portLinesFit(t: Terminal, tolerance: number): boolean {
  return isDot(t) || !t.label || linesFit(t.label, readBox(t).h, compactLabel(t), tolerance);
}

/** Whether the name of a node fits its place in the title block, and leaves the description
 * under it inside the block. */
export function nodeNameFits(b: Body, tolerance: number): boolean {
  if (!b.title.text) return true; // no name is painted
  const { box, subtitle } = content(b), block = b.titleBox;
  const inside = (r: Rect) => r.y >= block.y - tolerance && r.y + r.h <= block.y + block.h + tolerance;
  return inside(box) && (!subtitle || inside(subtitle)) && linesFit(b.title, box.h, false, tolerance) &&
    textFits(b.title, box.w - (b.contentStyle === 'card' ? startInset : 0), box.h, tolerance);
}
