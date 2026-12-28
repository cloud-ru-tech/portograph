/**
 * Seeded edits of a topology for the edit corpus (`edit-corpus.mjs`): each one is a small change that a person makes to a map. An edit is a
 * function of the sheet and of its name only, so two runs and two builds measure the same edits.
 */
import { createHash } from 'node:crypto';

/** The kinds of edit, in report order. */
export const EDITS = ['add-leaf-1', 'add-leaf-2', 'remove-leaf', 'remove-hub', 'add-link', 'remove-link'];

/** A sequence of numbers from 0 to 1 that depends on `seed` only. */
export function seeded(seed) {
  let count = 0;
  return () => createHash('sha256').update(`${seed}#${count++}`).digest().readUInt32BE(0) / 2 ** 32;
}
const pick = (random, list) => list[Math.min(list.length - 1, Math.floor(random() * list.length))];

const nodeOf = (end) => end.node;
/** The neighbours of each node, one entry for each link between two nodes. */
function neighbours(doc) {
  const found = new Map(Object.keys(doc.nodes).sort().map((id) => [id, []]));
  for (const link of doc.links) {
    const a = nodeOf(link.from), b = nodeOf(link.to);
    if (a === undefined || b === undefined || a === b) continue;
    found.get(a).push(b);
    found.get(b).push(a);
  }
  return found;
}

/** An end on `id` for a new link: a spare port when the node has one, a new port when its links use named ports, else no port. */
function endOn(doc, id, name) {
  const node = doc.nodes[id];
  const counts = new Map(), used = new Set();
  for (const link of doc.links) for (const end of [link.from, link.to]) if (end.node === id && end.port !== undefined) used.add(`${end.port}#${end.ordinal ?? 1}`);
  for (const port of node.ports) {
    const ordinal = (counts.get(port.name) ?? 0) + 1;
    counts.set(port.name, ordinal);
    if (!used.has(`${port.name}#${ordinal}`)) return { node: id, port: port.name, ordinal };
  }
  if (node.ports.length === 0) return { node: id };
  let port = name;
  while (counts.has(port)) port += 'x';
  node.ports.push({ name: port });
  return { node: id, port, ordinal: 1 };
}

/** Remove the links that `gone` names by position, and every intent that names them. */
function dropLinks(doc, gone, ids) {
  const names = new Set([...gone].map((i) => ids[i]));
  doc.links = doc.links.filter((_, i) => !gone.has(i));
  if (doc.primaryPath) {
    doc.primaryPath = doc.primaryPath.filter((id) => !names.has(id));
    if (doc.primaryPath.length === 0) delete doc.primaryPath;
  }
}

function dropNode(doc, id, ids) {
  dropLinks(doc, new Set(doc.links.flatMap((link, i) => (link.from.node === id || link.to.node === id ? [i] : []))), ids);
  delete doc.nodes[id];
  if (doc.peers) doc.peers = doc.peers.map((set) => set.filter((name) => name !== id)).filter((set) => set.length > 1);
  if (doc.duos) for (const [name, duo] of Object.entries(doc.duos)) if (duo.nodes.includes(id)) delete doc.duos[name];
  if (doc.placement) {
    doc.placement = doc.placement.flatMap((relation) => {
      if (relation.above) return relation.above.includes(id) ? [] : [relation];
      const sameRow = relation.sameRow.filter((name) => name !== id);
      return sameRow.length > 1 ? [{ ...relation, sameRow }] : [];
    });
  }
  for (const key of ['peers', 'placement']) if (doc[key]?.length === 0) delete doc[key];
  if (doc.duos && Object.keys(doc.duos).length === 0) delete doc.duos;
}

/**
 * `doc` after one edit, with the name of the object that it changes, or `undefined` when the sheet has no place for that edit. `ids` are the
 * link ids of `doc` (`linkIds`). `doc` stays as it is.
 */
export function edited(source, kind, seed, ids) {
  const doc = structuredClone(source), random = seeded(`${seed}:${kind}`), near = neighbours(doc);
  const nodes = [...near.keys()], linked = nodes.filter((id) => near.get(id).length > 0);
  if (kind === 'add-leaf-1' || kind === 'add-leaf-2') {
    if (linked.length < 2) return undefined;
    // The new node stands beside an old one: the same group and the same uplinks.
    const twin = pick(random, linked), uplinks = [...new Set(near.get(twin))].sort();
    const first = pick(random, uplinks), others = (uplinks.length > 1 ? uplinks : linked).filter((id) => id !== first && id !== twin);
    const hubs = kind === 'add-leaf-1' ? [first] : [first, pick(random, others)];
    if (hubs.some((id) => id === undefined)) return undefined;
    let id = 'added';
    while (id in doc.nodes || id in doc.groups) id += 'x';
    const named = doc.nodes[twin].ports.length > 0;
    doc.nodes[id] = { group: doc.nodes[twin].group, ports: [], ...(doc.nodes[twin].class === undefined ? {} : { class: doc.nodes[twin].class }) };
    for (const [i, hub] of hubs.entries()) {
      if (named) doc.nodes[id].ports.push({ name: `up${i + 1}` });
      doc.links.push({ from: endOn(doc, hub, `new${i + 1}`), to: named ? { node: id, port: `up${i + 1}`, ordinal: 1 } : { node: id } });
    }
    return { doc, target: `${id} on ${hubs.join(' and ')}` };
  }
  if (kind === 'remove-leaf' || kind === 'remove-hub') {
    if (nodes.length < 3 || linked.length === 0) return undefined;
    const degree = (id) => near.get(id).length, wanted = kind === 'remove-leaf' ? Math.min(...linked.map(degree)) : Math.max(...linked.map(degree));
    const id = pick(random, linked.filter((name) => degree(name) === wanted));
    dropNode(doc, id, ids);
    return { doc, target: id };
  }
  if (kind === 'add-link') {
    const pairs = [];
    for (const [i, a] of nodes.entries()) for (const b of nodes.slice(i + 1)) if (!near.get(a).includes(b)) pairs.push([a, b]);
    if (pairs.length === 0) return undefined;
    const [a, b] = pick(random, pairs);
    doc.links.push({ from: endOn(doc, a, 'new1'), to: endOn(doc, b, 'new1') });
    return { doc, target: `${a} to ${b}` };
  }
  if (doc.links.length < 2) return undefined;
  const at = Math.min(doc.links.length - 1, Math.floor(random() * doc.links.length));
  dropLinks(doc, new Set([at]), ids);
  return { doc, target: ids[at] };
}
