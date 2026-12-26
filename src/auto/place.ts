import { frameEnds } from '../attachment.js';
import { GAP } from './grid/layout.js';
import type { Pull } from './pull.js';
import { roomOfFrame } from './rooms.js';
import type { Body, Cable, Face, Item, Network, Pin, Placement, Point, Rect, Rooms, Scene, Size, Terminal } from './types.js';

export const center = (b: Rect): Point => ({ x: b.x + b.w / 2, y: b.y + b.h / 2 });
const faces: Face[] = ['N', 'E', 'S', 'W'];
/** A terminal stands on its face: its centre on the edge named by its side,
 * and its whole box along that edge, within `tolerance` px. Stage 5
 * (`evaluate`) and the render contract (`drawingProblems`) both ask it,
 * each with its own tolerance. */
export function onFace(t: Rect & { side: Face }, owner: Rect, tolerance: number) {
  const c = center(t), row = t.side === 'N' || t.side === 'S';
  const edge = { N: owner.y, S: owner.y + owner.h, W: owner.x, E: owner.x + owner.w }[t.side];
  const [at, start, end, low, high] = row ? [c.y, t.x, t.x + t.w, owner.x, owner.x + owner.w] : [c.x, t.y, t.y + t.h, owner.y, owner.y + owner.h];
  return Math.abs(at - edge) <= tolerance && start >= low - tolerance && end <= high + tolerance;
}
const horizontal = (side: Face) => side === 'N' || side === 'S';
/** A half turn leaves the box unchanged. Keep both vertical headings
 * bottom-to-top, including short names that fit either way. Measure the
 * attachment span in world coordinates after turning the label.
 * The one rule of the turn: on a top or bottom face a named port is turned
 * when its class says `always` (`Pin.turn`), else when the port policy
 * (`outward`) does. On a left or right face no label is turned. */
export function sizeOnFace(p: Pin, side: Face, outward = false) {
  const fan = p.fan ?? 0;
  if ((outward || p.turn === 'always') && horizontal(side) && p.kind === 'named') {
    return { w: Math.max(p.h, fan), h: p.w, textRotation: -90 as const };
  }
  return horizontal(side) ? { w: Math.max(p.w, fan), h: p.h } : { w: p.w, h: Math.max(p.h, fan) };
}
/** Whether the port policy (`outward`) decides the turn of this port: a named port without an authored turn. */
const followsPolicy = (p: Pin) => sizeOnFace(p, 'N', true).textRotation !== sizeOnFace(p, 'N').textRotation;
/** Whether the two port policies can give two drawings: at least one port follows the policy. */
export const policyMatters = (pins: readonly Pin[]) => pins.some(followsPolicy);
/** The port policy that seated these terminals: outward when a port that follows the policy is turned.
 * A label that its class turns says nothing about the others. */
export const seatedOutward = (pins: readonly Terminal[]) => pins.some(p => p.textRotation === -90 && followsPolicy(p));
/** Whether a terminal can move to `side` with the box and the turn that it has. Only the turn is read: the box of a
 * seated terminal can be turned already, so the `w` and `h` that `sizeOnFace` gives for it have no meaning here. */
export const keepsTurn = (p: Terminal, side: Face) =>
  p.textRotation === sizeOnFace(p, side, p.textRotation === -90).textRotation;
const span = (p: Pin, side: Face) => horizontal(side) ? p.w : p.h;
export const pitch = (p: Pin, side: Face) => span(p, side) + (p.kind === 'named' ? 4 : 9);
interface Slot { pin: Pin; order: number; tie: number }
type Sides = Record<Face, Slot[]>;
interface PairedAxis { owners: ReadonlyMap<string,object>; columns: boolean }
export type PortPlan = ReadonlyMap<string, { side: Face; order: number }>;

/** What the rule for slim nodes remembers. */
interface Slim {
  /** The nodes whose ports are gathered on one axis, by ID: true for top and bottom. */
  gathered: Map<string, boolean>;
  /** The nodes that are gathered in the present pass. A node can lose its gathered form in a later pass. */
  present: Set<string>;
  /** The boxes of a previous drawing. */
  previous: ReadonlyMap<string, Rect>;
  /** Whether a node goes toward the form that it has in the previous drawing. Else `differs` only records that it would. */
  toward: boolean;
  differs: boolean;
}

/** `slim` turns the rule for slim nodes on (`slimSides`) and keeps its choices from pass to pass.
 *
 * The pins on frames take their seats first (ADR-0033). The outward ends of such a pin choose its side; the inward ends
 * choose it only when the pin has no outward end, and then by the edge that each member is near. With `aim`, the other
 * end of a link to a pin on a frame aims at the seat of that pin, not at the centre of the group. A sheet with no pin on
 * a frame keeps the order and the arithmetic that it had. */
