/**
 * Buses in cell space ("Bus" in docs/schema-layout.md). A bus draws a set of links as one trunk in channels and one
 * tap from each node at their ends to the trunk. The author names the members, the trunk and the tap sides; code
 * checks them and finds nothing by itself.
 */
import type { InputDocument } from '../schema.js';
import { cellText } from './serialize.js';
import { displayText } from '../text/index.js';
import { groupTexts as frameTexts, nodeSymbols } from '../identity.js';
import { legendClasses } from '../class-style.js';
import { sheetPaint } from '../render/paint.js';
import { along, blocks, channelName, trackSpan } from './route.js';
import type { AttachEnd, BusValue, CellRect, Channel, IssueCode, LayoutFile, ResolvedBus, Segment, Side, Span2 } from './types.js';

type ErrorFn = (code: IssueCode, path: string, message: string, ids?: string[], where?: string) => void;
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;
const intersects = (a: CellRect, b: CellRect): boolean =>
  a.rows.start <= b.rows.end && b.rows.start <= a.rows.end && a.cols.start <= b.cols.end && b.cols.start <= a.cols.end;

/** The link ids of each bus in the file, from the input file only. Errors for the member lists. */
export function busMembers(input: InputDocument, file: LayoutFile, ids: string[], error: ErrorFn,
  owner: Map<string, string> = new Map()): Map<string, string[]> {
  // `owner`: each link that a bus selects, also when the bus has an error (so its links are not also link-missing).
  const result = new Map<string, string[]>();
  const index = new Map(ids.map((id, i) => [id, i]));
  for (const [busId, value] of file.buses ?? []) {
    const path = `$.buses.${busId}`;
    // A bad id is an error, but the members stay members: their links are then not also reported as missing.
    if (!ID.test(busId)) error('bus-id', path, `bus id ${busId} is not valid; use letters, digits, _ and -, and start with a letter or digit`, [busId]);
    else if (Object.hasOwn(input.nodes, busId) || Object.hasOwn(input.groups, busId) || index.has(busId)) {
      error('bus-id', path, `bus id ${busId} is also the id of a node, group or link; give the bus another id`, [busId]);
    }
    let members: string[];
    if ('class' in value.members) {
      const c = value.members.class;
      members = ids.filter((_, i) => (input.links[i]!.class ?? '').split(/\s+/).includes(c));
      if (!members.length) { error('bus-member', path, `no link of the input file has class ${c}; use a link class, or "links <link id> ..."`, [busId]); continue; }
    } else {
      const unknown = value.members.links.filter(id => !index.has(id));
      if (unknown.length) { error('bus-member', path, `bus ${busId} names ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is not a link' : 'are not links'} of the input file; use link ids as under links`, [busId, ...unknown]); continue; }
      const twice = value.members.links.filter((id, i, all) => all.indexOf(id) !== i);
      if (twice.length) { error('bus-member', path, `bus ${busId} names ${[...new Set(twice)].join(', ')} two times; name each link one time`, [busId, ...new Set(twice)]); continue; }
      members = [...value.members.links].sort((a, b) => index.get(a)! - index.get(b)!);
    }
    if (members.length < 2) { error('bus-member', path, `bus ${busId} has ${members.length} member link; a bus has at least two, so draw this link under links`, [busId, ...members]); continue; }
    const groupEnds = members.filter(id => { const l = input.links[index.get(id)!]!; return 'group' in l.from || 'group' in l.to; });
    if (groupEnds.length) { for (const id of members) if (!owner.has(id)) owner.set(id, busId); error('bus-member', path, `link ${groupEnds.join(', ')} ${groupEnds.length === 1 ? 'ends' : 'end'} at a group; a bus taps nodes only, so draw ${groupEnds.length === 1 ? 'it' : 'them'} under links`, [busId, ...groupEnds]); continue; }
    // The members stay members after these errors, so their links are not also reported as missing.
    // A link from a node to itself joins no pair, so it cannot stand for a pair of the bus.
    const loops = members.filter(id => { const l = input.links[index.get(id)!]! as { from: { node: string }; to: { node: string } }; return l.from.node === l.to.node; });
    if (loops.length) { for (const id of members) if (!owner.has(id)) owner.set(id, busId); error('bus-member', path, `link ${loops.join(', ')} ${loops.length === 1 ? 'goes' : 'go'} from a node to the same node; a bus joins pairs of different nodes, so draw ${loops.length === 1 ? 'it' : 'them'} under links`, [busId, ...loops]); continue; }
    const taken = members.filter(id => owner.has(id));
    if (taken.length) { error('bus-member', path, `link ${taken.join(', ')} is also a member of bus ${owner.get(taken[0]!)}; a link is in one bus only`, [busId, ...taken]); continue; }
    for (const id of members) owner.set(id, busId);
    for (const id of members) if (file.links.has(id)) error('bus-member', `$.links.${id}`, `link ${id} is drawn by bus ${busId}; remove links.${id}, or take the link out of the bus`, [id, busId]);
    result.set(busId, members);
  }
  return result;
}

