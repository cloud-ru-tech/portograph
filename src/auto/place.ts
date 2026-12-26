import { frameEnds } from '../attachment.js';
import { GAP } from './grid/layout.js';
import type { Body, Face, Item, Network, Pin, Placement, Point, Rect, Scene, Terminal } from './types.js';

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
const pitch = (p: Pin, side: Face) => span(p, side) + (p.kind === 'named' ? 4 : 9);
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

/** `slim` turns the rule for slim nodes on (`slimSides`) and keeps its choices from pass to pass. */
function orderPorts(net: Network, boxes: Placement, variant: number, outward: boolean, paired?: PairedAxis, plan?: PortPlan, slim?: Slim): Map<string, Sides> {
  const all = new Map<string, Sides>();
  slim?.present.clear();
  for (const item of net.items) all.set(item.id, { N: [], S: [], W: [], E: [] });
  const targets = new Map(net.pins.map(p => [p.id, [] as { end: Pin; index: number }[]]));
  const pins = new Map(net.pins.map(p => [p.id, p]));
  const buses = new Set(net.items.filter(b => b.mesh).map(b => b.id));
  const parents = new Map(net.items.map(b => [b.id,b.parent]));
  const { onFrame } = frameEnds(net.items);
  net.links.forEach((c, i) => {
    targets.get(c.from)!.push({ end: pins.get(c.to)!, index: i });
    targets.get(c.to)!.push({ end: pins.get(c.from)!, index: i });
  });
  const loads = new Map<string, Record<Face, number>>();
  for (const item of net.items) loads.set(item.id, { N: 0, E: 0, S: 0, W: 0 });
  // Compare a common flow axis with independently facing ports. On a wide
  // row the largest center delta often points along the row, through its peers.
  const across = net.flow ? net.flow === 'LR' || net.flow === 'RL' : variant % 2 === 1;
  for (const pin of net.pins) {
    const near = boxes[pin.owner]!, origin = center(near);
    const far = targets.get(pin.id)!;
    if (!far.length) continue;
    const load = loads.get(pin.owner)!;
    let dx = 0, dy = 0, x = 0, y = 0;
    for (const { end } of far) {
      const other = boxes[end.owner]!, pt = center(other);
      const a = pt.x - origin.x, b = pt.y - origin.y;
      // Use the axis on which bodies separate when their projections overlap.
      const ax = Math.abs(a) * 2 >= near.w + other.w;
      const ay = Math.abs(b) * 2 >= near.h + other.h;
      const block = paired?.owners.get(pin.owner);
      const internal = paired && block && paired.owners.get(end.owner) === block;
      const uniform = variant === 0 || internal;
      let row = across;
      const parent = parents.get(pin.owner), target = parents.get(end.owner);
      if (uniform && !net.flow && parent && target && parent !== target) {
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
    all.get(pin.owner)![side].push({ pin: sized, order: fixed?.order ?? (horizontal(side) ? x : y) / far.length, tie: far[0]!.index });
    load[side] += pitch(sized, side);
  }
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

function required(item: Item, sides: Sides) {
  const { left, right, top, bottom } = insets(sides);
  const total = (side: Face) => sides[side].reduce((n, s) => n + pitch(s.pin, side), 0);
  return {
    w: Math.max(item.w, left + right + Math.max(item.title.w + 18, total('N') + 8, total('S') + 8)),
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

function assemble(net: Network, boxes: Placement, orders: Map<string, Sides>): Scene {
  const pins: Terminal[] = [];
  const slack = new Map<string, number>();
  const items = net.items.map((item): Body => {
    const b = boxes[item.id]!, sides = orders.get(item.id)!;
    const { left: inset, right, top, bottom } = insets(sides);
    // Leave the left of the bar free for the single mesh caption.
    const left = inset + (item.mesh ? item.title.w + 10 : 0);
    for (const side of faces) {
      const row = horizontal(side);
      const start = row ? b.x + left + 4 : b.y + top + 4;
      const space = (row ? b.w - left - right : b.h - top - bottom) - 8;
      const slots = sides[side];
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
    const { w, h } = item.title;
    const titleBox = {
      x: item.mesh ? b.x + 2 : b.x + left + (b.w - left - right - w) / 2,
      y: b.y + top + (item.kind === 'group' ? 6 : (b.h - top - bottom - h) / 2), w, h,
    };
    return { ...item, x: b.x, y: b.y, w: b.w, h: b.h, titleBox };
  });
  // Use only each slot's share of the free space. Facing pairs can then
  // line up without squeezing the next port or changing the measured order.
  const byId = new Map(pins.map(p => [p.id,p]));
  const opposite = { N:'S', S:'N', E:'W', W:'E' };
  const { onFrame } = frameEnds(net.items);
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

/** Alternate positions and side assignments. The last pass freezes the measured
 * order before repacking so a change of side cannot overflow a body. */
export function placeScene(network: Network, place: Placer, variant: number, outward = false, paired?: PairedAxis, plan?: PortPlan): Scene {
  const net = { ...network, items: network.items.map(item => ({ ...item })) };
  const pack = () => extendBars(net, place(net, variant));
  let boxes = pack();
  for (let pass = 0; ; pass++) {
    const orders = orderPorts(net, boxes, variant, outward, paired, plan);
    let grew = false;
    for (const item of net.items) {
      const { w, h } = required(item, orders.get(item.id)!);
      if (item.w < w || item.h < h) grew = true;
      item.w = w; item.h = h;
    }
    if (grew) boxes = pack();
    if (!grew) return assemble(net, boxes, orders);
    if (pass === 2) {
      // Repacking can reverse neighbours. Reconsider faces only where
      // the new order fits the final body without another size change.
      const final = orderPorts(net, boxes, variant, outward, paired, plan);
      for (const item of net.items) {
        const sides=final.get(item.id)!;
        const size=required(item,sides);
        if (size.w<=boxes[item.id]!.w && size.h<=boxes[item.id]!.h) orders.set(item.id,sides);
      }
      return assemble(net, boxes, orders);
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