function orderPorts(net: Network, boxes: Placement, variant: number, outward: boolean, paired?: PairedAxis, plan?: PortPlan, slim?: Slim, aim = true): Map<string, Sides> {
  const all = new Map<string, Sides>();
  slim?.present.clear();
  for (const item of net.items) all.set(item.id, { N: [], S: [], W: [], E: [] });
  const targets = new Map(net.pins.map(p => [p.id, [] as { end: Pin; index: number }[]]));
  const pins = new Map(net.pins.map(p => [p.id, p]));
  const buses = new Set(net.items.filter(b => b.mesh).map(b => b.id));
  const parents = new Map(net.items.map(b => [b.id,b.parent]));
  const { onFrame, inward } = frameEnds(net.items);
  net.links.forEach((c, i) => {
    targets.get(c.from)!.push({ end: pins.get(c.to)!, index: i });
    targets.get(c.to)!.push({ end: pins.get(c.from)!, index: i });
  });
  const loads = new Map<string, Record<Face, number>>();
  for (const item of net.items) loads.set(item.id, { N: 0, E: 0, S: 0, W: 0 });
  // Compare a common flow axis with independently facing ports. On a wide
  // row the largest center delta often points along the row, through its peers.
  const across = net.flow ? net.flow === 'LR' || net.flow === 'RL' : variant % 2 === 1;
  // The seat of each pin on a frame, as far as this pass knows it: the point of its side at its order coordinate.
  const seats = new Map<string, Point>();
  const seat = (pin: Pin, aimAt: ReadonlyMap<string, Point>) => {
    const near = boxes[pin.owner]!, origin = center(near);
    let far = targets.get(pin.id)!;
    if (!far.length) return;
    let within = false;
    if (onFrame(pin)) {
      const out = far.filter(({ end }) => !inward(pin, end));
      if (out.length) far = out; else within = true;
    }
    const load = loads.get(pin.owner)!;
    let dx = 0, dy = 0, x = 0, y = 0;
    for (const { end } of far) {
      // Two pins of one frame do not aim at each other: each would take the side that the other leaves.
      const aimed = end.owner === pin.owner ? undefined : aimAt.get(end.id);
      const other = aimed ? { ...aimed, w: 0, h: 0 } : boxes[end.owner]!, pt = aimed ?? center(other);
      const a = pt.x - origin.x, b = pt.y - origin.y;
      if (within) {
        // A member votes for the edge that it is near: its offset from the centre, in half extents of the frame.
        dx += a / (near.w / 2); dy += b / (near.h / 2);
        x += pt.x; y += pt.y;
        continue;
      }
      // Use the axis on which bodies separate when their projections overlap.
      const ax = Math.abs(a) * 2 >= near.w + other.w;
      const ay = Math.abs(b) * 2 >= near.h + other.h;
      const block = paired?.owners.get(pin.owner);
      const internal = paired && block && paired.owners.get(end.owner) === block;
      const uniform = variant === 0 || internal;
      let row = across;
      const parent = parents.get(pin.owner), target = parents.get(end.owner);
      if (uniform && !net.flow && parent && target && parent !== target && !aimed) {
        const u = boxes[parent]!, v = boxes[target]!;
        // Prefer the shared channel between adjacent frames even when two
        // members sit at opposite corners of their respective frames.
        if (u.y < v.y+v.h && v.y < u.y+u.h) row = true;
        if (u.x < v.x+v.w && v.x < u.x+u.w) row = false;
      }
      if (internal) row=paired.columns;
      if (buses.has(end.owner) && ay) row=false;
      const vx = ay && (!ax || (uniform && !row)) ? 0 : a;
      const vy = ax && (!ay || (uniform && row)) ? 0 : b;
      const length = Math.hypot(vx, vy) || 1;
      dx += vx / length; dy += vy / length;
      x += pt.x; y += pt.y;
    }
    const preference = { N: -dy, E: dx, S: dy, W: -dx };
    const priority = (s: Face) => preference[s] - (variant % 2 ? 0.18 : 0.035) * load[s] /
      (horizontal(s) ? near.w : near.h) - (onFrame(pin) && s === 'N' ? 0.3 : 0);
    const fixed=plan?.get(pin.id);
    const side = fixed?.side ?? (buses.has(pin.owner) ? (y / far.length < origin.y ? 'N' : 'S')
      : faces.reduce((a, b) => priority(b) > priority(a) ? b : a));
    const sized = { ...pin, ...sizeOnFace(pin, side, outward) };
    const order = fixed?.order ?? (horizontal(side) ? x : y) / far.length;
    all.get(pin.owner)![side].push({ pin: sized, order, tie: far[0]!.index });
    load[side] += pitch(sized, side);
    if (onFrame(pin)) {
      const along = horizontal(side) ? Math.min(near.x + near.w, Math.max(near.x, order)) : Math.min(near.y + near.h, Math.max(near.y, order));
      seats.set(pin.id, horizontal(side) ? { x: along, y: side === 'N' ? near.y : near.y + near.h } : { x: side === 'W' ? near.x : near.x + near.w, y: along });
    }
  };
  const centres: ReadonlyMap<string, Point> = new Map();
  const framed = net.pins.filter(p => onFrame(p));
  for (const pin of framed) seat(pin, centres);
  // A link between two pins on frames: each one aims at the seat that the other took from the centres. The first seats
  // are frozen for the second round, so the order of the pins has no effect (R3).
  const facing = (c: Cable) => { const a = pins.get(c.from)!, b = pins.get(c.to)!; return a.owner !== b.owner && onFrame(a) && onFrame(b); };
  if (aim && net.links.some(facing)) {
    const first = new Map(seats);
    for (const pin of framed) { all.set(pin.owner, { N: [], S: [], W: [], E: [] }); loads.set(pin.owner, { N: 0, E: 0, S: 0, W: 0 }); }
    for (const pin of framed) seat(pin, first);
  }
  for (const pin of net.pins) if (!onFrame(pin)) seat(pin, aim ? seats : centres);
  if (slim) for (const item of net.items) if (item.kind === 'node') {
    const next = slimSides(item, all.get(item.id)!, boxes[item.id]!, id => targets.get(id)!.map(({ end }) => boxes[end.owner]!), pin => pins.get(pin.id)!, outward, slim);
    if (!next) continue;
    all.set(item.id, next);
    for (const side of faces) loads.get(item.id)![side] = next[side].reduce((n, s) => n + pitch(s.pin, side), 0);
  }
  for (const sides of all.values()) for (const side of faces) {
    sides[side].sort((a, b) => a.order - b.order || a.tie - b.tie);
  }
  // Fill idle slots where they consume the least extra perimeter. They never
  // displace a linked port on a different face or split an ordered bundle.
  for (const pin of net.pins) if (!pin.active) {
    const load = loads.get(pin.owner)!, box = boxes[pin.owner]!;
    const step = (s: Face) => pitch({ ...pin, ...sizeOnFace(pin, s, outward) }, s);
    const cost = (s: Face) => (load[s] + step(s)) / (horizontal(s) ? box.w : box.h);
    const side = faces.reduce((a, b) => cost(b) < cost(a) ? b : a);
    load[side] += step(side);
    all.get(pin.owner)![side].push({ pin, order: Infinity, tie: 0 });
  }
  // Keep the declared order of idle banks when reading each face. Slots
  // with the same measured size and turn are interchangeable without a new layout.
  const idle = new Map<string, Pin[]>();
  const bank = (p: Pin) => JSON.stringify([p.owner,p.w,p.h,followsPolicy(p)]);
  for (const pin of net.pins) if (!pin.active) {
    const key = bank(pin);
    if (!idle.has(key)) idle.set(key,[]);
    idle.get(key)!.push(pin);
  }
  for (const list of idle.values()) list.reverse();
  for (const sides of all.values()) for (const side of faces) for (const slot of sides[side]) {
    if (!slot.pin.active) {
      const pin = idle.get(bank(slot.pin))!.pop()!;
      slot.pin = { ...pin, ...sizeOnFace(pin, side, outward) };
    }
  }
  return all;
}

