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

/** A gap has no cell. On a frame the geometry records all slot positions,
 * gaps included. If each pill lands on a distinct old slot, the empty
 * interior slots give the new gaps. The layout has no leading or trailing gap.
 * On a side of another length a slot holds on to its corner or the middle, as the relative pill in it does. */
function frameSlots(template: ResolvedPortSlot[], places: Place[], geometry: Geometry) {
  const first = template[0];
  if (first?.group === undefined || !places.length) return undefined;
  const frame = geometry.groups.find(g => g.id === first.group)!.box;
  const [start, size] = horizontal(first.side) ? [frame.x, frame.w] : [frame.y, frame.h];
  const used = new Map<number, ResolvedPortSlot>();
  for (const { slot, along, length, relative, same } of places) {
    const index = template.findIndex(s => {
      const at = geometry.fixedPoints?.[`group:${s.group}:${s.side}:${s.point}`];
      return at !== undefined && Math.abs((relative ? alongAfter(at - start, size, length) : at - start) - along) <= same;
    });
    if (index < 0 || used.has(index)) return undefined;
    used.set(index, slot);
  }
  const slots = template.map((_, i) => used.get(i));
  const firstUsed = slots.findIndex(Boolean);
  while (slots.length && !slots.at(-1)) slots.pop();
  return slots.slice(firstUsed);
}

/** Read the port list of each declared owner. A missing pill keeps its
 * place after its last surviving predecessor. The comparison reports changes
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
    const seen: Place[] = [], missing: ResolvedPortSlot[] = [];
    for (const slot of own) {
      if (!slot.port) continue;
      const key = `pg:port:${slot.point}`, cell = edited.get(key);
      // The parent sets the coordinate origin only. Never transfer a port
      // to another owner based on a drag, an edited binding or a copy.
      const group = frame ? cell?.attrs['pg-group'] : undefined;
      if (frame && (group !== id || cell?.attrs['pg-node'] !== undefined)) { missing.push(slot); continue; }
      const place = pillPlace(edited, group ?? id, key, frame);
      if (!place) {
        // A relative pill in another cell has a place there: it jumped, and the comparison names its parent.
        if (frame ? cell : cell && !readable(cell)) reports.push(`port ${key}: missing geometry for the port or its ${frame ? 'frame' : 'node'} ${id}`);
        missing.push(slot);
        continue;
      }
      const dragged = draggedPill(reference, edited, id, key, place, frame), { off, along, length, same, relative } = place;
      if (dragged) {
        const reason = frame ? off > same ? 'the centre is off the frame line' : along <= same || along >= length - same ? 'the centre is at or beyond a frame corner' : undefined
          : place.touching ? undefined : 'the port is off the sides of its node';
        if (reason) {
          reports.push(`port ${key}: ${reason} in drawio, so the port keeps its carried side ${slot.side}`);
          missing.push(slot);
          continue;
        }
      }
      // A pill that a person did not drag keeps its side. An absolute pill of an older file does not follow a new size of its
      // owner: on a frame its exported place counts, and on a node the side that is the nearest now.
      const counted = dragged || (!frame && !relative) ? place : pillPlace(relative ? edited : reference, id, key, frame, slot.side)!;
      pillEdits.set(key, { place: counted, dragged, slotted: false });
      seen.push({ ...counted, slot, dragged });
    }
    const result: ResolvedPortSlot[] = [];
    for (const side of SIDES) {
      const template = own.filter(s => s.side === side).sort((a, b) => a.order - b.order);
      const carried = template.filter(s => s.port);
      // At a tie keep the carried order (also for coincident node pills).
      const places = seen.filter(s => s.side === side).sort((a, b) => a.along - b.along || own.indexOf(a.slot) - own.indexOf(b.slot));
      // A new size of a frame is no edit of its ports, also when it makes two of them cross.
      if (frame && !places.some(p => p.dragged)) places.sort((a, b) => a.slot.order - b.slot.order);
      const list = places.map(s => s.slot);
      for (const slot of carried.filter(s => missing.includes(s))) {
        const prev = carried.slice(0, carried.indexOf(slot)).reverse().find(s => list.includes(s));
        list.splice(prev ? list.indexOf(prev) + 1 : 0, 0, slot);
      }
      if (!list.length) continue;
      const align = template.some(s => s.align) ? { align: true as const } : {};
      // Without a complete match to the measured slots, use the node rule:
      // keep the gap indices when the number of pills stays the same.
      const measured = list.length === places.length && frame ? frameSlots(template, places, geometry) : undefined;
      // Without the gaps at its ends the list has other places.
      if (measured?.length === template.length) for (const s of list) pillEdits.get(`pg:port:${s.point}`)!.slotted = true;
      const slots = measured ?? (carried.length === list.length ? template.map(s => s.port ? list.shift()! : undefined) : list);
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
