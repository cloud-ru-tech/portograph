/**
 * The measurement of one sheet, shared by `corpus.mjs` and `sweep.mjs`: lay it out, save and restore it, export it, and check the result
 * against the authored input with code that does not come from the engine.
 *
 * The engine is the library `dist/index.js` (`gate-lib.mjs`, `REQUIRED_EXPORTS`). The checks here read the parsed input (`parse`), the
 * restored drawing and the exported files. They count bends and crossings again, follow every authored node, group, port and link into
 * the drawing and the draw.io file, and compare the replay byte for byte. A check names each problem it finds; nothing is skipped.
 *
 * The drawing is the `Drawing` of `src/auto/types.ts`: `items` (bodies of nodes, groups and mesh buses), `pins` (terminals on a face),
 * `links` (cables with a polyline from terminal centre to terminal centre, or from the outer
 * end of a named port that `outerEnds` names) and `canvas`.
 */
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { CHECKS, COLUMNS, ROOT, failure, oneLine } from './gate-lib.mjs';
import { firstDifference, topologyKey } from './r3-lib.mjs';

/** Geometry tolerance in px: the engine's own `eps` (src/auto/evaluate.ts) and the float noise of a JSON round trip. */
const EPS = 1e-5;
/** At most this many problems of one check are kept for one sheet; the rest are counted. */
const KEEP = 20;

const finite = (value) => typeof value === 'number' && Number.isFinite(value);
const finitePoint = (p) => p !== null && typeof p === 'object' && finite(p.x) && finite(p.y);
const finiteRect = (r) => finitePoint(r) && finite(r.w) && finite(r.h) && r.w > 0 && r.h > 0;
const right = (r) => r.x + r.w;
const bottom = (r) => r.y + r.h;
const centre = (r) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const near = (a, b) => Math.abs(a.x - b.x) <= EPS && Math.abs(a.y - b.y) <= EPS;
// An outer end (`outerEnds` of a cable) stands on a named port, on the line through its
// centre along the face normal, on the side of its link and inside the port box: outward of
// the centre, or inward for a link that runs inside the frame of the port. The engine puts
// it on the edge of the painted name; this check needs no text measure.
const outerEnd = (pin, p, inward) => {
  if (pin.kind !== 'named') return false;
  const c = centre(pin), row = pin.side === 'N' || pin.side === 'S';
  const along = row ? p.x - c.x : p.y - c.y, across = row ? p.y - c.y : p.x - c.x;
  const out = (pin.side === 'N' || pin.side === 'W' ? -across : across) * (inward ? -1 : 1), half = (row ? pin.h : pin.w) / 2;
  return Math.abs(along) <= EPS && out > EPS && out <= half + EPS;
};
const holds = (outer, inner) => inner.x >= outer.x - EPS && inner.y >= outer.y - EPS && right(inner) <= right(outer) + EPS && bottom(inner) <= bottom(outer) + EPS;
const holdsPoint = (outer, p) => holds(outer, { x: p.x, y: p.y, w: 0, h: 0 });
const visible = (text) => typeof text === 'string' && text.trim() !== '';

function portText(end, separator) {
  const owner = 'group' in end ? end.group : end.node;
  if (end.port === undefined) return owner;
  const name = `${owner}${separator}${end.port}`;
  return (end.ordinal ?? 1) === 1 ? name : `${name}#${end.ordinal}`;
}

/** The end text in a drawing's link id: an owner id, or `owner.port` with `#n` for repeated names. */
export const endText = (end) => portText(end, '.');

/** The link ids of the drawing, in input order: the authored `id`, else `<from>~<to>`, then `@2`, `@3` for a repeat (src/link-id.ts). */
export function drawingLinkIds(doc) {
  return derivedIds(doc, endText, '~');
}

/** The end of a link in the draw.io contract: an owner id, or `owner:port` with `#n` for repeated names. */
export const contractEnd = (end) => portText(end, ':');

/** The `pg-id` of each link in the draw.io binding contract (section 2.1), in input order: rule 1, else rule 2 and rule 3. */
export function contractLinkIds(doc) {
  return derivedIds(doc, contractEnd, '->');
}

function derivedIds(doc, text, separator) {
  const seen = new Map();
  return doc.links.map((link) => {
    if (link.id !== undefined) return link.id;
    const base = `${text(link.from)}${separator}${text(link.to)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}@${n}`;
  });
}

/** Every declared port of a node or group, with the ordinal of its name on that owner. */
export function declaredPorts(doc) {
  const portsOf = (kind, owners) => Object.entries(owners).flatMap(([id, value]) => {
    const seen = new Map();
    return (value.ports ?? []).map((port) => {
      const ordinal = (seen.get(port.name) ?? 0) + 1;
      seen.set(port.name, ordinal);
      return { [kind]: id, port: port.name, ordinal, class: port.class, meta: port.meta };
    });
  });
  return [...portsOf('node', doc.nodes), ...portsOf('group', doc.groups)];
}

/**
 * The duos that get a frame: both members have the same parent (both at the root counts). Each is `{ id, nodes, label, parent }`, where
 * `parent` is the former parent of both members (`undefined` at the root). A duo whose members have two parents stays a peer relation only.
 */
export function framedDuos(doc) {
  return Object.entries(doc.duos ?? {}).flatMap(([id, duo]) => {
    const [left, right] = duo.nodes;
    const a = doc.nodes[left]?.group || undefined, b = doc.nodes[right]?.group || undefined;
    return a === b ? [{ id, nodes: [left, right], label: duo.label, parent: a }] : [];
  });
}

/** Direction changes along a polyline: a turn between two segments of non-zero length. A straight run through a point and a reversal are no bend. */
export function bendCount(points) {
  const kept = points.filter((p, index) => index === 0 || !near(p, points[index - 1]));
  let bends = 0;
  for (let index = 2; index < kept.length; index++) {
    const [a, b, c] = [kept[index - 2], kept[index - 1], kept[index]];
    if (Math.abs((b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x)) > EPS) bends++;
  }
  return bends;
}

const side = (a, b, p) => (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);

/** Proper crossings between segments of two different cables: each segment has the ends of the other strictly on its two sides. */
export function crossingCount(links) {
  const segments = links.flatMap((link, owner) => link.points.slice(1).map((b, index) => ({ owner, a: link.points[index], b })))
    .filter(({ a, b }) => !near(a, b))
    .map((s) => ({ ...s, minX: Math.min(s.a.x, s.b.x), maxX: Math.max(s.a.x, s.b.x), minY: Math.min(s.a.y, s.b.y), maxY: Math.max(s.a.y, s.b.y) }))
    .sort((s, t) => s.minX - t.minX);
  let crossings = 0;
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i];
    for (let j = i + 1; j < segments.length && segments[j].minX <= s.maxX; j++) {
      const t = segments[j];
      if (s.owner === t.owner || t.maxY < s.minY || t.minY > s.maxY) continue;
      if (side(s.a, s.b, t.a) * side(s.a, s.b, t.b) < 0 && side(t.a, t.b, s.a) * side(t.a, t.b, s.b) < 0) crossings++;
    }
  }
  return crossings;
}

/** A list of problems with a cap: `add` keeps the first `KEEP` and counts the rest. */
function problems() {
  const kept = [];
  let more = 0;
  return {
    add(text) { if (kept.length < KEEP) kept.push(text); else more++; },
    list: () => (more > 0 ? [...kept, `... and ${more} more`] : kept),
  };
}

function unique(list, key, name, found) {
  const map = new Map();
  for (const item of list) {
    if (map.has(key(item))) found.add(`${name} ${key(item)} appears twice`);
    else map.set(key(item), item);
  }
  return map;
}

/**
 * Whether the drawing carries the input: every node and group once with its parent, every declared port once on its owner, every link once
 * with its two ends, or once as a member of a complete mesh bus with one tap per member node. A framed duo (`framedDuos`) is one internal
 * group with `duoId`, in the former parent of its members, around exactly its two members. Nothing else is drawn.
 */
