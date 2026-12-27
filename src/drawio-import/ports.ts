import type { Endpoint } from '../schema.js';
import type { Geometry } from '../geometry/types.js';
import { portSlotOwner, SIDES } from '../layout-file/types.js';
import type { ResolvedLayout, ResolvedPortSlot, Side } from '../layout-file/types.js';
import { absoluteBox } from './model.js';
import type { Box, DrawioCell, Point } from './model.js';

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
  const { side, off } = sideOf(box, [x, y]), cell = cells.get(key)!, relative = cell.geometry!.relative;
  if (!frame && relative && cell.parent !== owner && !touches(box, pill)) return undefined;
  const along = horizontal(side) ? x - box.x : y - box.y;
  const length = horizontal(side) ? box.w : box.h;
  const rel: Point = frame ? [x - box.x, y - box.y] : [pill.x - box.x, pill.y - box.y];
  return { side, off, along, length, rel, same: relative ? SAME_RELATIVE : SAME };
}

/** A relative pill that a person did not drag: its centre has the same fraction and offset in the same owner, whose size can be
 * another. */
function stays(before: DrawioCell, now: DrawioCell): boolean {
  const a = before.geometry!, b = now.geometry!, same = (v: number, w: number) => Math.abs(v - w) <= SAME_RELATIVE;
  return a.relative && b.relative && now.parent === before.parent && a.x === b.x && a.y === b.y
    && same(a.offset[0] + a.w / 2, b.offset[0] + b.w / 2) && same(a.offset[1] + a.h / 2, b.offset[1] + b.h / 2);
}

/** The side of its owner on which a link end is. A line can leave a node pill through any edge of the pill, so there the side
 * is that of the pill on its node, and not the edge at the pin. */
export function endSide(cells: Map<string, DrawioCell>, end: Endpoint, anchor: string, at: Point) {
  const pill = 'node' in end && anchor !== end.node ? pillPlace(cells, end.node, anchor, false) : undefined;
  return pill ? { side: pill.side, off: 0 } : sideOf(absoluteBox(cells, anchor)!, at);
}

/** A pill lies over a part of the outline of its owner: it meets the box and is not wholly inside it. */
function touches(box: Box, pill: Box) {
  const meets = (inset: number) => pill.x < box.x + box.w - inset && pill.x + pill.w > box.x + inset && pill.y < box.y + box.h - inset && pill.y + pill.h > box.y + inset;
  const inside = pill.x > box.x && pill.x + pill.w < box.x + box.w && pill.y > box.y && pill.y + pill.h < box.y + box.h;
  return meets(0) && !inside;
}

export type PillPlace = NonNullable<ReturnType<typeof pillPlace>>;

interface Place { slot: ResolvedPortSlot; side: Side; along: number; same: number }

/** A gap has no cell. On a frame the geometry records all slot positions,
 * gaps included. If each pill lands on a distinct old slot, the empty
 * interior slots give the new gaps. The layout has no leading or trailing gap. */
function frameSlots(template: ResolvedPortSlot[], places: Place[], geometry: Geometry) {
  const first = template[0];
  if (first?.group === undefined || !places.length) return undefined;
  const frame = geometry.groups.find(g => g.id === first.group)!.box;
  const start = horizontal(first.side) ? frame.x : frame.y;
  const used = new Map<number, ResolvedPortSlot>();
  for (const { slot, along, same } of places) {
    const index = template.findIndex(s => {
      const at = geometry.fixedPoints?.[`group:${s.group}:${s.side}:${s.point}`];
      return at !== undefined && Math.abs(at - start - along) <= same;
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
  const framePlaces = new Map<string, PillPlace>();
  if (!original.ports) return { ports: undefined, changed, reports, framePlaces };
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
        if (frame && cell) reports.push(`port ${key}: missing geometry for the port or its frame ${id}`);
        missing.push(slot);
        continue;
      }
      const { side, off, along, length, same } = place;
      if (frame) {
        // recursiveResize=0 leaves children at their old coordinates, and a relative pill keeps its fraction of the frame.
        // Only a drag of the centre relative to the frame edits the port.
        const before = pillPlace(reference, id, key, true)!;
        if (stays(reference.get(key)!, cell!) || before.rel.every((v, i) => Math.abs(v - place.rel[i]!) <= same)) {
          framePlaces.set(key, before);
          seen.push({ slot, side: slot.side, along: before.along, same });
          continue;
        }
        if (!Number.isFinite(along + off) || off > same || along <= same || along >= length - same) {
          const reason = off > same ? 'off the frame line' : 'at or beyond a frame corner';
          reports.push(`port ${key}: the centre is ${reason} in drawio, so the port keeps its carried side ${slot.side}`);
          missing.push(slot);
          continue;
        }
        framePlaces.set(key, place);
      }
      seen.push({ slot, side, along, same });
    }
    const result: ResolvedPortSlot[] = [];
    for (const side of SIDES) {
      const template = own.filter(s => s.side === side).sort((a, b) => a.order - b.order);
      const carried = template.filter(s => s.port);
      // At a tie keep the carried order (also for coincident node pills).
      const places = seen.filter(s => s.side === side).sort((a, b) => a.along - b.along || own.indexOf(a.slot) - own.indexOf(b.slot));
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
      const slots = measured ?? (carried.length === list.length ? template.map(s => s.port ? list.shift()! : undefined) : list);
      slots.forEach((s, i) => result.push(s
        ? { ...owner, side, order: i + 1, point: s.point, port: s.port, ...align }
        : { ...owner, side, order: i + 1, point: `${id}:gap:${side}:${i + 1}`, ...align }));
    }
    const same = result.length === own.length && result.every(s => own.some(t => t.point === s.point && t.side === s.side && t.order === s.order));
    if (!same) changed.add(id);
    out.push(...(same ? own : result));
  }
  return { ports: out, changed, reports, framePlaces };
}
