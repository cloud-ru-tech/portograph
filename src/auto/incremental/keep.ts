import { fitTitle } from '../frames.js';
import { center, onFace, seatedName, sizeOnFace } from '../place.js';
import { expand, overlaps } from '../routing/labels.js';
import { centredPoints, takesOuterEnd } from '../terminal.js';
import { PAD } from '../grid/layout.js';
import { eps } from '../box.js';
import { apply, bottom, eligible, GAPS, growths, hold, hull, meets, membersOf, merge, nameClear, nameShortage, outline, pinsOf, right, rooms, sides, stretch, violation, type Change, type Stage } from './stage.js';
import type { Match } from './match.js';
import type { Order, Relax } from './relax.js';
import type { LinkCause, PortCause } from './report.js';
import type { Body, Drawing, Item, Network, Pin, Rect, Terminal, Wire } from '../types.js';

/** The part of a previous drawing that stands in the new one, in its old coordinates (R-c of the design). */
export interface Kept {
  stage: Stage;
  /** Ports of standing items without a place. `old`: where a spare or a changed port stood. */
  loose: { pin: Pin; old?: Terminal }[];
  links: Map<string, LinkCause>;
  ports: Map<string, PortCause>;
  /** The boxes that can grow in more than one way, with the number of the ways. */
  growths: Map<string, number>;
  /** How many boxes need another size. With two or more of them the order in which they take it can matter. */
  grow: number;
  /** The boxes whose new content no place could satisfy. */
  refused: { id: string; error: string }[];
}

/** An old title box for the new title: the same middle on a node, the same edge and middle on a frame. */
function titled(item: Item, was: Body): Body {
  const t = was.titleBox, { w, h } = item.title;
  const same = was.title.w === w && was.title.h === h, low = t.y + t.h / 2 > was.y + was.h / 2;
  const titleBox = same ? t : { x: item.mesh ? t.x : t.x + (t.w - w) / 2, y: item.kind === 'group' ? (low ? bottom(t) - h : t.y) : t.y + (t.h - h) / 2, w, h };
  return { ...item, x: was.x, y: was.y, w: was.w, h: was.h, titleBox, ...(was.titleHalo ? { titleHalo: was.titleHalo } : {}) };
}

function seated(pin: Pin, was: Terminal): Terminal {
  const size = sizeOnFace(pin, was.side, was.textRotation === -90), { x, y } = center(was);
  return { ...pin, ...size, side: was.side, x: size.w === was.w ? was.x : x - size.w / 2, y: size.h === was.h ? was.y : y - size.h / 2 };
}

/** The frame of a new group round members that stay where they are: a user put a group round old nodes. */
function wrap(stage: Stage, group: Item, pad: number): Body {
  const content = expand(hull(membersOf(stage, group.id).map(b => outline(stage, b))), pad), { w, h } = group.title;
  const strip = group.title.text ? h + 10 : 0, low = group.titleSide === 'bottom', wide = Math.max(0, group.w - content.w) / 2;
  const box = { x: content.x - wide, y: content.y - (low ? 0 : strip), w: content.w + 2 * wide, h: content.h + strip };
  return { ...group, ...box, titleBox: { x: box.x + (box.w - w) / 2, y: low ? bottom(box) - h - 6 : box.y + 6, w, h } };
}

/** The frames round a standing item that changed, or the reason why there is no room. It needs only the least gap, since
 * it does not choose its place. */
function around(stage: Stage, parent: string | undefined, box: Rect, self: string, was?: Rect): Change | string {
  const gap = GAPS.at(-1)!, near = meets(stage, parent, box, 4, self) ?? hold(stage, parent, [box], gap);
  if (typeof near !== 'string') return near;
  const free = stage.give ? rooms(stage, parent, box, gap, self, was) : near;
  if (typeof free !== 'string') return free[0]!;
  // The title of the frame can go outward with its edge.
  const frame = parent === undefined ? undefined : stage.bodies.get(parent), t = frame?.titleBox;
  if (!frame?.title.text || !t || !overlaps(expand(t, 4), box)) return free;
  const low = t.y + t.h / 2 > frame.y + frame.h / 2, by = Math.ceil(low ? bottom(box) + 4 - t.y : bottom(t) + 4 - box.y);
  const change = stretch(stage, frame, low ? { S: by } : { N: by }), next = apply(stage, change), [grown] = change.bodies;
  if (!stage.give?.ports && change.pins.some(p => p.active)) return free;
  const outer = around(next, frame.parent, outline(next, grown!), frame.id, outline(stage, frame)), inner = around(next, parent, box, self, was);
  if (typeof outer === 'string' || typeof inner === 'string' || inner.bodies.length) return free;
  return { bodies: [...outer.bodies, grown!], pins: [...change.pins, ...outer.pins] };
}