export function wiringProblems(doc, drawing) {
  const found = problems();
  const bodies = unique(drawing.items, (item) => item.id, 'item', found);
  const pins = unique(drawing.pins, (pin) => pin.id, 'terminal', found);
  const wires = unique(drawing.links, (wire) => wire.id, 'cable', found);
  for (const [id, group] of Object.entries(doc.groups)) {
    const body = bodies.get(id);
    if (body?.kind !== 'group') found.add(`group ${id} is not drawn as a group`);
    else if ((body.parent ?? undefined) !== (group.parent || undefined)) found.add(`group ${id} has parent ${body.parent ?? '(none)'}, the input says ${group.parent || '(none)'}`);
  }
  // A framed duo is an internal group with `duoId`, inside the former parent of its members, around exactly its two members.
  const duoFrame = new Map();
  const frames = new Map();
  for (const body of drawing.items) {
    if (body.kind !== 'group' || body.duoId === undefined) continue;
    if (frames.has(body.duoId)) found.add(`duo ${body.duoId} has two frames, ${frames.get(body.duoId).id} and ${body.id}`);
    else frames.set(body.duoId, body);
  }
  const framed = framedDuos(doc);
  const framedIds = new Set(framed.map((duo) => duo.id));
  for (const duo of framed) {
    const frame = frames.get(duo.id);
    if (frame === undefined) { found.add(`duo ${duo.id} of ${duo.nodes.join(' and ')} has no frame`); continue; }
    if ((frame.parent ?? undefined) !== duo.parent) found.add(`the frame of duo ${duo.id} has parent ${frame.parent ?? '(none)'}, its members are in ${duo.parent ?? '(none)'}`);
    if (frame.id in doc.groups || frame.id in doc.nodes) found.add(`the frame of duo ${duo.id} takes the input id ${frame.id}`);
    for (const node of duo.nodes) duoFrame.set(node, frame.id);
    const inside = drawing.items.filter((item) => item.parent === frame.id).map((item) => item.id).sort();
    const members = [...duo.nodes].sort();
    if (JSON.stringify(inside) !== JSON.stringify(members)) found.add(`the frame of duo ${duo.id} holds ${inside.join(', ') || 'nothing'}, not ${members.join(' and ')}`);
  }
  for (const [id, frame] of frames) {
    if (!framedIds.has(id)) found.add(`frame ${frame.id} is for duo ${id}, which ${doc.duos?.[id] ? 'has members with two parents and stays a peer relation' : 'is not in the input'}`);
  }
  for (const [id, node] of Object.entries(doc.nodes)) {
    const body = bodies.get(id);
    const expected = duoFrame.get(id) ?? (node.group || undefined);
    if (body?.kind !== 'node') found.add(`node ${id} is not drawn as a node`);
    else if ((body.parent ?? undefined) !== expected) found.add(`node ${id} has parent ${body.parent ?? '(none)'}, the input says ${expected ?? '(none)'}${duoFrame.has(id) ? ' (its duo frame)' : ''}`);
  }
  for (const body of drawing.items) {
    if (body.kind === 'mesh' || (body.kind === 'group' && body.duoId !== undefined)) continue;
    if (!(body.kind === 'node' ? doc.nodes : doc.groups)[body.id]) found.add(`${body.kind} ${body.id} is drawn but not in the input`);
  }
  const declared = new Set();
  for (const port of declaredPorts(doc)) {
    const id = endText(port);
    const owner = 'group' in port ? port.group : port.node;
    declared.add(id);
    const pin = pins.get(id);
    if (pin === undefined) found.add(`port ${id} is not drawn`);
    else if (pin.kind !== 'named' || pin.owner !== owner) found.add(`port ${id} is drawn as a ${pin.kind} terminal of ${pin.owner}`);
  }
  for (const pin of drawing.pins) {
    if (!bodies.has(pin.owner)) found.add(`terminal ${pin.id} belongs to ${pin.owner}, which is not drawn`);
    if (pin.kind === 'named' && !declared.has(pin.id)) found.add(`named terminal ${pin.id} is not a declared port`);
  }
  const ids = drawingLinkIds(doc);
  const byId = new Map(ids.map((id, index) => [id, doc.links[index]]));
  const used = new Set();
  const meshOf = new Map();
  for (const body of drawing.items.filter((item) => item.kind === 'mesh')) {
    for (const [id] of body.mesh ?? []) {
      if (meshOf.has(id)) found.add(`link ${id} is a member of two mesh buses`);
      meshOf.set(id, body);
    }
    meshProblems(body, byId, wires, pins, used, found);
  }
  const primary = new Set(doc.primaryPath ?? []);
  for (const [index, link] of doc.links.entries()) {
    const id = ids[index];
    if (meshOf.has(id)) {
      if (wires.has(id)) found.add(`link ${id} is drawn as a cable and as a mesh bus member`);
      continue;
    }
    const wire = wires.get(id);
    if (wire === undefined) { found.add(`link ${id} is not drawn`); continue; }
    used.add(id);
    for (const [end, pinId] of [[link.from, wire.from], [link.to, wire.to]]) {
      const problem = endProblem(end, pins.get(pinId), pinId);
      if (problem !== undefined) found.add(`link ${id}: ${problem}`);
    }
    if (wire.primary !== primary.has(id)) found.add(`link ${id} is ${wire.primary ? '' : 'not '}drawn as a primary path, the input says ${primary.has(id) ? '' : 'not '}primary`);
    if (visible(link.label) !== visible(wire.label?.text)) found.add(`link ${id} ${visible(link.label) ? 'lost its label' : 'has a label the input does not give'}`);
  }
  for (const wire of drawing.links) if (!used.has(wire.id)) found.add(`cable ${wire.id} is not an input link or a mesh tap`);
  return found.list();
}

/** Why a drawn terminal is not the authored end, or `undefined`. */
function endProblem(end, pin, pinId) {
  if (pin === undefined) return `terminal ${pinId} is not drawn`;
  if (end.port !== undefined) {
    const owner = 'group' in end ? end.group : end.node;
    return pin.kind === 'named' && pin.id === endText(end) && pin.owner === owner
      ? undefined : `end ${endText(end)} is drawn on ${pin.kind} ${pin.id}`;
  }
  if ('group' in end) return pin.kind === 'frame' && pin.owner === end.group ? undefined : `end ${end.group} is a frame, drawn on ${pin.kind} ${pin.id}`;
  return pin.kind === 'anonymous' && pin.owner === end.node ? undefined : `end ${end.node} is unnamed, drawn on ${pin.kind} ${pin.id}`;
}

/** A mesh bus is a complete graph of one overlay class on three or more nodes, with one tap from each member node to the bus. */
function meshProblems(body, byId, wires, pins, used, found) {
  const owners = new Set();
  const pairs = new Set();
  for (const [id, from, to] of body.mesh ?? []) {
    const link = byId.get(id);
    if (link === undefined) { found.add(`mesh ${body.id} has member ${id}, which is no input link`); continue; }
    if (from !== endText(link.from) || to !== endText(link.to)) found.add(`mesh ${body.id} member ${id} has ends ${from} and ${to}, the input says ${endText(link.from)} and ${endText(link.to)}`);
    if (!('node' in link.from) || !('node' in link.to)) { found.add(`mesh ${body.id} member ${id} does not join two nodes`); continue; }
    if (!(link.class ?? '').split(/\s+/).includes(body.class)) found.add(`mesh ${body.id} of class ${body.class} has member ${id} of class ${link.class ?? '(none)'}`);
    const pair = [link.from.node, link.to.node].sort().join('\u0000');
    if (link.from.node === link.to.node || pairs.has(pair)) found.add(`mesh ${body.id} member ${id} repeats a pair or joins a node to itself`);
    pairs.add(pair);
    owners.add(link.from.node);
    owners.add(link.to.node);
  }
  const n = owners.size;
  if (n < 3 || pairs.size !== (n * (n - 1)) / 2) found.add(`mesh ${body.id} has ${pairs.size} pairs on ${n} nodes, not a complete graph on three or more`);
  const tapped = new Map();
  for (const wire of wires.values()) {
    const to = pins.get(wire.to);
    if (to?.owner !== body.id) continue;
    used.add(wire.id);
    const owner = pins.get(wire.from)?.owner;
    if (!owners.has(owner)) found.add(`mesh ${body.id} tap ${wire.id} starts on ${owner ?? '(nothing)'}, no member node`);
    else tapped.set(owner, (tapped.get(owner) ?? 0) + 1);
  }
  for (const owner of owners) if (tapped.get(owner) !== 1) found.add(`mesh ${body.id} has ${tapped.get(owner) ?? 0} taps from ${owner}, not one`);
}

