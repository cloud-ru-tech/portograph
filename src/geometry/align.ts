import type { AttachEnd, ResolvedLayout, Side } from '../layout-file/types.js';
import type { InputDocument } from '../schema.js';
import type { FramePlaces } from './frame-slots.js';
import { portSlotOwner } from '../layout-file/types.js';
import { alignableRoute } from '../layout-file/check.js';
import type { Box } from './types.js';

/** A `port-align` problem: the ports and the node, a link for the report, and the message. */
export interface AlignProblem { link: string; ids: string[]; message: string }

/**
 * Two places are the same place when they differ by at most this length (px). Only float rounding is below it, so a
 * real difference (also 1/3 px) is a conflict. Each comparison of places in this file uses it.
 */
export const ALIGN_TOLERANCE = 0.01;

const px = (v: number) => Number(v.toFixed(1));

interface Want { at: number; link: string; other: string; end: string; pin: boolean }

/**
 * The places of all points on the sides with `align` (see "Ports" in the format). It is not a search:
 *
 * - A slot has a target when it has a straight link (`alignableRoute`) to a node end or frame port whose exit
 *   faces the slot. The target is the place of that end. On a side without align, that is its even place (pinned).
 *   On another side with align (a bare node end; two slots are an error of the layout check), it is the
 *   place that this function gives that side first. Sides that wait for each other are a problem.
 * - All the targets of one slot must be the same place (within `ALIGN_TOLERANCE`), else it is a problem; the slot
 *   takes the lowest of them, and each of their ends gets that place. The result does not depend on the link order.
 * - The targets must keep the written order, and two slots `j - i` apart (gaps count) must be at least `(j - i)`
 *   pitches apart. A slot without a target is evenly between the targeted slots before and after it, or one pitch
 *   per slot from the first or the last targeted slot. Each slot must be on the box side, `room` from its ends.
 * - The other points of the side come after the slots, evenly between the last slot and the end of the side.
 * - A side without any target, and a side with a problem, keep their even places.
 *
 * Each point of an align side gets its place here, so no later step moves it.
 */
