import { compose } from '../src/auto/evaluate.js';
import { makeNetwork } from '../src/auto/network.js';
import { center, sizeOnFace } from '../src/auto/place.js';
import type { Body, Drawing, Face, Terminal } from '../src/auto/types.js';
import type { InputDocument } from '../src/schema.js';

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
