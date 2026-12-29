/**
 * The rules that every incremental layout keeps, checked for each edit of the edit corpus (`edit-corpus.mjs`). The code here compares the
 * two inputs and the two drawings itself; it takes nothing from the report but the claims that it checks.
 *
 * Checks, by the name in the column `checks`:
 *   removal     After a pure removal every node, frame and port that stays keeps its place and size, unless no such drawing is valid, not
 *               with a longer search either.
 *   need        A result at level 2 without a gain has no valid drawing at level 1, not with a longer search in other orders either. Or it has less motion
 *               than that one and leaves alone all that the edit did not change (`leavesAlone`), or moves it a very short way only, which
 *               saves a changed node a long one and makes nothing worse to read (`shortShift`). That only when level 1 has no drawing with each
 *               object of the edit beside the others.
 *   links       The added and removed links of the report are the ones of the edit.
 *   preference  Each preferred relation that the drawing at level 1 keeps holds in a result at level 2, with a gain or without one.
 *   report      Each added, removed or changed object, port and route is in the report with its places, and nothing in the report is
 *               unchanged or unknown.
 *
 * A link with an id of the author is that id. Parallel links without one are told apart by what the author wrote on them. When nothing
 * tells them apart and their number changed, more than one old link can be the right one: only there two answers pass (`oldLinks`).
 */

/** How much more work than an ordinary search the search of `need` can use. */
const LONGER = 4;
/** The orders for the search of `need`: the ones of the layout, and two that the layout does not use. */
const ORDERS = [undefined, 'plain', 'plain back'];
/** The price of a moved node beside its way, in px (`NODE_WAY` of the engine). */
const NODE_WAY = 40;
/** Two places nearer than this, in px, are one: the roundoff of a centre. */
const STILL = 1e-5;
/** The ruling of a short shift, in size units: the most that an unchanged node moves, and the least that the longest way of a changed one gets shorter. */
const SHIFT = 1 / 2;
const SAVED = 1;
/** Two centres nearer than this, in px, stand in one row or column. */
const LEVEL = 1;

