import type { Endpoint } from '../schema.js';
import type { Geometry } from '../geometry/types.js';
import { portSlotOwner, SIDES } from '../layout-file/types.js';
import type { ResolvedLayout, ResolvedPortSlot, Side } from '../layout-file/types.js';
import { absoluteBox } from './model.js';
import type { Box, DrawioCell, Point } from './model.js';
import { alongAfter } from '../render/drawio-cells.js';

/** In px, a centre within half a pixel of the frame line or a measured slot
 * still occupies it after draw.io rounds the coordinates. */
const SAME = 0.5;
/** In px, the same for a relative cell: draw.io writes its offset in whole px after each move, which adds up to 0.5. */
const SAME_RELATIVE = 1;
const horizontal = (side: Side) => side === 'N' || side === 'S';

export function sideOf(box: Box, p: Point): { side: Side; off: number } {
  const d: [Side, number][] = [['N', Math.abs(p[1] - box.y)], ['E', Math.abs(p[0] - box.x - box.w)], ['S', Math.abs(p[1] - box.y - box.h)], ['W', Math.abs(p[0] - box.x)]];
  const [side, off] = d.reduce((m, e) => e[1] < m[1] ? e : m);
  return { side, off };
}

/** Measure a pill in its owner's coordinates, independently of the XML parent. `same` is how near in px two places are one.
 * A relative pill that a person drops in another cell jumps, because draw.io then takes its fraction of that cell. Where it
 * lands says nothing about its node, so a node pill has a place in another cell only while it touches a side of its node. */
export function pillPlace(cells: Map<string, DrawioCell>, owner: string, key: string, frame: boolean) {
  const box = absoluteBox(cells, owner), pill = absoluteBox(cells, key);
  if (!box || !pill) return undefined;
  const x = pill.x + pill.w / 2, y = pill.y + pill.h / 2;
  if (!Number.isFinite(x + y + pill.w + pill.h)) return undefined;
  const { side, off } = sideOf(box, [x, y]), cell = cells.get(key)!, relative = cell.geometry!.relative;
  const touching = frame || !relative || touches(box, pill);
  if (cell.parent !== owner && !touching) return undefined;
  const along = horizontal(side) ? x - box.x : y - box.y;
  const length = horizontal(side) ? box.w : box.h;
  return { side, off, along, length, touching, relative, same: relative ? SAME_RELATIVE : SAME };
}
export type PillPlace = NonNullable<ReturnType<typeof pillPlace>>;

/** What a person did with a pill: its place on its edited owner, if the person dragged it there, and if it is then in a slot
 * that the new port list keeps. The reading of the ports decides that once, and the final comparison reads it from here. */
export interface PillEdit { place: PillPlace; dragged: boolean; slotted: boolean }

/** Where each exported slot of one side is now, in px along that side of the edited owner, gaps included. This is the only place
 * that knows it. The geometry has the place of each slot of a frame and of a side with `align`; the slots of another side are
 * at even distances. A relative pill holds on to the nearer corner of its side or to the middle when a person changes the size
 * of the owner, and a gap has the place that a pill in it would have. An absolute pill, of an older file, stays at its px. */
function slotPlaces(template: ResolvedPortSlot[], geometry: Geometry, reference: Map<string, DrawioCell>, edited: Map<string, DrawioCell>): SlotPlace[] {
  const port = template.find(s => s.port);
  if (!port) return [];
  const { kind, id } = portSlotOwner(port), { side } = port, axis = horizontal(side) ? 0 : 1;
  const box = (kind === 'node' ? geometry.nodes : geometry.groups).find(o => o.id === id)!.box, now = absoluteBox(edited, id);
  const [start, size] = axis ? [box.y, box.h] : [box.x, box.w];
  const pitch = (geometry.ports!.find(p => p.id === port.point)!.at[axis] - start) / port.order;
  const { relative } = reference.get(`pg:port:${port.point}`)!.geometry!;
  const length = now && relative ? axis ? now.h : now.w : size;
  return template.map(slot => {
    const at = (geometry.fixedPoints?.[`${kind}:${id}:${side}:${slot.point}`] ?? start + pitch * slot.order) - start;
    return { slot, side, off: 0, along: relative ? alongAfter(at, size, length) : at, length, touching: true, relative, same: relative ? SAME_RELATIVE : SAME };
  });
}
interface SlotPlace extends PillPlace { slot: ResolvedPortSlot }

