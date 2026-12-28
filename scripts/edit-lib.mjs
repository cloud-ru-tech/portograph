/**
 * Seeded edits of a topology for the edit corpus (`edit-corpus.mjs`): each one is a small change that a person makes to a map. An edit is a
 * function of the sheet and of its name only, so two runs and two builds measure the same edits. Only
 * `replace-related` and the kinds `rename-pair` and `rename-three` read the drawing too.
 */
import { createHash } from 'node:crypto';

/** The kinds of a single edit, in report order. */
const SINGLES = ['add-leaf-1', 'add-leaf-2', 'remove-leaf', 'remove-hub', 'add-link', 'remove-link',
  'add-group', 'add-duo', 'regroup', 'rename-short', 'rename-long', 'reverse-link', 'remove-parallel', 'label-link', 'rename-group', 'rename-port',
  'replace-leaf', 'nest-group', 'swap-parallel', 'remove-port', 'replace-related', 'rename-pair', 'rename-three', 'rename-pair-wide', 'rename-three-wide'];
/** The kinds that join some of the single edits of the same sheet in one edit, with the number of them. */
export const JOINS = { 'join-2a': 2, 'join-2b': 2, 'join-3': 3, 'join-4': 4 };
/** The kinds of edit, in report order. */
export const EDITS = [...SINGLES, ...Object.keys(JOINS)];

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
function endOn(doc, id, name, frame = false) {
  const node = frame ? doc.groups[id] : doc.nodes[id], key = frame ? 'group' : 'node';
  node.ports ??= [];
  const counts = new Map(), used = new Set();
  for (const link of doc.links) for (const end of [link.from, link.to]) if (end[key] === id && end.port !== undefined) used.add(`${end.port}#${end.ordinal ?? 1}`);
  for (const port of node.ports) {
    const ordinal = (counts.get(port.name) ?? 0) + 1;
    counts.set(port.name, ordinal);
    if (!used.has(`${port.name}#${ordinal}`)) return { [key]: id, port: port.name, ordinal };
  }
  if (node.ports.length === 0) return { [key]: id };
  let port = name;
  while (counts.has(port)) port += 'x';
  node.ports.push({ name: port });
  return { [key]: id, port, ordinal: 1 };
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
 * link ids of `doc` (`linkIds`). `doc` stays as it is. `origin` has the position in `source` of each link of the edited sheet, or -1 for a
 * link that the edit adds. A joined edit has the kinds of its single edits in `parts`. `drawing` is the drawing of `doc`: without it
 * the kinds that read it give `undefined`.
 */
export function edited(source, kind, seed, ids, drawing) {
  if (kind in JOINS) return joined(source, kind, seed, ids, drawing);
  const copy = structuredClone(source), at = new Map(copy.links.map((link, i) => [link, i])), change = changed(copy, kind, seed, ids, drawing);
  return change && { ...change, origin: change.doc.links.map((link) => at.get(link) ?? -1) };
}

const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const FIELDS = ['placement', 'peers', 'primaryPath'];

/** What one edit changed in `source`: the entries of each object list, the links by position, and the other fields. `touched`: every object
 * that it changes, with the ends of its links, the members of its duos and the objects of its new relations. */
function difference(source, { doc, origin }) {
  const touched = new Set(), entries = {}, end = (e) => e.node ?? e.group;
  for (const list of ['nodes', 'groups', 'duos']) {
    const was = source[list] ?? {}, now = doc[list] ?? {};
    entries[list] = [...new Set([...Object.keys(was), ...Object.keys(now)])].filter((id) => !sameJson(was[id], now[id])).map((id) => [id, now[id]]);
    for (const [id] of entries[list]) for (const name of [id, ...(was[id]?.nodes ?? []), ...(now[id]?.nodes ?? [])]) touched.add(name);
  }
  for (const relation of doc.placement ?? []) if (!source.placement?.some((was) => sameJson(was, relation))) for (const id of relation.above ?? relation.sameRow) touched.add(id);
  const at = new Map(origin.map((from, i) => [from, i])), links = new Map(source.links.flatMap((link, i) => (at.has(i) ? (sameJson(link, doc.links[at.get(i)]) ? [] : [[i, doc.links[at.get(i)]]]) : [[i, undefined]])));
  const old = origin.findIndex((from) => from >= 0), fresh = doc.links.flatMap((link, i) => (origin[i] < 0 ? [{ link, first: i < old }] : []));
  for (const link of [...[...links].flatMap(([i, now]) => [source.links[i], ...(now ? [now] : [])]), ...fresh.map((f) => f.link)]) { touched.add(end(link.from)); touched.add(end(link.to)); }
  return { touched, entries, links, fresh, fields: FIELDS.filter((key) => !sameJson(source[key], doc[key])).map((key) => [key, doc[key]]) };
}

/** Some of the single edits of the sheet, each one as it is alone, in one edit. No two of them touch the same object. */
function joined(source, kind, seed, ids, drawing) {
  const random = seeded(`${seed}:${kind}`), order = SINGLES.map((name) => [random(), name]).sort(([a], [b]) => a - b), parts = [];
  for (const [, name] of order) {
    if (parts.length === JOINS[kind]) break;
    const change = edited(source, name, seed, ids, drawing);
    if (change === undefined) continue;
    const part = { name, target: change.target, ...difference(source, change) };
    if (!parts.some((other) => [...part.touched].some((id) => other.touched.has(id)) || part.fields.some(([key]) => other.fields.some(([had]) => had === key)))) parts.push(part);
  }
  if (parts.length < JOINS[kind]) return undefined;
  const doc = structuredClone(source);
  for (const { entries, fields } of parts) {
    for (const [list, changes] of Object.entries(entries)) for (const [id, value] of changes) {
      if (value === undefined) delete doc[list][id]; else (doc[list] ??= {})[id] = value;
    }
    for (const [key, value] of fields) if (value === undefined) delete doc[key]; else doc[key] = value;
  }
  if (doc.duos && Object.keys(doc.duos).length === 0) delete doc.duos;
  const changes = new Map(parts.flatMap((part) => [...part.links])), fresh = (first) => parts.flatMap((part) => part.fresh.filter((f) => f.first === first).map((f) => [f.link, -1]));
  const links = [...fresh(true), ...doc.links.flatMap((link, i) => (!changes.has(i) ? [[link, i]] : changes.get(i) ? [[changes.get(i), i]] : [])), ...fresh(false)];
  return { doc: { ...doc, links: links.map(([link]) => link) }, target: parts.map((part) => `${part.name} ${part.target}`).join(' + '), origin: links.map(([, from]) => from), parts: parts.map((part) => part.name) };
}

/** The upper and the lower end of each node of a drawing with its ports, as a relation measures it. */
function extentsOf(drawing) {
  const at = new Map(drawing.items.filter((b) => b.kind === 'node').map((b) => [b.id, [b.y, b.y + b.h]]));
  for (const p of drawing.pins) { const e = at.get(p.owner); if (e) { e[0] = Math.min(e[0], p.y); e[1] = Math.max(e[1], p.y + p.h); } }
  return at;
}

function changed(doc, kind, seed, ids, drawing) {
  const random = seeded(`${seed}:${kind}`), near = neighbours(doc);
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
    const i = pick(random, at), link = doc.links[i];
    [link.from, link.to] = [link.to, link.from];
    return { doc, target: ids[i] };
  }
  if (kind === 'remove-parallel' || kind === 'swap-parallel') {
    const sets = new Map();
    for (const [i, { from, to }] of doc.links.entries()) {
      const key = JSON.stringify([from.node ?? from.group, to.node ?? to.group].sort());
      sets.set(key, [...(sets.get(key) ?? []), i]);
    }
    const parallel = [...sets.values()].filter((set) => set.length > 1).flat();
    // A new link changes the derived ids, and a primary path names its links by them.
    if (parallel.length === 0 || (kind === 'swap-parallel' && doc.primaryPath)) return undefined;
    const i = pick(random, parallel), { from, to } = doc.links[i];
    dropLinks(doc, new Set([i]), ids);
    if (kind === 'remove-parallel') return { doc, target: ids[i] };
    // The new link comes first in the file, so the derived ids of the others change.
    doc.links.unshift({ from: endOn(doc, from.node ?? from.group, 'new1', from.node === undefined), to: endOn(doc, to.node ?? to.group, 'new1', to.node === undefined), meta: { circuit: 'new' } });
    return { doc, target: `${ids[i]} for a new link` };
  }
  if (kind === 'replace-leaf') {
    // One node goes and two others get a link.
    const leaves = linked.filter((id) => near.get(id).length === Math.min(...linked.map((name) => near.get(name).length)));
    if (nodes.length < 4 || leaves.length === 0) return undefined;
    const id = pick(random, leaves), rest = nodes.filter((name) => name !== id), pairs = rest.flatMap((a, i) => rest.slice(i + 1).map((b) => [a, b]));
    const free = pairs.filter(([a, b]) => !near.get(a).includes(b)), [a, b] = pick(random, free.length > 0 ? free : pairs);
    dropNode(doc, id, ids);
    doc.links.push({ from: endOn(doc, a, 'new1'), to: endOn(doc, b, 'new1') });
    return { doc, target: `${id}, and ${a} to ${b}` };
  }
  if (kind === 'replace-related') {
    // A node goes and one without a link comes in the same group, with a required relation that the place of the first one meets.
    const held = new Set(Object.values(doc.duos ?? {}).flatMap((duo) => duo.nodes)), free = nodes.filter((name) => !held.has(name));
    if (!drawing || nodes.length < 3 || free.length === 0) return undefined;
    const id = pick(random, free), at = extentsOf(drawing), [top, bottom] = at.get(id), { group, label = id, class: kindOf } = doc.nodes[id];
    let added = 'added';
    while (added in doc.nodes || added in doc.groups) added += 'x';
    const pairs = nodes.flatMap((name) => { const [high, low] = at.get(name); return name === id ? [] : high >= bottom ? [[added, name]] : low <= top ? [[name, added]] : []; });
    if (pairs.length === 0) return undefined;
    dropNode(doc, id, ids);
    doc.nodes[added] = { ...(group === undefined ? {} : { group }), label, ports: [], ...(kindOf === undefined ? {} : { class: kindOf }) };
    const above = pick(random, pairs);
    doc.placement = [...(doc.placement ?? []), { above }];
    return { doc, target: `${id} for ${above.join(' above ')}` };
  }
  if (kind.startsWith('rename-pair') || kind.startsWith('rename-three')) {
    // Two nodes get longer names with more lines, and a required relation that the drawing meets already holds them together. With a third
    // node, one of the two has a neighbour on the other side of it, held by a second relation, so that both boxes must grow the same way.
    // In the kinds `-wide` one name gets a longer first line too, so that box grows along both axes and the other one along its height only.
    if (!drawing) return undefined;
    const at = extentsOf(drawing), middle = new Map(drawing.items.map((b) => [b.id, b.y + b.h / 2])), nearest = (list) => list.sort(([p], [q]) => p - q)[0]?.[1];
    const below = (id, not) => nearest(nodes.flatMap((name) => (name !== id && name !== not && at.get(name)[0] >= at.get(id)[1] ? [[at.get(name)[0] - at.get(id)[1], name]] : [])));
    const over = (id, not) => nearest(nodes.flatMap((name) => (name !== id && name !== not && at.get(name)[1] <= at.get(id)[0] ? [[at.get(id)[0] - at.get(name)[1], name]] : [])));
    const above = (a, b) => (a === undefined || b === undefined ? [] : [{ above: [a, b] }]), key = (relation) => JSON.stringify(relation.above ?? [...relation.sameRow].sort()) + Boolean(relation.above);
    const pairs = [...nodes.flatMap((a, i) => nodes.slice(i + 1).flatMap((b) => (Math.abs(middle.get(a) - middle.get(b)) < 0.01 ? [{ sameRow: [a, b] }] : []))), ...nodes.flatMap((a) => above(a, below(a)))];
    const plans = pairs.flatMap((pair) => {
      const [a, b] = pair.sameRow ?? pair.above;
      if (kind.startsWith('rename-pair')) return [[pair]];
      return (pair.sameRow ? [above(a, below(a, b)), above(b, below(b, a)), above(over(a, b), a), above(over(b, a), b)] : [above(b, below(b, a)), above(over(a, b), a)]).flatMap((third) => (third.length > 0 ? [[pair, ...third]] : []));
    }).filter((plan) => !plan.some((relation) => doc.placement?.some((had) => had.strength === 'preferred' && key(had) === key(relation))));
    if (plans.length === 0) return undefined;
    const plan = pick(random, plans), two = plan[0].sameRow ?? plan[0].above;
    const wide = kind.endsWith('-wide') ? pick(random, two) : undefined, name = (id) => (typeof doc.nodes[id].label === 'string' ? doc.nodes[id].label : id);
    for (const id of two) doc.nodes[id].label = wide === undefined ? `${name(id)}\nand more\nand more` : id === wide ? `${name(id)} at Willow Bay\n2\n3` : `${name(id)}\n2\n3`;
    const added = plan.filter((relation) => !doc.placement?.some((had) => key(had) === key(relation)));
    if (added.length > 0) doc.placement = [...(doc.placement ?? []), ...added];
    return { doc, target: `${two.join(' and ')} with ${plan.map((relation) => (relation.above ? relation.above.join(' above ') : `${relation.sameRow.join(' beside ')}`)).join(', ')}` };
  }
  if (kind === 'nest-group') {
    // A new group in a new group round an old node, and the two in the old group of the node.
    const held = new Set(Object.values(doc.duos ?? {}).flatMap((duo) => duo.nodes)), free = nodes.filter((id) => !held.has(id));
    if (free.length === 0) return undefined;
    const id = pick(random, free), taken = (name) => name in doc.nodes || name in doc.groups || name in (doc.duos ?? {}), { group } = doc.nodes[id];
    let outer = 'newouter', inner = 'newinner';
    while (taken(outer)) outer += 'x';
    while (taken(inner)) inner += 'x';
    doc.groups[outer] = { label: 'New site', ...(group ? { parent: group } : {}) };
    doc.groups[inner] = { label: 'New room', parent: outer };
    doc.nodes[id].group = inner;
    return { doc, target: `${id} in ${inner} in ${outer}` };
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
  if (kind === 'remove-port') {
    // An idle port, and the last one of its name: the others keep their numbers.
    const used = new Set(doc.links.flatMap((link) => [link.from, link.to]).map((end) => JSON.stringify([end.node, end.port, end.ordinal ?? 1])));
    const idle = nodes.flatMap((id) => doc.nodes[id].ports.flatMap((port, i, ports) => (ports.slice(i + 1).some((p) => p.name === port.name) || used.has(JSON.stringify([id, port.name, ports.filter((p) => p.name === port.name).length])) ? [] : [[id, i]])));
    if (idle.length === 0) return undefined;
    const [id, i] = pick(random, idle), [port] = doc.nodes[id].ports.splice(i, 1);
    return { doc, target: `${id}.${port.name}` };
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
