import { fitTitle } from '../frames.js';
import { center, onFace, seatedName, sizeOnFace } from '../place.js';
import { expand, overlaps } from '../routing/labels.js';
import { centredPoints, takesOuterEnd } from '../terminal.js';
import { PAD } from '../grid/layout.js';
import { eps } from '../box.js';
import { apply, bottom, GAPS, hold, hull, meets, membersOf, outline, pinsOf, right, rooms, stretch, type Change, type Give, type Stage } from './stage.js';
import type { Match } from './match.js';
import type { LinkCause, PortCause } from './report.js';
import type { Body, Drawing, Item, Network, Pin, Rect, Terminal, Wire } from '../types.js';

/** The part of a previous drawing that stands in the new one, in its old coordinates (R-c of the design). */
export interface Kept {
  stage: Stage;
  /** Ports of standing items without a place. `old`: where a spare or a changed port stood. */
  loose: { pin: Pin; old?: Terminal }[];
  links: Map<string, LinkCause>;
  ports: Map<string, PortCause>;
  /** Whether a box, a port or a wire is not as it was. */
  changed: boolean;
  /** Edits that no place could satisfy. */
  refused: string[];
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
  if (typeof near !== 'string' || !stage.give) return near;
  const free = rooms(stage, parent, box, gap, self, was);
  return typeof free === 'string' ? free : free[0]!;
}

/** The standing part of `old`. An item in `released` gives up its place, with everything in it. `give` is the freedom of
 * the others (level 2). */