/** A person dragged a pill when it is not in its slot. The centre is the place of a frame pill. A new size of a relative node pill
 * keeps one of its edges, or its centre, and a drag moves them all. An absolute node pill compares by its corner. */
function draggedPill(reference: Map<string, DrawioCell>, edited: Map<string, DrawioCell>, owner: string, key: string, slot: SlotPlace, frame: boolean): boolean {
  const { side, along, relative, same } = slot, box = absoluteBox(edited, owner)!, pill = absoluteBox(edited, key)!, { w, h } = reference.get(key)!.geometry!;
  const drawn = relative ? box : absoluteBox(reference, owner)!, line = side === 'E' ? drawn.w : side === 'S' ? drawn.h : 0;
  const [x, y] = horizontal(side) ? [along, line] : [line, along], parts = frame ? [0] : relative ? [-0.5, 0, 0.5] : [-0.5];
  const moved = (was: number, size: number, now: number, length: number) => parts.every(part => Math.abs(was + part * size - now - (part + 0.5) * length) > same);
  return moved(x, w, pill.x - box.x, pill.w) || moved(y, h, pill.y - box.y, pill.h);
}

/** The side of its owner on which a link end is. A line can leave a node pill through any edge of the pill, so there the side
 * is that of the pill on its node, and not the edge at the pin. */
export function endSide(cells: Map<string, DrawioCell>, end: Endpoint, anchor: string, at: Point) {
  const pill = 'node' in end && anchor !== end.node ? pillPlace(cells, end.node, anchor, false) : undefined;
  return pill ? { side: pill.side, off: 0 } : sideOf(absoluteBox(cells, anchor)!, at);
}

const readable = ({ geometry: g }: DrawioCell) => g !== undefined && [g.x, g.y, g.w, g.h, ...g.offset].every(Number.isFinite);

/** A pill lies over a part of the outline of its owner: it meets the box and is not wholly inside it. */
function touches(box: Box, pill: Box) {
  const meets = (inset: number) => pill.x < box.x + box.w - inset && pill.x + pill.w > box.x + inset && pill.y < box.y + box.h - inset && pill.y + pill.h > box.y + inset;
  const inside = pill.x > box.x && pill.x + pill.w < box.x + box.w && pill.y > box.y && pill.y + pill.h < box.y + box.h;
  return meets(0) && !inside;
}

interface Place extends SlotPlace { dragged: boolean }

/** The slots of one side after the edit: a port, or a gap (undefined). `slotted` says that each port that came or moved is in a slot
 * of the exported side. */
interface SideList { slots: (ResolvedPortSlot | undefined)[]; slotted: boolean }

/** The list is read again only for a port that a person dragged on this side, or that came to it. On a side with no such port,
 * and with each of its ports, the exported list stays as it is, also when a new size of the owner makes two ports cross.
 * Each other port keeps its slot, also one without an accepted place. */
