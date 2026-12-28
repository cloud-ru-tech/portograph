import { frameEnds } from '../../attachment.js';
import { eps } from '../box.js';
import { GAP, PAD } from '../grid/layout.js';
import { separation } from '../frames.js';
import { expand, overlaps } from '../routing/labels.js';
import type { Body, Face, Network, Rect, Terminal, Wire } from '../types.js';

/** The boxes and the wires of an incremental layout in progress. A stage is never changed: `apply` gives a copy with
 * some boxes replaced (CODING_STANDARDS R2). Items that still wait for a place are absent. */
export interface Stage {
  net: Network;
  bodies: ReadonlyMap<string, Body>;
  pins: ReadonlyMap<string, Terminal>;
  /** The wires of the previous drawing that are kept. */
  wires: readonly Wire[];
}
export interface Change { bodies: Body[]; pins: Terminal[] }

export const apply = (stage: Stage, { bodies, pins }: Change): Stage => ({
  ...stage,
  bodies: new Map([...stage.bodies, ...bodies.map(b => [b.id, b] as const)]),
  pins: new Map([...stage.pins, ...pins.map(p => [p.id, p] as const)]),
});

export const right = (r: Rect) => r.x + r.w;
export const bottom = (r: Rect) => r.y + r.h;
export const hull = (list: readonly Rect[]): Rect => {
  const x = Math.min(...list.map(r => r.x)), y = Math.min(...list.map(r => r.y));
  return { x, y, w: Math.max(...list.map(right)) - x, h: Math.max(...list.map(bottom)) - y };
};
export const holds = (outer: Rect, inner: Rect) => inner.x >= outer.x - eps && inner.y >= outer.y - eps &&
  right(inner) <= right(outer) + eps && bottom(inner) <= bottom(outer) + eps;

export const pinsOf = (stage: Stage, owner: string) => [...stage.pins.values()].filter(p => p.owner === owner);
/** A body with its terminals. */
export const outline = (stage: Stage, body: Body): Rect => hull([body, ...pinsOf(stage, body.id)]);
export const membersOf = (stage: Stage, parent: string | undefined) => [...stage.bodies.values()].filter(b => b.parent === parent);
export const drawnEnds = (stage: Stage) => frameEnds(stage.net.items);

/** The distances, in px, that a new box keeps from its neighbours, best first: the gap of an ordinary placement, then
 * two smaller ones for a full frame. The least one leaves room for a link with its clearance on both sides. */
export const GAPS = [GAP, 20, 12] as const;
/** The room of a member inside its frame, in px, that needs no growth. `fitFrames` keeps the same. */
const INNER = 8;

/** Move the sides of a frame outward. The title keeps its place along the frame and goes with its edge. A terminal on a
 * side that moves goes with the side. */
export function stretch(stage: Stage, body: Body, by: Partial<Record<Face, number>>): Change {
  const { N = 0, S = 0, W = 0, E = 0 } = by, t = body.titleBox;
  const titled = body.kind === 'group' ? (t.y + t.h / 2 > body.y + body.h / 2 ? S : -N) : (S - N) / 2;
  const next: Body = { ...body, x: body.x - W, y: body.y - N, w: body.w + W + E, h: body.h + N + S,
    titleBox: { ...t, x: t.x + (body.kind === 'node' ? (E - W) / 2 : 0), y: t.y + titled } };
  const shift = { N: [0, -N], S: [0, S], W: [-W, 0], E: [E, 0] } as const;
  const pins = pinsOf(stage, body.id).filter(p => shift[p.side].some(d => d))
    .map(p => ({ ...p, x: p.x + shift[p.side][0], y: p.y + shift[p.side][1] }));
  return { bodies: [next], pins };
}

/** The frames that grow so that `parent` holds `content`, or the reason why they cannot. A frame grows only when no
 * sibling moves and no linked port leaves its place: it keeps `gap` px from each sibling, or the smaller distance
 * that it had. */
export function hold(stage: Stage, parent: string | undefined, content: Rect, gap: number): Change | string {
  if (parent === undefined) return { bodies: [], pins: [] };
  const frame = stage.bodies.get(parent)!, t = frame.titleBox, need = expand(content, INNER);
  const titled = frame.title.text ? t.h + 10 : 0, below = t.y + t.h / 2 > frame.y + frame.h / 2;
  const by: Partial<Record<Face, number>> = {};
  if (need.x < frame.x - eps) by.W = Math.ceil(frame.x - content.x + PAD);
  if (right(need) > right(frame) + eps) by.E = Math.ceil(right(content) - right(frame) + PAD);
  if (need.y < frame.y - eps) by.N = Math.ceil(frame.y - content.y + PAD + (below ? 0 : titled));
  if (bottom(need) > bottom(frame) + eps) by.S = Math.ceil(bottom(content) - bottom(frame) + PAD + (below ? titled : 0));
  const sides = Object.keys(by) as Face[], change: Change = sides.length ? stretch(stage, frame, by) : { bodies: [], pins: [] };
  const next = change.bodies[0] ?? frame;
  if (frame.title.text && overlaps(expand(next.titleBox, 4), content)) return `the title of group ${parent} is in the way`;
  if (!sides.length) return change;
  const linked = pinsOf(stage, parent).find(p => p.active && by[p.side]);
  if (linked) return `group ${parent} cannot grow: linked port ${linked.id} holds its side`;
  const own = pinsOf(stage, parent).map(p => change.pins.find(q => q.id === p.id) ?? p), box = hull([next, ...own]);
  for (const other of membersOf(stage, frame.parent)) if (other.id !== parent) {
    const span = outline(stage, other);
    if (separation(box, span) < Math.min(gap, separation(outline(stage, frame), span)) - eps)
      return `group ${parent} cannot grow: ${other.kind} ${other.id} is in the way`;
  }
  const outer = hold(apply(stage, change), frame.parent, box, gap);
  return typeof outer === 'string' ? outer : { bodies: [...change.bodies, ...outer.bodies], pins: [...change.pins, ...outer.pins] };
}

/** Why a box cannot stand beside the members of its parent, or undefined. */
export function meets(stage: Stage, parent: string | undefined, box: Rect, gap: number, self?: string): string | undefined {
  for (const other of membersOf(stage, parent)) if (other.id !== self && separation(box, outline(stage, other)) < gap - eps)
    return `${other.kind} ${other.id} is in the way`;
  if (parent !== undefined) for (const p of pinsOf(stage, parent)) if (separation(box, p) < INNER - eps) return `port ${p.id} is in the way`;
  return undefined;
}