export function keepPrevious(net: Network, old: Drawing, match: Match, released: ReadonlySet<string>, give?: Give): Kept {
  const refused: string[] = [], loose: Kept['loose'] = [], links = new Map<string, LinkCause>(), ports = new Map<string, PortCause>();
  let changed = false;
  let stage: Stage = { net, bodies: new Map(), pins: new Map(), wires: [], ...(give ? { give } : {}) };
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
  for (const pin of net.pins) {
    const was = match.pins.get(pin.id);
    if (was && stage.bodies.has(pin.owner)) stage = apply(stage, { bodies: [], pins: [seated(pin, was)] });
  }
  const drop = (id: string) => {
    const gone = new Set([id]);
    for (const b of items) if (b.parent !== undefined && gone.has(b.parent)) gone.add(b.id);
    stage = { ...stage, bodies: new Map([...stage.bodies].filter(([b]) => !gone.has(b))), pins: new Map([...stage.pins].filter(([, p]) => !gone.has(p.owner))) };
    changed = true;
  };
  for (const item of items) if (released.has(item.id) && stage.bodies.has(item.id)) drop(item.id);
  const wrapped = [...items].reverse().filter(b => b.kind === 'group' && !stage.bodies.has(b.id));
  for (const group of wrapped) if (membersOf(stage, group.id).length) {
    // The smaller pad only where the wider frame meets a neighbour.
    const others = (pad: number) => { const box = wrap(stage, group, pad); return meets(stage, group.parent, box, GAPS.at(-1)!) ?? (group.parent !== undefined && !stage.bodies.has(group.parent) ? undefined : hold(stage, group.parent, [box], GAPS.at(-1)!)); };
    const pad = [PAD, 10].find(p => typeof others(p) !== 'string') ?? PAD;
    stage = apply(stage, { bodies: [wrap(stage, group, pad)], pins: [] });
    elsewhere.add(group.id);
    changed = true;
  }
  for (const item of items) if (elsewhere.has(item.id) && stage.bodies.has(item.id)) {
    const body = stage.bodies.get(item.id)!, box = outline(stage, body);
    const grown = around(stage, item.parent, box, item.id);
    if (typeof grown === 'string') drop(item.id);
    else if (grown.bodies.length) { stage = apply(stage, grown); changed = true; }
  }

  // A box whose content no longer fits grows about its middle; its ports go with their sides.
  for (const item of items) {
    const body = stage.bodies.get(item.id), was = match.bodies.get(item.id);
    if (!body || !was || (was.title.w === body.title.w && was.title.h === body.title.h)) continue;
    const own = pinsOf(stage, body.id), deep = (sides: string) => Math.max(0, ...own.filter(p => sides.includes(p.side)).map(p => Math.ceil((p.side === 'N' || p.side === 'S' ? p.h : p.w) / 2)));
    const node = body.kind === 'node', wide = Math.max(0, (body.title.w + (node ? 8 + 2 * deep('WE') : 12) - body.w) / 2);
    const high = node ? Math.max(0, (body.title.h + 6 + 2 * deep('NS') - body.h) / 2) : 0;
    if (wide || high) {
      const change = stretch(stage, body, { ...(wide ? body.mesh ? { E: Math.ceil(2 * wide) } : { W: Math.ceil(wide), E: Math.ceil(wide) } : {}), ...(high ? { N: Math.ceil(high), S: Math.ceil(high) } : {}) });
      const next = apply(stage, change), box = outline(next, change.bodies[0]!);
      const outer = around(next, item.parent, box, item.id, outline(stage, body));
      if (typeof outer === 'string') { refused.push(`The content of ${item.kind} ${item.id} no longer fits its box, and the box cannot grow: ${outer}`); continue; }
      stage = apply(next, outer);
      changed = true;
      for (const p of change.pins) ports.set(p.id, p.active ? 'edited' : 'grown');
    }
    const next = stage.bodies.get(item.id)!, copy = { ...next };
    if (node) copy.titleBox = seatedName(next, pinsOf(stage, item.id));
    else if (item.kind === 'group') {
      const boxes = [...membersOf(stage, item.id), ...stage.pins.values()], runs = old.links.flatMap(w => w.points.slice(1).map((b, i) => ({ a: w.points[i]!, b })));
      if (boxes.some(r => overlaps(expand(copy.titleBox, 3), r)) || copy.titleBox.x < copy.x + 6 || right(copy.titleBox) > right(copy) - 6)
        if (!fitTitle(copy, runs, boxes)) refused.push(`The title of group ${item.id} has no free place`);
    }
    stage = apply(stage, { bodies: [copy], pins: [] });
  }

  // A port with its first link looks for its best place. A port whose new box does not fit looks for another one.
  for (const pin of net.pins) {
    const body = stage.bodies.get(pin.owner), was = match.pins.get(pin.id), now = stage.pins.get(pin.id);
    if (!body) continue;
    const fits = now && onFace(now, body, eps) && !overlaps(now, body.titleBox) &&
      ((now.w === was!.w && now.h === was!.h) || !pinsOf(stage, body.id).some(p => p.id !== pin.id && overlaps(p, now)));
    if (fits && !(pin.active && !was!.active)) continue;
    changed = true;
    if (was) ports.set(pin.id, fits ? 'spare' : 'edited');
    loose.push({ pin, ...(now ? { old: now } : {}) });
  }
  const free = new Set(loose.map(l => l.pin.id));
  stage = { ...stage, pins: new Map([...stage.pins].filter(([id]) => !free.has(id))) };

  const wires: Wire[] = [], owner = new Map(net.pins.map(p => [p.id, p.owner]));
  const parents = (id: string): string[] => { const up = parentOf.get(id); return [id, ...(up === undefined ? [] : parents(up))]; };
  const relaxed = (id: string) => released.size > 0 && parents(owner.get(id)!).some(b => released.has(b));
  const known = new Set([...old.links.map(w => w.id), ...old.items.flatMap(b => b.mesh?.map(([id]) => id) ?? [])]);
  for (const link of net.links) {
    const was = match.links.get(link.id), a = stage.pins.get(link.from), b = stage.pins.get(link.to);
    if (!was) { links.set(link.id, match.former.has(link.id) || known.has(link.id) ? 'edited' : 'new'); changed = true; continue; }
    const from = match.pins.get(link.from)!, to = match.pins.get(link.to)!;
    const still = (p: Terminal | undefined, q: Terminal) => p && p.side === q.side && Math.abs(center(p).x - center(q).x) < eps && Math.abs(center(p).y - center(q).y) < eps;
    if (!still(a, from) || !still(b, to)) { links.set(link.id, relaxed(link.from) || relaxed(link.to) ? 'relaxed' : 'edited'); changed = true; continue; }
    // A port that is shared now has no outer end: the link starts at the middle of the port again.
    const centred = was.outerEnds && !((was.outerEnds === 'to' || takesOuterEnd(a!)) && (was.outerEnds === 'from' || takesOuterEnd(b!)));
    if (centred) { links.set(link.id, 'edited'); changed = true; }
    const label = link.label && was.label && link.label.w === was.label.w && link.label.h === was.label.h;
    wires.push({ ...link, points: centred ? centredPoints(was, from, to) : was.points, ...(label && was.labelBox ? { labelBox: was.labelBox } : {}),
      ...(label && was.labelSegment !== undefined ? { labelSegment: was.labelSegment } : {}), ...(was.trace !== undefined && was.primary === link.primary ? { trace: was.trace } : {}),
      ...(was.outerEnds && !centred ? { outerEnds: was.outerEnds } : {}) });
  }
  return { stage: { ...stage, wires }, loose, links, ports, changed: changed || net.items.length !== old.items.length || net.links.length !== old.links.length || net.pins.length !== old.pins.length, refused };
}