function readSide(side: Side, exported: SlotPlace[], places: Place[], frame: boolean, before: (a: Place, b: Place) => boolean): SideList {
  const template = exported.map(p => p.slot), placeOf = new Map(places.map(p => [p.slot, p]));
  const movers = places.filter(p => p.dragged || p.slot.side !== side);
  const kept = template.filter(s => placeOf.has(s));
  const complete = kept.length === template.filter(s => s.port).length;
  if (!movers.length && complete) return { slots: template, slotted: false };
  const fixed = kept.filter(s => !movers.some(p => p.slot === s));
  /** How many ports of `list` are on the wrong side of a port that goes in before index `at`. */
  const crossed = (p: Place, list: (ResolvedPortSlot | undefined)[], at: number) => list.filter((s, i) => {
    const other = s && placeOf.get(s);
    return other && (i < at ? before(p, other) : before(other, p));
  }).length;

  const inSlots = frame ? takenSlots(exported, fixed, movers, crossed) : undefined;
  if (inSlots) {
    // The layout has no gap at the start or the end of a list. Without these the list has other places.
    const slots = trimmed(inSlots);
    return { slots, slotted: slots.length === inSlots.length };
  }
  const order = [...fixed];
  for (const p of movers) {
    const cost = Array.from({ length: order.length + 1 }, (_, at) => crossed(p, order, at));
    order.splice(cost.lastIndexOf(Math.min(...cost)), 0, p.slot);
  }
  // The same ports in another order: the gaps stay at their indices.
  if (complete && !movers.some(p => p.slot.side !== side)) return { slots: template.map(s => s.port ? order.shift()! : undefined), slotted: false };
  return { slots: betweenFixed(exported, order, fixed, placeOf), slotted: false };
}

const trimmed = (slots: (ResolvedPortSlot | undefined)[]) => { const used = slots.flatMap((s, i) => s ? [i] : []); return used.length ? slots.slice(used[0], used.at(-1)! + 1) : []; };

/** A port that nobody touched keeps its slot. A port that came or moved takes a free slot at its place, and the free slots that are
 * left are gaps. On a side of another length two slots can come to one place: then the port takes the one that agrees with the
 * order on the drawing. */
function takenSlots(exported: SlotPlace[], fixed: ResolvedPortSlot[], movers: Place[], crossed: (p: Place, list: (ResolvedPortSlot | undefined)[], at: number) => number) {
  const slots = exported.map(({ slot }) => fixed.includes(slot) ? slot : undefined);
  for (const mover of movers) {
    const [best] = exported.flatMap(({ along }, i) => {
      const off = Math.abs(along - mover.along);
      return !slots[i] && off <= mover.same ? [{ i, off, wrong: crossed(mover, slots, i) }] : [];
    }).sort((a, b) => a.wrong - b.wrong || a.off - b.off);
    if (!best) return undefined;
    slots[best.i] = mover.slot;
  }
  return slots;
}

/** Ports came to the side or left it, and one has no slot of its own. The gaps between two ports that nobody touched stay. Ports
 * that came between them take the nearest of these gaps. The other gaps go with the ports beside them. */
function betweenFixed(exported: SlotPlace[], order: ResolvedPortSlot[], fixed: ResolvedPortSlot[], placeOf: Map<ResolvedPortSlot, Place>) {
  const out: (ResolvedPortSlot | undefined)[] = [], index = (slot: ResolvedPortSlot) => exported.findIndex(p => p.slot === slot);
  let last: ResolvedPortSlot | undefined, came: ResolvedPortSlot[] = [];
  const flush = (next?: ResolvedPortSlot) => {
    const gaps = last && next ? exported.slice(index(last) + 1, index(next)).filter(p => !p.slot.port) : [];
    if (came.length < gaps.length) {
      const taken = nearest(gaps.map(p => p.along), came.map(slot => placeOf.get(slot)!.along));
      out.push(...gaps.map((_, i) => came[taken.indexOf(i)]));
    } else out.push(...came);
    came = [];
  };
  for (const slot of order) {
    if (!fixed.includes(slot)) { came.push(slot); continue; }
    flush(slot);
    out.push(slot);
    last = slot;
  }
  flush();
  return out;
}

/** The indices of the gaps that the ports at the places `at` take: another gap for each port, in the order of the ports, with the
 * smallest sum of the distances. There are more gaps than ports. */
function nearest(gaps: number[], at: number[]): number[] {
  // best[n]: the choice for the ports so far among the first n gaps.
  let best = Array.from({ length: gaps.length + 1 }, () => ({ far: 0, taken: [] as number[] }));
  for (const place of at) {
    const next = [{ far: Infinity, taken: [] as number[] }];
    gaps.forEach((gap, i) => {
      const far = best[i]!.far + Math.abs(gap - place);
      next.push(far < next[i]!.far ? { far, taken: [...best[i]!.taken, i] } : next[i]!);
    });
    best = next;
  }
  return best.at(-1)!.taken;
}