/** Whether the drawing is well formed: finite boxes inside the canvas, each body inside its frame, each terminal on its owner's face, each cable end on its terminal. */
export function geometryProblems(drawing) {
  const found = problems();
  const canvas = drawing.canvas;
  if (!finiteRect(canvas ?? {})) { found.add('the canvas is not a finite box'); return found.list(); }
  const bodies = new Map(drawing.items.map((item) => [item.id, item]));
  for (const body of drawing.items) {
    if (!finiteRect(body)) { found.add(`${body.kind} ${body.id} is not a finite box`); continue; }
    if (!holds(canvas, body)) found.add(`${body.kind} ${body.id} leaves the canvas`);
    const parent = body.parent === undefined ? undefined : bodies.get(body.parent);
    if (body.parent !== undefined && parent === undefined) found.add(`${body.kind} ${body.id} names frame ${body.parent}, which is not drawn`);
    else if (parent !== undefined && finiteRect(parent) && !holds(parent, body)) found.add(`${body.kind} ${body.id} leaves its frame ${parent.id}`);
  }
  const pins = new Map(drawing.pins.map((pin) => [pin.id, pin]));
  for (const pin of drawing.pins) {
    const owner = bodies.get(pin.owner);
    if (!finiteRect(pin)) { found.add(`terminal ${pin.id} is not a finite box`); continue; }
    if (!holds(canvas, pin)) found.add(`terminal ${pin.id} leaves the canvas`);
    if (owner === undefined || !finiteRect(owner)) continue;
    const c = centre(pin);
    const across = { N: c.y - owner.y, S: c.y - bottom(owner), W: c.x - owner.x, E: c.x - right(owner) }[pin.side];
    const along = pin.side === 'N' || pin.side === 'S' ? [pin.x - owner.x, right(owner) - right(pin)] : [pin.y - owner.y, bottom(owner) - bottom(pin)];
    if (across === undefined) found.add(`terminal ${pin.id} has no face (side ${pin.side})`);
    else if (Math.abs(across) > EPS || Math.min(...along) < -EPS) found.add(`terminal ${pin.id} is off the ${pin.side} face of ${owner.id}`);
  }
  // The side of each end: inward when the port is on a group that is the owner of the other end or holds it at any depth.
  const inward = (end, other) => {
    const frame = pins.get(end)?.owner, seen = new Set();
    if (bodies.get(frame)?.kind !== 'group') return false;
    for (let id = pins.get(other)?.owner; id !== undefined && !seen.has(id); id = bodies.get(id)?.parent) {
      if (id === frame) return true;
      seen.add(id);
    }
    return false;
  };
  const uses = new Map(), sideOf = (end, other) => `${inward(end, other) ? 'in' : 'out'} ${end}`;
  for (const wire of drawing.links) for (const key of [sideOf(wire.from, wire.to), sideOf(wire.to, wire.from)]) uses.set(key, (uses.get(key) ?? 0) + 1);
  for (const wire of drawing.links) {
    if (!Array.isArray(wire.points) || wire.points.length < 2 || !wire.points.every(finitePoint)) { found.add(`cable ${wire.id} has no finite polyline`); continue; }
    if (!wire.points.every((p) => holdsPoint(canvas, p))) found.add(`cable ${wire.id} leaves the canvas`);
    if (![undefined, 'from', 'to', 'both'].includes(wire.outerEnds)) found.add(`cable ${wire.id} has unknown outer ends ${wire.outerEnds}`);
    for (const [end, other, point, k] of [[wire.from, wire.to, wire.points[0], 'from'], [wire.to, wire.from, wire.points.at(-1), 'to']]) {
      const pin = pins.get(end);
      if (pin === undefined || !finiteRect(pin)) continue;
      if (wire.outerEnds === k || wire.outerEnds === 'both') {
        if (pin.fan !== undefined || Math.max(uses.get(`in ${end}`) ?? 0, uses.get(`out ${end}`) ?? 0) !== 1) found.add(`cable ${wire.id} has an outer end on port ${end}, which has a fan or more than one link on one side`);
        if (!outerEnd(pin, point, inward(end, other))) found.add(`cable ${wire.id} does not end on its side of the centre line of named port ${end}`);
      } else if (!near(point, centre(pin))) found.add(`cable ${wire.id} does not end on the centre of ${end}`);
    }
    if (wire.labelBox !== undefined && (!finiteRect(wire.labelBox) || !holds(canvas, wire.labelBox))) found.add(`the label of cable ${wire.id} leaves the canvas`);
  }
  return found.list();
}

/** The largest difference of the node centres of one row, px (docs/design/relative-placement.md). */
const ROW = 0.5;

/**
 * Whether the drawing holds every required placement relation of the input, in world y. A group holds its whole frame. An item that stands
 * against a frame that holds it is compared with every authored item of that frame, except the frames around it and its own contents.
 */
export function placementProblems(doc, drawing) {
  const found = problems();
  const bodies = new Map(drawing.items.map((item) => [item.id, item]));
  const parent = (id) => doc.nodes[id]?.group || doc.groups?.[id]?.parent || undefined;
  const inside = (id, frame) => { for (let at = parent(id); at !== undefined; at = parent(at)) if (at === frame) return true; return false; };
  const extent = (id) => {
    const boxes = [bodies.get(id), ...drawing.pins.filter((pin) => pin.owner === id)];
    return boxes.every((box) => finiteRect(box ?? {})) ? { top: Math.min(...boxes.map((box) => box.y)), bottom: Math.max(...boxes.map(bottom)) } : undefined;
  };
  const items = [...Object.keys(doc.nodes), ...Object.keys(doc.groups ?? {})];
  const others = (id, frame) => items.filter((other) => other !== id && inside(other, frame) && !inside(id, other) && !inside(other, id));
  const rows = [];
  for (const relation of doc.placement ?? []) {
    if (relation.strength === 'preferred') continue;
    if (relation.sameRow !== undefined) {
      const joined = rows.filter((row) => relation.sameRow.some((id) => row.has(id)));
      for (const row of joined) rows.splice(rows.indexOf(row), 1);
      rows.push(new Set([...relation.sameRow, ...joined.flatMap((row) => [...row])]));
      continue;
    }
    const [first, second] = relation.above;
    const pairs = inside(first, second) ? others(first, second).map((other) => [first, other])
      : inside(second, first) ? others(second, first).map((other) => [other, second]) : [[first, second]];
    for (const [upper, lower] of pairs) {
      const a = extent(upper), b = extent(lower);
      if (a === undefined || b === undefined) found.add(`above [${first}, ${second}]: ${a === undefined ? upper : lower} is not drawn`);
      else if (b.top - a.bottom < -EPS) found.add(`above [${first}, ${second}]: ${upper} ends ${a.bottom - b.top} px below the top of ${lower}`);
    }
  }
  for (const row of rows) {
    const centres = [...row].map((id) => bodies.get(id)).filter((body) => finiteRect(body ?? {})).map((body) => centre(body).y);
    if (centres.length < row.size) found.add(`sameRow [${[...row].join(', ')}]: a node is not drawn`);
    else if (Math.max(...centres) - Math.min(...centres) > ROW) found.add(`sameRow [${[...row].join(', ')}]: the centres differ by ${Math.max(...centres) - Math.min(...centres)} px`);
  }
  return found.list();
}

/** The metrics of `evaluate` that the corpus reports, and the independent counts they must equal. */
export function metricProblems(reported, measured, drawing) {
  const found = problems();
  for (const key of ['crossings', 'maxCrossingsPerLink', 'shallowCrossings', 'crowdedBends', 'bends', 'length']) {
    const a = reported?.[key], b = measured?.[key];
    if (!finite(a) || !finite(b)) found.add(`${key} is not a number (reported ${a}, measured ${b})`);
    else if (Math.abs(a - b) > 1e-6 * Math.max(1, Math.abs(b))) found.add(`${key}: the layout reported ${a}, the restored drawing measures ${b}`);
  }
  const bends = drawing.links.reduce((sum, wire) => sum + bendCount(wire.points), 0);
  if (measured !== undefined && bends !== measured.bends) found.add(`bends: evaluate counts ${measured.bends}, the polylines have ${bends}`);
  const crossings = crossingCount(drawing.links);
  if (measured !== undefined && crossings !== measured.crossings) found.add(`crossings: evaluate counts ${measured.crossings}, the polylines have ${crossings}`);
  return found.list();
}

