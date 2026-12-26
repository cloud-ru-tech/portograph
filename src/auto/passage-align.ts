import { frameEnds } from '../attachment.js';
import { nearestSlot } from './direct.js';
import { alignmentRound, alignmentWinner, checkPassage, onLine, slid, type FreeAlignRefusal } from './free-align.js';
import { center, sizeOnFace } from './place.js';
import type { Candidate } from './ranking.js';
import type { Body, Drawing, Face, Network, Terminal, Wire } from './types.js';

type Axis = 'x' | 'y';
const along = (side: Face): Axis => side === 'N' || side === 'S' ? 'x' : 'y';
const opposite = { N: 'S', S: 'N', E: 'W', W: 'E' } as const;

interface Chain {
  axis: Axis;
  links: Set<string>;
  frames: Set<string>;
  nodes: Map<string, Face>;
}

export interface PassageWork {
  bound: number;
  tried: number;
  checks: number;
  accepted: number;
  straightened: number;
  refused: Partial<Record<FreeAlignRefusal | 'distance' | 'order', number>>;
}

/** Follow both links of a passage, including a chain through nested or sibling frames.
 * Only one lane on each side (the network gave every larger set a fan). A chain that
 * touches a shared port belongs to the fan router. A dot alone starts no revision. */
function chains(d: Drawing) {
  const ends = frameEnds(d.items);
  const starts = d.pins.filter(p => p.kind === 'named' && p.active && !p.fan && ends.onFrame(p));
  if (!starts.length) return [];
  const pins = new Map(d.pins.map(p => [p.id, p]));
  const incident = new Map<string, Wire[]>();
  for (const w of d.links) for (const id of [w.from, w.to]) {
    if (!incident.has(id)) incident.set(id, []);
    incident.get(id)!.push(w);
  }
  const seen = new Set<string>(), result: Chain[] = [];
  for (const start of starts) {
    if (seen.has(start.id)) continue;
    const axis = along(start.side), frames = new Set<string>(), links = new Set<string>(), nodes = new Map<string, Face>();
    const pending = [start];
    let eligible = true, stepped = false;
    while (pending.length) {
      const t = pending.pop()!;
      if (seen.has(t.id)) continue;
      seen.add(t.id);
      frames.add(t.id);
      if (along(t.side) !== axis) eligible = false;
      for (const w of incident.get(t.id) ?? []) {
        const far = pins.get(w.from === t.id ? w.to : w.from)!;
        links.add(w.id);
        if (!onLine(w, axis)) stepped = true;
        if (far.fan) eligible = false;
        else if (ends.onFrame(far)) pending.push(far);
        else nodes.set(far.id, ends.inward(t, far) ? t.side : opposite[t.side]);
      }
    }
    if (eligible && nodes.size && stepped) result.push({ axis, frames, nodes, links });
  }
  return result;
}

/** A node end that faced away from the passage takes the measured box of the facing
 * side. Keep its level on a parallel face, use the middle when changing axis. */
function facing(t: Terminal, b: Body, side: Face, net: Network, outward: boolean): Terminal {
  if (side === t.side) return t;
  const measured = net.pins.find(p => p.id === t.id)!;
  const size = sizeOnFace(measured, side, outward);
  const at = along(side) === along(t.side) ? center(t) : center(b);
  const axis = along(side), across = axis === 'x' ? 'y' : 'x';
  const span = axis === 'x' ? 'w' : 'h', depth = axis === 'x' ? 'h' : 'w';
  const x = side === 'W' ? b.x : side === 'E' ? b.x + b.w : at.x;
  const y = side === 'N' ? b.y : side === 'S' ? b.y + b.h : at.y;
  const seat = { ...measured, ...size, side, x: x - size.w / 2, y: y - size.h / 2 };
  const title = b.titleBox;
  if (seat[across] < title[across] + title[depth] && seat[across] + size[depth] > title[across]) {
    const slot = nearestSlot(seat[axis], b[axis], b[axis] + b[span] - size[span],
      [[title[axis] - size[span], title[axis] + title[span]]]);
    if (Number.isFinite(slot)) seat[axis] = slot;
  }
  return seat;
}

interface Move { block?: Body; delta: number; target: number; seats: Map<string, Terminal>; limit: number }

/** Hold either end of the chain and slide the other node or any enclosing frame
 * with its contents. With only one node, also try just sliding the frame port(s). */