/** Read the port list of each declared owner. The comparison reports changes
 * of parent, binding data, text and missing or extra cells independently. */
export function readPorts(original: ResolvedLayout, geometry: Geometry, reference: Map<string, DrawioCell>, edited: Map<string, DrawioCell>) {
  const changed = new Set<string>(), reports: string[] = [];
  const pillEdits = new Map<string, PillEdit>();
  if (!original.ports) return { ports: undefined, changed, reports, pillEdits };
  const out: ResolvedPortSlot[] = [];
  for (const { id } of [...original.nodes, ...original.groups]) {
    const own = original.ports.filter(s => portSlotOwner(s).id === id);
    if (!own.length) continue;
    const frame = own[0]!.group !== undefined;
    const owner = frame ? { group: id } : { node: id };
    const exported = new Map(SIDES.map(side => [side, slotPlaces(own.filter(s => s.side === side).sort((a, b) => a.order - b.order), geometry, reference, edited)]));
    const seen: Place[] = [];
    for (const slot of own) {
      if (!slot.port) continue;
      const key = `pg:port:${slot.point}`, cell = edited.get(key);
      const kept = { ...exported.get(slot.side)!.find(p => p.slot === slot)!, dragged: false };
      // The parent sets the coordinate origin only. Never transfer a port
      // to another owner based on a drag, an edited binding or a copy.
      const group = frame ? cell?.attrs['pg-group'] : undefined;
      if (frame && (group !== id || cell?.attrs['pg-node'] !== undefined)) { seen.push(kept); continue; }
      const place = pillPlace(edited, group ?? id, key, frame);
      if (!place) {
        // A relative pill in another cell has a place there: it jumped, and the comparison names its parent.
        if (frame ? cell : cell && !readable(cell)) reports.push(`port ${key}: missing geometry for the port or its ${frame ? 'frame' : 'node'} ${id}`);
        seen.push(kept);
        continue;
      }
      const dragged = draggedPill(reference, edited, id, key, kept, frame), { off, along, length, same } = place;
      if (dragged) {
        const reason = frame ? off > same ? 'the centre is off the frame line' : along <= same || along >= length - same ? 'the centre is at or beyond a frame corner' : undefined
          : place.touching ? undefined : 'the port is off the sides of its node';
        if (reason) {
          reports.push(`port ${key}: ${reason} in drawio, so the port keeps its carried side ${slot.side}`);
          seen.push(kept);
          continue;
        }
      }
      const counted = dragged ? { ...place, slot, dragged } : kept;
      pillEdits.set(key, { place: counted, dragged, slotted: false });
      seen.push(counted);
    }
    const result: ResolvedPortSlot[] = [];
    for (const side of SIDES) {
      // At a tie keep the carried order (also for coincident node pills).
      const before = (a: Place, b: Place) => (a.along - b.along || own.indexOf(a.slot) - own.indexOf(b.slot)) < 0;
      const places = seen.filter(s => s.side === side).sort((a, b) => before(a, b) ? -1 : 1);
      if (!places.length) continue;
      const { slots, slotted } = readSide(side, exported.get(side)!, places, frame, before);
      if (slotted) for (const { slot, dragged } of places) if (dragged) pillEdits.get(`pg:port:${slot.point}`)!.slotted = true;
      const align = exported.get(side)!.some(p => p.slot.align) ? { align: true as const } : {};
      slots.forEach((s, i) => result.push(s
        ? { ...owner, side, order: i + 1, point: s.point, port: s.port, ...align }
        : { ...owner, side, order: i + 1, point: `${id}:gap:${side}:${i + 1}`, ...align }));
    }
    const same = result.length === own.length && result.every(s => own.some(t => t.point === s.point && t.side === s.side && t.order === s.order));
    if (!same) changed.add(id);
    out.push(...(same ? own : result));
  }
  return { ports: out, changed, reports, pillEdits };
}
