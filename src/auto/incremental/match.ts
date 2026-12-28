import { checkPlacement } from '../../placement/measure.js';
import { isMeshTap } from '../mesh.js';
import type { Body, Cable, Drawing, Item, Network, Pin, Terminal, Wire } from '../types.js';

/** Which object of a previous drawing each object of an edited topology is (one owner, CODING_STANDARDS R1, R11).
 *
 * An item goes by its id and its kind, a port by its owner and its name, a link by its id, its two ends and its
 * direction. Three names carry no identity on their own, and each has a rule here:
 * - A repeated port (`eth#2`) follows the order of declaration. It is reused only when the owner has as many ports of
 *   that name as before.
 * - A derived id of a parallel link (`a~b@2`) follows the order of the input. The parallel links are paired by what the
 *   author wrote on them (class, label, metadata). Links that nothing tells apart are paired in their order, and their
 *   old wires are reused only when there are as many of them as before.
 * - A mesh bus and its taps are numbered. A bus goes by its class and its member links, a tap by its bus and its node.
 * An unnamed end goes by its link. */

export interface Unreliable { kind: 'port' | 'link'; id: string; reason: string }

/** What the author changed, from the two topologies alone. The report, the causes and the clear gain read it here; no step
 * finds it again from ids or from the links that need a route (R1). */
export interface AuthoredEdit {
  /** The links that were not there, by their ids now, and those that are gone, by their ids then. After an edit of
   * parallel links one id can be in both. */
  added: ReadonlySet<string>;
  removed: ReadonlySet<string>;
  /** The links whose ends, direction or content changed. */
  edited: ReadonlySet<string>;
  /** The items that the author changed: new ones, and those with another content, another group, or a new, changed or
   * removed port. All in a group that went to another group is here too. A new link changes none of its two nodes. */
  touched: ReadonlySet<string>;
  /** The ports that had no link and have one. */
  spare: ReadonlySet<string>;
  /** The drawn links, mesh taps too, that the author added or changed, or that end on a new or changed node, group or
   * port. */
  wires: ReadonlySet<string>;
  /** Nothing is new or changed: the author only removed objects. */
  removal: boolean;
}

export interface Match {
  /** Each item with the body that it had: the same id and kind. The parent and the content can differ. */
  bodies: Map<string, Body>;
  /** Each port or unnamed end with the terminal that it had. */
  pins: Map<string, Terminal>;
  /** Each link with the wire that it had: the same id, ends and direction. */
  links: Map<string, Wire>;
  /** Each link of an old id whose ends or direction changed, with the wire of that id. A link in neither map has no old
   * wire: no other reader looks for one (R1). */
  former: Map<string, Wire>;
  /** The old id of each link of the author that was there before, the members of a mesh bus too. */
  partners: ReadonlyMap<string, string>;
  /** How many of the preferred relations that the old places hold a new drawing does not hold. */
  lost: (next: PlacementScene) => number;
  edit: AuthoredEdit;
  /** The names that were in both and are not reused. */
  unreliable: Unreliable[];
}

const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

function groupBy<T>(list: readonly T[], key: (value: T) => string | undefined) {
  const groups = new Map<string, T[]>();
  for (const value of list) {
    const k = key(value);
    if (k === undefined) continue;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(value);
  }
  return groups;
}

