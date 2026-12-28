/**
 * Seeded edits of a topology for the edit corpus (`edit-corpus.mjs`): each one is a small change that a person makes to a map. An edit is a
 * function of the sheet and of its name only, so two runs and two builds measure the same edits.
 */
import { createHash } from 'node:crypto';

/** The kinds of edit, in report order. */
export const EDITS = ['add-leaf-1', 'add-leaf-2', 'remove-leaf', 'remove-hub', 'add-link', 'remove-link',
  'add-group', 'add-duo', 'regroup', 'rename-short', 'rename-long', 'reverse-link', 'remove-parallel', 'label-link', 'rename-group', 'rename-port'];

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
    // The path is one continuous run of links: it can lose links at its ends only.
    const kept = doc.primaryPath.flatMap((id, i) => (names.has(id) ? [] : [i])), whole = kept.every((i, k) => k === 0 || i === kept[k - 1] + 1);
    if (whole && kept.length > 0) doc.primaryPath = kept.map((i) => doc.primaryPath[i]);
    else delete doc.primaryPath;
  }
}

/** Remove `id` from every placement relation. */
function dropRelations(doc, id) {
  if (doc.placement) {
    doc.placement = doc.placement.flatMap((relation) => {
      if (relation.above) return relation.above.includes(id) ? [] : [relation];
      const sameRow = relation.sameRow.filter((name) => name !== id);
      return sameRow.length > 1 ? [{ ...relation, sameRow }] : [];
    });
  }
  if (doc.placement?.length === 0) delete doc.placement;
}

function dropNode(doc, id, ids) {
  dropLinks(doc, new Set(doc.links.flatMap((link, i) => (link.from.node === id || link.to.node === id ? [i] : []))), ids);
  delete doc.nodes[id];
  if (doc.peers) doc.peers = doc.peers.map((set) => set.filter((name) => name !== id)).filter((set) => set.length > 1);
  if (doc.duos) for (const [name, duo] of Object.entries(doc.duos)) if (duo.nodes.includes(id)) delete doc.duos[name];
  dropRelations(doc, id);
  if (doc.peers?.length === 0) delete doc.peers;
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
  if (kind === 'add-group') {
    // A new site: a group with one node that hangs on an old node.
    if (linked.length === 0) return undefined;
    const hub = pick(random, linked), taken = (id) => id in doc.nodes || id in doc.groups || id in (doc.duos ?? {});
    let group = 'newgroup', id = 'added';
    while (taken(group)) group += 'x';
    while (taken(id)) id += 'x';
    doc.groups[group] = { label: 'New group' };
    doc.nodes[id] = { group, ports: [] };
    doc.links.push({ from: endOn(doc, hub, 'new1'), to: { node: id } });
    return { doc, target: `${id} in ${group} on ${hub}` };
  }
  if (kind === 'add-duo') {
    const paired = new Set(Object.values(doc.duos ?? {}).flatMap((duo) => duo.nodes)), free = nodes.filter((id) => !paired.has(id)), pairs = [];
    for (const [i, a] of free.entries()) for (const b of free.slice(i + 1)) if (doc.nodes[a].group === doc.nodes[b].group) pairs.push([a, b]);
    if (pairs.length === 0) return undefined;
    // Two linked nodes first, as a redundant pair is.
    const direct = pairs.filter(([a, b]) => near.get(a).includes(b)), [a, b] = pick(random, direct.length > 0 ? direct : pairs);
    let id = 'newduo';
    while (id in doc.nodes || id in doc.groups || id in (doc.duos ?? {})) id += 'x';
    doc.duos = { ...doc.duos, [id]: { nodes: [a, b], label: 'Pair' } };
    return { doc, target: `${id} of ${a} and ${b}` };
  }
  if (kind === 'regroup') {
    const held = new Set(Object.values(doc.duos ?? {}).flatMap((duo) => duo.nodes)), groups = [...new Set(nodes.map((id) => doc.nodes[id].group).filter((id) => id !== undefined))].sort();
    const moves = nodes.filter((id) => !held.has(id)).flatMap((id) => groups.filter((group) => group !== doc.nodes[id].group).map((group) => [id, group]));
    if (moves.length === 0) return undefined;
    const [id, group] = pick(random, moves);
    doc.nodes[id].group = group;
    // Its old relations can contradict the new group.
    dropRelations(doc, id);
    return { doc, target: `${id} to ${group}` };
  }
  if (kind === 'rename-short' || kind === 'rename-long') {
    const id = pick(random, nodes), name = (typeof doc.nodes[id].label === 'string' ? doc.nodes[id].label : undefined) ?? id;
    const label = kind === 'rename-short' ? name.slice(0, Math.max(1, Math.floor(name.length / 2))).trim() || 'n' : `${name} and more`;
    if (label === name) return undefined;
    doc.nodes[id].label = label;
    return { doc, target: `${id} to ${label}` };
  }
  if (kind === 'reverse-link') {
    // An end inside a frame gives a link another meaning, so take a link between two nodes.
    const at = doc.links.flatMap((link, i) => (link.from.node !== undefined && link.to.node !== undefined && !doc.primaryPath?.includes(ids[i]) ? [i] : []));
    if (at.length === 0) return undefined;
    const i = pick(random, at), { from, to } = doc.links[i];
    doc.links[i] = { ...doc.links[i], from: to, to: from };
    return { doc, target: ids[i] };
  }
  if (kind === 'remove-parallel') {
    const sets = new Map();
    for (const [i, { from, to }] of doc.links.entries()) {
      const key = JSON.stringify([from.node ?? from.group, to.node ?? to.group].sort());
      sets.set(key, [...(sets.get(key) ?? []), i]);
    }
    const parallel = [...sets.values()].filter((set) => set.length > 1).flat();
    if (parallel.length === 0) return undefined;
    const i = pick(random, parallel);
    dropLinks(doc, new Set([i]), ids);
    return { doc, target: ids[i] };
  }
  if (kind === 'rename-group') {
    const groups = Object.keys(doc.groups).sort();
    if (groups.length === 0) return undefined;
    const id = pick(random, groups);
    doc.groups[id].label = `${doc.groups[id].label ?? id} and the other place`;
    return { doc, target: `${id} to ${doc.groups[id].label}` };
  }
  if (kind === 'rename-port') {
    const ported = nodes.filter((id) => doc.nodes[id].ports.length > 0);
    if (ported.length === 0) return undefined;
    const id = pick(random, ported), port = pick(random, doc.nodes[id].ports);
    port.label = 'Ethernet1/49';
    return { doc, target: `${id}.${port.name} to ${port.label}` };
  }
  if (kind === 'label-link') {
    // Any link: a first label, or a longer one.
    if (doc.links.length === 0) return undefined;
    const i = Math.min(doc.links.length - 1, Math.floor(random() * doc.links.length)), link = doc.links[i];
    link.label = link.label === undefined ? 'primary uplink' : `${link.label} primary`;
    return { doc, target: `${ids[i]} as ${link.label}` };
  }
  if (doc.links.length < 2) return undefined;
  const at = Math.min(doc.links.length - 1, Math.floor(random() * doc.links.length));
  dropLinks(doc, new Set([at]), ids);
  return { doc, target: ids[at] };
}