/** The ways to give a frame a place for its new title, the best first. In this order: clear of everything; on straight
 * links, which can run behind a title; beside all of it in a frame that grows; on any link, which then gets another route. */
function frameTitles(stage: Stage, frame: Body, links: readonly Wire[], was: Rect): Change[] {
  const boxes = [...membersOf(stage, frame.id).map(b => outline(stage, b)), ...stage.pins.values()], t = frame.titleBox;
  const runs = (list: readonly Wire[]) => list.flatMap(w => w.points.slice(1).map((b, i) => ({ a: w.points[i]!, b })));
  if (!boxes.some(r => overlaps(expand(t, 3), r)) && t.x >= frame.x + 6 && right(t) <= right(frame) - 6) return [{ bodies: [frame], pins: [] }];
  const fit = (body: Body, list: readonly Wire[]) => { const copy = { ...body }; return fitTitle(copy, runs(list), boxes) ? copy : undefined; };
  const bent = links.filter(w => w.points.length > 2), place = fit(frame, links) ?? fit(frame, bent);
  if (place) return [{ bodies: [place], pins: [] }];
  // A deeper title strip or a wider frame.
  const low = t.y + t.h / 2 > frame.y + frame.h / 2, near = boxes.filter(r => overlaps(expand(t, 4), r));
  const deep = Math.ceil(Math.max(0, ...near.map(r => low ? bottom(r) - t.y : bottom(t) - r.y)) + 4);
  const moves = [low ? { S: deep } : { N: deep }, ...[0.25, 0.5, 1].flatMap(part => [{ E: Math.ceil(part * (t.w + 12)) }, { W: Math.ceil(part * (t.w + 12)) }])];
  const wider = sides(stage, frame, moves, (next, grown) => {
    const wide = fit(grown, links) ?? fit(grown, bent), outer = wide ? around(next, frame.parent, outline(next, wide), frame.id, was) : 'the title has no place';
    return typeof outer === 'string' ? outer : { bodies: [...outer.bodies, wide!], pins: outer.pins };
  });
  const over = fit(frame, []);
  return [...(typeof wider === 'string' ? [] : wider), ...(over ? [{ bodies: [over], pins: [] }] : [])];
}

/** The ways to grow one box that the search compares in whole drawings. */
const GROWTHS = 5;

/** All ways to grow a box that stands until it holds its new content, or the reason why there is none. `level`: as in `growths`. */
function fitted(stage: Stage, body: Body, links: readonly Wire[], level?: number): Change[] | string {
  const own = pinsOf(stage, body.id), was = outline(stage, body), node = body.kind === 'node';
  const { wide, high } = node ? nameShortage(body, own) : { wide: Math.max(0, Math.ceil((body.title.w + 12 - body.w) / 2)), high: 0 };
  const grown = !wide && !high ? [{ bodies: [body], pins: [] }] : growths(stage, body, { wide: 2 * wide, high: 2 * high }, (next, b) => around(next, b.parent, outline(next, b), b.id, was), false, level);
  if (typeof grown === 'string') return `The content of ${body.kind} ${body.id} no longer fits its box, and the box cannot grow: ${grown}`;
  const found = grown.flatMap(change => {
    const next = apply(stage, change), b = next.bodies.get(body.id)!;
    if (node) return [merge(change, { bodies: [{ ...b, titleBox: seatedName(b, pinsOf(next, b.id)) }], pins: [] })];
    if (b.kind !== 'group') return [change];
    // A frame that grew for its title is as wide as the title.
    const middle = wide ? { ...b, titleBox: { ...b.titleBox, x: b.x + (b.w - b.titleBox.w) / 2 } } : b;
    return frameTitles(next, middle, links, was).map(title => merge(change, title));
  });
  return found.length ? found : `The title of group ${body.id} has no free place`;
}
/** The order in which the boxes of `items` take their size, the outer ones first. When a required relation joins nodes that grow,
 * the frames come first, then those nodes, and of them the one whose centre must go farthest (`shift`): another box of its row can
 * follow it with a larger growth, and it cannot follow them. */
