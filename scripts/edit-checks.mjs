/**
 * The rules that every incremental layout keeps, checked for each edit of the edit corpus (`edit-corpus.mjs`). The code here compares the
 * two inputs and the two drawings itself; it takes nothing from the report but the claims that it checks.
 *
 * Checks, by the name in the column `checks`:
 *   removal     After a pure removal every node, frame and port that stays keeps its place and size, unless no such drawing is valid, not
 *               with a longer search either.
 *   need        A result at level 2 without a gain has no valid drawing at level 1, not with a longer search either.
 *   links       The added and removed links of the report are the ones of the edit.
 *   preference  Each preferred relation that the drawing at level 1 keeps holds in the result.
 *   report      Each changed box, port and route is in the report, and nothing in the report is unchanged.
 */

/** How much more work than an ordinary search the search of `need` can use. */
const LONGER = 4;
/** Two places nearer than this, in px, are one: the roundoff of a centre. */
const STILL = 1e-5;

const near = (a, b) => Math.abs(a.x - b.x) <= STILL && Math.abs(a.y - b.y) <= STILL;
const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const byId = (list) => new Map(list.map((item) => [item.id, item]));
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sorted = (list) => [...list].sort();

const endText = (end) => `${end.node ?? end.group}${end.port === undefined ? '' : `.${end.port}${(end.ordinal ?? 1) === 1 ? '' : `#${end.ordinal}`}`}`;
/** What tells a link from the others: its ends and what the author wrote on it. */
const linkKey = (link) => JSON.stringify([endText(link.from), endText(link.to), Object.entries(link).filter(([key, value]) => value !== undefined && !['from', 'to', 'id'].includes(key)).sort(([a], [b]) => (a < b ? -1 : 1))]);

/** Whether the edit only removes objects. A node or group in a removed group goes to the group round it. */
function pureRemoval(doc, next, origin) {
  // An object outside each group can have the group ''.
  const groupOf = (id) => { let up = id || undefined; while (up !== undefined && !(up in next.groups)) up = doc.groups[up]?.parent || undefined; return up; };
  const stays = (before, after, parent) => Object.entries(after).every(([id, value]) => id in before && sameJson({ ...before[id], [parent]: groupOf(before[id][parent]) }, { ...value, [parent]: value[parent] || undefined }));
  const rest = (d) => { const copy = { ...d }; for (const key of ['nodes', 'groups', 'links', 'duos', 'placement', 'peers', 'primaryPath']) delete copy[key]; return copy; };
  return stays(doc.nodes, next.nodes, 'group') && stays(doc.groups, next.groups, 'parent') && Object.entries(next.duos ?? {}).every(([id, duo]) => sameJson(duo, doc.duos?.[id])) && sameJson(rest(next), rest(doc)) &&
    next.links.every((link, i) => origin[i] >= 0 && sameJson(link, doc.links[origin[i]]));
}

