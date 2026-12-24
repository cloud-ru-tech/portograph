import { measureText } from '../text/index.js';
import { center } from './place.js';
import { visibleTerminal } from './terminal.js';
import type { Body, Caption, Rect, Terminal } from './types.js';

/** Where a name is painted, and whether its text fits there. The exports and stage 5 (`evaluate`)
 * read the same boxes (CODING_STANDARDS R1). All sizes in px. */

export const card = { tile: 24, gap: 8 } as const;
export const stack = { tile: 16, gap: 4 } as const;
export const subtitleGap = 2;
/** A left-aligned text (`contentStyle: card`) starts this far inside its box. */
export const startInset = 2;

/** The parts of the measured title block of a body: its name, its icon tile and its description. */
export function content(b: Body): { box: Rect; tile?: Rect; subtitle?: Rect } {
  const block=b.titleBox, c=center(block);
  const shift=b.cardIcon ? card.tile+card.gap : 0;
  const tile=b.cardIcon ? {x:block.x,y:c.y-card.tile/2,w:card.tile,h:card.tile}
    : b.stackedIcon ? {x:c.x-stack.tile/2,y:block.y,w:stack.tile,h:stack.tile} : undefined;
  const area={...block,x:block.x+shift,w:block.w-shift};
  if(b.kind!=='node'||!b.contentStyle) return {box:area,tile};
  const h=b.title.text ? b.title.lineHeight*b.title.text.split('\n').length : 0;
  const extra=b.description ? b.description.h+(h?subtitleGap:0) : 0;
  const y=b.stackedIcon ? block.y+stack.tile+stack.gap : c.y-(h+extra)/2;
  const box={...area,y,h};
  const subtitle=b.description && {...area,y:y+h+(h?subtitleGap:0),h:b.description.h};
  return {box,tile,subtitle};
}

/** Whether the text itself, measured again from its font, is at most `w` by `h`. The sizes that
 * the caption claims are not read (R5), and no padding is asked: a short name has none. */
function textFits(c: Caption, w: number, h: number, tolerance: number) {
  const m = measureText(c.text, { fontSize: c.font, weight: c.weight });
  return m.width <= w + tolerance && m.height <= h + tolerance;
}

/** Whether the name of a port fits its painted box, read along the turn of the text. */
export function portNameFits(t: Terminal, tolerance: number): boolean {
  if (!t.label) return true; // a dot or a frame end paints no name
  const box = visibleTerminal(t), turned = t.textRotation === -90;
  return textFits(t.label, turned ? box.h : box.w, turned ? box.w : box.h, tolerance);
}

/** Whether the name of a node fits its place in the title block, and leaves the description
 * under it inside the block. */
export function nodeNameFits(b: Body, tolerance: number): boolean {
  if (!b.title.text) return true; // no name is painted
  const { box, subtitle } = content(b), block = b.titleBox;
  const inside = (r: Rect) => r.y >= block.y - tolerance && r.y + r.h <= block.y + block.h + tolerance;
  return inside(box) && (!subtitle || inside(subtitle)) &&
    textFits(b.title, box.w - (b.contentStyle === 'card' ? startInset : 0), box.h, tolerance);
}