function fittingOrder(net: Network, items: readonly Item[], order: Order, shift: (id: string) => number): string[] {
  const nodes = items.filter(b => b.kind === 'node').map(b => b.id), rows = (net.relations?.requirements ?? []).map(r => nodes.filter(id => r.ids.includes(id))).filter(ids => ids.length > 1);
  if (!rows.length && order === 'rows') return items.map(b => b.id);
  const way = new Map(nodes.filter(id => rows.some(ids => ids.includes(id))).map(id => [id, shift(id)]));
  const sorted = order.startsWith('plain') ? nodes : [...[...way.keys()].sort((a, b) => way.get(b)! - way.get(a)!), ...nodes.filter(id => !way.has(id))];
  return [...items.filter(b => b.kind !== 'node').map(b => b.id), ...(order.endsWith('back') ? sorted.reverse() : sorted)];
}

/** The standing part of `old`. An item in `released` gives up its place, with everything in it. `give` is the freedom of
 * the others (level 2), `firm` the lack of any (after a removal). `pick` chooses one of the ways to grow a box. */
export function keepPrevious(net: Network, old: Drawing, match: Match, { released, give, firm, order = 'rows' }: Relax, pick: (id: string) => number = () => 0): Kept {
  const refused: Kept['refused'] = [], growable = new Map<string, number>(), loose: Kept['loose'] = [], links = new Map<string, LinkCause>(), ports = new Map<string, PortCause>();
  let stage: Stage = { net, bodies: new Map(), pins: new Map(), wires: [], ...(give ? { give } : {}), ...(firm ? { firm } : {}) };
  const parentOf = new Map(net.items.map(b => [b.id, b.parent]));
  const level = (id: string): number => { const up = parentOf.get(id); return up === undefined ? 0 : 1 + level(up); };
  // Parents first. The order inside a level has no effect: `net.items` is sorted.
  const items = [...net.items].sort((a, b) => level(a.id) - level(b.id));

  // An item with its old parent stands. One with another parent stands too when its old place is good there.
  const elsewhere = new Set<string>();
  for (const item of items) {
    const was = match.bodies.get(item.id);
    if (!was) continue;
    if (was.parent !== item.parent) elsewhere.add(item.id);
    stage = apply(stage, { bodies: [titled(item, was)], pins: [] });
  }
  /** The ports that get their first link. They take their seats after the boxes have their size, so they hold no side. */
  const spares = new Map<string, Terminal>();
  for (const pin of net.pins) {
    const was = match.pins.get(pin.id);
    if (!was || !stage.bodies.has(pin.owner)) continue;
    if (match.edit.spare.has(pin.id)) spares.set(pin.id, { ...seated(pin, was), active: false }); else stage = apply(stage, { bodies: [], pins: [seated(pin, was)] });
  }
  const drop = (id: string) => {
    const gone = new Set([id]);
    for (const b of items) if (b.parent !== undefined && gone.has(b.parent)) gone.add(b.id);
    stage = { ...stage, bodies: new Map([...stage.bodies].filter(([b]) => !gone.has(b))), pins: new Map([...stage.pins].filter(([, p]) => !gone.has(p.owner))) };
  };
  for (const item of items) if (released.has(item.id) && stage.bodies.has(item.id)) drop(item.id);
  const wrapped = [...items].reverse().filter(b => b.kind === 'group' && !stage.bodies.has(b.id));
  for (const group of wrapped) if (membersOf(stage, group.id).length) {
    // The smaller pad only where the wider frame meets a neighbour.
    const others = (pad: number) => { const box = wrap(stage, group, pad); return meets(stage, group.parent, box, GAPS.at(-1)!) ?? hold(stage, group.parent, [box], GAPS.at(-1)!); };
    const pad = [PAD, 10].find(p => typeof others(p) !== 'string') ?? PAD;
    stage = apply(stage, { bodies: [wrap(stage, group, pad)], pins: [] });
    elsewhere.add(group.id);
  }
  for (const item of items) if (elsewhere.has(item.id) && stage.bodies.has(item.id)) {
    const body = stage.bodies.get(item.id)!, box = outline(stage, body);
    // Its new frame can grow to it, but nothing makes way for that: then it looks for a place at the new members.
    const grown = around({ ...stage, give: undefined }, item.parent, box, item.id);
    if (typeof grown === 'string') drop(item.id);
    else if (grown.bodies.length) { stage = apply(stage, grown); }
  }

  // A box whose content no longer fits grows (`growths`). The old box first: the name stays where it was, or it moves between the ports.
  const open = new Map<string, boolean>(), without = (id: string) => new Map([...open].filter(([other]) => other !== id));
  for (const item of items) {
    const body = stage.bodies.get(item.id), was = match.bodies.get(item.id);
    if (!body || !was) continue;
    // A longer port name can meet the name of the node too.
    const own = pinsOf(stage, body.id), node = body.kind === 'node', met = node && own.some(p => p.kind === 'named' && overlaps(p, body.titleBox));
    if (!met && was.title.w === body.title.w && was.title.h === body.title.h) continue;
    const place = node ? [body.titleBox, seatedName(body, own)].find(r => nameClear(body, r, own)) : undefined;
    if (place) stage = apply(stage, { bodies: [{ ...body, titleBox: place }], pins: [] }); else open.set(item.id, !node || nameShortage(body, own).high > 0);
  }
  /** The ways to grow one box, now that the boxes out of `open` have their size. */
  const waysOf = (id: string) => {
    const body = stage.bodies.get(id)!, row = net.relations?.requirements.find(r => r.operator === 'sameRow' && r.ids.includes(id))?.ids.find(other => other !== id && !open.has(other) && stage.bodies.has(other));
    // With room for a spare port where it stood too: when the box is full, no other side can have it.
    const level = row === undefined ? undefined : center(stage.bodies.get(row)!).y, mine = [...spares.values()].filter(p => p.owner === id);
    const plain = fitted(stage, body, old.links, level), roomy = mine.length ? fitted(apply(stage, { bodies: [], pins: mine }), body, old.links, level) : [];
    if (typeof plain === 'string' && !(roomy.length && typeof roomy !== 'string')) return plain;
    const lists = [plain, roomy].filter(list => typeof list !== 'string'), wide = new Set(typeof roomy === 'string' ? [] : roomy);
    const all = Array.from({ length: Math.max(...lists.map(list => list.length)) }, (_, i) => lists.flatMap(list => list[i] ?? [])).flat();
    // The boxes that grow after this one can need each shift of it, along each axis.
    return eligible(stage, all, GROWTHS, { open: without(id), keys: change => { const c = center(change.bodies.find(b => b.id === id)!), kind = wide.has(change) ? 'roomy ' : ''; return [kind + 'x' + c.x, kind + 'y' + c.y]; } });
  };
  /** How far the centre of a box goes up or down at least, when it breaks no relation to the boxes that have their size. */
  const leastShift = (id: string) => {
    const ways = waysOf(id), others = without(id), at = center(stage.bodies.get(id)!).y;
    return typeof ways === 'string' ? 1e9 : Math.min(1e9, ...ways.filter(way => !violation(apply(stage, way), others)).map(way => Math.abs(center(way.bodies.find(b => b.id === id)!).y - at)));
  };
  const grow = open.size;
  for (const id of fittingOrder(net, items.filter(b => open.has(b.id)), order, leastShift)) {
    const ways = waysOf(id);
    open.delete(id);
    if (typeof ways === 'string') { refused.push({ id, error: ways }); continue; }
    if (ways.length > 1) growable.set(id, ways.length);
    const { bodies, pins } = ways[Math.min(pick(id), ways.length - 1)]!;
    for (const p of pins) if (spares.has(p.id)) spares.set(p.id, p); else if (p.owner === id) ports.set(p.id, p.active ? 'edited' : 'grown');
    stage = apply(stage, { bodies, pins: pins.filter(p => !spares.has(p.id)) });
  }

  // A port with its first link looks for its best place. A port whose new box does not fit looks for another one.
  for (const pin of net.pins) {
    const body = stage.bodies.get(pin.owner), was = match.pins.get(pin.id), now = stage.pins.get(pin.id), spare = spares.get(pin.id);
    if (!body) continue;
    if (spare) { loose.push({ pin, old: spare }); continue; }
    const same = now && now.w === was!.w && now.h === was!.h;
    let fits = now && onFace(now, body, eps) && !overlaps(now, body.titleBox) && (same || !pinsOf(stage, body.id).some(p => p.id !== pin.id && overlaps(p, now)));
    if (fits && !same) {
      // A longer name can reach out of the frame, or to a neighbour.
      const box = outline(stage, body), grown = around(stage, body.parent, box, body.id, hull([body, ...pinsOf(stage, body.id).filter(p => p.id !== pin.id), was!]));
      if (typeof grown === 'string') fits = false; else stage = apply(stage, grown);
    }
    if (fits) continue;
    if (was) ports.set(pin.id, 'edited');
    loose.push({ pin, ...(now ? { old: now } : {}) });
  }
  const free = new Set(loose.map(l => l.pin.id));
  stage = { ...stage, pins: new Map([...stage.pins].filter(([id]) => !free.has(id))) };

  const wires: Wire[] = [], owner = new Map(net.pins.map(p => [p.id, p.owner]));
  const parents = (id: string): string[] => { const up = parentOf.get(id); return [id, ...(up === undefined ? [] : parents(up))]; };
  const relaxed = (id: string) => released.size > 0 && parents(owner.get(id)!).some(b => released.has(b));
  for (const link of net.links) {
    const was = match.links.get(link.id), a = stage.pins.get(link.from), b = stage.pins.get(link.to);
    if (!was) { links.set(link.id, match.edit.added.has(link.id) ? 'new' : 'edited'); continue; }
    const from = match.pins.get(link.from)!, to = match.pins.get(link.to)!;
    const still = (p: Terminal | undefined, q: Terminal) => p && p.side === q.side && Math.abs(center(p).x - center(q).x) < eps && Math.abs(center(p).y - center(q).y) < eps;
    if (!still(a, from) || !still(b, to)) { links.set(link.id, relaxed(link.from) || relaxed(link.to) ? 'relaxed' : 'edited'); continue; }
    // A port that is shared now has no outer end, and the outer end of a longer port stands elsewhere: the link starts at
    // the middle of the port again.
    const resized = [[a!, from], [b!, to]].some(([p, q]) => p!.w !== q!.w || p!.h !== q!.h);
    const centred = was.outerEnds && (resized || !((was.outerEnds === 'to' || takesOuterEnd(a!)) && (was.outerEnds === 'from' || takesOuterEnd(b!))));
    if (centred) { links.set(link.id, 'edited'); }
    const label = link.label && was.label && link.label.w === was.label.w && link.label.h === was.label.h;
    // The old route can stay, but the new label needs a place beside it.
    if (link.label && !(label && was.labelBox)) links.set(link.id, 'edited');
    wires.push({ ...link, points: centred ? centredPoints(was, from, to) : was.points, ...(label && was.labelBox ? { labelBox: was.labelBox } : {}),
      ...(label && was.labelSegment !== undefined ? { labelSegment: was.labelSegment } : {}), ...(was.trace !== undefined && was.primary === link.primary ? { trace: was.trace } : {}),
      ...(was.outerEnds && !centred ? { outerEnds: was.outerEnds } : {}) });
  }
  return { stage: { ...stage, wires }, loose, links, ports, growths: growable, grow, refused };
}