const depth = (slots: Slot[], axis: 'w' | 'h') =>
  slots.reduce((n, s) => Math.max(n, Math.ceil(s.pin[axis] / 2)), 0);

function insets(s: Sides) {
  return { left: depth(s.W, 'w'), right: depth(s.E, 'w'), top: depth(s.N, 'h'), bottom: depth(s.S, 'h') };
}

/** The room of a group title beside the boxes of its side: the title and 6 px on each side of it. */
const titleRoom = (item: Item) => item.title.w + 12;
/** Whether the box of a pin on a top or bottom side meets the band of the title there: the title stands 6 px inside the
 * frame line, and `clearExits` keeps 2 px round it. The half of a dot (3 px) stays clear of the band; a name box does not.
 * The rule reads the size and no kind, so a dot and a name box of its size stand at one place. */
export const meetsTitle = (p: Size) => p.h / 2 > 4;
/**
 * The side of a group that holds both its title and a box of its own that meets it, if any: the authored title side, else
 * the top. There the title takes one end of the side and the pins take the rest, so the title has its room on one side
 * of every box (ADR-0033), and it keeps that side as an authored one (`clearExits`). `held` tells if a side holds such a box.
 */
export function titleBeside(item: Pick<Item, 'kind' | 'title' | 'titleSide' | 'mesh'>, held: (side: 'N' | 'S') => boolean): 'N' | 'S' | undefined {
  const side = item.titleSide === 'bottom' ? 'S' : 'N';
  return item.kind === 'group' && !item.mesh && item.title.text && held(side) ? side : undefined;
}
const titleBank = (item: Item, sides: Sides) => titleBeside(item, side => sides[side].some(s => meetsTitle(s.pin)));

function required(item: Item, sides: Sides) {
  const { left, right, top, bottom } = insets(sides);
  const total = (side: Face) => sides[side].reduce((n, s) => n + pitch(s.pin, side), 0);
  // The room of the title at each end of its side: the pins keep the middle, where a partner outside the frame
  // usually stands, and the title takes the end that they do not ask for (`assemble`).
  const titled = titleBank(item, sides), beside = (side: 'N' | 'S') => side === titled ? 2 * titleRoom(item) : 0;
  return {
    w: Math.max(item.w, left + right + Math.max(item.title.w + 18, total('N') + 8 + beside('N'), total('S') + 8 + beside('S'))),
    h: Math.max(item.h, top + bottom + Math.max(item.title.h + 14, total('W') + 8, total('E') + 8)),
  };
}

/** The slim box has at most this part of the area of the present one. A smaller change is not worth the move of a port. */
const SLIM_AREA = 0.7;
/** The short side of the box loses at least this many px. Less is not visible on the sheet. */
const SLIM_SAVING = 2 * GAP;
/** The same part of the area when a previous drawing shows the node in its present form: one more port must not change it. */
const SLIM_CHANGE = 0.5;

/** Each linked port with the boxes at its other ends, and their mean centre. */
interface Seat { slot: Slot; side: Face; ends: Placement[string][]; at: Point }

