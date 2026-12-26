import { frameEnds } from '../attachment.js';
import { followingChord, visibleBends } from './port-lines.js';
import { level } from './direct-lines.js';
import { separation } from './frames.js';
import { GAP, PAD } from './grid/layout.js';
import { nearestSlot } from './direct.js';
import { alignmentRound, alignmentWinner, checkPassage, compareKeys, onLine, slid, type FreeAlignRefusal } from './free-align.js';
import { center, pitch, seatedName, seatRange, sizeOnFace } from './place.js';
import { heldPlaces } from './stability.js';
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
  refused: Partial<Record<FreeAlignRefusal | 'distance' | 'order' | 'pitch' | 'seat' | 'rowGap', number>>;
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
        if (!onLine(w, axis, pins)) stepped = true;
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
function facing(t: Terminal, b: Body, side: Face, net: Network, outward: boolean, pins: Terminal[]): Terminal | undefined {
  if (side === t.side) return t;
  const measured = net.pins.find(p => p.id === t.id)!;
  const size = sizeOnFace(measured, side, outward);
  const at = along(side) === along(t.side) ? center(t) : center(b);
  const axis = along(side), across = axis === 'x' ? 'y' : 'x';
  const span = axis === 'x' ? 'w' : 'h', depth = axis === 'x' ? 'h' : 'w';
  const x = side === 'W' ? b.x : side === 'E' ? b.x + b.w : at.x;
  const y = side === 'N' ? b.y : side === 'S' ? b.y + b.h : at.y;
  const seat = { ...measured, ...size, side, x: x - size.w / 2, y: y - size.h / 2 };
  const { first, last } = seatRange(b, seat, pins);
  const blocked: [number, number][] = [];
  for (const p of pins) if (p.owner === b.id && p.side === side) {
    const gap = (pitch(seat, side) + pitch(p, side)) / 2;
    blocked.push([center(p)[axis] - gap, center(p)[axis] + gap]);
  }
  const title = b.titleBox, half = size[span] / 2;
  if (seat[across] < title[across] + title[depth] && seat[across] + size[depth] > title[across]) {
    blocked.push([title[axis] - half, title[axis] + title[span] + half]);
  }
  const slot = nearestSlot(at[axis], first, last, blocked);
  if (!Number.isFinite(slot)) return;
  seat[axis] = slot - half;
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
    if (!side) continue;
    const seat = facing(p, bodies.get(p.owner)!, side, net, base.portOrientation === 'outward', d.pins);
    if (!seat) return;
    seats.set(p.id, seat);
  }
  const plans: Move[] = [];
  for (const seat of seats.values()) {
    const peer = [...seats.values()].find(p => p !== seat);
    const at = center(seat)[axis];
    const node = bodies.get(seat.owner)!;
    // At most one node span in px, also when a frame carries the node.
    const limit = Math.max(node.w, node.h);
    if (!peer) plans.push({ seats, delta: 0, target: at, limit });
    // For a one-ended chain aim at the nearest frame level, lower coordinate on a tie.
    const target = peer ? center(peer)[axis] : d.pins.filter(p => chain.frames.has(p.id))
      .map(p => center(p)[axis]).sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || a - b)[0]!;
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

/** Carry whole wires with their captions. A wire across the cut can follow one
 * end only if it stays straight and keeps any level or vertical alignment. */
function build(d: Drawing, { axis, links, frames }: Chain, { block, delta, target, seats }: Move) {
  const ends = frameEnds(d.items);
  const moved = new Set(d.items.filter(b => block && ends.within(b.id, block.id)).map(b => b.id));
  const pins = d.pins.map(p => {
    const seat = seats.get(p.id) ?? p;
    if (frames.has(p.id)) return { ...p, [axis]: target - (axis === 'x' ? p.w : p.h) / 2 };
    return moved.has(p.owner) ? slid(seat, axis, delta) : seat;
  });
  const byId = new Map(pins.map(p => [p.id, p]));
  for (const p of d.pins) if (frames.has(p.id)) {
    for (const q of d.pins) if (q.owner === p.owner && q.side === p.side && p !== q) {
      const other = center(byId.get(q.id)!)[axis];
      if ((center(p)[axis] < center(q)[axis]) !== (target < other)) return 'order';
      if (Math.abs(target - other) < (pitch(p, p.side) + pitch(q, q.side)) / 2) return 'pitch';
    }
  }
  const was = new Map(d.pins.map(p => [p.id, p]));
  const wires: Wire[] = [];
  for (const w of d.links) {
    const a = byId.get(w.from)!, b = byId.get(w.to)!;
    if (links.has(w.id)) {
      wires.push({ ...w, points: [center(a), center(b)] });
    } else if (moved.has(a.owner) !== moved.has(b.owner)) {
      if (visibleBends(was, w)) return 'route';
      const points = followingChord(a, b, ends);
      if (!points) return 'route';
      const chord = { ...w, points };
      // Even a subpixel move must not undo an earlier straight passage.
      for (const k of ['x', 'y'] as const) {
        if (onLine(w, k, was) ? !onLine(chord, k, byId) :
          onLine(w, k, was, level) && !onLine(chord, k, byId, level)) return 'route';
      }
      wires.push(chord);
    } else if (moved.has(a.owner)) wires.push({ ...w, points: w.points.map(p => slid(p, axis, delta)) });
    else wires.push(w);
  }
  const turned = new Set(pins.filter(p => p.side !== was.get(p.id)!.side).map(p => p.owner));
  const items = d.items.map(b => {
    const next = moved.has(b.id) ? { ...slid(b, axis, delta), titleBox: slid(b.titleBox, axis, delta) } : b;
    return b.kind === 'node' && turned.has(b.id) ? { ...next, titleBox: seatedName(next, pins) } : next;
  });
  return { ...d, items, pins, links: wires };
}