/** The first object with a `points` list of two or more points in a parsed saved layout, depth first: a cable to damage. */
function firstPolyline(value) {
  if (value === null || typeof value !== 'object') return undefined;
  if (Array.isArray(value.points) && value.points.length >= 2 && value.points.every(finitePoint)) return value;
  for (const child of Object.values(value)) {
    const found = firstPolyline(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/** The first `canvas` box in a parsed saved layout, depth first. */
function firstCanvas(value) {
  if (value === null || typeof value !== 'object') return undefined;
  if (value.canvas !== null && typeof value.canvas === 'object' && finite(value.canvas.w)) return value.canvas;
  for (const child of Object.values(value)) {
    const found = firstCanvas(child);
    if (found !== undefined) return found;
  }
  return undefined;
}

/**
 * Whether the saved layout replays: it restores to the same drawing with the input (`restoreAutoLayout`) and on its own
 * (`restoreFinalLayout`, to the same topology), saves again to the same bytes, exports the same SVG and draw.io, and a damaged copy
 * (one moved cable point, or a wider canvas when there is no cable) is refused by both.
 */
export function replayProblems(api, doc, drawing, saved, exports) {
  const found = problems();
  let restored;
  try {
    restored = api.restoreAutoLayout(doc, saved);
  } catch (error) {
    found.add(`the saved layout does not restore: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    return { problems: found.list(), restored: undefined };
  }
  if (JSON.stringify(restored) !== JSON.stringify(drawing)) found.add('the restored drawing differs from the laid-out drawing');
  // The saved layout carries its topology: it replays without the input file too.
  const alone = attempt(() => api.restoreFinalLayout(saved));
  if (alone.error !== undefined) found.add(`the saved layout does not restore on its own (restoreFinalLayout): ${alone.error}`);
  else {
    if (JSON.stringify(alone.value?.drawing) !== JSON.stringify(drawing)) found.add('the saved layout restores on its own to another drawing');
    const topology = attempt(() => firstDifference(JSON.parse(topologyKey(doc)), JSON.parse(topologyKey(alone.value?.document ?? {}))));
    if (topology.error !== undefined || topology.value !== undefined) found.add(`the saved layout restores on its own to another topology: ${topology.error ?? topology.value}`);
  }
  const again = attempt(() => api.saveAutoLayout(doc, restored));
  if (again.error !== undefined) found.add(`the restored drawing does not save: ${again.error}`);
  else if (again.value !== saved) found.add('the restored drawing saves to other bytes');
  for (const [name, render, before] of [['SVG', () => api.renderAutoSvg(restored), exports.svg], ['draw.io', () => api.renderAutoDrawio(restored, 'auto', doc), exports.drawio]]) {
    if (before === undefined) continue;
    const after = attempt(render);
    if (after.error !== undefined) found.add(`the restored drawing does not export ${name}: ${after.error}`);
    else if (after.value !== before) found.add(`the restored drawing exports another ${name}`);
  }
  let damaged;
  try {
    damaged = JSON.parse(saved);
  } catch (error) {
    found.add(`the saved layout is not JSON: ${oneLine(error instanceof Error ? error.message : String(error))}`);
    return { problems: found.list(), restored };
  }
  // Damage one cable point; a drawing without cables gets a wider canvas instead.
  const cable = firstPolyline(damaged);
  const canvas = cable === undefined ? firstCanvas(damaged) : undefined;
  if (cable !== undefined) cable.points[0] = { ...cable.points[0], x: cable.points[0].x + 1 };
  else if (canvas !== undefined) canvas.w += 1;
  if (cable === undefined && canvas === undefined) found.add('the saved layout has no cable polyline and no canvas, so the damage guard cannot be tested');
  else {
    const damage = cable !== undefined ? 'one moved cable point' : 'a wider canvas';
    if (attempt(() => api.restoreAutoLayout(doc, JSON.stringify(damaged))).error === undefined) found.add(`a saved layout with ${damage} restores without an error`);
    if (attempt(() => api.restoreFinalLayout(JSON.stringify(damaged))).error === undefined) found.add(`a saved layout with ${damage} restores on its own without an error`);
  }
  return { problems: found.list(), restored };
}

function attempt(run) {
  try {
    return { value: run() };
  } catch (error) {
    return { error: oneLine(error instanceof Error ? error.message : String(error)) };
  }
}

/** A DOM of `text`, or the first parse error. */
function parseXml(text, type) {
  const errors = [];
  const onError = (level, message) => { if (level !== 'warning') errors.push(oneLine(message)); };
  try {
    const document = new DOMParser({ onError }).parseFromString(text, type);
    return errors.length > 0 ? { error: errors[0] } : { document };
  } catch (error) {
    return { error: oneLine(error instanceof Error ? error.message : String(error)) };
  }
}

/** The hand writer uses the same port bindings on sheets with group ports.
 * Derive active ports and ends from the input, faces from the measured slots. */
export function handExportProblems(doc, geometry, routes, svg, xml) {
  const members = new Set((routes.buses ?? []).flatMap(bus => bus.links));
  const places = new Map((geometry.ports ?? []).map(p => [p.id.replace(/#1$/, ''), p]));
  const pins = declaredPorts(doc).map(port => {
    const id = endText(port);
    return { id, owner: port.group ?? port.node, side: places.get(id)?.side, active: false, kind: 'named' };
  });
  const named = new Map(pins.map(pin => [pin.id, pin]));
  const ids = drawingLinkIds(doc), wires = new Map(routes.links.map(w => [w.id, w]));
  const links = [];
  for (const [index, link] of doc.links.entries()) {
    const id = ids[index];
    const end = which => {
      const item = link[which];
      if (item.port !== undefined) {
        const name = endText(item), pin = named.get(name);
        if (pin) pin.active = true;
        return name;
      }
      const key = `:${id}:${which}`;
      if (!members.has(id)) pins.push({ id: key, owner: item.group ?? item.node, side: wires.get(id)?.[which + 'Side'],
        active: true, kind: 'group' in item ? 'frame' : 'anonymous' });
      return key;
    };
    const wire = { id, from: end('from'), to: end('to') };
    if (!members.has(id)) links.push(wire);
  }
  const drawing = { pins, links, items: geometry.groups };
  const framed = pins.some(pin => pin.kind === 'named' && Object.hasOwn(doc.groups, pin.owner));
  return [...svgProblems(svg, framed ? drawing : undefined), ...drawioProblems(doc, xml, drawing, { members })];
}

/** Check the native SVG file and, given the drawing, its port and cable bindings. */
export function svgProblems(svg, drawing) {
  if (typeof svg !== 'string' || svg === '') return ['the SVG export is empty'];
  const { document, error } = parseXml(svg, 'image/svg+xml');
  if (error !== undefined) return [`the SVG is not well formed: ${error}`];
  const root = document.documentElement;
  if (root?.localName !== 'svg') return [`the SVG root is <${root?.localName}>, not <svg>`];
  const box = (root.getAttribute('viewBox') ?? '').trim().split(/[\s,]+/).map(Number);
  if (box.length !== 4 || !box.every(Number.isFinite) || box[2] <= 0 || box[3] <= 0) return [`the SVG viewBox is not a finite box: ${root.getAttribute('viewBox')}`];
  if (drawing === undefined) return [];
  const found = problems();
  if (root.getAttribute('data-pg-schema') !== '1') found.add('the SVG root does not carry data-pg-schema="1"');
  const elements = [...root.getElementsByTagName('*')];
  const kind = element => element.getAttribute('data-pg-kind');
  const id = element => element.getAttribute('data-id');
  const ports = unique(elements.filter(element => kind(element) === 'port'), id, 'SVG port', found);
  const cables = unique(elements.filter(element => ['link', 'bus-tap'].includes(kind(element))), id, 'SVG cable', found);
  const owners = new Map(drawing.pins.map(pin => [pin.id, pin.owner]));
  const buses = new Set(drawing.items.filter(item => item.kind === 'mesh').map(item => item.id));
  const compare = (cells, key, name, attributes) => {
    const element = cells.get(key);
    if (!element) { found.add(`SVG ${name} ${key} is missing`); return; }
    cells.delete(key);
    for (const [attribute, value] of Object.entries(attributes)) {
      if (element.getAttribute(attribute) !== value) found.add(`SVG ${name} ${key} has wrong ${attribute}, expected ${value}`);
    }
  };
  for (const pin of drawing.pins) compare(ports, pin.id, 'port', {
    'data-owner': pin.owner, 'data-kind': pin.kind, 'data-side': pin.side, 'data-active': String(pin.active),
  });
  for (const wire of drawing.links) compare(cables, wire.id, 'cable', {
    'data-pg-kind': buses.has(owners.get(wire.from)) || buses.has(owners.get(wire.to)) ? 'bus-tap' : 'link',
    'data-from': wire.from, 'data-to': wire.to,
  });
  for (const key of ports.keys()) found.add(`SVG port ${key} is absent from the drawing`);
  for (const key of cables.keys()) found.add(`SVG cable ${key} is absent from the drawing`);
  return found.list();
}

const SIDES = { N: 'top', S: 'bottom', W: 'left', E: 'right' };

/** The class tokens of `pg-class` (contract section 3.2): the authored tokens in order, each once, without `pg-` tokens; `undefined` when none is left. */
export function classTokens(text) {
  if (typeof text !== 'string') return undefined;
  const tokens = [...new Set(text.split(/\s+/).filter((token) => token !== '' && !token.startsWith('pg-')))];
  return tokens.length > 0 ? tokens.join(' ') : undefined;
}

/** A legacy split connector is indexed from zero. Its interior ends are free points at the breaks. */
function connectorRuns(runs) {
  const ordinary = runs.length === 1 && runs[0].attr('pg-run') === undefined && runs[0].attr('pg-runs') === undefined;
  if (ordinary) return runs;
  if (runs.length < 2) return undefined;
  const ordered = [...runs].sort((a, b) => Number(a.attr('pg-run')) - Number(b.attr('pg-run')));
  const free = (cell, which) => !cell.inner.hasAttribute(which) && [...cell.inner.getElementsByTagName('mxPoint')].some(point =>
    point.getAttribute('as') === `${which}Point` && ['x', 'y'].every(axis => {
      const coordinate = point.getAttribute(axis);
      return visible(coordinate) && finite(Number(coordinate));
    }));
  return ordered.every((cell, index) => cell.attr('pg-runs') === String(runs.length) &&
    cell.attr('pg-run') === String(index) &&
    (index === 0 || free(cell, 'source')) && (index === runs.length - 1 || free(cell, 'target')))
    ? ordered : undefined;
}

/** XML 1.0 allowed code points. A plain scalar uses U+FFFD for characters it cannot carry. */
const xmlScalar = value => Array.from(String(value), character => {
  const code = character.codePointAt(0);
  const allowed = '\t\n\r'.includes(character) || code >= 0x20 && code <= 0xd7ff ||
    code >= 0xe000 && code <= 0xfffd || code >= 0x10000;
  return allowed ? character : '\uFFFD';
}).join('');

/**
 * Whether a draw.io export keeps the binding contract, schema 1 (docs/drawio-binding-contract.md): the root cell, one bound cell per node,
 * group and declared port with its owner, every link that is not a mesh bus member bound by its contract id with both ends on the cells of its
 * authored ends, the authored classes, the face of every port as the drawing has it, and the duo cells (`duoProblems`). `meshMembers` holds
 * the drawing ids of the mesh bus members, which have no link cell (section 5).
 */
export function drawioProblems(doc, xml, drawing, hand) {
  const found = problems();
  if (typeof xml !== 'string' || xml === '') return ['the draw.io export is empty'];
  const { document, error } = parseXml(xml, 'text/xml');
  if (error !== undefined) return [`the draw.io file is not well formed: ${error}`];
  const root = document.documentElement;
  if (root?.localName !== 'mxfile') return [`the draw.io root is <${root?.localName}>, not <mxfile>`];
  const host = hand ? 'app.diagrams.net' : 'portograph', diagramId = hand ? 'pg:diagram' : 'pg-diagram';
  if (root.getAttribute('host') !== host) found.add(`mxfile host is ${root.getAttribute('host')}, not ${host}`);
  const diagrams = [...root.getElementsByTagName('diagram')];
  if (diagrams.length !== 1 || diagrams[0].getAttribute('id') !== diagramId) found.add(`the file does not have exactly one diagram with id ${diagramId}`);
  // A cell is an <mxCell> with an id, or an <object>/<UserObject> that holds the id around its <mxCell>.
  const cells = new Map();
  const all = [...document.getElementsByTagName('*')];
  for (const element of all) {
    const wrapped = element.localName === 'mxCell' && ['object', 'UserObject'].includes(element.parentNode?.localName);
    if (!['mxCell', 'object', 'UserObject'].includes(element.localName) || wrapped) continue;
    const id = element.getAttribute('id');
    if (id === null || id === '') { found.add(`a <${element.localName}> has no id`); continue; }
    if (cells.has(id)) { found.add(`cell id ${id} appears twice`); continue; }
    const inner = element.localName === 'mxCell' ? element : [...element.childNodes].find((child) => child.localName === 'mxCell');
    if (inner === undefined) { found.add(`object ${id} has no mxCell`); continue; }
    cells.set(id, { id, element, inner, parent: inner.getAttribute('parent') ?? undefined, attr: (name) => element.getAttribute(name) ?? undefined });
  }
  const rootId = hand ? 'pg:root' : '0', zero = cells.get(rootId);
  if (zero === undefined || zero.attr('pg-schema') !== '1') found.add(`the root cell ${rootId} does not carry pg-schema="1"`);
  const bound = (kind) => [...cells.values()].filter((cell) => cell.attr('pg-kind') === kind);
  const byKindId = (kind) => {
    const map = new Map();
    for (const cell of bound(kind)) {
      const id = cell.attr('pg-id');
      if (id === undefined) { found.add(`${kind} cell ${cell.id} has no pg-id`); continue; }
      if (!map.has(id)) map.set(id, []);
      map.get(id).push(cell);
    }
    return map;
  };
  const nodes = byKindId('node'), groups = byKindId('group'), ports = byKindId('port'), links = byKindId('link');
  const one = (map, kind, id) => {
    const list = map.get(id) ?? [];
    if (list.length !== 1) found.add(`${kind} ${id} has ${list.length} bound cells, not one`);
    return list[0];
  };
  const classProblem = (what, cell, authored) => {
    const want = classTokens(authored), have = cell.attr('pg-class');
    if (want !== have) found.add(`${what} has pg-class ${have ?? '(none)'}, the input gives ${want ?? '(none)'}`);
  };
  for (const id of hand ? drawing.items.map(g => g.id) : Object.keys(doc.groups)) one(groups, 'group', id);
  for (const [id, node] of Object.entries(doc.nodes)) { const cell = one(nodes, 'node', id); if (cell) classProblem(`node ${id}`, cell, node.class); }
  for (const [map, kind, input] of [[nodes, 'node', doc.nodes], [groups, 'group', doc.groups]]) {
    for (const id of map.keys()) if (!(id in input)) found.add(`${kind} cell ${id} is no input ${kind}`);
  }
  const pinSide = new Map((drawing?.pins ?? []).map((pin) => [pin.id, SIDES[pin.side]]));
  const declared = new Set();
  for (const port of declaredPorts(doc)) {
    const id = contractEnd(port);
    declared.add(id);
    const cell = one(ports, 'port', id);
    if (cell === undefined) continue;
    const group = 'group' in port;
    const kind = group ? 'group' : 'node', ownerId = group ? port.group : port.node;
    const ownerKey = `pg-${kind}`, otherKey = group ? 'pg-node' : 'pg-group';
    if (cell.attr(ownerKey) !== ownerId || cell.attr(otherKey) !== undefined)
      found.add(`port ${id} must have ${ownerKey}=${ownerId} and no ${otherKey}`);
    if (cell.attr('pg-port') !== port.port) found.add(`port ${id} has pg-port ${cell.attr('pg-port')}, expected ${port.port}`);
    const owner = (group ? groups : nodes).get(ownerId)?.[0];
    if (owner !== undefined && cell.parent !== owner.id) found.add(`port ${id} is a child of ${cell.parent}, not of its ${kind} cell ${owner.id}`);
    classProblem(`port ${id}`, cell, port.class);
    if (group) for (const [key, value] of Object.entries(port.meta ?? {})) {
      // Tooltip values are HTML and have their own escaping. Plain metadata is a scalar.
      if (!/^tooltip(?:_|$)/i.test(key) && cell.attr(key) !== xmlScalar(value))
        found.add(`port ${id} has wrong metadata attribute ${key}`);
    }
    const face = pinSide.get(endText(port));
    if (cell.attr('pg-side') !== face) found.add(`port ${id} has pg-side ${cell.attr('pg-side') ?? '(none)'}, the drawing puts it on ${face ?? '(no face)'}`);
  }
  for (const id of ports.keys()) if (!declared.has(id)) found.add(`port cell ${id} is no declared port`);
  const meshMembers = hand?.members ?? new Set((drawing?.items ?? []).filter((item) => item.kind === 'mesh').flatMap((item) => (item.mesh ?? []).map(([id]) => id)));
  const drawingIds = drawingLinkIds(doc);
  const contractIds = contractLinkIds(doc);
  const expected = new Set();
  const meshContract = new Set(contractIds.filter((_, index) => meshMembers.has(drawingIds[index])));
  for (const [index, link] of doc.links.entries()) {
    const id = contractIds[index];
    const runs = links.get(id) ?? [];
    if (meshMembers.has(drawingIds[index])) {
      if (runs.length > 0) found.add(`link ${id} is a mesh bus member and has a link cell (section 5: it has none)`);
      continue;
    }
    expected.add(id);
    if (runs.length === 0) { found.add(`link ${id} has no link cell`); continue; }
    const from = contractEnd(link.from), to = contractEnd(link.to);
    for (const run of runs) {
      if (run.attr('pg-from') !== from || run.attr('pg-to') !== to) found.add(`link ${id} cell ${run.id} has pg-from ${run.attr('pg-from')} and pg-to ${run.attr('pg-to')}, not ${from} and ${to}`);
      if (run.inner.getAttribute('edge') !== '1') found.add(`link ${id} cell ${run.id} is not an edge`);
      classProblem(`link ${id} cell ${run.id}`, run, link.class);
    }
    const ordered = connectorRuns(runs);
    if (ordered === undefined) { found.add(`link ${id} must have one connector or a valid set of split runs`); continue; }
    for (const [end, authored, cell, which] of [[from, link.from, ordered[0], 'source'], [to, link.to, ordered.at(-1), 'target']]) {
      // A hand node end is pinned on the node itself. Its pg-from or pg-to
      // still names the port. A group port has its own connected cell.
      const nodePin = hand && 'node' in authored;
      const expectedId = nodePin ? authored.node : end;
      const kind = !nodePin && authored.port !== undefined ? 'port' : 'group' in authored ? 'group' : 'node';
      const owner = boundOwner(cells, cell.inner.getAttribute(which) ?? undefined);
      if (owner === undefined) found.add(`link ${id} has no ${which} cell`);
      else if (owner.attr('pg-id') !== expectedId || owner.attr('pg-kind') !== kind) found.add(`link ${id} ${which} binds to ${owner.attr('pg-kind') ?? 'an unbound cell'} ${owner.attr('pg-id') ?? owner.id}, not to ${expectedId}`);
    }
    if (visible(link.label) && !runs.some((run) => visible(run.attr('label'))) && !bound('link-label').some((cell) => cell.attr('pg-of') === id)) found.add(`link ${id} lost its label`);
  }
  for (const id of links.keys()) if (!expected.has(id) && !meshContract.has(id)) found.add(`link cell ${id} is no input link`);
  if (!hand) duoProblems(doc, cells, nodes, groups, links, byKindId('duo'), bound('duo-title'), contractIds, found);
  if (!hand) groupTitleProblems(groups, bound('group-title'), drawing, found);
  if (!hand) placedLinkProblems(cells, links, bound('link-label'), drawing, drawingIds, contractIds, found);
  for (const cell of cells.values()) {
    if (cell.inner.getAttribute('edge') !== '1') continue;
    for (const which of ['source', 'target']) {
      const target = cell.inner.getAttribute(which);
      if (target !== null && target !== '' && !cells.has(target)) found.add(`edge ${cell.id} has ${which} ${target}, which is no cell`);
    }
  }
  return found.list();
}

/** Whether the segment a-b enters the open interior of the box r (Liang-Barsky clip). */
function segmentEnters(a, b, r) {
  let lo = 0, hi = 1;
  const d = [b.x - a.x, b.y - a.y];
  for (const [p, q] of [[-d[0], a.x - r.x], [d[0], r.x + r.w - a.x], [-d[1], a.y - r.y], [d[1], r.y + r.h - a.y]]) {
    if (p === 0) { if (q <= 0) return false; continue; }
    const t = q / p;
    if (p < 0) lo = Math.max(lo, t); else hi = Math.min(hi, t);
  }
  return hi - lo > 1e-9;
}

/**
 * The group titles of a draw.io file (contract section 3.1): each titled group has its title on its own cell, with its line breaks. The
 * automatic export writes no `group-title` cell, also when a link crosses the title.
 */
function groupTitleProblems(groups, titles, drawing, found) {
  for (const title of titles) found.add(`group-title cell ${title.id}: the title of a group is the label of its cell`);
  for (const body of (drawing?.items ?? []).filter((item) => item.kind === 'group' && !item.duoId)) {
    const cell = groups.get(body.id)?.[0];
    if (cell === undefined || !visible(body.title?.text)) continue;
    const want = xmlScalar(body.title.text), have = cell.attr('label') ?? '';
    if (have !== want) found.add(`group ${body.id} shows the title ${JSON.stringify(have)}, not ${JSON.stringify(want)}`);
  }
}

/** Distance in px within which a point of the draw.io file is on the line, or at the label place, of the drawing. */
const SAME = 0.01;
/** One part of a cell id (contract section 2): the separator and the escape sign are escaped. */
const idPart = (text) => text.replaceAll('%', '%25').replaceAll('~', '%7e');
const child = (element, name) => [...(element?.childNodes ?? [])].find((node) => node.localName === name);
/** A number attribute of a geometry. draw.io reads an absent one as 0. */
const measure = (element, name) => { const text = element?.getAttribute(name); return text ? Number(text) : 0; };
const offsetOf = (geometry) => {
  const point = [...(geometry?.childNodes ?? [])].find((node) => node.localName === 'mxPoint' && node.getAttribute('as') === 'offset');
  return { x: measure(point, 'x'), y: measure(point, 'y') };
};
const styleOf = (cell) => new Map((cell.inner.getAttribute('style') ?? '').split(';').map((entry) => entry.split('=')));

/** Whether the points of `path` are on the polyline `line` in the order of travel. A point on a straight run is allowed. */
function follows(path, line) {
  let i = 1, from = 0; // The place of the last point: a segment, and the part of that segment behind it.
  return path.every((p) => {
    for (; i < line.length; i++, from = 0) {
      const a = line[i - 1], dx = line[i].x - a.x, dy = line[i].y - a.y;
      const t = Math.max(from, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
      if (Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy) <= SAME) { from = t; return true; }
    }
    return false;
  });
}

/** The point at `at` (-1 to 1) of the length of a polyline: where draw.io puts a label. */
function alongLine(line, at) {
  const lengths = line.slice(1).map((b, i) => Math.hypot(b.x - line[i].x, b.y - line[i].y));
  let left = (at + 1) / 2 * lengths.reduce((sum, length) => sum + length, 0), i = 0;
  while (i < lengths.length - 1 && left > lengths[i]) left -= lengths[i++];
  const t = lengths[i] ? left / lengths[i] : 0;
  return { x: line[i].x + t * (line[i + 1].x - line[i].x), y: line[i].y + t * (line[i + 1].y - line[i].y) };
}

/** The largest difference in degrees between the angle of a label in draw.io and in the drawing. */
const SAME_TURN = 0.01;
/** The distance in px from an exactly vertical run at which the float noise of a zoom can no longer turn the text over. */
const STEADY = 1e-6;
/** The largest difference in px between the distances of two runs from a label at which the float noise of a zoom can pick either one. */
const SAME_REACH = 0.001;
/** draw.io rounds a length along a link to 6 decimals, then to whole px. */
const editorPx = (length) => Math.round(Math.round(length * 1e6) / 1e6);
/** Where draw.io puts a label at `at` on a line: on whole px, and on the later run at a corner. `run` is the direction of that run. */
function editorPlace(line, at) {
  let end = 0;
  const ends = line.slice(1).map((b, i) => end += Math.hypot(b.x - line[i].x, b.y - line[i].y)), px = editorPx((at + 1) / 2 * end);
  const i = ends.slice(0, -1).findLastIndex((length) => px >= editorPx(length)) + 1, left = px - (ends[i - 1] ?? 0);
  const dx = line[i + 1].x - line[i].x, dy = line[i + 1].y - line[i].y, length = Math.hypot(dx, dy) || 1, run = { x: dx / length, y: dy / length };
  return { x: line[i].x + left * run.x, y: line[i].y + left * run.y, run };
}

/** The angle that `labelAutoRotate` of draw.io gives a label with its middle at `c`: that of the nearest run, the first of equals, with
 * half a turn less from more than 90 to less than 270 degrees. `steady` is false on a run so upright that a zoom can turn the text over.
 * `tied` says that another run is as near and gives another angle, or can give one: then the float noise of a zoom picks the angle. */
function autoAngle(line, c) {
  const runs = [];
  for (let i = 1; i < line.length; i++) {
    const a = line[i - 1], dx = line[i].x - a.x, dy = line[i].y - a.y;
    const t = Math.max(0, Math.min(1, ((c.x - a.x) * dx + (c.y - a.y) * dy) / (dx * dx + dy * dy || 1)));
    const far = Math.hypot(c.x - a.x - t * dx, c.y - a.y - t * dy);
    let angle = Math.atan2(dy, dx) * 180 / Math.PI;
    if (angle < 0) angle += 360;
    runs.push({ far, angle: angle > 90 && angle < 270 ? angle - 180 : angle, steady: dy === 0 || Math.abs(dx) > STEADY });
  }
  const near = Math.min(...runs.map((run) => run.far)), first = runs.find((run) => run.far === near);
  return { ...first, tied: runs.some((run) => run !== first && run.far <= near + SAME_REACH && !(run.steady && sameTurn(run.angle, first.angle))) };
}
/** Whether two texts have the same angle. Half a turn is another angle. */
const sameTurn = (a, b) => Math.abs(((a - b) % 360 + 540) % 360 - 180) <= SAME_TURN;
/** The drawn angle of a link label: that of its run, read from the left to the right, and from the bottom to the top on a vertical run. */
function drawnAngle(wire) {
  const a = wire.points[wire.labelSegment], b = wire.points[wire.labelSegment + 1];
  if (a === undefined || b === undefined) return 0;
  return Math.abs(b.y - a.y) < 1e-5 ? 0 : Math.abs(b.x - a.x) < 1e-5 ? -90 : Math.atan((b.y - a.y) / (b.x - a.x)) * 180 / Math.PI;
}

/** Whether a rectangle `w` by `h` around `c`, turned by `degrees`, covers a part of the box `r` (separating axes). */
function turnedOverlap(c, w, h, degrees, r) {
  const angle = degrees * Math.PI / 180, u = { x: Math.cos(angle), y: Math.sin(angle) }, v = { x: -u.y, y: u.x }, o = centre(r);
  const spread = (axis) => (Math.abs(u.x * axis.x + u.y * axis.y) * w + Math.abs(v.x * axis.x + v.y * axis.y) * h + Math.abs(axis.x) * r.w + Math.abs(axis.y) * r.h) / 2;
  return [u, v, { x: 1, y: 0 }, { x: 0, y: 1 }].every((axis) => Math.abs((c.x - o.x) * axis.x + (c.y - o.y) * axis.y) < spread(axis) - EPS);
}

/**
 * The lines and link labels as draw.io places them, read from the file alone: each cell through its chain of parents, each line from its
 * pinned ends and its waypoints. Every cell must be under the root cell. A line must follow the line of the drawing in the order of travel,
 * a label must be a relative child of its own edge with its centre and its angle as the drawing has them, and no node, group or duo that draw.io paints
 * later may cover either. draw.io paints cells in model preorder: each parent, then its children in document order. The taps of a mesh bus
 * are checked as the links are. A node or a frame can also not leave the frame around it, except by as much as it does in the drawing.
 */
function placedLinkProblems(cells, links, labels, drawing, drawingIds, contractIds, found) {
  const children = new Map();
  for (const cell of cells.values()) {
    if (!children.has(cell.parent)) children.set(cell.parent, []);
    children.get(cell.parent).push(cell.id);
  }
  // A parent chain that does not end at the root cell is a missing parent or a loop: draw.io drops such a cell. The root has no parent.
  const order = new Map();
  const visit = (id) => { if (order.has(id)) return; order.set(id, order.size); for (const next of children.get(id) ?? []) visit(next); };
  if (cells.has('0')) visit('0');
  if (cells.get('0')?.parent !== undefined) found.add(`the root cell 0 has parent ${cells.get('0').parent}, not (none)`);
  for (const cell of cells.values()) if (!order.has(cell.id)) found.add(`cell ${cell.id} is not under the root cell: its parent is ${cell.parent ?? '(none)'}${cells.has(cell.parent) ? '' : ', which is no cell'}`);
  if (drawing === undefined) return;

  const boxes = new Map();
  /** The box of a cell on the sheet. The root, a layer and an edge have the origin of their parent and no size. */
  const box = (id) => {
    if (!boxes.has(id)) {
      const cell = cells.get(id), geometry = child(cell.inner, 'mxGeometry'), up = id === '0' ? { x: 0, y: 0, w: 0, h: 0 } : box(cell.parent);
      const own = cell.inner.getAttribute('vertex') === '1', relative = geometry?.getAttribute('relative') === '1', offset = offsetOf(geometry);
      const x = measure(geometry, 'x'), y = measure(geometry, 'y');
      boxes.set(id, !own ? { x: up.x, y: up.y, w: 0, h: 0 } : {
        x: up.x + (relative ? x * up.w + offset.x : x), y: up.y + (relative ? y * up.h + offset.y : y),
        w: measure(geometry, 'width'), h: measure(geometry, 'height') });
    }
    return boxes.get(id);
  };
  /** The line of an edge, or undefined when an end has neither a pinned cell nor a free point. */
  const lineOf = (edge) => {
    const geometry = child(edge.inner, 'mxGeometry'), style = styleOf(edge), origin = box(edge.parent);
    const free = (which) => [...(geometry?.childNodes ?? [])].find((node) => node.localName === 'mxPoint' && node.getAttribute('as') === `${which}Point`);
    const place = (point) => ({ x: origin.x + measure(point, 'x'), y: origin.y + measure(point, 'y') });
    const end = (which, prefix) => {
      const cell = cells.get(edge.inner.getAttribute(which) ?? ''), x = Number.parseFloat(style.get(`${prefix}X`)), y = Number.parseFloat(style.get(`${prefix}Y`));
      if (cell !== undefined && order.has(cell.id) && finite(x) && finite(y)) { const r = box(cell.id), px = (key) => Number.parseFloat(style.get(prefix + key)) || 0; return { x: r.x + x * r.w + px('Dx'), y: r.y + y * r.h + px('Dy') }; }
      return free(which) && place(free(which));
    };
    const line = [end('source', 'exit'), ...[...(child(geometry, 'Array')?.childNodes ?? [])].filter((node) => node.localName === 'mxPoint').map(place), end('target', 'entry')];
    return line.every((point) => point !== undefined && finitePoint(point)) ? line : undefined;
  };
  const bodies = [...cells.values()].filter((cell) => ['node', 'group', 'duo'].includes(cell.attr('pg-kind')) && order.has(cell.id));
  const later = (cell) => bodies.filter((body) => order.get(body.id) > order.get(cell.id));
  const name = (body) => `${body.attr('pg-kind')} ${body.attr('pg-id')}`;
  // draw.io paints a child outside its frame and still moves it with the frame, so only the layout can put it there.
  const cellOf = new Map(bodies.map((body) => [name(body), body])), items = new Map(drawing.items.map((item) => [item.id, item]));
  const nameOf = (item) => item?.duoId ? `duo ${item.duoId}` : item?.mesh ? `bus ${item.id}` : `${item?.kind} ${item?.id}`;
  for (const cell of cells.values()) if (cell.id.startsWith('pg-bus~') && order.has(cell.id)) cellOf.set(cell.id, cell);
  const cellFor = (item) => cellOf.get(item?.mesh ? `pg-bus~${idPart(item.id)}` : nameOf(item));
  const over = (r, f) => [f.x - r.x, f.y - r.y, r.x + r.w - f.x - f.w, r.y + r.h - f.y - f.h].map((out) => Math.max(0, out));
  for (const item of drawing.items) {
    const frame = items.get(item.parent), own = cellFor(item), around = cellFor(frame);
    if (own === undefined || around === undefined) continue; // The top level, or a cell that is lost or not under the root cell, which has its own problem.
    const allowed = over(item, frame);
    if (over(box(own.id), box(around.id)).some((out, side) => out > allowed[side] + EPS)) found.add(`${nameOf(item)} is outside its frame ${nameOf(frame)} in draw.io`);
  }
  const pins = new Map(drawing.pins.map((pin) => [pin.id, pin])), index = new Map(drawingIds.map((id, i) => [id, i]));

  for (const wire of drawing.links) {
    const id = contractIds[index.get(wire.id)], what = id === undefined ? `bus tap ${wire.id}` : `link ${id}`;
    const tap = cells.get(`pg-busStub~${idPart(wire.id)}`), edges = id === undefined ? (tap ? [tap] : []) : links.get(id) ?? [];
    if (id === undefined && tap === undefined) { found.add(`${what} has no cell`); continue; }
    if (tap !== undefined && tap.inner.getAttribute('edge') !== '1') { found.add(`${what} is not an edge`); continue; }
    const placed = (connectorRuns(edges) ?? []).filter((edge) => order.has(edge.id)).map((edge) => [edge, lineOf(edge)]);
    if (placed.length === 0) continue; // The absent or lost cell has its own problem.
    if (placed.some(([, line]) => line === undefined)) { found.add(`${what} has an end without a place in draw.io`); continue; }
    const drawn = wire.points.map((p) => ({ x: p.x - drawing.canvas.x, y: p.y - drawing.canvas.y }));
    // The drawing goes to the centre of a port. The file starts at the painted box, so the points inside the port of an end can be absent.
    const path = placed.flatMap(([, line]) => line), inside = (pin, p) => pins.has(pin) && holdsPoint(pins.get(pin), { x: p.x + drawing.canvas.x, y: p.y + drawing.canvas.y });
    const first = drawn.findIndex((p) => !inside(wire.from, p)), last = drawn.findLastIndex((p) => !inside(wire.to, p));
    const ends = [[wire.from, path[0], drawn[0]], [wire.to, path.at(-1), drawn.at(-1)]].every(([pin, p, end]) => inside(pin, p) || Math.hypot(p.x - end.x, p.y - end.y) <= SAME);
    if (!ends || !follows(path, drawn) || (first >= 0 && !follows(drawn.slice(first, last + 1), path))) found.add(`${what} has another line in draw.io than in the drawing`);
    for (const [edge, line] of placed) for (const body of later(edge)) {
      const r = box(body.id), open = { x: r.x + EPS, y: r.y + EPS, w: r.w - 2 * EPS, h: r.h - 2 * EPS };
      if (line.some((p, i) => i > 0 && segmentEnters(line[i - 1], p, open))) found.add(`${name(body)} paints over ${what} in draw.io`);
    }

    if (!visible(wire.label?.text) || !wire.labelBox) continue; // Without a measured place the text is a tooltip.
    const chip = labels.find((cell) => cell.attr('pg-of') === id), holder = chip ?? edges.find((edge) => visible(edge.attr('label')));
    if (holder === undefined || !order.has(holder.id)) continue; // A lost label or cell has its own problem.
    const geometry = child(holder.inner, 'mxGeometry'), [, line] = placed.find(([edge]) => edge.id === (chip ? chip.parent : holder.id)) ?? [];
    if (line === undefined || holder.attr('label') !== xmlScalar(wire.label.text) || geometry?.getAttribute('relative') !== '1') {
      found.add(`the label of ${what} is not its text on its own edge and relative`);
      continue;
    }
    // A positive `y` is on the left of the way of travel.
    const offset = offsetOf(geometry), at = measure(geometry, 'x'), gap = measure(geometry, 'y'), on = alongLine(line, at), shown = editorPlace(line, at), { run } = shown;
    const from = { x: on.x + gap * run.y, y: on.y - gap * run.x };
    const w = chip ? measure(geometry, 'width') : wire.labelBox.w, h = chip ? measure(geometry, 'height') : wire.labelBox.h;
    const c = { x: from.x + offset.x + (chip ? w / 2 : 0), y: from.y + offset.y + (chip ? h / 2 : 0) }, want = centre(wire.labelBox);
    if (!(Math.hypot(c.x + drawing.canvas.x - want.x, c.y + drawing.canvas.y - want.y) <= SAME)) found.add(`the label of ${what} has another place in draw.io than in the drawing`);
    // The offset does not turn, so it holds no distance from the line.
    const rest = { x: offset.x + (chip ? w / 2 : 0), y: offset.y + (chip ? h / 2 : 0) };
    if (!(Math.abs(rest.x * run.y - rest.y * run.x) <= SAME)) found.add(`the label of ${what} has its distance from the line in the offset, which does not turn`);
    // The key belongs to each label that it leaves at its drawn angle, and to each turned one. In a tie of two runs no label has it.
    const style = styleOf(holder), keyed = style.get('labelAutoRotate') === '1', meant = drawnAngle(wire), fixed = chip ? Number(style.get('rotation') ?? 0) : 0;
    const auto = autoAngle(line, { x: shown.x + gap * run.y + rest.x, y: shown.y - gap * run.x + rest.y }), turn = keyed ? auto.angle : fixed;
    if (!keyed && !auto.tied && (meant !== 0 || sameTurn(auto.angle, 0))) found.add(`the label of ${what} does not turn with its link in draw.io`);
    if (!sameTurn(fixed, meant) || (keyed && !sameTurn(auto.angle, meant))) found.add(`the label of ${what} has another angle in draw.io than in the drawing`);
    else if (keyed && auto.tied) found.add(`the label of ${what} can take the angle of another run at a zoom of draw.io: both are as near`);
    else if (keyed && !auto.steady) found.add(`the label of ${what} can turn over at a zoom of draw.io: its run is exactly vertical`);
    for (const body of later(holder)) if (turnedOverlap(c, w, h, turn, box(body.id))) found.add(`${name(body)} paints over the label of ${what} in draw.io`);
  }
}

/**
 * The duo cells of a draw.io file (contract section 3.5): a framed duo (`framedDuos`) is one `duo` cell with `pg-id` equal to its key, a
 * child of the cell of the former parent of its members (a cell with no binding at the root); its two node cells are its children and
 * carry `pg-duo`; every run of a link between the two members carries `pg-duo`; a titled duo has one `duo-title` cell with `pg-of`, its
 * title as `label`, child of the duo cell, and an untitled duo has none. No other node or link carries `pg-duo`, and no other duo cell exists.
 */
function duoProblems(doc, cells, nodes, groups, links, duos, titles, contractIds, found) {
  const framed = framedDuos(doc);
  const memberOf = new Map(framed.flatMap((duo) => duo.nodes.map((node) => [node, duo.id])));
  for (const duo of framed) {
    const list = duos.get(duo.id) ?? [];
    if (list.length !== 1) { found.add(`duo ${duo.id} has ${list.length} duo cells, not one`); continue; }
    const cell = list[0];
    const holder = cells.get(cell.parent);
    if (duo.parent !== undefined) {
      const group = groups.get(duo.parent)?.[0];
      if (group !== undefined && cell.parent !== group.id) found.add(`duo ${duo.id} is a child of ${cell.parent}, not of its group cell ${group.id}`);
    } else if (holder?.attr('pg-kind') !== undefined) found.add(`duo ${duo.id} of root nodes is a child of ${holder.attr('pg-kind')} ${holder.attr('pg-id') ?? holder.id}`);
    for (const node of duo.nodes) {
      const member = nodes.get(node)?.[0];
      if (member !== undefined && member.parent !== cell.id) found.add(`node ${node} of duo ${duo.id} is a child of ${member.parent}, not of the duo cell ${cell.id}`);
    }
    const named = titles.filter((title) => title.attr('pg-of') === duo.id);
    if (!visible(duo.label)) { if (named.length > 0) found.add(`duo ${duo.id} has no title and ${named.length} duo-title cells`); continue; }
    if (named.length !== 1) { found.add(`duo ${duo.id} has ${named.length} duo-title cells, not one`); continue; }
    if (named[0].parent !== cell.id) found.add(`the title of duo ${duo.id} is a child of ${named[0].parent}, not of the duo cell ${cell.id}`);
    if ((named[0].attr('label') ?? '').trim() !== duo.label.trim()) found.add(`the title of duo ${duo.id} is ${JSON.stringify(named[0].attr('label') ?? '')}, the input says ${JSON.stringify(duo.label)}`);
  }
  for (const id of duos.keys()) if (!framed.some((duo) => duo.id === id)) found.add(`duo cell ${id} is no duo with a frame${doc.duos?.[id] ? ' (its members have two parents)' : ''}`);
  for (const title of titles) if (!framed.some((duo) => duo.id === title.attr('pg-of'))) found.add(`duo-title cell ${title.id} has pg-of ${title.attr('pg-of')}, no duo with a frame`);
  for (const [id, list] of nodes) {
    const want = memberOf.get(id);
    for (const cell of list) if (cell.attr('pg-duo') !== want) found.add(`node ${id} has pg-duo ${cell.attr('pg-duo') ?? '(none)'}, not ${want ?? '(none)'}`);
  }
  for (const [index, link] of doc.links.entries()) {
    const a = 'node' in link.from ? memberOf.get(link.from.node) : undefined;
    const b = 'node' in link.to ? memberOf.get(link.to.node) : undefined;
    const want = a !== undefined && a === b && link.from.node !== link.to.node ? a : undefined;
    for (const run of links.get(contractIds[index]) ?? []) {
      if (run.attr('pg-duo') !== want) found.add(`link ${contractIds[index]} cell ${run.id} has pg-duo ${run.attr('pg-duo') ?? '(none)'}, not ${want ?? '(none)'}`);
    }
  }
}

/** The nearest bound cell (`pg-kind`) at `id` or above it in the parent chain: a junction joint binds through its pill. */
function boundOwner(cells, id) {
  const seen = new Set();
  for (let cell = cells.get(id); cell !== undefined && !seen.has(cell.id); cell = cells.get(cell.parent)) {
    seen.add(cell.id);
    if (cell.attr('pg-kind') !== undefined) return cell;
  }
  return undefined;
}

/** 12 hex digits of the sha256 of `text`. */
export const shortHash = (text) => createHash('sha256').update(text).digest('hex').slice(0, 12);

/**
 * Measure one sheet: `{ status: 'ok', cells, problems, saved }` with the corpus cells (`gate-lib.mjs` COLUMNS but `file`) and the
 * problems of each failed check, or `{ status: 'error', error }` when the sheet does not parse or lay out. `api` is `openPipeline().api`.
 */
export function measureSheet(api, text) {
  const doc = api.parse(text);
  return measureLayout(api, doc, api.autoLayout(doc));
}

/** The checks and the counts of one finished layout of `doc`: the steps of `measureSheet` after `autoLayout`. */
export function measureLayout(api, doc, search) {
  const drawing = search?.recommended?.drawing;
  if (drawing === undefined) throw new Error('autoLayout returned no recommended drawing');
  const found = Object.fromEntries(CHECKS.map((id) => [id, []]));
  const exports = {};
  let saved;
  try {
    saved = api.saveAutoLayout(doc, drawing);
  } catch (error) {
    found.replay.push(`the recommended drawing does not save: ${oneLine(error instanceof Error ? error.message : String(error))}`);
  }
  const svg = attempt(() => api.renderAutoSvg(drawing));
  if (svg.error !== undefined) found.svg.push(`the SVG export fails: ${svg.error}`);
  else { exports.svg = svg.value; found.svg.push(...svgProblems(svg.value, drawing)); }
  const drawio = attempt(() => api.renderAutoDrawio(drawing, 'auto', doc));
  if (drawio.error !== undefined) found.drawio.push(`the draw.io export fails: ${drawio.error}`);
  else { exports.drawio = drawio.value; found.drawio.push(...drawioProblems(doc, drawio.value, drawing)); }
  let replayed = drawing;
  if (saved !== undefined) {
    const replay = replayProblems(api, doc, drawing, saved, exports);
    found.replay.push(...replay.problems);
    if (replay.restored !== undefined) replayed = replay.restored;
  }
  const evaluation = api.evaluate(api.makeNetwork(doc), replayed);
  found.evaluate.push(...(evaluation.errors ?? []).slice(0, KEEP).map((text) => oneLine(text, 300)));
  if ((evaluation.errors ?? []).length > KEEP) found.evaluate.push(`... and ${evaluation.errors.length - KEEP} more`);
  found.metrics.push(...metricProblems(search.recommended.metrics, evaluation.metrics, replayed));
  found.wiring.push(...wiringProblems(doc, replayed));
  found.geometry.push(...geometryProblems(replayed));
  found.placement.push(...placementProblems(doc, replayed));
  // A base build from before the screen size has no such function; only its side skips the check.
  if (typeof api.viewportWarnings === 'function') found.viewport.push(...api.viewportWarnings(replayed, doc).map((warning) => `${warning.code}: ${oneLine(warning.message, 300)}`));
  const metrics = evaluation.metrics ?? {};
  const count = (value) => (finite(value) ? String(Math.round(value)) : '0');
  const failed = CHECKS.filter((id) => found[id].length > 0);
  const canvas = replayed.canvas;
  return {
    status: 'ok',
    saved,
    cells: {
      nodes: String(Object.keys(doc.nodes).length),
      links: String(doc.links.length),
      crossings: count(metrics.crossings),
      maxPerLink: count(metrics.maxCrossingsPerLink),
      shallow: count(metrics.shallowCrossings),
      crowded: count(metrics.crowdedBends),
      bends: count(metrics.bends),
      length: finite(metrics.length) ? metrics.length.toFixed(1) : '0',
      canvas: finiteRect(canvas ?? {}) ? `${Math.round(canvas.w)}x${Math.round(canvas.h)}` : '0x0',
      checks: failed.length > 0 ? failed.join(',') : '-',
      hash: shortHash(saved ?? JSON.stringify(drawing)),
    },
    problems: Object.fromEntries(failed.map((id) => [id, found[id]])),
  };
}

/** The TSV line of one measured sheet. */
export function row(file, cells) {
  return [file, ...COLUMNS.slice(1).map((column) => cells[column])].join('\t');
}

/** The diagnostics lines of one sheet: one per problem of each failed check, or one for an error with its full message. */
export function diagnosticLines(file, result) {
  if (result.error !== undefined) return [[file, result.status, oneLine(result.detail ?? result.error, 2000)].join('\t')];
  return Object.entries(result.problems ?? {}).flatMap(([check, list]) => list.map((detail) => [file, check, oneLine(detail, 2000)].join('\t')));
}

/** Measure one sheet in a worker: the whole result for the parent, which writes every file. */
export function measureFile(api, file, root = ROOT, cache = undefined) {
  const start = performance.now();
  let text;
  try {
    text = readFileSync(join(root, file), 'utf8');
    const measured = measureSheet(api, text);
    if (cache !== undefined && measured.saved !== undefined && measured.cells.checks === '-') cache.write(file, text, { saved: measured.saved });
    return { file, status: 'ok', line: row(file, measured.cells), problems: measured.problems, ms: performance.now() - start };
  } catch (error) {
    const line = `${file}\t${failure(error)}`;
    const detail = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
    return { file, status: 'ERROR', error: failure(error), detail, line, ms: performance.now() - start };
  }
}