const span = (r: { start: number; end: number }): Span2 => trackSpan(r);
const hull = (a: Span2, b: Span2): Span2 => [Math.min(a[0], b[0]), Math.max(a[1], b[1])];

/** The trunk channel that a tap on `side` of `rect` goes to: the nearest trunk channel that the side faces. */
function tapChannel(trunk: Channel[], rect: CellRect, side: Side): number | undefined {
  let best: number | undefined;
  trunk.forEach((c, i) => {
    const ok = side === 'N' ? c.axis === 'h' && c.index <= rect.rows.start - 1
      : side === 'S' ? c.axis === 'h' && c.index >= rect.rows.end
        : side === 'W' ? c.axis === 'v' && c.index <= rect.cols.start - 1
          : c.axis === 'v' && c.index >= rect.cols.end;
    if (!ok) return;
    const d = Math.abs(c.index - (side === 'N' ? rect.rows.start - 1 : side === 'S' ? rect.rows.end : side === 'W' ? rect.cols.start - 1 : rect.cols.end));
    if (best === undefined || d < Math.abs(trunk[best]!.index - (side === 'N' ? rect.rows.start - 1 : side === 'S' ? rect.rows.end : side === 'W' ? rect.cols.start - 1 : rect.cols.end))) best = i;
  });
  return best;
}

/** The cells between a node side and the trunk channel of its tap. */
function tapCells(rect: CellRect, side: Side, c: Channel): CellRect | undefined {
  if (side === 'N') return c.index + 1 <= rect.rows.start - 1 ? { rows: { start: c.index + 1, end: rect.rows.start - 1 }, cols: rect.cols } : undefined;
  if (side === 'S') return rect.rows.end + 1 <= c.index ? { rows: { start: rect.rows.end + 1, end: c.index }, cols: rect.cols } : undefined;
  if (side === 'W') return c.index + 1 <= rect.cols.start - 1 ? { rows: rect.rows, cols: { start: c.index + 1, end: rect.cols.start - 1 } } : undefined;
  return rect.cols.end + 1 <= c.index ? { rows: rect.rows, cols: { start: rect.cols.end + 1, end: c.index } } : undefined;
}

/**
 * Check each bus against the grid and give its resolved form. `nodes` are the placed nodes in input order.
 * The taps are attachment points: the caller adds them to the port order of their sides.
 */
