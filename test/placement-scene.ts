import { compose } from '../src/auto/evaluate.js';
import { makeNetwork } from '../src/auto/network.js';
import { center, sizeOnFace } from '../src/auto/place.js';
import type { Body, Drawing, Face, Terminal } from '../src/auto/types.js';
import { parse } from '../src/input.js';
import type { InputDocument, PlacementRelation } from '../src/schema.js';

/** `[x, y]` of a body, with its measured size unless `w` and `h` follow. */
export type Box = [x: number, y: number, w?: number, h?: number];
/** The face of a terminal, its centre along that face in world px, and whether its name turns. */
export type Seat = [side: Face, along: number, turned?: true];

/** A whole drawing from given boxes and seats, with a straight wire for each link. */
export function draw(doc: InputDocument, boxes: Record<string, Box>, seats: Record<string, Seat>): Drawing {
  const net = makeNetwork(doc);
  const items = net.items.map((item): Body => {
    const [x, y, w = item.w, h = item.h] = boxes[item.id]!, t = item.title;
    const titleBox = item.kind === 'mesh' ? { x: x + 2, y: y + (h - t.h) / 2, w: t.w, h: t.h }
      : { x: x + (w - t.w) / 2, y: item.kind === 'group' ? y + 6 : y + (h - t.h) / 2, w: t.w, h: t.h };
    return { ...item, x, y, w, h, titleBox };
  });
  const bodies = new Map(items.map(b => [b.id, b]));
  const pins = net.pins.map((pin): Terminal => {
    const [side, along, turned] = seats[pin.id]!, size = sizeOnFace(pin, side, turned), b = bodies.get(pin.owner)!;
    const row = side === 'N' || side === 'S';
    const x = row ? along : side === 'W' ? b.x : b.x + b.w, y = row ? side === 'N' ? b.y : b.y + b.h : along;
    return { ...pin, ...size, side, x: x - size.w / 2, y: y - size.h / 2 };
  });
  const byId = new Map(pins.map(p => [p.id, p]));
  return compose(net, { items, pins }, net.links.map(l => ({ ...l, points: [center(byId.get(l.from)!), center(byId.get(l.to)!)] })));
}

/** The top and the bottom of an item with its ports, as `above` reads them. */
function reach({ items, pins }: Pick<Drawing, 'items' | 'pins'>, id: string) {
  const boxes = [items.find(b => b.id === id)!, ...pins.filter(p => p.owner === id)];
  return { top: Math.min(...boxes.map(b => b.y)), bottom: Math.max(...boxes.map(b => b.y + b.h)) };
}

/**
 * The sheet and its drawing `before` with two more nodes beside it, and two preferences that the change to `after` decides:
 * `lost` holds before it only, `gained` after it only. Each new node stands at a height that a node of the sheet gives free,
 * or takes, with a port on another side.
 */
export function contested(doc: InputDocument, before: Drawing, after: Drawing) {
  const seats: { above: (z: string) => [string, string]; y: number; gain: boolean }[] = [], least = 0.01, h = 40;
  for (const { id, kind } of before.items) if (kind === 'node') {
    const a = reach(before, id), b = reach(after, id), mid = (u: number, v: number) => (u + v) / 2;
    if (Math.abs(a.top - b.top) > least) seats.push({ above: z => [z, id], y: mid(a.top, b.top) - h, gain: b.top > a.top });
    if (Math.abs(a.bottom - b.bottom) > least) seats.push({ above: z => [id, z], y: mid(a.bottom, b.bottom), gain: b.bottom < a.bottom });
  }
  const found = { lost: seats.find(s => !s.gain), gained: seats.find(s => s.gain) };
  const wide: InputDocument = { ...doc, nodes: { ...doc.nodes, ...parse('nodes: {zLost: {}, zGained: {}}').nodes } };
  const boxes: Record<string, Box> = { zLost: [before.canvas.w + 100, found.lost?.y ?? 0, 80, h], zGained: [before.canvas.w + 300, found.gained?.y ?? 0, 80, h] };
  const wish = (z: string, seat: typeof seats[number]): PlacementRelation => ({ above: seat.above(z), strength: 'preferred' });
  return {
    lost: found.lost && wish('zLost', found.lost), gained: found.gained && wish('zGained', found.gained),
    /** The network with these relations, and `before` or another drawing of the sheet with the two nodes. */
    with: (placement: PlacementRelation[], from = before) => {
      const net = makeNetwork({ ...wide, placement });
      const items = net.items.map((item): Body => {
        const old = from.items.find(b => b.id === item.id);
        if (old) return old;
        const [x, y, w = item.w, high = item.h] = boxes[item.id]!, t = item.title;
        return { ...item, x, y, w, h: high, titleBox: { x: x + (w - t.w) / 2, y: y + (high - t.h) / 2, w: t.w, h: t.h } };
      });
      return { net, drawing: compose(net, { items, pins: from.pins }, from.links) };
    },
  };
}