/** The sides of a node when its ports leave the left and the right for the top and the bottom (`rows`), or the reverse. */
function gather(item: Item, seats: readonly Seat[], rows: boolean, box: Rect, pinOf: (pin: Pin) => Pin, outward: boolean) {
  const sides: Sides = { N: [], S: [], W: [], E: [] }, short = rows ? 'h' : 'w', middle = center(box);
  const beyond = (b: Rect, side: Face) => ({ N: b.y + b.h <= box.y, S: b.y >= box.y + box.h, W: b.x + b.w <= box.x, E: b.x >= box.x + box.w })[side];
  const movable: (Seat & { to: Face; pull: number })[] = [];
  for (const seat of seats) {
    const dx = seat.at.x - middle.x, dy = seat.at.y - middle.y, to: Face = rows ? (dy < 0 ? 'N' : 'S') : dx < 0 ? 'W' : 'E';
    // A link never goes round the node: the other ends lie completely beyond the new side.
    // `pull` is the slope toward the present side. The 1 px only prevents a division by zero.
    if (horizontal(seat.side) !== rows && seat.ends.every(b => beyond(b, to)))
      movable.push({ ...seat, to, pull: rows ? Math.abs(dx) / (Math.abs(dy) + 1) : Math.abs(dy) / (Math.abs(dx) + 1) });
    else sides[seat.side].push(seat.slot);
  }
  // First come the ports that point most along their present side. They stay while the short side does not grow for them.
  // Links to one node pull alike. `tie` splits them in the order of the links, so that the two parts do not cross.
  const least = required(item, sides)[short];
  let moved = 0;
  for (const { slot, side, to, at } of movable.sort((a, b) => b.pull - a.pull || a.slot.tie - b.slot.tie)) {
    sides[side].push(slot);
    if (required(item, sides)[short] <= least) continue;
    sides[side].pop();
    const pin = pinOf(slot.pin);
    sides[to].push({ pin: { ...pin, ...sizeOnFace(pin, to, outward) }, order: horizontal(to) ? at.x : at.y, tie: slot.tie });
    moved++;
  }
  return { rows, sides, moved, ...required(item, sides) };
}

/**
 * Many ports on both axes make a node wide and high, with an empty middle: the box is max(N, S) by max(W, E). Such a
 * node gathers its ports on one axis when that makes the box clearly smaller. Ports of the other axis stay while they
 * fit the size that the node has anyway, so all four sides stay in use. The first choice of the axis holds for the
 * later passes, because a change back and forth would never settle. In a scene toward a previous drawing the form that the
 * node had there has the advantage: `SLIM_CHANGE` against it, and any smaller box for it.
 */
function slimSides(item: Item, sides: Sides, box: Rect, endsOf: (id: string) => Placement[string][], pinOf: (pin: Pin) => Pin, outward: boolean, slim: Slim): Sides | undefined {
  const seats = faces.flatMap(side => sides[side].map((slot): Seat => {
    const ends = endsOf(slot.pin.id), mean = (axis: 'x' | 'y') => ends.reduce((n, b) => n + center(b)[axis], 0) / ends.length;
    return { slot, side, ends, at: { x: mean('x'), y: mean('y') } };
  }));
  const now = required(item, sides), area = (b: { w: number; h: number }) => b.w * b.h, axis = slim.gathered.get(item.id), old = slim.previous.get(item.id);
  const form = (b: { w: number; h: number }) => Math.log(b.w / b.h);
  const accepts = (next: { w: number; h: number }, old?: Rect) => {
    if (axis !== undefined || (old && Math.abs(form(next) - form(old)) < Math.abs(form(now) - form(old)))) return area(next) < area(now);
    return area(next) <= (old ? SLIM_CHANGE : SLIM_AREA) * area(now) && Math.min(now.w, now.h) - Math.min(next.w, next.h) >= SLIM_SAVING;
  };
  const forms = (axis === undefined ? [true, false] : [axis]).map(rows => gather(item, seats, rows, box, pinOf, outward))
    .filter(next => next.moved).sort((a, b) => area(a) - area(b) || a.moved - b.moved);
  const own = forms.find(next => accepts(next)), near = old ? forms.find(next => accepts(next, old)) : own;
  if (near !== own) slim.differs = true;
  const best = slim.toward ? near : own;
  if (best) { slim.gathered.set(item.id, best.rows); slim.present.add(item.id); }
  return best?.sides;
}

/** The length available for the pitches of one bank. A pitch includes the
 * pin's share of the gap on both sides, inside the 4 px corner inset. */
function bankSpace(b: Rect, row: boolean, left: number, right: number, top: number, bottom: number) {
  return {
    start: row ? b.x + left + 4 : b.y + top + 4,
    space: (row ? b.w - left - right : b.h - top - bottom) - 8,
  };
}

/** A terminal taking a new side has the same bounds as a single slot in
 * assemble after using all its slack. Its neighbours retain their pitches. */
export function seatRange(b: Body, seat: Terminal, pins: Terminal[]) {
  const sides: Sides = { N: [], E: [], S: [], W: [] };
  for (const p of pins) if (p.owner === b.id && p.id !== seat.id) {
    sides[p.side].push({ pin: p, order: 0, tie: 0 });
  }
  const { left, right, top, bottom } = insets(sides);
  const { start, space } = bankSpace(b, horizontal(seat.side), left, right, top, bottom);
  const half = pitch(seat, seat.side) / 2;
  return { first: start + half, last: start + space - half };
}

/** The name of an item in the middle of its box, less the inner halves of the ports on each side. */
function nameBox({ title: { w, h } }: Pick<Item, 'title'>, b: Rect, { left, right, top, bottom }: ReturnType<typeof insets>): Rect {
  return { x: b.x + left + (b.w - left - right - w) / 2, y: b.y + top + (b.h - top - bottom - h) / 2, w, h };
}