/** The added and removed links of the edit, by their keys. A link that gets another derived id by its ends is another link. */
function linkProblems({ doc, next, ids, nextIds, origin, report }) {
  const gone = new Set(doc.links.keys()), added = [], removed = [];
  for (const [i, link] of next.links.entries()) {
    const was = origin[i], old = doc.links[was];
    if (old && (link.id !== undefined || (endText(old.from) === endText(link.from) && endText(old.to) === endText(link.to)))) gone.delete(was);
    else added.push(i);
  }
  removed.push(...gone);
  const oldKey = new Map(ids.map((id, i) => [id, linkKey(doc.links[i])])), newKey = new Map(nextIds.map((id, i) => [id, linkKey(next.links[i])]));
  const claims = (list, keys) => sorted(list.map((id) => keys.get(id) ?? `unknown ${id}`));
  const claimed = [claims(report.added.links, newKey), claims(report.removed.links, oldKey)];
  const fits = (plus, minus) => sameJson(claimed, [sorted(plus.map((i) => newKey.get(nextIds[i]))), sorted(minus.map((i) => linkKey(doc.links[i])))]);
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

/** The route of each link of the author, as text: its points, or the taps of its two nodes on a bus. */
function routesOf(doc, ids, drawing) {
  const wires = byId(drawing.links), pins = byId(drawing.pins), buses = drawing.items.filter((item) => item.mesh), text = (points) => points.map((p) => `${p.x.toFixed(4)},${p.y.toFixed(4)}`).join(' ').replaceAll('-0.0000', '0.0000');
  return doc.links.map((link, i) => {
    const wire = wires.get(ids[i]);
    if (wire) return text(wire.points);
    const bus = buses.find((item) => item.mesh.some(([id]) => id === ids[i]));
    return `bus ${[link.from, link.to].map((end) => text(drawing.links.find((w) => pins.get(w.to).owner === bus?.id && pins.get(w.from).owner === end.node)?.points ?? [])).join(' and ')}`;
  });
}

/** The nodes, boxes, ports and routes with another place, against the lists of the report. */
function reportProblems({ doc, next, ids, nextIds, origin, report, old, drawing }) {
  const found = [], before = byId(old.items), oldPins = byId(old.pins), bodies = byId(drawing.items);
  const compare = (name, changed, listed) => {
    const a = new Set(changed), b = new Set(listed);
    for (const id of a) if (!b.has(id)) found.push(`${name} ${id} changed and is not in the report`);
    for (const id of b) if (!a.has(id)) found.push(`${name} ${id} is in the report and did not change`);
  };
  // The id of a bus has a number that another link can change, so a bus has no name to compare.
  const both = drawing.items.filter((b) => b.kind !== 'mesh' && before.get(b.id)?.kind === b.kind), size = (a, b) => a.w !== b.w || a.h !== b.h;
  compare('node', both.filter((b) => b.kind === 'node' && !near(centre(b), centre(before.get(b.id)))).map((b) => b.id), report.movedNodes.map((n) => n.id));
  compare('box', both.filter((b) => size(b, before.get(b.id)) || (b.kind === 'group' && !near(b, before.get(b.id)))).map((b) => b.id), report.resized.filter((b) => b.kind !== 'mesh').map((b) => b.id));
  const name = (p) => `${p.owner} ${p.id.replace(/#[1-9]\d*$/, '')}`, count = (list) => { const n = new Map(); for (const p of list) if (p.kind === 'named') n.set(name(p), (n.get(name(p)) ?? 0) + 1); return n; };
  const had = count(old.pins), has = count(drawing.pins);
  const moved = drawing.pins.filter((p) => {
    const was = oldPins.get(p.id), a = before.get(p.owner), b = bodies.get(p.owner);
    if (p.kind !== 'named' || !was || a?.kind !== b.kind || had.get(name(p)) !== has.get(name(p))) return false;
    const c = centre(was), way = size(a, b) ? { x: 0, y: 0 } : { x: b.x - a.x, y: b.y - a.y };
    return was.side !== p.side || !near({ x: c.x + way.x, y: c.y + way.y }, centre(p));
  });
  compare('port', moved.map((p) => p.id), report.movedPorts.map((p) => p.id));
  for (const p of report.movedPorts) if ((p.cause === 'spare') !== (!oldPins.get(p.id)?.active && !!drawing.pins.find((q) => q.id === p.id)?.active)) found.push(`port ${p.id} has the cause ${p.cause}`);
  // Links that nothing tells apart have no old route of their own when their number changed.
  const keys = (list) => { const n = new Map(); for (const link of list) n.set(linkKey(link), (n.get(linkKey(link)) ?? 0) + 1); return n; };
  const oldKeys = keys(doc.links), newKeys = keys(next.links), was = routesOf(doc, ids, old), now = routesOf(next, nextIds, drawing), loose = new Set(report.unreliable.map((u) => u.id)), added = new Set(report.added.links);
  const sure = next.links.map((link, i) => !loose.has(nextIds[i]) && (added.has(nextIds[i]) || (origin[i] >= 0 && (newKeys.get(linkKey(link)) === 1 || oldKeys.get(linkKey(link)) === newKeys.get(linkKey(link))))));
  const names = new Set(nextIds.filter((_, i) => sure[i]));
  compare('link', next.links.flatMap((_, i) => (sure[i] && (added.has(nextIds[i]) || now[i] !== was[origin[i]]) ? [nextIds[i]] : [])), report.reroutedLinks.map((l) => l.id).filter((id) => names.has(id)));
  for (const l of report.reroutedLinks) if ((l.cause === 'new') !== added.has(l.id)) found.push(`link ${l.id} has the cause ${l.cause}`);
  return found;
}

/**
 * The broken rules of one incremental result, `{ check: [problem, ...] }`. `levelOne(more, firm)` gives the drawing of level 1 from a search with
 * `more` times the work, or undefined. With `firm` no standing box grows in it.
 */
export function editProblems(api, edit, levelOne) {
  const { doc, next, origin, report, old, drawing } = edit, found = {};
  const add = (check, list) => { if (list.length > 0) found[check] = list; };
  const removal = pureRemoval(doc, next, origin);
  if (removal && (report.level !== 2 || report.gain)) {
    const before = byId(old.items), pins = byId(old.pins), at = (b) => [b.x, b.y, b.w, b.h], still = (p, q) => p.side === q.side && near(centre(p), centre(q));
    const moved = [...(report.gain ? ['a gain after a removal'] : []),
      ...drawing.items.filter((b) => b.kind !== 'mesh' && !sameJson(at(b), at(before.get(b.id)))).map((b) => `${b.kind} ${b.id} moved`),
      ...drawing.pins.filter((p) => p.kind === 'named' && pins.has(p.id) && !still(p, pins.get(p.id))).map((p) => `port ${p.id} moved`)];
    if (report.gain || (moved.length > 0 && levelOne(LONGER, true))) add('removal', moved);
  }
  if (report.level === 2 && !report.gain && levelOne(LONGER)) add('need', ['a longer search finds a valid drawing at level 1']);
  add('links', linkProblems(edit));
  if (report.gain && next.placement?.some((relation) => relation.strength === 'preferred')) {
    const held = (d) => new Map(api.placementReport(next, d).map((r) => [JSON.stringify([r.operator, r.ids]), r.held])), after = held(drawing), base = levelOne(1);
    add('preference', base ? [...held(base)].filter(([key, holds]) => holds && !after.get(key)).map(([key]) => `${key} no longer holds`) : ['a gain without a valid drawing at level 1']);
  }
  add('report', reportProblems(edit));
  return found;
}