export function alignPorts(input: InputDocument, layout: ResolvedLayout, box: (node: string) => Box, count: (node: string, side: Side) => number,
  pitch: (node: string, side: Side) => number, room: (node: string, side: Side) => number, frame: Map<string, FramePlaces>) {
  const places = new Map<string, number>(), pinned = new Set<string>(), problems: AlignProblem[] = [];
  const slots = layout.ports ?? [];
  const groupIds = new Set(layout.groups.map(g => g.id));
  const key = (id: string, side: Side, point: string) => `${groupIds.has(id) ? 'group' : 'node'}:${id}:${side}:${point}`;
  const alignSides = new Set(slots.filter(s => s.align).map(s => `${portSlotOwner(s).id} ${s.side}`));
  const sides = [...new Set([...alignSides, ...frame.keys()])];
  if (!sides.length) return { places, pinned, problems };
  const horizontal = (s: Side) => s === 'N' || s === 'S';
  const range = (node: string, side: Side): [number, number] => { const b = box(node); return horizontal(side) ? [b.x, b.x + b.w] : [b.y, b.y + b.h]; };
  const even = (node: string, side: Side, order: number) => { const [lo, hi] = range(node, side); return frame.get(`${node} ${side}`)?.even[order - 1] ?? lo + order * (hi - lo) / (count(node, side) + 1); };
  const sideOf = (end: AttachEnd) => `${end.owner.id} ${end.side}`;
  // Other points of each side: link ends and bus taps that are not slots, with their order.
  const others = new Map<string, { point: string; order: number }[]>();
  const slotPoints = new Set(slots.map(s => s.point));
  for (const end of [...layout.links.flatMap(l => l.route ? [l.route.from, l.route.to] : []), ...(layout.buses ?? []).flatMap(b => b.taps)]) {
    if (slotPoints.has(end.point)) continue;
    const k = sideOf(end), list = others.get(k) ?? [];
    if (!list.some(x => x.point === end.point)) list.push({ point: end.point, order: end.order });
    others.set(k, list);
  }
  const name = (point: string) => point.replace(/#1$/, '');
  // The places of each finished side (point → place); a dependent side reads its bare ends here.
  const done = new Map<string, Map<string, number>>();
  const evenPlaces = (node: string, side: Side, own: typeof slots, rest: { point: string; order: number }[]) =>
    new Map([...own.map(s => [s.point, even(node, side, s.order)] as const), ...rest.map(x => [x.point, even(node, side, x.order)] as const)]);
  const peers = new Map<string, Want[]>(); // the ends that a finished side pins
  const waits = new Map<string, { link: string; side: string }>();

  /** Resolves one side; false when a target is on an align side that is not finished yet. */
  const resolve = (sideKey: string): boolean => {
    const [node, side] = sideKey.split(' ') as [string, Side];
    const own = slots.filter(s => portSlotOwner(s).id === node && s.side === side).sort((a, b) => a.order - b.order);
    const rest = (others.get(sideKey) ?? []).sort((a, b) => a.order - b.order);
    const tracks = frame.get(sideKey);
    if (!alignSides.has(sideKey)) {
      done.set(sideKey, evenPlaces(node, side, own, rest));
      return true;
    }
    const p = pitch(node, side), r = room(node, side), [lo, hi] = range(node, side);
    const local: AlignProblem[] = [];
    const fail = (link: string, ids: string[], message: string) => { local.push({ link, ids: [...ids, node], message }); };
    // Targets.
    const wantsOf = new Map<number, Want[]>();
    for (const [i, slot] of own.entries()) {
      if (!slot.port) continue;
      const wants: Want[] = [];
      for (const l of layout.links) {
        const route = l.route;
        if (!route || !alignableRoute(input, route)) continue;
        const [here, there] = route.from.point === slot.point && route.from.owner.id === node ? [route.from, route.to] : route.to.point === slot.point && route.to.owner.id === node ? [route.to, route.from] : [];
        if (!here || !there || here.side !== side) continue;
        const thereSide = sideOf(there);
        if (alignSides.has(thereSide)) {
          if (slotPoints.has(there.point)) continue; // two align slots: an error of the layout check
          const at = done.get(thereSide)?.get(there.point);
          if (at === undefined) { waits.set(sideKey, { link: l.id, side: thereSide }); return false; }
          wants.push({ at, link: l.id, other: there.owner.id, end: key(there.owner.id, there.side, there.point), pin: false });
        } else wants.push({ at: even(there.owner.id, there.side, there.order), link: l.id, other: there.owner.id, end: key(there.owner.id, there.side, there.point), pin: true });
      }
      if (wants.length) wantsOf.set(i, wants.sort((a, b) => a.at - b.at || (a.link < b.link ? -1 : 1)));
    }
    waits.delete(sideKey);
    const target = new Map<number, Want & { all: Want[] }>();
    for (const [i, wants] of wantsOf) {
      const first = wants[0]!, last = wants.at(-1)!;
      if (last.at - first.at > ALIGN_TOLERANCE) {
        fail(first.link, [own[i]!.point, ...wants.map(w => w.link)], `port ${name(own[i]!.point)} on side ${side} of ${node} has align, but its straight links ${wants.map(w => `${w.link} (to ${w.other} at ${px(w.at)})`).join(', ')} want different places; a port can be in line with one place only, so give one link another route, or remove align from ports.${node} ${side}`);
        continue;
      }
      target.set(i, { ...first, all: wants });
    }
    const anchors = [...target.keys()].sort((a, b) => a - b);
    // Order and pitch between the targeted slots.
    for (let n = 1; n < anchors.length; n++) {
      const i = anchors[n - 1]!, j = anchors[n]!, a = target.get(i)!, b = target.get(j)!;
      const need = (j - i) * p;
      if (b.at - a.at >= need - ALIGN_TOLERANCE) continue;
      const what = Math.abs(b.at - a.at) <= ALIGN_TOLERANCE ? 'want the same place' : b.at < a.at ? 'want places in the other order than ports.' + node + ' writes' : `want places ${px(b.at - a.at)} px apart, but ${j - i} slot${j - i === 1 ? '' : 's'} need ${px(need)} px`;
      fail(a.link, [own[i]!.point, own[j]!.point, a.link, b.link], `ports ${name(own[i]!.point)} and ${name(own[j]!.point)} on side ${side} of ${node} (align) ${what} (in line with ${a.other} at ${px(a.at)} and ${b.other} at ${px(b.at)}); change their order or remove a gap in ports.${node}, move ${a.other} or ${b.other} to another cell, or remove align`);
    }
    if (!anchors.length || local.length) {
      // No target (or a problem): the even places, fixed.
      problems.push(...local);
      done.set(sideKey, evenPlaces(node, side, own, rest));
      return true;
    }
    // Places of all slots.
    const at = own.map((_, i) => {
      if (target.has(i)) return target.get(i)!.at;
      const before = anchors.filter(a => a < i).at(-1), after = anchors.find(a => a > i);
      if (before !== undefined && after !== undefined) return target.get(before)!.at + (i - before) * (target.get(after)!.at - target.get(before)!.at) / (after - before);
      return before !== undefined ? target.get(before)!.at + (i - before) * p : target.get(after!)!.at - (after! - i) * p;
    });
    const off = own.flatMap((slot, i) => {
      // A frame gap counts for order and pitch, but has no box to keep off a channel.
      const place = at[i]!;
      const outside = tracks ? slot.port && !tracks.fits(place) : place < lo + r - ALIGN_TOLERANCE || place > hi - r + ALIGN_TOLERANCE;
      return outside ? [i] : [];
    });
    if (off.length) {
      const nearest = (i: number) => target.get(anchors.reduce((m, a) => Math.abs(a - i) < Math.abs(m - i) ? a : m))!;
      const first = off[0]!, t = nearest(first);
      const reason = tracks ? 'outside the usable tracks or under the title' : `off the box side (${px(lo + r)} to ${px(hi - r)})`;
      fail(t.link, [...off.map(i => own[i]!.point), t.link], `${off.length === 1 ? 'slot' : 'slots'} ${off.map(i => own[i]!.port ? name(own[i]!.point) : `gap ${i + 1}`).join(', ')} on side ${side} of ${node} (align) would be at ${off.map(i => px(at[i]!)).join(', ')}, ${reason}; give ${node} a longer side${tracks ? '' : ' (a span, fill)'}, move ${t.other}, or remove align from ports.${node} ${side}`);
    }
    // The other points after the slots.
    const last = at.at(-1)!, step = (hi - last) / (rest.length + 1);
    const tail = tracks?.after(last, rest.length);
    if (rest.length && (tracks ? !tail : step < p / 2)) fail(target.get(anchors.at(-1)!)!.link, rest.map(x => x.point), `side ${side} of ${node} (align) has ${rest.length} more point${rest.length === 1 ? '' : 's'} after its slots, but only ${px(tracks?.remaining(last) ?? hi - last)} px after the last slot; put ${rest.length === 1 ? 'that link end' : 'those link ends'} on another side, or remove align`);
    problems.push(...local);
    if (local.length) { done.set(sideKey, evenPlaces(node, side, own, rest)); return true; }
    const result = new Map<string, number>();
    own.forEach((s, i) => result.set(s.point, at[i]!));
    rest.forEach((x, m) => result.set(x.point, tail?.[m] ?? last + (m + 1) * step));
    done.set(sideKey, result);
    peers.set(sideKey, [...target.values()].flatMap(t => t.all.map(w => ({ ...w, at: t.at }))));
    return true;
  };

  // A side that reads a bare end of another align side waits until that side is finished.
  let pending = [...sides];
  while (pending.length) {
    const next = pending.filter(s => !resolve(s));
    if (next.length === pending.length) {
      for (const sideKey of next) {
        const [node, side] = sideKey.split(' ') as [string, Side], w = waits.get(sideKey)!, [on, os] = w.side.split(' ');
        problems.push({ link: w.link, ids: [w.link, node], message: `side ${side} of ${node} has align, and its link ${w.link} is straight to a link end on side ${os} of ${on}, which has align too and waits in turn for side ${side} of ${node}; no side can come first, so remove align from ports.${node} ${side} or from ports.${on} ${os}, or give ${w.link} another route` });
        const own = slots.filter(s => portSlotOwner(s).id === node && s.side === side);
        done.set(sideKey, evenPlaces(node, side, own, others.get(sideKey) ?? []));
      }
      break;
    }
    pending = next;
  }
  for (const [sideKey, list] of done) {
    const [node, side] = sideKey.split(' ') as [string, Side];
    for (const [point, v] of list) places.set(key(node, side, point), v);
  }
  for (const list of peers.values()) for (const w of list) if (w.pin) { pinned.add(w.end); places.set(w.end, w.at); }
  return { places, pinned, problems };
}