/** The name of a placed node for the ports that it has now: the place that `assemble` gives it for these sides. A pass
 * that moves a port to another side reads it, because the name still stands beside the old side. */
export function seatedName(node: Body, pins: readonly Terminal[]): Rect {
  const sides: Sides = { N: [], S: [], W: [], E: [] };
  for (const pin of pins) if (pin.owner === node.id) sides[pin.side].push({ pin, order: 0, tie: 0 });
  return nameBox(node, node, insets(sides));
}

function assemble(net: Network, boxes: Placement, orders: Map<string, Sides>): Scene {
  const pins: Terminal[] = [];
  const slack = new Map<string, number>();
  const items = net.items.map((item): Body => {
    const b = boxes[item.id]!, sides = orders.get(item.id)!;
    const { left: inset, right, top, bottom } = insets(sides);
    // Leave the left of the bar free for the single mesh caption.
    const left = inset + (item.mesh ? item.title.w + 10 : 0);
    const titled = titleBank(item, sides);
    let titleX: number | undefined;
    for (const side of faces) {
      const row = horizontal(side);
      let { start, space } = bankSpace(b, row, left, right, top, bottom);
      const slots = sides[side];
      if (side === titled) {
        // The title takes the end that is further from the places that the linked ports ask for: the left end on a tie.
        // `required` gave the room of both ends, so the pins still reach the middle of the side.
        const asked = slots.filter(s => Number.isFinite(s.order)), room = titleRoom(item);
        const mean = asked.reduce((n, s) => n + s.order, 0) / asked.length;
        const first = !(mean < start + space / 2);
        titleX = (first ? start : start + space - room) + 6;
        if (first) start += room;
        space -= room;
      }
      const used = slots.reduce((n, s) => n + pitch(s.pin, side), 0);
      const gap = (space - used) / (slots.length + 1);
      let cursor = start + gap;
      for (const { pin } of slots) {
        const step = pitch(pin, side), along = cursor + step / 2;
        const x = row ? along : b.x + (side === 'E' ? b.w : 0);
        const y = row ? b.y + (side === 'S' ? b.h : 0) : along;
        pins.push({ ...pin, side, x: x - pin.w / 2, y: y - pin.h / 2 });
        slack.set(pin.id, slots.length === 1 ? gap : gap / 2);
        cursor += step + gap;
      }
    }
    const middle = nameBox(item, b, insets(sides));
    const titleBox = {
      ...middle,
      x: item.mesh ? b.x + 2 : titleX ?? middle.x,
      y: item.kind === 'group' ? b.y + top + 6 : middle.y,
    };
    return { ...item, x: b.x, y: b.y, w: b.w, h: b.h, titleBox };
  });
  // Use only each slot's share of the free space. Facing pairs can then
  // line up without squeezing the next port or changing the measured order.
  const byId = new Map(pins.map(p => [p.id,p]));
  const opposite = { N:'S', S:'N', E:'W', W:'E' };
  const { onFrame } = frameEnds(net.items);
  alignPassages(net, byId, slack);
  for (const link of net.links) {
    const a=byId.get(link.from)!, b=byId.get(link.to)!;
    if (a.fan || b.fan || onFrame(a) || onFrame(b) || opposite[a.side]!==b.side) continue;
    const axis=horizontal(a.side)?'x':'y';
    const x=center(a)[axis], y=center(b)[axis], u=slack.get(a.id)!, v=slack.get(b.id)!;
    const lo=Math.max(x-u,y-v), hi=Math.min(x+u,y+v);
    if (lo>hi) continue;
    const target=Math.min(hi,Math.max(lo,(x+y)/2));
    a[axis]+=target-x;
    b[axis]+=target-y;
  }
  // Put each tap directly opposite its source where the rail has room.
  // Sort by actual port centres after the alignment pass, then reserve pitch.
  for (const rail of items) if (rail.mesh) {
    for (const side of ['N','S']) {
      const taps = net.links.flatMap(link => {
        const joint=byId.get(link.to)!;
        return joint.owner===rail.id && joint.side===side
          ? [{joint,x:center(byId.get(link.from)!).x}] : [];
      }).sort((a,b)=>a.x-b.x);
      let left = rail.titleBox.x+rail.titleBox.w+12;
      taps.forEach(({joint,x},i) => {
        const right=rail.x+rail.w-8-(taps.length-1-i)*15;
        const chosen=Math.min(right,Math.max(left,x));
        joint.x=chosen-joint.w/2;
        left=chosen+15;
      });
    }
  }
  return { items, pins };
}

/**
 * Line up each pin on a frame with the terminals that it passes to (ADR-0033). A partner is the one far terminal on a
 * side of the pin, inward or outward, when the two ends face each other and the far end has one lane there too. A port
 * with a fan still has a single lane on its side with one link. Partners form units: a passage of 1 + 1 is three
 * terminals, and a chain through nested frames is longer. A unit takes one coordinate where all its slacks meet, so no
 * terminal moves twice. Where they do not meet, its pairs line up one after the other, outward pairs first, and a
 * terminal that has lined up keeps its place. Units share no terminal, so their order has no effect; inside a unit
 * the pairs go by the ids of their pins (R3).
 */