/** Only a node moving relative to its siblings can break their row or column.
 * A frame carries all its members together. Use the level tolerance of direct lines. */
function brokenPairs(d: Drawing, { block, delta }: Move, axis: Axis) {
  if (block?.kind !== 'node') return 0;
  let pairs = 0;
  for (const b of d.items) {
    if (b === block || b.kind !== 'node' || b.parent !== block.parent) continue;
    const gap = center(block)[axis] - center(b)[axis];
    if (Math.abs(gap) < level && Math.abs(gap + delta) >= level) pairs++;
  }
  return pairs;
}

/** Only the moved block changes the distances to its parent and siblings.
 * Keep the placer's pad and gap outside the margins, or any tighter existing gap. */
function normalRoom(d: Drawing, block: Body, axis: Axis, delta: number) {
  const next = slid(block, axis, delta), span = axis === 'x' ? 'w' : 'h';
  for (const b of d.items) {
    if (b.id === block.parent) {
      const gap = delta < 0 ? next[axis] - b[axis] : b[axis] + b[span] - next[axis] - next[span];
      if (gap < PAD + block.margin) return false;
    }
    if (b !== block && b.parent === block.parent &&
      separation(next, b) < Math.min(separation(block, b), GAP + block.margin + b.margin)) return false;
  }
  return true;
}

/** The block and the frame seats identify the move even if two chains move
 * the same body. Equal keys produce the same geometry. */
function key(d: Drawing, chain: Chain, { block, target, delta }: Move) {
  const seats = d.pins.filter(p => chain.frames.has(p.id)).sort((a, b) => a.x - b.x || a.y - b.y);
  return [block ? 1 : 0, ...[block ?? seats[0]!, ...seats].flatMap(b => [b.x, b.y, b.w, b.h]),
    chain.axis === 'x' ? 0 : 1, target, delta];
}

/** All unfinished chains compete together. Each winning copy straightens one and
 * can level another at the same time. A level wire stays level, so no chain returns.
 * Prefer intact rows and columns, then ordinary rank. Break ties by fewer lost
 * level pairs, then the shorter row-breaking slide, then move geometry. */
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
    const holds = round.previous && heldPlaces(round.previous, leader.drawing);
    const accepted: { candidate: Candidate; breaks: number; key: number[] }[] = [];
    for (const chain of pending) {
      const plans = moves(net, leader, chain);
      if (!plans) { work.tried++; refuse('seat'); continue; }
      for (const move of plans) {
        work.tried++;
        if (Math.abs(move.delta) > move.limit) { refuse('distance'); continue; }
        const raw = build(leader.drawing, chain, move);
        if (typeof raw === 'string') { refuse(raw); continue; }
        if (holds && !holds(raw)) { refuse('stability'); continue; }
        const checked = checkPassage(round, raw, chain);
        if (typeof checked === 'string') { refuse(checked); continue; }
        const breaks = brokenPairs(leader.drawing, move, chain.axis);
        if (breaks && !normalRoom(leader.drawing, move.block!, chain.axis, move.delta)) { refuse('rowGap'); continue; }
        const { alsoFoundBy: _, ...kept } = base;
        accepted.push({ breaks, key: [breaks, breaks ? Math.abs(move.delta) : 0, ...key(leader.drawing, chain, move)],
          candidate: { ...kept, ...checked, revisions: [...(base.revisions ?? []), 'passage-align'] } });
        work.accepted++;
      }
    }
    if (!accepted.length) break;
    const intact = accepted.filter(c => !c.breaks);
    const ranked = (intact.length ? intact : accepted).sort((a, b) => compareKeys(a.key, b.key));
    leader = alignmentWinner(ranked.map(c => c.candidate), base, previous);
    const pins = new Map(leader.drawing.pins.map(p => [p.id, p]));
    for (let i = pending.length - 1; i >= 0; i--) {
      const c = pending[i]!;
      if (leader.drawing.links.every(w => !c.links.has(w.id) || onLine(w, c.axis, pins))) {
        pending.splice(i, 1);
        work.straightened++;
      }
    }
  }
  return leader === base ? { work } : { candidate: leader, work };
}

/** A previously straightened chain has a straight wire at a named frame port.
 * The reference is only a hint to check for a fixed point, never a source of geometry. */
export function hasStraightPassageEnd(net: Network, previous: Drawing) {
  const ends = frameEnds(net.items);
  const named = new Set(net.pins.filter(p => p.kind === 'named' && p.active && !p.fan && ends.onFrame(p)).map(p => p.id));
  if (!named.size) return false;
  const pins = new Map(previous.pins.map(p => [p.id, p]));
  return previous.links.some(w => (named.has(w.from) || named.has(w.to)) && (onLine(w, 'x', pins) || onLine(w, 'y', pins)));
}
