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
 * lands says nothing about its node, so a node pill has a place in another cell only while it touches a side of its node.
 * `on` is the side to measure along when it is known; else it is the nearest one. */
export function pillPlace(cells: Map<string, DrawioCell>, owner: string, key: string, frame: boolean, on?: Side) {
  const box = absoluteBox(cells, owner), pill = absoluteBox(cells, key);
  if (!box || !pill) return undefined;
  const x = pill.x + pill.w / 2, y = pill.y + pill.h / 2;
  if (!Number.isFinite(x + y + pill.w + pill.h)) return undefined;
  const nearest = sideOf(box, [x, y]), side = on ?? nearest.side, cell = cells.get(key)!, relative = cell.geometry!.relative;
  const touching = frame || !relative || touches(box, pill);
  if (cell.parent !== owner && !touching) return undefined;
  const along = horizontal(side) ? x - box.x : y - box.y;
  const length = horizontal(side) ? box.w : box.h;
  const rel: Point = frame ? [x - box.x, y - box.y] : [pill.x - box.x, pill.y - box.y];
  return { side, off: nearest.off, along, length, rel, touching, relative, same: relative ? SAME_RELATIVE : SAME };
}
export type PillPlace = NonNullable<ReturnType<typeof pillPlace>>;

/** What a person did with a pill: its place on its edited owner, if the person dragged it there, and if it is then in a slot
 * that the new port list keeps. The reading of the ports decides that once, and the final comparison reads it from here. */
export interface PillEdit { place: PillPlace; dragged: boolean; slotted: boolean }

/** A relative pill follows its owner when a person moves or resizes that. So the place to measure from is where the exported
 * fraction and offset put it on the edited owner. The centre is the place of a frame pill. A new size of a node pill keeps one
 * of its edges, or its centre, and a drag moves them all. An absolute pill, of an older file, stays at its px in the owner. */