/** The owner and the name of a named port, without the ordinal of a repeated name. */
const portKey = (p: Pin) => p.kind === 'named' ? p.owner + '\0' + p.id.slice(p.owner.length + 1).replace(/#[1-9]\d*$/, '') : undefined;

/** What the author wrote on each link, by its id (`linkContent`), in the edited and in the previous topology. */
export interface Contents { now: ReadonlyMap<string, string>; was: ReadonlyMap<string, string> }

type PlacementScene = Pick<Drawing, 'items' | 'pins'>;
type Scene = Pick<Network, 'items' | 'pins' | 'links'>;
/** One link of the author. `ends` reads as in a derived id (`endpointText`). */
interface Authored { id: string; ends: string; content: string }
/** The links of the author: the wires that are no taps, and the members of each mesh bus. Without the documents the
 * content is the label and the class, without metadata. */
function authored({ items, pins, links }: Scene, contents?: ReadonlyMap<string, string>): Map<string, Authored> {
  const byId = new Map(pins.map(p => [p.id, p])), itemOf = new Map(items.map(b => [b.id, b])), found = new Map<string, Authored>();
  const end = (id: string) => { const p = byId.get(id); return !p ? '' : p.kind === 'named' ? p.id : p.owner; };
  const add = (id: string, ends: string, label: string | undefined, name: string | undefined) => found.set(id, { id, ends, content: contents?.get(id) ?? JSON.stringify([label, name]) });
  for (const w of links) if (!isMeshTap(w, byId, itemOf)) add(w.id, end(w.from) + '~' + end(w.to), w.label?.text, w.class);
  for (const b of items) for (const [id, from, to] of b.mesh ?? []) add(id, from + '~' + to, undefined, b.class);
  return found;
}
/** The ends of a link whose id comes from them (`linkIds`), or undefined for an id that the author gave. */
const derivedFrom = ({ id, ends }: Authored) => id === ends || (id.startsWith(ends + '@') && /^[1-9]\d*$/.test(id.slice(ends.length + 1))) ? ends : undefined;

/** Pair the links of the author. `sure`: whether the pair proves the identity, so that the old wire can be reused. */
function pairLinks(now: ReadonlyMap<string, Authored>, was: ReadonlyMap<string, Authored>) {
  const pairs = new Map<string, { was: Authored; sure: boolean }>(), before = groupBy([...was.values()], derivedFrom), after = groupBy([...now.values()], derivedFrom);
  const byNumber = (list: readonly Authored[]) => [...list].sort((a, b) => a.id.length - b.id.length || compare(a.id, b.id));
  for (const link of now.values()) {
    const base = derivedFrom(link);
    if (base !== undefined && Math.max(after.get(base)!.length, before.get(base)?.length ?? 0) > 1) continue;
    const old = was.get(link.id);
    if (old) pairs.set(link.id, { was: old, sure: true });
  }
  for (const [base, list] of after) {
    const old = before.get(base) ?? [];
    if (Math.max(list.length, old.length) < 2) continue;
    // Links of equal content are interchangeable: pair them in the order of their numbers.
    const mine = groupBy(byNumber(list), l => l.content), theirs = groupBy(byNumber(old), l => l.content), open = new Map(old.map(l => [l.id, l]));
    for (const [content, alike] of mine) {
      const others = theirs.get(content) ?? [], sure = alike.length === others.length, pair = (l: Authored, other: Authored) => { pairs.set(l.id, { was: other, sure }); open.delete(other.id); };
      // Of a set that lost or won a link, the ones with the same number come first.
      if (!sure) for (const l of alike) { const other = others.find(o => o.id === l.id); if (other) pair(l, other); }
      const rest = others.filter(o => open.has(o.id));
      for (const [i, l] of alike.filter(l => !pairs.has(l.id)).slice(0, rest.length).entries()) pair(l, rest[i]!);
    }
    // The rest with the same number is one link with another content, as far as the input can tell.
    for (const l of list) if (!pairs.has(l.id) && open.has(l.id)) pairs.set(l.id, { was: open.get(l.id)!, sure: false });
  }
  return pairs;
}

/** Pair each mesh bus with the old bus of its class that shares most member links. Ties go by the id of the old bus. */
function matchBuses(net: Network, old: Drawing, bodies: Map<string, Body>, partners: ReadonlyMap<string, string>) {
  const free = old.items.filter(b => b.mesh).sort((a, b) => compare(a.id, b.id));
  for (const bus of net.items) if (bus.mesh) {
    const members = new Set(bus.mesh.map(([id]) => partners.get(id)));
    const shared = (b: Item) => b.class === bus.class ? b.mesh!.filter(([id]) => members.has(id)).length : 0;
    const best = free.reduce<Body | undefined>((x, b) => shared(b) > (x ? shared(x) : 0) ? b : x, undefined);
    if (!best) continue;
    bodies.set(bus.id, best);
    free.splice(free.indexOf(best), 1);
  }
}

/** Two values with the same content. The order of the fields has no meaning: a saved file can come back in another one. A
 * field without a value is an absent one. */
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || !a || !b || Array.isArray(a) !== Array.isArray(b)) return false;
  const p = a as Record<string, unknown>, q = b as Record<string, unknown>;
  return [...new Set([...Object.keys(p), ...Object.keys(q)])].every(key => same(p[key], q[key]));
}
/** The two contents of an object that `keys` name are equal. */
const alike = <T extends object>(a: T, b: T, keys: readonly (keyof T)[]) => keys.every(key => same(a[key], b[key]));