export function resolveBuses(input: InputDocument, file: LayoutFile, ids: string[], members: Map<string, string[]>,
  nodes: { id: string; rect: CellRect }[], size: { rows: number; cols: number }, error: ErrorFn,
  placement: Map<string, { side: Side; order: number }> = new Map()): ResolvedBus[] {
  const index = new Map(ids.map((id, i) => [id, i]));
  const rect = new Map(nodes.map(n => [n.id, n.rect]));
  const result: ResolvedBus[] = [];
  const paint = sheetPaint(input), shownClasses = legendClasses(input);
  for (const [busId, links] of members) {
    const value: BusValue = file.buses!.get(busId)!;
    const path = `$.buses.${busId}`;
    const trunkText = value.trunk.map(channelName).join(' ');
    let bad = false;
    const fail = (code: IssueCode, message: string, more: string[] = [], where?: string) => { bad = true; error(code, path, message, [busId, ...more], where); };
    // Trunk: channels in range, each one time, letters alternate.
    value.trunk.forEach((c, i) => {
      const max = c.axis === 'h' ? size.rows : size.cols;
      if (c.index > max) fail('bus-trunk', `trunk channel ${channelName(c)} is out of range; the last ${c.axis === 'h' ? 'row' : 'column'} is ${max}, so use ${c.axis}0 to ${c.axis}${max}`, [], channelName(c));
      if (value.trunk.findIndex(d => channelName(d) === channelName(c)) !== i) fail('bus-trunk', `trunk channel ${channelName(c)} is two times in the trunk ${trunkText}; name each channel one time`, [], channelName(c));
      if (i > 0 && value.trunk[i - 1]!.axis === c.axis) fail('bus-trunk', `${channelName(value.trunk[i - 1]!)} and ${channelName(c)} are next to each other in the trunk ${trunkText}; the trunk turns at each channel, so the letters alternate (h, v, h)`, [], `${channelName(value.trunk[i - 1]!)} ${channelName(c)}`);
    });
    if (bad) continue;
    // Taps: one for each node at an end of a member link, in input order of the nodes.
    const ends = new Set(links.flatMap(id => { const l = input.links[index.get(id)!]!; return [l.from, l.to].map(e => (e as { node: string }).node); }));
    const tapNodes = Object.keys(input.nodes).filter(n => ends.has(n));
    // A tap node without a valid cell is already an error (node-missing, cell-syntax); the bus has no geometry then.
    if (tapNodes.some(n => !rect.has(n))) continue;
    for (const n of value.taps.keys()) if (!ends.has(n)) fail('bus-tap', `tap override ${n}=${value.taps.get(n)!.side} names ${n}, which is not at an end of a member link of bus ${busId}; remove it`, [n]);
    if (tapNodes.length < 2) fail('bus-member', `the member links of bus ${busId} join one node only; a bus joins two or more nodes`);
    if (bad) continue;
    const taps: AttachEnd[] = [], tapIndex: number[] = [];
    for (const n of tapNodes) {
      // A tap on a declared port: the member links name the port, and the port list gives its side and position.
      const named = links.flatMap(id => { const l = input.links[index.get(id)!]!; return [l.from, l.to]; })
        .filter(e => (e as { node: string }).node === n)
        .map(e => (e as { port?: string; ordinal?: number }).port === undefined ? undefined : `${n}.${(e as { port: string }).port}#${(e as { ordinal?: number }).ordinal ?? 1}`);
      const portPoints = [...new Set(named.filter((x): x is string => x !== undefined))];
      if (portPoints.length && (portPoints.length > 1 || named.includes(undefined))) {
        fail('bus-tap', `the member links of bus ${busId} meet node ${n} at ${portPoints.length > 1 ? `${portPoints.length} ports (${portPoints.map(p => p.replace(/#1$/, '')).join(', ')})` : 'a port and without a port'}; a node has one tap for each bus, so the member links must name the same port at ${n}, or no port`, [n, ...portPoints]);
        continue;
      }
      const place = portPoints.length ? placement.get(portPoints[0]!) : undefined;
      if (place && value.taps.has(n)) { fail('bus-tap', `node ${n} taps bus ${busId} at its declared port ${portPoints[0]!.replace(/#1$/, '')}, so the side comes from ports.${n}; remove ${n}=${value.taps.get(n)!.side}`, [n]); continue; }
      const end = place ? { side: place.side, position: place.order } : value.taps.get(n) ?? { side: value.side };
      const r = rect.get(n)!;
      const k = tapChannel(value.trunk, r, end.side);
      if (k === undefined) {
        const axis = end.side === 'N' || end.side === 'S' ? 'h' : 'v';
        fail('bus-tap', `the tap of node ${n} on side ${end.side} has no trunk channel to go to: the trunk ${trunkText} has no ${axis} channel ${end.side === 'N' ? `above row ${r.rows.start}` : end.side === 'S' ? `below row ${r.rows.end}` : end.side === 'W' ? `left of column ${r.cols.start}` : `right of column ${r.cols.end}`}; give the node another tap side (${n}=<side>), or add such a channel to the trunk`, [n], `cell ${cellText(r)}`);
        continue;
      }
      const cells = tapCells(r, end.side, value.trunk[k]!);
      const hit = cells ? nodes.filter(m => m.id !== n && intersects(m.rect, cells)).map(m => m.id) : [];
      if (hit.length) fail('bus-blocked', `the tap of node ${n} goes from side ${end.side} to ${channelName(value.trunk[k]!)} across cells ${cellText(cells!)}, but node ${hit.join(', ')} is there; give ${n} another tap side, use a nearer trunk channel, or move the node`, [n, ...hit], `cell ${cellText(cells!)}`);
      taps.push({ owner: { kind: 'node', id: n }, point: place ? portPoints[0]! : `${busId}:bus`, side: end.side, ...(end.position === undefined ? {} : { position: end.position }), ...(place ? { placed: true as const } : {}), order: 0 });
      tapIndex.push(k);
    }
    if (bad) continue;
    // Trunk parts: each channel goes over its taps and to its neighbour channels.
    const last = value.trunk.length - 1;
    const segments: Segment[] = [];
    value.trunk.forEach((c, i) => {
      let range: Span2 | undefined;
      taps.forEach((t, j) => { if (tapIndex[j] === i) range = range ? hull(range, span(along(rect.get(t.owner.id)!, c.axis))) : span(along(rect.get(t.owner.id)!, c.axis)); });
      for (const k of [i - 1, i + 1]) if (k >= 0 && k <= last) { const p: Span2 = [2 * value.trunk[k]!.index, 2 * value.trunk[k]!.index]; range = range ? hull(range, p) : p; }
      if (last > 0 && (i === 0 || i === last) && !tapIndex.includes(i)) fail('bus-trunk', `trunk channel ${channelName(c)} is at the end of the trunk ${trunkText} but no tap goes to it; remove it from the trunk, or give a node a tap side that faces it`, [], channelName(c));
      segments.push({ channel: c, range: range! });
    });
    if (bad) continue;
    for (const s of segments) for (const n of nodes) {
      if (blocks(n.rect, s)) fail('bus-blocked', `the trunk goes along ${channelName(s.channel)} through node ${n.id} at ${cellText(n.rect)}, which spans across that channel; use another trunk channel, or give ${n.id} a smaller span`, [n.id], channelName(s.channel));
    }
    if (bad) continue;
    // One trunk has one line style: members with different line paint (class, line style) would lose that difference.
    const linePaint = (id: string) => JSON.stringify(paint.link(input.links[index.get(id)!]!.class)), firstPaint = linePaint(links[0]!);
    const odd = links.find(id => linePaint(id) !== firstPaint);
    if (odd !== undefined) {
      fail('bus-style', `the member links of bus ${busId} do not have one line style: ${links[0]} and ${odd} are drawn differently (their classes give different colours or dash patterns), but one trunk draws all members in one style; draw the different links under links, or name members that share one style`, [links[0]!, odd]);
      continue;
    }
    // Shape and label: measured from the member links, so the picture cannot claim a link that does not exist.
    const shape = busShape(input, links.map(id => input.links[index.get(id)!]!), tapNodes);
    if ('missing' in shape) {
      const shown = shape.missing.slice(0, 3).map(([a, b]) => `${a}-${b}`).join(', ');
      fail('bus-shape', `the member links of bus ${busId} are neither a full mesh nor a complete bipartite set: ${shape.missing.length} pair${shape.missing.length === 1 ? '' : 's'} of tap nodes ${shape.missing.length === 1 ? 'has' : 'have'} no member link (${shown}${shape.missing.length > 3 ? ', ...' : ''}), but a bus line claims each pair; draw these links under links, or name a set that is complete`, shape.missing.slice(0, 3).flat());
      continue;
    }
    const members = links.map(id => input.links[index.get(id)!]!);
    const label = busLabel(input, members, shape, value.members, paint), short = busShortLabel(members, shape, value.members, shownClasses);
    if (typeof label !== 'string' && 'separator' in label) {
      fail('bus-name', `the two sides of bus ${busId} cannot be told apart in the picture: the legend line lists the labels of one side, separated by ", ", but tap node ${label.node} shows the label ${JSON.stringify(label.text)}, which holds the separator ", ", so the reader cannot see where a name ends; give ${label.node} a label without ", ", or draw these member links under links`, [label.node]);
      continue;
    }
    if (typeof label !== 'string') {
      const [x, y] = label.nodes;
      fail('bus-name', `the two sides of bus ${busId} cannot be told apart in the picture: tap nodes ${x} and ${y} both show the label ${JSON.stringify(label.text)}, but they are on different sides, so the legend line cannot say which pairs the input links; draw these member links under links`, [x, y]);
      continue;
    }
    result.push({ id: busId, links, members: value.members, trunk: value.trunk, segments, side: value.side, taps, tapChannel: tapIndex, label, short, legend: '', fullMesh: shape.kind === 'mesh', shape,
      ...(value.labelPosition === undefined ? {} : { labelPosition: value.labelPosition }) });
  }
  // Two buses with the same short label get their ids, so the legend tells them apart.
  const same = new Map<string, number>();
  for (const b of result) same.set(b.short, (same.get(b.short) ?? 0) + 1);
  for (const b of result) if (same.get(b.short)! > 1) b.short = `${b.short} (${b.id})`;
  for (const b of result) b.legend = busLegendText(b, busBase(b.links.map(id => input.links[index.get(id)!]!), b.members, shownClasses));
  return result;
}

type Shape = ResolvedBus['shape'];

/** The base of a bus label: the common label of the member links, else the selector class, else their common class. */
function busBase(links: InputDocument['links'], members: BusValue['members'], shown: ReturnType<typeof legendClasses>): string | undefined {
  const labels = new Set(links.map(l => l.label));
  const tokens = (c?: string) => (shown(c) ?? '').split(/\s+/).filter(Boolean);
  const commonClass = links.reduce<string[] | undefined>((acc, l) => acc ? acc.filter(t => tokens(l.class).includes(t)) : tokens(l.class), undefined) ?? [];
  return labels.size === 1 && [...labels][0] ? [...labels][0]! : ('class' in members ? shown(members.class) : undefined) ?? commonClass[0];
}

/**
 * The short label on the trunk (one fixed form for each shape): `<base> mesh ×<n>` for a full mesh, `<base> <a> × <b>`
 * for a complete bipartite set (side A first), without the base when there is none, and `, <m> links` when two links
 * join the same pair. The full sentence is in the legend.
 */
export function busShortLabel(links: InputDocument['links'], shape: Shape, members: BusValue['members'], shown = legendClasses({})): string {
  const base = busBase(links, members, shown);
  const pairs = new Set(links.map(l => [(l.from as { node: string }).node, (l.to as { node: string }).node].sort().join('\0'))).size;
  const extra = pairs === links.length ? '' : `, ${links.length} links`;
  const body = shape.kind === 'mesh' ? `mesh ×${shape.nodes.length}` : `${shape.a.length} × ${shape.b.length}`;
  return `${base ? `${base} ` : ''}${body}${extra}`;
}

/** The legend line: the short label, then what it stands for. */
function busLegendText(b: { short: string; label: string; shape: Shape }, base: string | undefined): string {
  if (b.shape.kind === 'mesh') return `${b.short}: a link between each two of the ${b.shape.nodes.length} nodes`;
  return `${b.short}: ${base && b.label.startsWith(`${base}: `) ? b.label.slice(base.length + 2) : b.label}`;
}

/**
 * The shape of the member links over the tap nodes: a full mesh (each pair has a link), or complete bipartite (two
 * sides, each node of one side has a link to each node of the other, and no link inside a side). Else the missing
 * pairs: of the bipartite set when the links have two sides, else of the full mesh.
 */
export function busShape(input: InputDocument, links: InputDocument['links'], nodes: string[]): Shape | { missing: [string, string][] } {
  const pair = (a: string, b: string) => [a, b].sort().join('\0');
  // Only pairs of two different nodes count (a link to the same node is rejected as a member before this).
  const pairs = new Set(links.filter(l => (l.from as { node: string }).node !== (l.to as { node: string }).node)
    .map(l => pair((l.from as { node: string }).node, (l.to as { node: string }).node)));
  const n = nodes.length;
  if (pairs.size === n * (n - 1) / 2) return { kind: 'mesh', nodes };
  const near = new Map(nodes.map(v => [v, new Set<string>()]));
  for (const l of links) { const a = (l.from as { node: string }).node, b = (l.to as { node: string }).node; near.get(a)!.add(b); near.get(b)!.add(a); }
  // Two-colour each connected part; the side of the first node of a part (input order) is side A.
  const colour = new Map<string, 0 | 1>();
  let bipartite = true;
  for (const start of nodes) {
    if (colour.has(start)) continue;
    colour.set(start, 0);
    const queue = [start];
    while (queue.length) {
      const v = queue.shift()!;
      for (const w of near.get(v)!) {
        if (!colour.has(w)) { colour.set(w, (1 - colour.get(v)!) as 0 | 1); queue.push(w); } else if (colour.get(w) === colour.get(v)) bipartite = false;
      }
    }
  }
  const a = nodes.filter(v => colour.get(v) === 0), b = nodes.filter(v => colour.get(v) === 1);
  const missing: [string, string][] = [];
  if (bipartite && b.length) {
    for (const x of a) for (const y of b) if (!pairs.has(pair(x, y))) missing.push([x, y]);
    if (!missing.length) return { kind: 'bipartite', a, b };
    return { missing };
  }
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) if (!pairs.has(pair(nodes[i]!, nodes[j]!))) missing.push([nodes[i]!, nodes[j]!]);
  return { missing };
}

/** Two tap nodes on different sides of a bipartite bus that show the same text: the picture cannot tell the sides apart. */
export interface BusNameConflict { text: string; nodes: [string, string] }
/** A tap node of a listed side whose label holds ", ": the list separator, so the reader cannot see where a name ends. */
export interface BusListConflict { text: string; node: string; separator: true }

/**
 * The bus label, from the input only. Mesh: `<base> mesh (<n> nodes)`. Bipartite: `<base>: each of <A> to each of
 * <B>` (no "each of" for a side with one node). `<base>` is the common label of the member links, else their common
 * class. A conflict when no name of a side is true in the picture (see below).
 */
export function busLabel(input: InputDocument, links: InputDocument['links'], shape: Shape, members: BusValue['members'],
  paint = sheetPaint(input)): string | BusNameConflict | BusListConflict {
  const shown = legendClasses(input);
  const base = busBase(links, members, shown), tokens = (c?: string) => (shown(c) ?? '').split(/\s+/).filter(Boolean);
  const pairs = new Set(links.map(l => [(l.from as { node: string }).node, (l.to as { node: string }).node].sort().join('\0'))).size;
  const extra = pairs === links.length ? '' : ` (${links.length} links)`;
  if (shape.kind === 'mesh') return `${base ?? 'full'} mesh (${shape.nodes.length} nodes)${extra}`;
  // A side gets a name only when the name holds exactly that side among all tap nodes, also as text in the picture:
  // - its one node, by its label, when no tap node of the other side shows the same label;
  // - its count with a class that each node of the side has and no other tap node has, when the side also has its own
  //   symbol (paint and icon), so that the reader can see the class;
  // - its count with the label of a group that holds the side directly, when no tap node of the other side is in a
  //   group (or a child group) that shows the same group label.
  // When neither side has such a name, the smaller side (side A on a tie) lists its node labels, and the other side is
  // the rest. A list is true only when no tap node of the other side shows a label of the list; else the other side
  // lists its labels. When both lists fail, two tap nodes on different sides show the same text: a conflict.
  // Names compare as display text in the one-line form of the legend line: "leaf" and "leaf " look the same, and
  // "north\nleaf" is "north leaf" in the legend. A list separates its names with ", ", so a listed name that holds ", "
  // makes the list fail: the reader cannot find the boundaries. A comma without a space (`B,C`) is not a boundary.
  const oneLine = (text: string) => displayText(text).replace(/\n+/g, ' ');
  const nameOf = (v: string) => oneLine(input.nodes[v]!.label ?? v);
  const groupText = (g: string) => oneLine(input.groups[g]?.label ?? g);
  const symbol = nodeSymbols(input, paint);
  const exact = (own: string[], other: string[]): string | undefined => {
    if (own.length === 1) return other.some(v => nameOf(v) === nameOf(own[0]!)) ? undefined : nameOf(own[0]!);
    // A class names a side only when the reader can see it: each node of the side has the same symbol, and no node of
    // the other side has that symbol.
    const seen = new Set(own.map(symbol));
    const visible = seen.size === 1 && !other.some(v => seen.has(symbol(v)));
    const shared = own.map(v => tokens(input.nodes[v]!.class)).reduce((acc, t) => acc.filter(x => t.includes(x)));
    const cls = visible ? shared.find(c => !other.some(v => tokens(input.nodes[v]!.class).includes(c))) : undefined;
    if (cls) return `${own.length} ${cls}`;
    const groups = new Set(own.map(v => input.nodes[v]!.group));
    const g = groups.size === 1 ? [...groups][0] : undefined;
    return g && !other.some(v => frameTexts(input, v).map(oneLine).includes(groupText(g))) ? `${own.length} (${groupText(g)})` : undefined;
  };
  const list = (own: string[], other: string[]) => {
    const clash = other.find(v => own.some(w => nameOf(w) === nameOf(v)));
    if (clash !== undefined) return { clash: [own.find(w => nameOf(w) === nameOf(clash))!, clash] as [string, string] };
    const comma = own.find(v => nameOf(v).includes(', '));
    return comma === undefined ? { name: own.map(nameOf).join(', ') } : { comma };
  };
  let nameA = exact(shape.a, shape.b), nameB = exact(shape.b, shape.a);
  if (!nameA && !nameB) {
    const [first, second] = shape.b.length < shape.a.length ? ['b', 'a'] as const : ['a', 'b'] as const;
    const one = list(shape[first], shape[second]), two = 'name' in one ? undefined : list(shape[second], shape[first]);
    const found = 'name' in one ? { side: first, name: one.name } : two && 'name' in two ? { side: second, name: two.name } : undefined;
    if (!found) {
      // Two tap nodes with one name are the first reason; else a listed name that holds the separator.
      const clash = 'clash' in one ? one.clash : two && 'clash' in two ? two.clash : undefined;
      if (clash) return { text: nameOf(clash[0]), nodes: clash };
      const node = ('comma' in one ? one.comma : (two as { comma: string }).comma)!;
      return { text: nameOf(node), node, separator: true };
    }
    if (found.side === 'a') nameA = found.name; else nameB = found.name;
  }
  const each = (own: string[], name: string | undefined) => `${own.length === 1 ? '' : 'each of '}${name ?? own.length}`;
  return `${base ? `${base}: ` : ''}${each(shape.a, nameA)} to ${each(shape.b, nameB)}${extra}`;
}