function alignPassages(net: Network, byId: ReadonlyMap<string, Terminal>, slack: Map<string, number>) {
  const ends = frameEnds(net.items);
  const opposite = { N: 'S', S: 'N', E: 'W', W: 'E' } as const;
  const lanes = new Map<string, { inward: Terminal[]; outward: Terminal[] }>();
  for (const link of net.links) for (const [id, other] of [[link.from, link.to], [link.to, link.from]] as const) {
    const t = byId.get(id)!, far = byId.get(other)!;
    if (!ends.onFrame(t)) continue;
    if (!lanes.has(id)) lanes.set(id, { inward: [], outward: [] });
    lanes.get(id)![ends.inward(t, far) ? 'inward' : 'outward'].push(far);
  }
  if (!lanes.size) return;
  const heading = (t: Terminal, far: Terminal): Face => ends.inward(t, far) ? opposite[t.side] : t.side;
  /** Whether `t` has one lane toward `far`: no fan, or a pin on a frame with one link on that side. */
  const single = (t: Terminal, far: Terminal) => !t.fan || lanes.get(t.id)?.[ends.inward(t, far) ? 'inward' : 'outward'].length === 1;
  interface Pair { a: Terminal; b: Terminal; inward: boolean }
  const pairs = new Map<string, Pair>();
  for (const [id, sides] of lanes) for (const inward of [false, true]) {
    const far = sides[inward ? 'inward' : 'outward'], t = byId.get(id)!, u = far[0]!;
    if (far.length !== 1 || u === t || !single(u, t) || heading(u, t) !== opposite[heading(t, u)]) continue;
    const [a, b] = t.id < u.id ? [t, u] : [u, t];
    pairs.set(a.id + '\u0000' + b.id, { a, b, inward: inward || ends.inward(u, t) });
  }
  // The units: the terminals that the pairs join. The root of a unit is the least id in it.
  const unit = new Map<string, string>();
  const root = (id: string): string => { let at = id; for (let up = unit.get(at); up !== undefined; up = unit.get(at)) at = up; return at; };
  for (const { a, b } of pairs.values()) {
    const x = root(a.id), y = root(b.id);
    if (x !== y) unit.set(x < y ? y : x, x < y ? x : y);
  }
  const units = new Map<string, Pair[]>();
  for (const pair of pairs.values()) {
    const key = root(pair.a.id);
    if (!units.has(key)) units.set(key, []);
    units.get(key)!.push(pair);
  }
  const line = (terminals: readonly Terminal[]) => {
    const axis = horizontal(terminals[0]!.side) ? 'x' : 'y';
    const reach = terminals.map(t => { const c = center(t)[axis], s = slack.get(t.id)!; return [c - s, c + s] as const; });
    const lo = Math.max(...reach.map(r => r[0])), hi = Math.min(...reach.map(r => r[1]));
    if (lo > hi) return false;
    // The frame gives way to its partners: they stand where their own bodies are.
    const free = terminals.filter(t => !ends.onFrame(t)), asked = free.length ? free : terminals;
    const target = Math.min(hi, Math.max(lo, asked.reduce((n, t) => n + center(t)[axis], 0) / asked.length));
    for (const t of terminals) { t[axis] += target - center(t)[axis]; slack.set(t.id, 0); }
    return true;
  };
  for (const list of units.values()) {
    // In the order of the ids, so that the mean adds the same numbers in the same order.
    const terminals = [...new Map(list.flatMap(p => [[p.a.id, p.a], [p.b.id, p.b]] as const)).values()].sort((p, q) => p.id < q.id ? -1 : 1);
    if (line(terminals)) continue;
    // Last keys: the ids of the two pins of a pair, which no other pair of the unit has.
    const ordered = [...list].sort((p, q) => Number(p.inward) - Number(q.inward) || (p.a.id < q.a.id ? -1 : p.a.id > q.a.id ? 1 : p.b.id < q.b.id ? -1 : 1));
    for (const { a, b } of ordered) line([a, b]);
  }
}

/** Let the bar fill its available gap toward its members. Stop at
 * sibling bounds and leave the same clearance as a normal route. */
function extendBars(net: Network, boxes: Placement) {
  for (const bus of net.items) if (bus.mesh) {
    const r = boxes[bus.id]!;
    const frame = bus.parent ? boxes[bus.parent]! : undefined;
    const siblings = net.items.filter(b=>b.parent===bus.parent && b!==bus);
    let lo = frame ? frame.x + 16 : Math.min(...siblings.map(b=>boxes[b.id]!.x));
    let hi = frame ? frame.x + frame.w - 16 : Math.max(...siblings.map(b=>boxes[b.id]!.x+boxes[b.id]!.w));
    for (const b of siblings) {
      const s=boxes[b.id]!, gap=36+b.margin+bus.margin;
      if (s.y+s.h+gap<=r.y || s.y>=r.y+r.h+gap) continue;
      if (s.x<r.x) lo=Math.max(lo,s.x+s.w+gap);
      else hi=Math.min(hi,s.x-gap);
    }
    const end=Math.max(r.x+r.w,hi);
    r.x=Math.min(r.x,lo);
    r.w=end-r.x;
  }
  return boxes;
}

export type Placer = (net: Network, variant: number) => Placement;

/** The inner half of a dot, px. The pad of every frame holds it, so a frame needs room only for a deeper box. */
const DOT_HALF = 3;
/** The room that a box needs inside its frame: its inner half beyond the half of a dot. `depth` is its size across the side. */
export const innerRoom = (depth: number) => Math.max(0, depth / 2 - DOT_HALF);
const across = (p: Size, side: Face) => horizontal(side) ? p.h : p.w;