/** Whether the content of an item is new or another one. */
const contentChanged = (item: Item, was: Body | undefined) => !was || !alike<Item>(item, was, ['title', 'class', 'icon', 'cardIcon', 'stackedIcon', 'description', 'contentStyle', 'titleSide']);
/** Whether the author put the item `was` in another group. A member of a removed group did not change. */
function regrouped(item: Item, was: Body | undefined, bodies: ReadonlyMap<string, Body>, oldItems: ReadonlyMap<string, Body>, stay: ReadonlySet<string>) {
  let up = was?.parent;
  while (up !== undefined && !stay.has(up)) up = oldItems.get(up)?.parent;
  return item.parent !== undefined && !bodies.has(item.parent) || up !== (item.parent === undefined ? undefined : bodies.get(item.parent)!.id);
}

export function matchPrevious(net: Network, old: Drawing, contents?: Contents): Match {
  const bodies: Match['bodies'] = new Map(), pins: Match['pins'] = new Map(), links: Match['links'] = new Map(), former: Match['former'] = new Map(), unreliable: Unreliable[] = [];
  const oldItems = new Map(old.items.map(b => [b.id, b])), oldPins = new Map(old.pins.map(p => [p.id, p]));
  const newItems = new Map(net.items.map(b => [b.id, b])), newPins = new Map(net.pins.map(p => [p.id, p]));
  const now = authored(net, contents?.now), was = authored(old, contents?.was), pairs = pairLinks(now, was);
  const partners = new Map([...pairs].map(([id, pair]) => [id, pair.was.id]));
  for (const item of net.items) {
    const b = oldItems.get(item.id);
    if (!item.mesh && b && !b.mesh && b.kind === item.kind) bodies.set(item.id, b);
  }
  matchBuses(net, old, bodies, partners);

  const before = groupBy(old.pins, portKey), after = groupBy(net.pins, portKey);
  for (const [key, list] of after) {
    const was = before.get(key);
    if (!was || bodies.get(list[0]!.owner)?.id !== was[0]!.owner) continue;
    if (was.length !== list.length) {
      const last = [...list].sort((a, b) => a.id.length - b.id.length || compare(a.id, b.id));
      for (const p of last) if (oldPins.has(p.id))
        unreliable.push({ kind: 'port', id: p.id, reason: `the owner had ${was.length} and has ${list.length} ports of this name` });
      continue;
    }
    for (const p of list) if (oldPins.has(p.id)) pins.set(p.id, oldPins.get(p.id)!);
  }

  /** Whether an end is the one that it was: the same port, or an unnamed end on the same item. */
  const sameEnd = (id: string, was: string) => {
    const p = newPins.get(id)!, q = oldPins.get(was);
    if (!q || p.kind !== q.kind || bodies.get(p.owner)?.id !== q.owner) return false;
    return p.kind !== 'named' || pins.get(p.id) === q;
  };
  const isTap = (w: Cable) => isMeshTap(w, newPins, newItems);
  const oldTaps = new Map(old.links.filter(w => isMeshTap(w, oldPins, oldItems)).map(w => [oldPins.get(w.to)!.owner + '\0' + oldPins.get(w.from)?.owner, w]));
  const oldLinks = new Map(old.links.filter(w => !isMeshTap(w, oldPins, oldItems)).map(w => [w.id, w]));
  /** The old wire of a link, or none when nothing proves which one it had. */
  const wireOf = (link: Cable): Wire | undefined => {
    const pair = pairs.get(link.id);
    if (pair?.sure) return oldLinks.get(pair.was.id);
    if (pair && oldLinks.has(link.id)) unreliable.push({ kind: 'link', id: link.id, reason: 'nothing tells this link from its parallel links, and the set of them changed' });
    return undefined;
  };
  for (const link of net.links) {
    const bus = newPins.get(link.to)!.owner;
    const wire = isTap(link) ? oldTaps.get(bodies.get(bus)?.id + '\0' + newPins.get(link.from)!.owner) : wireOf(link);
    if (!wire) continue;
    const kept = sameEnd(link.from, wire.from) && sameEnd(link.to, wire.to);
    (kept ? links : former).set(link.id, wire);
    // An unnamed end keeps its place with its link. When the link turned round, it is the other end of the old wire.
    const free = kept ? [wire.from, wire.to] : [wire.from, wire.to].filter(id => oldPins.get(id)?.kind !== 'named');
    for (const id of [link.from, link.to]) if (newPins.get(id)!.kind !== 'named') {
      const found = free.find(was => sameEnd(id, was));
      if (found === undefined) continue;
      pins.set(id, oldPins.get(found)!);
      free.splice(free.indexOf(found), 1);
    }
  }
  unreliable.sort((a, b) => compare(a.kind, b.kind) || compare(a.id, b.id));

  const paired = new Set(partners.values()), added = new Set([...now.keys()].filter(id => !pairs.has(id)));
  const edited = new Set([...pairs].filter(([id, { was }]) => { const link = now.get(id)!; return link.ends !== was.ends || link.content !== was.content; }).map(([id]) => id));
  const stay = new Set([...bodies.values()].map(b => b.id)), elsewhere = new Set(net.items.filter(b => !b.mesh && regrouped(b, bodies.get(b.id), bodies, oldItems, stay)).map(b => b.id));
  const changed = new Set(net.items.filter(b => !b.mesh && (elsewhere.has(b.id) || contentChanged(b, bodies.get(b.id)))).map(b => b.id));
  const authorLink = (id: string) => added.has(id) || edited.has(id);
  const pinChanged = (p: Pin) => { const q = pins.get(p.id); return !!q && p.kind === 'named' && !alike<Pin>(p, q, ['label', 'class']); };
  const authorEnd = (id: string) => { const p = newPins.get(id)!; return changed.has(p.owner) || pinChanged(p); };
  // An end of a member reads `node` or `node.port`. An id can hold a dot, so more than one tap can answer to an end.
  const atTap = (w: Cable) => { const { owner } = newPins.get(w.from)!; return newItems.get(newPins.get(w.to)!.owner)!.mesh!.some(([id, ...ends]) => authorLink(id) && ends.some(end => end === owner || end.startsWith(owner + '.'))); };
  const wires = new Set(net.links.filter(w => authorEnd(w.from) || authorEnd(w.to) || (isTap(w) ? atTap(w) : authorLink(w.id))).map(w => w.id));
  const removal = !added.size && !edited.size && !changed.size && !net.pins.some(p => p.kind === 'named' && !pins.has(p.id) && !oldPins.has(p.id)) && !net.pins.some(p => pinChanged(p));
  const spare = new Set(net.pins.filter(p => p.active && pins.get(p.id)?.active === false).map(p => p.id));
  const kept = new Set([...pins.values()].map(p => p.id)), declared = (list: readonly Pin[], stays: (p: Pin) => boolean) => list.filter(p => p.kind === 'named' && !stays(p)).map(p => p.owner);
  const within = (id: string | undefined): boolean => id !== undefined && (elsewhere.has(id) || within(newItems.get(id)?.parent));
  const touched = new Set([...changed, ...declared(net.pins, p => pins.has(p.id) && !pinChanged(p)), ...declared(old.pins, p => kept.has(p.id)), ...net.items.filter(b => within(b.id)).map(b => b.id)]);
  const { relations } = net;
  // Measured on the old boxes: a relation with a new object has no record there.
  const held = relations?.preferences.length ? checkPlacement(relations, { items: net.items.flatMap(b => bodies.get(b.id) ?? []), pins: net.pins.flatMap(p => pins.get(p.id) ?? []) }).held : [];
  const lost = (next: PlacementScene) => { const holds = held.length ? new Set(checkPlacement(relations!, next).held) : undefined; return held.filter(key => !holds!.has(key)).length; };
  return { bodies, pins, links, former, partners, lost, unreliable, edit: { added, removed: new Set([...was.keys()].filter(id => !paired.has(id))), edited, touched, spare, wires, removal } };
}