function moves(net: Network, base: Candidate, chain: Chain) {
  const d = base.drawing, { nodes, axis } = chain;
  const bodies = new Map(d.items.map(b => [b.id, b])), seats = new Map<string, Terminal>(), ends = frameEnds(d.items);
  for (const p of d.pins) {
    const side = nodes.get(p.id);
    if (side) seats.set(p.id, facing(p, bodies.get(p.owner)!, side, net, base.portOrientation === 'outward'));
  }
  const plans: Move[] = [];
  for (const seat of seats.values()) {
    const peer = [...seats.values()].find(p => p !== seat);
    const at = center(seat)[axis];
    const node = bodies.get(seat.owner)!;
    // At most one node span in px, also when a frame carries the node.
    const limit = Math.max(node.w, node.h);
    if (!peer) plans.push({ seats, delta: 0, target: at, limit });
    const target = center(peer ?? d.pins.find(p => chain.frames.has(p.id))!)[axis];
    const delta = target - at;
    if (!delta) {
      if (!plans.length) plans.push({ seats, delta, target, limit });
      continue;
    }
    for (let b = bodies.get(seat.owner); b; b = b.parent ? bodies.get(b.parent) : undefined) {
      if (peer && ends.within(peer.owner, b.id)) break;
      plans.push({ seats, block: b, delta, target, limit });
    }
  }
  return plans;
}

/** The passage alone takes new chords. All other wires stay or travel rigidly,
 * including their captions. A link across the cut prevents that slide. */
function build(d: Drawing, { axis, links, frames }: Chain, { block, delta, target, seats }: Move) {
  const ends = frameEnds(d.items);
  const moved = new Set(d.items.filter(b => block && ends.within(b.id, block.id)).map(b => b.id));
  const items = d.items.map(b => moved.has(b.id) ? { ...slid(b, axis, delta), titleBox: slid(b.titleBox, axis, delta) } : b);
  const pins = d.pins.map(p => {
    const seat = seats.get(p.id) ?? p;
    if (frames.has(p.id)) return { ...p, [axis]: target - (axis === 'x' ? p.w : p.h) / 2 };
    return moved.has(p.owner) ? slid(seat, axis, delta) : seat;
  });
  const byId = new Map(pins.map(p => [p.id, p]));
  for (const p of d.pins) if (frames.has(p.id)) {
    // Keep the order of the bank. Overlap and running off the face are stage 5 errors.
    for (const q of d.pins) if (q.owner === p.owner && q.side === p.side && p !== q &&
      (center(p)[axis] < center(q)[axis]) !== (target < center(byId.get(q.id)!)[axis])) return 'order';
  }
  const wires: Wire[] = [];
  for (const w of d.links) {
    const a = byId.get(w.from)!, b = byId.get(w.to)!;
    if (links.has(w.id)) {
      const copy = { ...w, points: [center(a), center(b)] };
      delete copy.labelSegment;
      wires.push(copy);
    } else if (moved.has(a.owner) !== moved.has(b.owner)) return 'route';
    else if (moved.has(a.owner)) wires.push({ ...w, points: w.points.map(p => slid(p, axis, delta)),
      ...(w.labelBox ? { labelBox: slid(w.labelBox, axis, delta) } : {}) });
    else wires.push(w);
  }
  return { ...d, items, pins, links: wires };
}

/** All unfinished chains compete together. Each winning copy straightens one and
 * carries every other chain rigidly, so there are at most as many rounds as chains.
 * Stable last tie: pin order of the solver, then the node before its ancestors. */
export function straightenPassages(net: Network, base: Candidate, previous?: Drawing): { candidate?: Candidate; work: PassageWork } | undefined {
  const pending = chains(base.drawing);
  if (!pending.length) return;
  // Two ends at most, each a node and its ancestors. With one end, the second
  // choice is to slide just the frame ports. The bound is independent of offsets.
  const groups = net.items.filter(b => b.kind === 'group').length;
  const work: PassageWork = { bound: pending.length ** 2 * 2 * (1 + groups),
    tried: 0, checks: 0, accepted: 0, straightened: 0, refused: {} };
  const refuse = (why: keyof PassageWork['refused']) => { work.refused[why] = (work.refused[why] ?? 0) + 1; };
  if (base.drawing.links.some(w => w.outerEnds)) { refuse('outerEnds'); return { work }; }
  let leader = base;
  while (pending.length) {
    const round = alignmentRound(net, leader, previous, work);
    const accepted: Candidate[] = [];
    for (const chain of pending) for (const move of moves(net, leader, chain)) {
      work.tried++;
      if (Math.abs(move.delta) > move.limit) { refuse('distance'); continue; }
      const raw = build(leader.drawing, chain, move);
      if (typeof raw === 'string') { refuse(raw); continue; }
      const checked = checkPassage(round, raw, chain);
      if (typeof checked === 'string') { refuse(checked); continue; }
      const { alsoFoundBy: _, ...kept } = base;
      accepted.push({ ...kept, ...checked, revisions: [...(base.revisions ?? []), 'passage-align'] });
      work.accepted++;
    }
    if (!accepted.length) break;
    leader = alignmentWinner(accepted, base, previous);
    const i = pending.findIndex(c => leader.drawing.links.every(w => !c.links.has(w.id) || onLine(w, c.axis)));
    pending.splice(i, 1);
    work.straightened++;
  }
  return leader === base ? { work } : { candidate: leader, work };
}