/** Whether a frame of the network can need inner room: a pin on a frame is deeper than a dot on some side. A start
 * whose packer has no room stays out of the search of such a sheet (`search.ts`). */
export function needsRoom(net: Pick<Network, 'items' | 'pins'>): boolean {
  const { onFrame } = frameEnds(net.items);
  return net.pins.some(p => onFrame(p) && innerRoom(Math.max(p.w, p.h)) > 0);
}

/** The inner room of each frame for these seats: on each side the room of its deepest box (D11). No entry for a
 * frame that needs none, and `undefined` when no frame does, so a sheet without such a box packs as it did. */
function roomOf(net: Network, orders: ReadonlyMap<string, Sides>): Rooms | undefined {
  const rooms: Record<string, Record<Face, number>> = {};
  for (const item of net.items) if (item.kind === 'group') {
    const sides = orders.get(item.id)!, deepest = (side: Face) => sides[side].reduce((n, { pin }) => Math.max(n, innerRoom(across(pin, side))), 0);
    const room = { N: deepest('N'), E: deepest('E'), S: deepest('S'), W: deepest('W') };
    if (room.N || room.E || room.S || room.W) rooms[item.id] = room;
  }
  return Object.keys(rooms).length ? rooms : undefined;
}
const sameRooms = (a: Rooms | undefined, b: Rooms | undefined) => JSON.stringify(a ?? {}) === JSON.stringify(b ?? {});
/** Whether the seats `sides` of an item fit the room that the last pack gave it. Only a frame needs room. */
const roomFits = (item: Item, sides: Sides, given: Rooms | undefined) => item.kind !== 'group' ||
  faces.every(side => sides[side].every(({ pin }) => innerRoom(across(pin, side)) <= (roomOfFrame(given, item.id)?.[side] ?? 0)));

/** The packs of the scenes that asked for inner room, counted where they happen. */
export interface PackWork {
  /** Scenes with room in some pack. */
  scenes: number;
  /** Their packs. */
  packs: number;
  /** Scenes that reached the bound with seats that still moved, and got the pack with the union of the room. */
  union: number;
  /** The most packs of one scene: at most `PACKS`. */
  most: number;
}
/** The packs of one ordinary scene: the first, one for each of the three passes, and one with the union of the room. */
export const PACKS = 5;

/** What a start can ask of `placeScene` beyond its packer. */
export interface SceneOptions {
  /** The axis of the paired containers of a paired start. */
  paired?: PairedAxis;
  /** Sides and orders that the start fixes. */
  plan?: PortPlan;
  /** The aim rule of `orderPorts`: on unless `false`. The search compares a start with it and without it. */
  aim?: boolean;
  /** Counts the packs of a scene with inner room. */
  work?: PackWork;
  /** The pull through a port: the neighbours of the network (`pullPairs`), which the packer gets. The search computes
   * them once and gives the same list to each scene with the pull. Absent or empty: a scene without the pull. The
   * search compares a start with it and without it. */
  pull?: readonly Pull[];
}

/**
 * Alternate positions and side assignments. The last pass freezes the measured
 * order before repacking so a change of side cannot overflow a body.
 *
 * A frame gets inner room for the boxes of its own pins, only on the sides that hold them (`roomOf`). The room follows
 * the seats from pass to pass, so a change of room is a new pack like a change of size. Side and size can chase each
 * other: a packer can mirror two frames after each change. The bound: the three passes with the exact room of their
 * seats. If the seats then ask for room that the last pack did not give, one more pack gives the union of the room of
 * the last and the new seats, and each item takes the newest seats that fit its box and its room. A scene has at most
 * `PACKS` packs, and its seats always have their room.
 */
export function placeScene(network: Network, place: Placer, variant: number, outward = false, { paired, plan, aim = true, work, pull }: SceneOptions = {}): Scene {
  const net: Network = { ...network, items: network.items.map(item => ({ ...item })) };
  // Only the packer reads the neighbours. A network with no such pair is the network without the pull.
  if (pull?.length) net.pull = pull;
  let packs = 0, roomy = false, union = false;
  const pack = () => { packs++; roomy ||= !!net.room; return extendBars(net, place(net, variant)); };
  const give = (room: Rooms | undefined) => { if (room) net.room = room; else delete net.room; };
  const done = (boxes: Placement, orders: Map<string, Sides>) => {
    if (work && roomy) { work.scenes++; work.packs += packs; work.most = Math.max(work.most, packs); if (union) work.union++; }
    return assemble(net, boxes, orders);
  };
  const order = (boxes: Placement) => orderPorts(net, boxes, variant, outward, paired, plan, undefined, aim);
  let boxes = pack();
  for (let pass = 0; ; pass++) {
    const orders = order(boxes);
    let grew = false;
    for (const item of net.items) {
      const { w, h } = required(item, orders.get(item.id)!);
      if (item.w < w || item.h < h) grew = true;
      item.w = w; item.h = h;
    }
    const room = roomOf(net, orders);
    if (!sameRooms(room, net.room)) grew = true;
    give(room);
    if (grew) boxes = pack();
    if (!grew) return done(boxes, orders);
    if (pass === 2) {
      // Repacking can reverse neighbours. Reconsider faces only where
      // the new order fits the final body without another size change.
      const final = order(boxes);
      const fits = (item: Item, sides: Sides) => {
        const size = required(item, sides), box = boxes[item.id]!;
        return size.w <= box.w && size.h <= box.h && roomFits(item, sides, net.room);
      };
      if (net.items.some(item => !roomFits(item, final.get(item.id)!, net.room))) {
        // The new seats ask for room that the last pack did not give. One pack with the room and the sizes of both.
        const wanted = roomOf(net, final), given = net.room;
        const rooms: Record<string, Record<Face, number>> = {};
        for (const id of new Set([...Object.keys(given ?? {}), ...Object.keys(wanted ?? {})])) {
          const a = roomOfFrame(given, id), b = roomOfFrame(wanted, id), most = (side: Face) => Math.max(a?.[side] ?? 0, b?.[side] ?? 0);
          rooms[id] = { N: most('N'), E: most('E'), S: most('S'), W: most('W') };
        }
        for (const item of net.items) {
          const size = required(item, final.get(item.id)!);
          item.w = Math.max(item.w, size.w); item.h = Math.max(item.h, size.h);
        }
        give(rooms);
        union = true;
        boxes = pack();
        const last = order(boxes);
        // The seats of the last pass still fit: no box and no room became smaller.
        for (const item of net.items) for (const sides of [last.get(item.id)!, final.get(item.id)!]) if (fits(item, sides)) { orders.set(item.id, sides); break; }
        return done(boxes, orders);
      }
      for (const item of net.items) {
        const sides=final.get(item.id)!;
        if (fits(item, sides)) orders.set(item.id,sides);
      }
      return done(boxes, orders);
    }
  }
}