const near = (a, b) => Math.abs(a.x - b.x) <= STILL && Math.abs(a.y - b.y) <= STILL;
const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const byId = (list) => new Map(list.map((item) => [item.id, item]));
/** The text of a value, with the fields of each object in one order. */
const textOf = (value) => JSON.stringify(value, (_, v) => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const same = (a, b) => textOf(a) === textOf(b);
const sorted = (list) => [...list].sort();
/** How many entries of `list` have each key. */
const countBy = (list, keyOf) => { const n = new Map(); for (const item of list) n.set(keyOf(item), (n.get(keyOf(item)) ?? 0) + 1); return n; };

const endText = (end) => `${end.node ?? end.group}${end.port === undefined ? '' : `.${end.port}${(end.ordinal ?? 1) === 1 ? '' : `#${end.ordinal}`}`}`;
const endsOf = (link) => `${endText(link.from)}~${endText(link.to)}`;
/** What tells a link from the others: the id that the author gave it, its ends and what is written on it. */
const linkKey = (link) => textOf([endText(link.from), endText(link.to), { ...link, from: undefined, to: undefined }]);

/** Whether `after` has the entries of `before` without some of them, in the same order. */
function lessOf(before, after) {
  let at = 0;
  return after.every((entry) => { while (at < before.length && !same(before[at], entry)) at++; return at++ < before.length; });
}

/** Whether the edit only removes objects: nodes, groups, ports, links. A node or group in a removed group goes to the group round it. */
function pureRemoval(doc, next, origin) {
  // An object outside each group can have the group ''.
  const groupOf = (id) => { let up = id || undefined; while (up !== undefined && !(up in next.groups)) up = doc.groups[up]?.parent || undefined; return up; };
  const stays = (before, after, parent) => Object.entries(after).every(([id, value]) => id in before && lessOf(before[id].ports ?? [], value.ports ?? []) &&
    same({ ...before[id], ports: undefined, [parent]: groupOf(before[id][parent]) }, { ...value, ports: undefined, [parent]: value[parent] || undefined }));
  const rest = (d) => { const copy = { ...d }; for (const key of ['nodes', 'groups', 'links', 'duos', 'placement', 'peers', 'primaryPath']) delete copy[key]; return copy; };
  return stays(doc.nodes, next.nodes, 'group') && stays(doc.groups, next.groups, 'parent') && Object.entries(next.duos ?? {}).every(([id, duo]) => same(duo, doc.duos?.[id])) && same(rest(next), rest(doc)) &&
    next.links.every((link, i) => origin[i] >= 0 && same(link, doc.links[origin[i]]));
}

/** The added and removed links of the edit, by their keys. A link that gets another derived id by its ends is another link. */
function linkProblems({ doc, next, ids, nextIds, origin, report }) {
  const gone = new Set(doc.links.keys()), added = [];
  for (const [i, link] of next.links.entries()) {
    const was = origin[i], old = doc.links[was];
    if (old && (link.id !== undefined || endsOf(old) === endsOf(link))) gone.delete(was);
    else added.push(i);
  }
  const removed = [...gone], oldKey = new Map(ids.map((id, i) => [id, linkKey(doc.links[i])])), newKey = new Map(nextIds.map((id, i) => [id, linkKey(next.links[i])]));
  const claims = (list, keys) => sorted(list.map((id) => keys.get(id) ?? `unknown ${id}`));
  const claimed = [claims(report.added.links, newKey), claims(report.removed.links, oldKey)];
  const fits = (plus, minus) => same(claimed, [sorted(plus.map((i) => newKey.get(nextIds[i]))), sorted(minus.map((i) => linkKey(doc.links[i])))]);
  if (fits(added, removed)) return [];
  // A new link with the derived id of a removed one reads as one edited link: the input does not tell the two edits apart.
  const left = [...removed], plus = added.filter((i) => {
    const key = oldKey.get(nextIds[i]), at = key === undefined ? -1 : left.findIndex((r) => linkKey(doc.links[r]) === key);
    if (at >= 0) left.splice(at, 1);
    return at < 0;
  });
  if (fits(plus, left)) return [];
  return [`the edit adds ${added.map((i) => nextIds[i]).join(', ') || 'no link'} and removes ${removed.map((i) => ids[i]).join(', ') || 'none'}, the report says ${report.added.links.join(', ') || 'none'} and ${report.removed.links.join(', ') || 'none'}`];
}

/** For each link of the edited sheet the old links that it can be, by position, and whether the input proves the one. */
function oldLinks({ doc, next, ids }) {
  const parallel = (links, link) => [...links.keys()].filter((i) => links[i].id === undefined && endsOf(links[i]) === endsOf(link));
  return next.links.map((link, i) => {
    if (link.id !== undefined) return { from: ids.flatMap((id, j) => (id === link.id ? [j] : [])), sure: true };
    const was = parallel(doc.links, link), now = parallel(next.links, link), key = linkKey(link), alike = (links) => (j) => linkKey(links[j]) === key;
    if (was.length < 2 && now.length < 2) return { from: was, sure: true };
    const before = was.filter(alike(doc.links)), after = now.filter(alike(next.links));
    if (before.length === after.length) return { from: [before[after.indexOf(i)]], sure: true };
    if (before.length > after.length) return { from: before, sure: false };
    return { from: was, sure: false };
  });
}

/** The route of each link of the author, as text: its points, or the taps of its two nodes on a bus. The direction makes no other picture. */
function routesOf(doc, ids, drawing) {
  const wires = byId(drawing.links), pins = byId(drawing.pins), buses = drawing.items.filter((item) => item.mesh);
  const line = (points) => points.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(' ').replaceAll('-0.0000', '0.0000'), text = (points) => sorted([line(points), line([...points].reverse())])[0];
  return doc.links.map((link, i) => {
    const wire = wires.get(ids[i]);
    if (wire) return { bus: false, text: text(wire.points) };
    const bus = buses.find((item) => item.mesh.some(([id]) => id === ids[i]));
    return { bus: true, text: `bus ${sorted([link.from.node, link.to.node]).map((node) => text(drawing.links.find((w) => pins.get(w.to).owner === bus?.id && pins.get(w.from).owner === node)?.points ?? [])).join(' and ')}` };
  });
}

/** The old bus of each mesh bus: the one of its class that shares the most member links. */
function busesOf({ ids, nextIds, old, drawing }, sources) {
  const free = old.items.filter((b) => b.mesh).sort((a, b) => (a.id < b.id ? -1 : 1)), found = new Map();
  for (const bus of drawing.items) if (bus.mesh) {
    const members = new Set(bus.mesh.flatMap(([id]) => sources[nextIds.indexOf(id)]?.from.map((j) => ids[j]) ?? [])), shared = (b) => (b.class === bus.class ? b.mesh.filter(([id]) => members.has(id)).length : 0);
    const best = free.reduce((x, b) => (shared(b) > (x ? shared(x) : 0) ? b : x), undefined);
    if (best) { found.set(bus.id, best); free.splice(free.indexOf(best), 1); }
  }
  return found;
}

/** The nodes, groups and duos of an input, by the id of their box: what the author wrote on each, and the box round it. */
function boxesOf(doc) {
  const duoOf = new Map(Object.entries(doc.duos ?? {}).flatMap(([id, duo]) => duo.nodes.map((node) => [node, `:duo:${id}`])));
  return new Map([...Object.entries(doc.nodes).map(([id, node]) => [id, { text: textOf({ ...node, group: undefined }), parent: duoOf.get(id) ?? (node.group || undefined) }]),
    ...Object.entries(doc.duos ?? {}).map(([id, duo]) => [`:duo:${id}`, { text: textOf({ ...duo, nodes: undefined }), parent: doc.nodes[duo.nodes[0]].group || undefined }]),
    ...Object.entries(doc.groups).map(([id, group]) => [id, { text: textOf({ ...group, parent: undefined }), parent: group.parent || undefined }])]);
}

/** Whether the edit changed a node, group or duo: another text, or another box round it. A new link changes none of its two nodes. */
function changedBy({ doc, next }) {
  const before = boxesOf(doc), after = boxesOf(next);
  const lifted = (id) => { let up = before.get(id).parent; while (up !== undefined && !after.has(up)) up = before.get(up).parent; return up; };
  const elsewhere = (id) => id !== undefined && ((before.has(id) && lifted(id) !== after.get(id).parent) || elsewhere(after.get(id).parent));
  return (id) => after.has(id) && (before.get(id)?.text !== after.get(id).text || elsewhere(id));
}

/** Whether a result leaves alone all that the edit did not change (`changedBy`). Each such node keeps its centre, or moves it by `most` px at most.
 * Each frame and bus holds its old box, and each linked port or link end of them keeps its place, on its node when that moved. */
function leavesAlone(edit, most = 0) {
  const { nextIds, ids, old, drawing } = edit, changed = changedBy(edit), sources = oldLinks(edit), buses = busesOf(edit, sources), oldItems = byId(old.items), items = byId(drawing.items);
  const holds = (a, b, by = { x: 0, y: 0 }) => a.x <= b.x + by.x + STILL && a.y <= b.y + by.y + STILL && a.x + a.w >= b.x + by.x + b.w - STILL && a.y + a.h >= b.y + by.y + b.h - STILL;
  const way = (id) => { const a = oldItems.get(id), b = items.get(id); return b?.kind === 'node' && a?.kind === 'node' ? { x: centre(b).x - centre(a).x, y: centre(b).y - centre(a).y } : { x: 0, y: 0 }; };
  const boxes = drawing.items.every((b) => { const was = b.mesh ? buses.get(b.id) : oldItems.get(b.id); return was?.kind !== b.kind || changed(b.id) || (holds(b, was, way(b.id)) && Math.hypot(way(b.id).x, way(b.id).y) <= most + STILL); });
  // A named port by its name, and an unnamed end by its link.
  const pins = byId(drawing.pins), oldPins = byId(old.pins), wires = byId(drawing.links), oldWires = byId(old.links), pairs = drawing.pins.filter((p) => p.kind === 'named' && oldPins.has(p.id)).map((p) => [oldPins.get(p.id), p]);
  for (const [i, { from, sure }] of sources.entries()) {
    const wire = wires.get(nextIds[i]), was = sure ? oldWires.get(ids[from[0]]) : undefined;
    if (!wire || !was) continue;
    const now = [pins.get(wire.from), pins.get(wire.to)], then = [oldPins.get(was.from), oldPins.get(was.to)], turned = now[0].owner !== then[0].owner && now[0].owner === then[1].owner;
    if (turned) then.reverse();
    pairs.push(...now.flatMap((p, k) => (p.kind !== 'named' && then[k].kind !== 'named' && p.owner === then[k].owner ? [[then[k], p]] : [])));
  }
  const seated = (was, p) => { const by = way(p.owner), c = centre(was); return was.side === p.side && near({ x: c.x + by.x, y: c.y + by.y }, centre(p)); };
  return boxes && pairs.every(([was, p]) => !was.active || !p.active || changed(p.owner) || seated(was, p));
}

/** The route from the edge of what is painted for the port at its first point: the text of a port with a compact label, else its box. A dot, and an
 * outer end, hide nothing. */
function paintedFrom(points, pin, outer) {
  if (pin.kind !== 'named' || outer) return [...points];
  const { label } = pin, text = label && !pin.fan && (pin.labelStyle === undefined ? label.font === 9 && label.weight === 400 : pin.labelStyle === 'compact');
  const size = !text ? [pin.w, pin.h] : pin.textRotation === -90 ? [label.h, label.w] : [label.w, label.h], c = centre(pin), half = [Math.min(size[0], pin.w) / 2, Math.min(size[1], pin.h) / 2];
  const inside = (p) => Math.abs(p.x - c.x) < half[0] && Math.abs(p.y - c.y) < half[1], out = points.findIndex((p, i) => i > 0 && !inside(p));
  if (out < 0) return [...points];
  const a = points[out - 1], b = points[out], dx = b.x - a.x, dy = b.y - a.y;
  const part = Math.min(dx ? (half[0] - Math.sign(dx) * (a.x - c.x)) / Math.abs(dx) : 1, dy ? (half[1] - Math.sign(dy) * (a.y - c.y)) / Math.abs(dy) : 1), t = Math.max(0, Math.min(1, part));
  return [{ x: a.x + t * dx, y: a.y + t * dy }, ...points.slice(out)];
}

/** What makes a drawing hard to read: its crossings, its bends, the links with a detour of more than one size unit, and the nodes and frames out of
 * every row and column of their box. */
function faultsOf({ items, links, pins }, unit) {
  const turn = (a, b, c) => (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x), long = (a, b) => Math.hypot(b.x - a.x, b.y - a.y), legs = (w) => w.points.slice(1).map((b, i) => [w.points[i], b]);
  const cross = ([a, b], [c, d]) => turn(a, b, c) * turn(a, b, d) < 0 && turn(c, d, a) * turn(c, d, b) < 0;
  const ends = byId(pins), objects = items.filter((b) => !b.mesh);
  let crossings = 0, bends = 0, detours = 0, alone = 0;
  for (const [i, w] of links.entries()) {
    const own = legs(w), p = w.points;
    for (const o of links.slice(0, i)) for (const leg of legs(o)) crossings += own.filter((l) => cross(l, leg)).length;
    for (let k = 2; k < p.length; k++) if (Math.abs(turn(p[k - 2], p[k - 1], p[k])) > STILL && !near(p[k - 1], p[k])) bends++;
    // A reader sees the link between the two names only.
    const seen = paintedFrom(paintedFrom(p, ends.get(w.from), ['from', 'both'].includes(w.outerEnds)).reverse(), ends.get(w.to), ['to', 'both'].includes(w.outerEnds));
    if (seen.slice(1).reduce((n, b, k) => n + long(seen[k], b), 0) - long(seen[0], seen.at(-1)) > unit) detours++;
  }
  for (const b of objects) {
    const others = objects.filter((o) => o !== b && o.parent === b.parent).map(centre), c = centre(b);
    if (others.length > 0 && !others.some((o) => Math.abs(o.x - c.x) < LEVEL || Math.abs(o.y - c.y) < LEVEL)) alone++;
  }
  return { crossings, bends, detours, alone };
}

/** Whether a result moves the unchanged nodes a very short way only, so that the longest way of a changed node gets much shorter than in `first`,
 * and is no worse to read than that. */
function shortShift(api, edit, first) {
  const { items, pins } = api.makeNetwork(edit.next), nodes = items.filter((b) => b.kind !== 'group'), ink = (list) => list.reduce((n, r) => n + r.w * r.h, 0);
  const unit = Math.max(1, Math.sqrt((ink(nodes) + ink(pins)) / Math.max(1, nodes.length))), changed = changedBy(edit), before = byId(edit.old.items);
  const longest = (d) => Math.max(0, ...d.items.filter((b) => b.kind === 'node' && before.get(b.id)?.kind === 'node' && changed(b.id)).map((b) => { const p = centre(before.get(b.id)), q = centre(b); return Math.hypot(q.x - p.x, q.y - p.y); }));
  if (longest(first) - longest(edit.drawing) < SAVED * unit || !leavesAlone(edit, SHIFT * unit)) return false;
  const was = faultsOf(first, unit), now = faultsOf(edit.drawing, unit);
  return Object.keys(was).every((key) => now[key] <= was[key]);
}

/** The motion that a reader sees: the way of each old node with another centre, and a price for the node. */
function motionOf(old, drawing) {
  const before = byId(old.items);
  return drawing.items.reduce((sum, b) => { const was = before.get(b.id); if (b.kind !== 'node' || was?.kind !== 'node') return sum; const p = centre(was), q = centre(b); return near(p, q) ? sum : sum + NODE_WAY + Math.hypot(q.x - p.x, q.y - p.y); }, 0);
}

/** The objects, boxes, ports and routes with a change, against the lists of the report. */
function reportProblems(edit) {
  const { doc, next, ids, nextIds, report, old, drawing } = edit, found = [], oldItems = byId(old.items), oldPins = byId(old.pins), bodies = byId(drawing.items), pins = byId(drawing.pins), sources = oldLinks(edit);
  const compare = (name, changed, listed, verb = 'changed') => {
    const a = new Set(changed), b = new Set(listed);
    if (b.size < listed.length) found.push(`a ${name} is in the report two times`);
    for (const id of a) if (!b.has(id)) found.push(`${name} ${id} ${verb} and is not in the report`);
    for (const id of b) if (!a.has(id)) found.push(`${name} ${id} is in the report and not ${verb}`);
  };
  const buses = busesOf(edit, sources), before = new Map(drawing.items.flatMap((b) => { const was = b.mesh ? buses.get(b.id) : oldItems.get(b.id); return was?.kind === b.kind ? [[b.id, was]] : []; }));
  const both = drawing.items.filter((b) => before.has(b.id)), size = (a, b) => a.w !== b.w || a.h !== b.h;

  // The objects that only one of the drawings has. When the number of ports of one name changed, none of them is one from before.
  const name = (p) => `${p.owner} ${p.id.replace(/#[1-9]\d*$/, '')}`, named = (d) => d.pins.filter((p) => p.kind === 'named'), had = countBy(named(old), name), has = countBy(named(drawing), name);
  const holds = (p) => p.kind === 'named' && oldPins.has(p.id) && pins.has(p.id) && oldItems.get(p.owner)?.kind === bodies.get(p.owner)?.kind, stays = (p) => holds(p) && had.get(name(p)) === has.get(name(p));
  for (const [list, d, other, verb] of [[report.added, drawing, oldItems, 'added'], [report.removed, old, bodies, 'removed']]) {
    for (const kind of ['node', 'group']) compare(kind, d.items.filter((b) => b.kind === kind && other.get(b.id)?.kind !== kind).map((b) => b.id), list[`${kind}s`], verb);
    compare('port', named(d).filter((p) => !stays(p)).map((p) => p.id), list.ports, verb);
  }

  compare('node', both.filter((b) => b.kind === 'node' && !near(centre(b), centre(before.get(b.id)))).map((b) => b.id), report.movedNodes.map((n) => n.id));
  compare('box', both.filter((b) => size(b, before.get(b.id)) || (b.kind !== 'node' && !near(b, before.get(b.id)))).map((b) => b.id), report.resized.map((b) => b.id));
  const moved = named(drawing).filter(stays).filter((p) => {
    const was = oldPins.get(p.id), a = before.get(p.owner), b = bodies.get(p.owner), c = centre(was), way = size(a, b) ? { x: 0, y: 0 } : { x: b.x - a.x, y: b.y - a.y };
    return was.side !== p.side || !near({ x: c.x + way.x, y: c.y + way.y }, centre(p));
  });
  compare('port', moved.map((p) => p.id), report.movedPorts.map((p) => p.id));

  // The places that the report gives.
  const wrong = (kind, list, right) => { for (const entry of list) if (!right(entry)) found.push(`${kind} ${entry.id} has another place or size than the report says`); };
  const placed = (claim, r) => r && near(claim, centre(r)), sized = (claim, r) => r && !size(claim, r);
  wrong('node', report.movedNodes, (n) => placed(n.from, before.get(n.id)) && placed(n.to, bodies.get(n.id)) && Math.abs(Math.hypot(n.to.x - n.from.x, n.to.y - n.from.y) - n.distance) <= STILL);
  wrong('box', report.resized, (b) => b.kind === bodies.get(b.id)?.kind && sized(b.from, before.get(b.id)) && sized(b.to, bodies.get(b.id)));
  wrong('port', report.movedPorts, (p) => placed(p.from, oldPins.get(p.id)) && placed(p.to, pins.get(p.id)) && p.from.side === oldPins.get(p.id).side && p.to.side === pins.get(p.id).side);
  for (const p of report.movedPorts) if ((p.cause === 'spare') !== (!oldPins.get(p.id)?.active && !!pins.get(p.id)?.active)) found.push(`port ${p.id} has the cause ${p.cause}`);

  // At level 1 no linked port moves but the ones of an edited object, so the edit is the cause.
  for (const p of report.movedPorts) if (p.cause === 'relaxed' && report.level === 1) found.push(`port ${p.id} has the cause relaxed at level 1`);

  const was = routesOf(doc, ids, old), now = routesOf(next, nextIds, drawing), added = new Set(report.added.links), listed = new Set(report.reroutedLinks.map((l) => l.id));
  // Which links are new is the check `links`. A link with more than one possible old route can be in the list or not.
  compare('link', nextIds.filter((id, i) => {
    const other = sources[i].from.filter((j) => was[j].text !== now[i].text).length;
    return added.has(id) || other === sources[i].from.length || (other > 0 && listed.has(id));
  }), report.reroutedLinks.map((l) => l.id));
  const shifted = new Set([...report.movedNodes, ...report.resized, ...report.movedPorts].map((o) => o.id)), oldBuses = new Map(old.items.flatMap((b) => (b.mesh ?? []).map(([id]) => [id, b.id])));
  for (const l of report.reroutedLinks) {
    const i = nextIds.indexOf(l.id), link = next.links[i], source = sources[i];
    if (!link || (l.cause === 'new') !== added.has(l.id)) { found.push(`link ${l.id} has the cause ${l.cause}`); continue; }
    if (added.has(l.id) || !source.sure || !source.from.length) continue;
    const old = doc.links[source.from[0]], bus = drawing.items.find((b) => b.mesh?.some(([id]) => id === l.id))?.id;
    if (linkKey(old) !== linkKey(link) && l.cause !== 'edited') found.push(`link ${l.id} was edited and has the cause ${l.cause}`);
    // Only an object at the link that has another place can relax it.
    const at = [link.from, link.to].flatMap((end) => [end.node ?? end.group, endText(end)]).concat(bus ?? [], oldBuses.get(ids[source.from[0]]) ?? []);
    if (l.cause === 'relaxed' && report.level === 1 && !at.some((id) => shifted.has(id))) found.push(`link ${l.id} has the cause relaxed, and nothing at it moved`);
  }

  const loose = nextIds.filter((id, i) => !added.has(id) && !sources[i].sure && ids.includes(id) && !now[i].bus && !was[ids.indexOf(id)].bus);
  compare('unreliable link', loose, report.unreliable.filter((u) => u.kind === 'link').map((u) => u.id), 'found');
  compare('unreliable port', named(drawing).filter((p) => holds(p) && !stays(p)).map((p) => p.id), report.unreliable.filter((u) => u.kind === 'port').map((u) => u.id), 'found');
  return found;
}

/**
 * The broken rules of one incremental result, `{ check: [problem, ...] }`. `levelOne(more, firm, order, beside)` gives the drawing of level 1 from a search with
 * `more` times the work, or undefined. With `firm` no standing box grows in it. `order`: the order in which the nodes that grow take their size.
 * With `beside` each object of the edit is beside the others in it, and not only in other free room.
 */
export function editProblems(api, edit, levelOne) {
  const { doc, next, origin, report, old, drawing } = edit, found = {};
  const add = (check, list) => { if (list.length > 0) found[check] = list; };
  const removal = pureRemoval(doc, next, origin);
  if (removal && (report.level !== 2 || report.gain)) {
    const before = byId(old.items), pins = byId(old.pins), at = (b) => [b.x, b.y, b.w, b.h], still = (p, q) => p.side === q.side && near(centre(p), centre(q));
    // The other ports of a repeated name have another number when one of them goes.
    const name = (p) => `${p.owner} ${p.id.replace(/#[1-9]\d*$/, '')}`, had = countBy(old.pins, name), has = countBy(drawing.pins, name);
    const moved = [...(report.gain ? ['a gain after a removal'] : []),
      ...drawing.items.filter((b) => b.kind !== 'mesh' && !same(at(b), at(before.get(b.id)))).map((b) => `${b.kind} ${b.id} moved`),
      ...drawing.pins.filter((p) => p.kind === 'named' && had.get(name(p)) === has.get(name(p)) && !still(p, pins.get(p.id))).map((p) => `port ${p.id} moved`)];
    if (report.gain || (moved.length > 0 && levelOne(LONGER, true))) add('removal', moved);
  }
  const longer = (beside) => ORDERS.reduce((found, order) => found ?? levelOne(LONGER, false, order, beside), undefined), first = report.level === 2 && !report.gain ? longer(false) : undefined;
  // Only a drawing in the free room gives way to a short shift.
  if (first && !(motionOf(old, drawing) < motionOf(old, first) && (leavesAlone(edit) || (shortShift(api, edit, first) && !longer(true))))) add('need', ['a longer search finds a valid drawing at level 1']);
  add('links', linkProblems(edit));
  if (report.level === 2 && next.placement?.some((relation) => relation.strength === 'preferred')) {
    const held = (d) => new Map(api.placementReport(next, d).map((r) => [JSON.stringify([r.operator, r.ids]), r.held])), after = held(drawing), base = levelOne(1);
    if (base) add('preference', [...held(base)].filter(([key, holds]) => holds && !after.get(key)).map(([key]) => `${key} no longer holds`));
    else if (report.gain) add('preference', ['a gain without a valid drawing at level 1']);
  }
  add('report', reportProblems(edit));
  return found;
}
