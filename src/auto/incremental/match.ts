import type { Body, Cable, Drawing, Item, Network, Pin, Terminal, Wire } from '../types.js';

/** Which object of a previous drawing each object of an edited topology is (one owner, CODING_STANDARDS R1, R11).
 *
 * An item goes by its id and its kind, a port by its owner and its name, a link by its id, its two ends and its
 * direction. Three names carry no identity on their own, and each has a rule here:
 * - A repeated port (`eth#2`) follows the order of declaration. It is reused only when the owner has as many ports of
 *   that name as before.
 * - A derived id of a parallel link (`a~b@2`) follows the order of the input. The parallel links are paired by their
 *   content, and only when the two sets have the same content.
 * - A mesh bus and its taps are numbered. A bus goes by its class and its member links, a tap by its bus and its node.
 * An unnamed end goes by its link. */

export interface Unreliable { kind: 'port' | 'link'; id: string; reason: string }

export interface Match {
  /** Each item with the body that it had: the same id and kind. The parent and the content can differ. */
  bodies: Map<string, Body>;
  /** Each port or unnamed end with the terminal that it had. */
  pins: Map<string, Terminal>;
  /** Each link with the wire that it had: the same id, ends and direction. */
  links: Map<string, Wire>;
  /** Each link of an old id whose ends or direction changed, with the wire of that id. */
  former: Map<string, Wire>;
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

/** The id that the ends of a link give it when the author gives none (`linkIds`), without the number of a parallel link. */
function derivedBase(w: Cable, pins: ReadonlyMap<string, Pin>): string | undefined {
  const end = (id: string) => { const p = pins.get(id); return !p ? '' : p.kind === 'named' ? p.id : p.owner; };
  const base = end(w.from) + '~' + end(w.to);
  return w.id === base || (w.id.startsWith(base + '@') && /^[1-9]\d*$/.test(w.id.slice(base.length + 1))) ? base : undefined;
}

/** What tells two parallel links with a derived id apart. */
const content = (w: Cable) => JSON.stringify([w.label?.text, w.class, w.primary]);

/** Pair each mesh bus with the old bus of its class that shares most member links. Ties go by the id of the old bus. */
function matchBuses(net: Network, old: Drawing, bodies: Map<string, Body>) {
  const free = old.items.filter(b => b.mesh).sort((a, b) => compare(a.id, b.id));
  for (const bus of net.items) if (bus.mesh) {
    const members = new Set(bus.mesh.map(([id]) => id));
    const shared = (b: Item) => b.class === bus.class ? b.mesh!.filter(([id]) => members.has(id)).length : 0;
    const best = free.reduce<Body | undefined>((x, b) => shared(b) > (x ? shared(x) : 0) ? b : x, undefined);
    if (!best) continue;
    bodies.set(bus.id, best);
    free.splice(free.indexOf(best), 1);
  }
}

export function matchPrevious(net: Network, old: Drawing): Match {
  const match: Match = { bodies: new Map(), pins: new Map(), links: new Map(), former: new Map(), unreliable: [] };
  const { bodies, pins, links, former, unreliable } = match;
  const oldItems = new Map(old.items.map(b => [b.id, b])), oldPins = new Map(old.pins.map(p => [p.id, p]));
  const newPins = new Map(net.pins.map(p => [p.id, p]));
  for (const item of net.items) {
    const b = oldItems.get(item.id);
    if (!item.mesh && b && !b.mesh && b.kind === item.kind) bodies.set(item.id, b);
  }
  matchBuses(net, old, bodies);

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
  const isTap = (w: Cable, items: ReadonlyMap<string, Item>, of: ReadonlyMap<string, Pin>) => !!items.get(of.get(w.to)?.owner ?? '')?.mesh;
  const newItems = new Map(net.items.map(b => [b.id, b]));
  const oldTaps = new Map(old.links.filter(w => isTap(w, oldItems, oldPins)).map(w => [oldPins.get(w.to)!.owner + '\0' + oldPins.get(w.from)?.owner, w]));
  const oldLinks = new Map(old.links.filter(w => !isTap(w, oldItems, oldPins)).map(w => [w.id, w]));
  const parallelBefore = groupBy([...oldLinks.values()], w => derivedBase(w, oldPins));
  const plain = net.links.filter(w => !isTap(w, newItems, newPins)), parallelNow = groupBy(plain, w => derivedBase(w, newPins));
  /** The old wire of the id of a link, or none when that id is not reliable. */
  const wireOf = (link: Cable): Wire | undefined => {
    const base = derivedBase(link, newPins), now = base === undefined ? undefined : parallelNow.get(base)!;
    const was = base === undefined ? undefined : parallelBefore.get(base) ?? [];
    if (!now || !was || (now.length < 2 && was.length < 2)) return oldLinks.get(link.id);
    const texts = (list: readonly Cable[]) => JSON.stringify(list.map(content).sort(compare));
    if (texts(now) !== texts(was)) {
      if (oldLinks.has(link.id)) unreliable.push({ kind: 'link', id: link.id, reason: 'the parallel links without an id are not the same set' });
      return undefined;
    }
    // Links of equal content are interchangeable: pair them in the order of their numbers.
    const byNumber = (list: readonly Cable[]) => list.filter(w => content(w) === content(link)).sort((a, b) => a.id.length - b.id.length || compare(a.id, b.id));
    return byNumber(was)[byNumber(now).findIndex(w => w.id === link.id)] as Wire;
  };
  for (const link of net.links) {
    const bus = newPins.get(link.to)!.owner;
    const wire = isTap(link, newItems, newPins)
      ? oldTaps.get(bodies.get(bus)?.id + '\0' + newPins.get(link.from)!.owner) : wireOf(link);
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
  return match;
}