function draggedPill(reference: Map<string, DrawioCell>, edited: Map<string, DrawioCell>, owner: string, key: string, place: PillPlace, frame: boolean): boolean {
  const { geometry } = reference.get(key)!;
  if (!geometry!.relative) return pillPlace(reference, owner, key, frame)!.rel.some((v, i) => Math.abs(v - place.rel[i]!) > place.same);
  const box = absoluteBox(edited, owner)!, pill = absoluteBox(edited, key)!, { x, y, w, h, offset } = geometry!;
  const moved = (was: number, size: number, now: number, length: number) => (frame ? [0.5] : [0, 0.5, 1]).every(part => Math.abs(was + part * size - now - part * length) > place.same);
  return moved(box.x + x * box.w + offset[0], w, pill.x, pill.w) || moved(box.y + y * box.h + offset[1], h, pill.y, pill.h);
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

interface Place extends PillPlace { slot: ResolvedPortSlot; dragged: boolean }

/** The slots of one side after the edit: a port, or a gap (undefined). `slotted` says that each port that came or moved is in a slot
 * of the exported side. */
interface SideList { slots: (ResolvedPortSlot | undefined)[]; slotted: boolean }

/** The list is read again only for a port that a person dragged on this side, or that came to it. On a side with no such port,
 * and with each of its ports, the exported list stays as it is, also when a new size of the owner makes two ports cross.
 * A port that is here without an accepted place (`missing`) keeps its slot, as each port that nobody touched does, and its
 * exported place counts for the order. */
function readSide(side: Side, template: ResolvedPortSlot[], places: Place[], missing: Place[], frame: boolean, geometry: Geometry, before: (a: Place, b: Place) => boolean): SideList {
  const placeOf = new Map([...places, ...missing].map(p => [p.slot, p]));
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

  const inSlots = frame ? frameSlots(template, fixed, movers, geometry, crossed) : undefined;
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
  return { slots: betweenFixed(template, order, fixed, placeOf), slotted: false };
}

const trimmed = (slots: (ResolvedPortSlot | undefined)[]) => { const used = slots.flatMap((s, i) => s ? [i] : []); return used.length ? slots.slice(used[0], used.at(-1)! + 1) : []; };

/** A gap has no cell. On a frame the geometry records the place of each slot, gaps included. A port that nobody touched keeps its
 * slot. A port that came or moved takes a free slot at its place, and the free slots that are left are gaps. On a side of another
 * length a slot holds on to its corner or the middle, as the relative pill in it does, so two slots can come to one place: then
 * the port takes the one that agrees with the order on the drawing. */
function frameSlots(template: ResolvedPortSlot[], fixed: ResolvedPortSlot[], movers: Place[], geometry: Geometry, crossed: (p: Place, list: (ResolvedPortSlot | undefined)[], at: number) => number) {
  const first = template[0];
  if (first?.group === undefined) return undefined;
  const frame = geometry.groups.find(g => g.id === first.group)!.box;
  const [start, size] = horizontal(first.side) ? [frame.x, frame.w] : [frame.y, frame.h];
  const slots = template.map(s => fixed.includes(s) ? s : undefined);
  for (const mover of movers) {
    const { slot, along, length, relative, same } = mover;
    const [best] = template.flatMap((s, i) => {
      const at = geometry.fixedPoints?.[`group:${s.group}:${s.side}:${s.point}`];
      if (at === undefined || slots[i]) return [];
      const off = Math.abs((relative ? alongAfter(at - start, size, length) : at - start) - along);
      return off <= same ? [{ i, off, wrong: crossed(mover, slots, i) }] : [];
    }).sort((a, b) => a.wrong - b.wrong || a.off - b.off);
    if (!best) return undefined;
    slots[best.i] = slot;
  }
  return slots;
}

/** Ports came to the side or left it, and one has no slot of its own. The gaps between two ports that nobody touched stay. A port
 * that came between them takes the nearest of these gaps. The other gaps go with the ports beside them. */
function betweenFixed(template: ResolvedPortSlot[], order: ResolvedPortSlot[], fixed: ResolvedPortSlot[], placeOf: Map<ResolvedPortSlot, Place>) {
  const out: (ResolvedPortSlot | undefined)[] = [];
  let last: ResolvedPortSlot | undefined, came: ResolvedPortSlot[] = [];
  const flush = (next?: ResolvedPortSlot) => {
    const gaps = last && next ? template.slice(template.indexOf(last) + 1, template.indexOf(next)).filter(s => !s.port).length : 0;
    const from = last && placeOf.get(last)?.along, to = next && placeOf.get(next)?.along;
    const run: (ResolvedPortSlot | undefined)[] = came.length < gaps ? Array.from({ length: gaps }, () => undefined) : came;
    let free = 0;
    if (run !== came) came.forEach((slot, k) => {
      const part = from === undefined || to === undefined || to <= from ? 0 : (placeOf.get(slot)!.along - from) / (to - from);
      const at = Math.min(Math.max(Math.round(part * (gaps + 1)) - 1, free), gaps - came.length + k);
      run[at] = slot;
      free = at + 1;
    });
    out.push(...run);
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
    const seen: Place[] = [], missing: Place[] = [];
    /** Where the exported place of a port is on its edited owner. */
    const keep = (slot: ResolvedPortSlot) => {
      const key = `pg:port:${slot.point}`, was = pillPlace(reference, id, key, frame, slot.side)!, box = absoluteBox(edited, id);
      const length = box && was.relative ? horizontal(slot.side) ? box.w : box.h : was.length;
      missing.push({ ...was, side: slot.side, along: alongAfter(was.along, was.length, length), length, slot, dragged: false });
    };
    for (const slot of own) {
      if (!slot.port) continue;
      const key = `pg:port:${slot.point}`, cell = edited.get(key);
      // The parent sets the coordinate origin only. Never transfer a port
      // to another owner based on a drag, an edited binding or a copy.
      const group = frame ? cell?.attrs['pg-group'] : undefined;
      if (frame && (group !== id || cell?.attrs['pg-node'] !== undefined)) { keep(slot); continue; }
      const place = pillPlace(edited, group ?? id, key, frame);
      if (!place) {
        // A relative pill in another cell has a place there: it jumped, and the comparison names its parent.
        if (frame ? cell : cell && !readable(cell)) reports.push(`port ${key}: missing geometry for the port or its ${frame ? 'frame' : 'node'} ${id}`);
        keep(slot);
        continue;
      }
      const dragged = draggedPill(reference, edited, id, key, place, frame), { off, along, length, same, relative } = place;
      if (dragged) {
        const reason = frame ? off > same ? 'the centre is off the frame line' : along <= same || along >= length - same ? 'the centre is at or beyond a frame corner' : undefined
          : place.touching ? undefined : 'the port is off the sides of its node';
        if (reason) {
          reports.push(`port ${key}: ${reason} in drawio, so the port keeps its carried side ${slot.side}`);
          keep(slot);
          continue;
        }
      }
      // A pill that a person did not drag keeps its side. An absolute pill of an older file does not follow a new size of its
      // owner, so its exported place counts.
      const counted = dragged ? place : pillPlace(relative ? edited : reference, id, key, frame, slot.side)!;
      pillEdits.set(key, { place: counted, dragged, slotted: false });
      seen.push({ ...counted, slot, dragged });
    }
    const result: ResolvedPortSlot[] = [];
    for (const side of SIDES) {
      const template = own.filter(s => s.side === side).sort((a, b) => a.order - b.order);
      // At a tie keep the carried order (also for coincident node pills).
      const before = (a: Place, b: Place) => (a.along - b.along || own.indexOf(a.slot) - own.indexOf(b.slot)) < 0;
      const places = seen.filter(s => s.side === side).sort((a, b) => before(a, b) ? -1 : 1);
      if (!places.length && !missing.some(p => p.side === side)) continue;
      const { slots, slotted } = readSide(side, template, places, missing.filter(p => p.side === side), frame, geometry, before);
      if (slotted) for (const { slot } of places) pillEdits.get(`pg:port:${slot.point}`)!.slotted = true;
      const align = template.some(s => s.align) ? { align: true as const } : {};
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