/** Half of the largest terminal on each face, across the edge: what stands outside the body there, and inside it. */
export type Depths = ReadonlyMap<string, Record<Face, number>>;

/** Before the first order no face is known: allow for each terminal on each face, turned as the pass permits. */
function possibleDepths(net: Network, outward: boolean): Depths {
  const depths = new Map(net.items.map(b => [b.id, { N: 0, E: 0, S: 0, W: 0 }]));
  for (const pin of net.pins) for (const side of faces) {
    const own = depths.get(pin.owner)!, size = sizeOnFace(pin, side, outward);
    own[side] = Math.max(own[side], (horizontal(side) ? size.h : size.w) / 2);
  }
  return depths;
}
const seatedDepths = (orders: ReadonlyMap<string, Sides>): Depths => new Map([...orders].map(([id, sides]) => {
  const deepest = (side: Face) => sides[side].reduce((n, { pin }) => Math.max(n, (horizontal(side) ? pin.h : pin.w) / 2), 0);
  return [id, { N: deepest('N'), E: deepest('E'), S: deepest('S'), W: deepest('W') }];
}));

/** Turned names must bring the node area down to this part of the area with upright names. */
const TURNED_AREA = 0.8;
/** Whether port names turned on top and bottom make the nodes of the sheet clearly smaller, with each port on its own best side. */
function turnedIsSmaller(net: Network, boxes: Placement, variant: number) {
  const area = (outward: boolean) => {
    const orders = orderPorts(net, boxes, variant, outward);
    return net.items.reduce((n, item) => { const { w, h } = required(item, orders.get(item.id)!); return item.kind === 'node' ? n + w * h : n; }, 0);
  };
  return area(true) <= TURNED_AREA * area(false);
}

/** The growth repacks of a solved scene. With the first and the final pack this bounds a scene to five packs. */
const GROWTHS = 3;

/**
 * Place with a packer whose heights must survive the terminals (`grid/relations.ts`). The packer takes the depth of
 * the seated terminals. Bodies grow to fit their terminals, at most `GROWTHS` times. An order that needs more room after
 * that gives way to the last order that fitted, and the frozen orders get one more pack: no later step moves a box.
 * Nodes with many ports stay slim (`slimSides`). The port policy `measured` starts upright and turns the names once,
 * after the first pack, when the nodes are clearly smaller then. `previous` changes the scene only with `toward`. Without
 * it, `differs` tells if the scene toward the previous drawing can be another one.
 */
export function placeSolved(network: Network, pack: (net: Network, depths: Depths) => Placement, variant: number, policy: boolean | 'measured', previous?: Pick<Scene, 'items'>, toward = false) {
  const net = { ...network, items: network.items.map(item => ({ ...item })) };
  let packs = 0, outward = policy === true;
  const slim: Slim = { gathered: new Map(), present: new Set(), previous: new Map(previous?.items.map(b => [b.id, b])), toward, differs: false };
  const solve = (depths: Depths) => { packs++; return extendBars(net, pack(net, depths)); };
  const seats = new Map<string, Sides>();
  let boxes = solve(possibleDepths(net, outward));
  if (policy === 'measured') outward = turnedIsSmaller(net, boxes, variant);
  for (let growth = 0; ; growth++) {
    const orders = orderPorts(net, boxes, variant, outward, undefined, undefined, slim);
    let grew = false;
    for (const [i, item] of net.items.entries()) {
      // A node that loses its gathered form does not keep the size of that form.
      const left = slim.gathered.has(item.id) && !slim.present.has(item.id);
      const sides = orders.get(item.id)!, need = required(left ? network.items[i]! : item, sides), box = boxes[item.id]!;
      const fits = need.w <= box.w && need.h <= box.h;
      if (!fits) grew = true;
      if (!fits && growth === GROWTHS) continue;
      item.w = need.w; item.h = need.h;
      seats.set(item.id, sides);
    }
    if (!grew || growth === GROWTHS) break;
    boxes = solve(seatedDepths(seats));
  }
  return { scene: assemble(net, solve(seatedDepths(seats)), seats), packs, outward, differs: slim.differs };
}
