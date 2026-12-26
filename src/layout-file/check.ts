import { onFrame } from '../attachment.js';
import type { Endpoint, InputDocument } from '../schema.js';
import { endpointText, linkIds } from '../link-id.js';
import { sizesNotApplied } from '../class-style.js';
import { declaredEntries } from '../validation.js';
import { endIdentity, endpointKey, endpointPort, exitSide, opposite, portPoint } from './ends.js';
import { portSlotOwner } from './types.js';
import { parseLayout } from './parse.js';
import { busMembers, resolveBuses } from './bus.js';
import { cellText } from './serialize.js';
import { edgeSlots } from './edges.js';
import type { ParseResult } from './parse.js';
import { adjacentChannel, along, blocks, canonicalVia, channelName, fullRoute, jumpCells, routeParts, routeShapeErrors } from './route.js';
import type {
  AttachEnd, CellRect, IssueCode, LayoutFile, LayoutIssue, LinkEnd, ResolvedGroup, ResolvedLayout, ResolvedLink, ResolvedNode, ResolvedPortSlot, Side,
} from './types.js';

export interface LayoutCheck {
  errors: LayoutIssue[];
  warnings: LayoutIssue[];
  /** Present only when there are no errors. */
  resolved?: ResolvedLayout;
  /**
   * Present only when each error is `port-align`: the layout with `align` removed from the sides of these errors, so
   * that `render --preview` can show the even places. It is not a valid layout.
   */
  preview?: ResolvedLayout;
}

const intersects = (a: CellRect, b: CellRect): boolean =>
  a.rows.start <= b.rows.end && b.rows.start <= a.rows.end && a.cols.start <= b.cols.end && b.cols.start <= a.cols.end;
const contains = (outer: CellRect, inner: CellRect): boolean =>
  outer.rows.start <= inner.rows.start && inner.rows.end <= outer.rows.end && outer.cols.start <= inner.cols.start && inner.cols.end <= outer.cols.end;
const bbox = (rects: CellRect[]): CellRect => ({
  rows: { start: Math.min(...rects.map(r => r.rows.start)), end: Math.max(...rects.map(r => r.rows.end)) },
  cols: { start: Math.min(...rects.map(r => r.cols.start)), end: Math.max(...rects.map(r => r.cols.end)) },
});

export function groupAncestors(input: InputDocument, id: string): string[] {
  const result: string[] = [];
  for (let p = input.groups[id]!.parent; p !== undefined; p = input.groups[p]!.parent) result.push(p);
  return result;
}

/** Whether a warning names a part of the input that a hand layout does not apply. `check` and `import-drawio` pass on these. */
export const isNotApplied = (issue: LayoutIssue) => issue.code === 'size-not-applied' || issue.code === 'placement-not-applied';

/** Parse the layout text and check it against the parsed input file. */
export function checkLayoutText(input: InputDocument, text: string): LayoutCheck {
  return checkLayout(input, parseLayout(text));
}

/** Check a parsed layout file against the parsed input file. */
export function checkLayout(input: InputDocument, parsed: ParseResult): LayoutCheck {
  const issues: LayoutIssue[] = [...parsed.issues];
  const error = (code: IssueCode, path: string, message: string, ids?: string[], where?: string) =>
    issues.push({ severity: 'error', code, path, message, ...(ids && { ids }), ...(where && { where }) });
  const warning = (code: IssueCode, path: string, message: string) => issues.push({ severity: 'warning', code, path, message });
  const alignOff = new Set<string>(); // sides of port-align errors: the preview draws them without align
  const done = (resolved?: ResolvedLayout): LayoutCheck => {
    const errors = issues.filter(i => i.severity === 'error');
    const preview = resolved && errors.length && errors.every(e => e.code === 'port-align')
      ? { ...resolved, ...(resolved.ports ? { ports: resolved.ports.map(({ align, ...s }) => alignOff.has(`${portSlotOwner(s).id} ${s.side}`) ? s : { ...s, ...(align ? { align } : {}) }) } : {}) } : undefined;
    return { errors, warnings: issues.filter(i => i.severity === 'warning'), ...(errors.length || !resolved ? {} : { resolved }), ...(preview ? { preview } : {}) };
  };
  const sizes = sizesNotApplied(input);
  if (sizes) issues.push(sizes);
  if (input.placement?.length) warning('placement-not-applied', '$.placement', 'Hand layout uses the supplied cells. Automatic placement was not applied.');
  const file = parsed.file;
  if (!file) return done();

  // Nodes: each input node one time; no unknown node; one node in each cell.
  const nodeIds = Object.keys(input.nodes);
  if (parsed.keys.nodes) for (const id of nodeIds) if (!parsed.keys.nodes.has(id)) error('node-missing', `$.nodes.${id}`, `node ${id} has no cell; add "${id}: <rows> <cols>"`);
  for (const id of file.nodes.keys()) if (!Object.hasOwn(input.nodes, id)) error('node-unknown', `$.nodes.${id}`, `${id} is not a node of the input file${Object.hasOwn(input.groups, id) ? `; ${id} is a group, put it under groups` : ''}`);
  const nodes: ResolvedNode[] = nodeIds.filter(id => file.nodes.has(id)).map(id => ({ id, group: input.nodes[id]!.group, rect: file.nodes.get(id)!, ...(file.nodeFill?.has(id) ? { fill: true as const } : {}) }));
  sizeSets(nodes, file, error);
  // Rectangle intersection, not a loop over cells: the work does not grow with the span size.
  for (let j = 1; j < nodes.length; j++) for (let i = 0; i < j; i++) {
    const a = nodes[i]!, b = nodes[j]!;
    if (!intersects(a.rect, b.rect)) continue;
    const r = Math.max(a.rect.rows.start, b.rect.rows.start), c = Math.max(a.rect.cols.start, b.rect.cols.start);
    error('cell-overlap', `$.nodes.${b.id}`, `node ${b.id} and node ${a.id} both use cell ${r} ${c}; move one of them`, [b.id, a.id], `cell ${r} ${c}`);
  }
  const nodeRect = new Map(nodes.map(n => [n.id, n.rect]));

  // Groups: rectangles, nesting, containment.
  // Preserve the historical group order when there are no group port lists to write.
  const entries = declaredEntries(input.groups);
  const groupIds = entries.some(([, group]) => group.ports?.length) ? entries.map(([id]) => id) : Object.keys(input.groups);
  for (const id of new Set([...file.groups.keys(), ...(file.groupTitles?.keys() ?? []), ...(file.groupEdges?.keys() ?? [])])) if (!Object.hasOwn(input.groups, id)) error('group-unknown', `$.groups.${id}`, `${id} is not a group of the input file${Object.hasOwn(input.nodes, id) ? `; ${id} is a node, put it under nodes` : ''}`);
  const children = new Map<string, string[]>(groupIds.map(id => [id, []]));
  for (const id of groupIds) { const p = input.groups[id]!.parent; if (p !== undefined) children.get(p)!.push(id); }
  const memberNodes = new Map<string, string[]>(groupIds.map(id => [id, []]));
  for (const id of nodeIds) memberNodes.get(input.nodes[id]!.group)?.push(id);
  const ancestors = (id: string) => groupAncestors(input, id);
  const inGroup = (group: string, nodeId: string): boolean => {
    const g = input.nodes[nodeId]!.group;
    return g === group || ancestors(g).includes(group);
  };
  const groupRect = new Map<string, CellRect | undefined>();
  const defaultRect = new Map<string, CellRect | undefined>();
  const rectOf = (id: string): CellRect | undefined => {
    if (groupRect.has(id)) return groupRect.get(id);
    const members = [
      ...memberNodes.get(id)!.map(n => nodeRect.get(n)),
      ...children.get(id)!.map(rectOf),
    ].filter((r): r is CellRect => r !== undefined);
    defaultRect.set(id, members.length ? bbox(members) : undefined);
    const rect = file.groups.get(id) ?? defaultRect.get(id);
    groupRect.set(id, rect);
    return rect;
  };
  for (const id of groupIds) rectOf(id);
  const groups: ResolvedGroup[] = [];
  for (const id of groupIds) {
    const rect = groupRect.get(id);
    const path = `$.groups.${id}`;
    if (!rect) {
      if (input.groups[id]!.ports?.length) error('group-empty', path, `group ${id} declares ports and has no default frame; give ${id} an explicit rectangle under groups`, [id]);
      else warning('group-empty', path, `group ${id} has no members and no rectangle; it is not drawn`);
      continue;
    }
    const explicit = file.groups.has(id);
    // An explicit rectangle equal to the default frame is the same layout; the canonical writer omits it.
    const same = defaultRect.get(id) !== undefined && cellText(defaultRect.get(id)!) === cellText(rect);
    if (explicit) {
      for (const n of memberNodes.get(id)!) {
        const r = nodeRect.get(n);
        if (r && !contains(rect, r)) error('group-members', path, `the rectangle ${cellText(rect)} of group ${id} does not hold its member node ${n} at ${cellText(r)}; make the rectangle larger or move ${n}`, [id, n], `cell ${cellText(r)}`);
      }
      for (const c of children.get(id)!) {
        const r = groupRect.get(c);
        if (r && !contains(rect, r)) error('group-members', path, `the rectangle ${cellText(rect)} of group ${id} does not hold its child group ${c} at ${cellText(r)}; make the rectangle larger`, [id, c], `cell ${cellText(r)}`);
      }
    }
    for (const n of nodes) {
      if (intersects(rect, n.rect) && !inGroup(id, n.id)) {
        error('group-foreign-node', path, `node ${n.id} at ${cellText(n.rect)} is in the ${explicit ? '' : 'default '}rectangle ${cellText(rect)} of group ${id}, but it is not a member of ${id}; move ${n.id} out of the rectangle${explicit ? ' or make the rectangle smaller' : ' or move the members of ' + id}`, [id, n.id], `cell ${cellText(n.rect)}`);
      }
    }
    const parent = input.groups[id]!.parent;
    groups.push({ id, rect, titleAnchor: file.groupTitles?.get(id) ?? { vertical: 'top', horizontal: 'left' }, explicit: explicit && !same, ...(parent === undefined ? {} : { parent }), depth: ancestors(id).filter(a => groupRect.get(a)).length });
  }
  for (let i = 0; i < groups.length; i++) for (let j = i + 1; j < groups.length; j++) {
    const a = groups[i]!, b = groups[j]!;
    if (!intersects(a.rect, b.rect)) continue;
    if (ancestors(a.id).includes(b.id) || ancestors(b.id).includes(a.id)) continue;
    error('group-overlap', `$.groups.${b.id}`, `groups ${a.id} (${cellText(a.rect)}) and ${b.id} (${cellText(b.rect)}) are not nested but share cells; move the members of one group or give it a smaller rectangle`, [b.id, a.id], `cell ${Math.max(a.rect.rows.start, b.rect.rows.start)} ${Math.max(a.rect.cols.start, b.rect.cols.start)}`);
  }

  edgeSets(input, groups, file, error);

  // Grid size.
  const all = [...nodes.map(n => n.rect), ...[...file.groups.values()]];
  const rows = all.length ? Math.max(...all.map(r => r.rows.end)) : 0;
  const cols = all.length ? Math.max(...all.map(r => r.cols.end)) : 0;

  // Links.
  const ids = linkIds(input);
  const index = new Map(ids.map((id, i) => [id, i]));
  // Buses: their member links are not under links (see "Bus" in the format).
  const busOf = new Map<string, string>();
  const members = busMembers(input, file, ids, error, busOf);
  if (parsed.keys.links) for (const [i, id] of ids.entries()) {
    if (!parsed.keys.links.has(id) && !busOf.has(id)) error('link-missing', `$.links.${id}`, `link ${id} (input links[${i}]) has no route; add "${id}: <from side> <to side>" or "${id}: auto"`);
  }
  for (const key of file.links.keys()) if (!index.has(key)) {
    const { message, ids: objects } = unknownLinkMessage(input, ids, key);
    error('link-unknown', `$.links.${key}`, message, objects);
  }

  // Each declared port of a node or group has one place in its port list.
  const { placement, slots } = resolvePorts(input, file, parsed, groupIds, error);
  const rejectedPortLists = new Set(issues.filter(issue => issue.severity === 'error' && issue.path.startsWith('$.ports.')).map(issue => issue.path));

  const shared = new Map<string, { side: Side; position?: number; path: string }>();
  const links: ResolvedLink[] = [];
  const ends: AttachEnd[] = [];
  const orderKeys = new Map<AttachEnd, { id: string; toward: number; other: number }>();
  const endPath = new Map<AttachEnd, string>();
  for (const [i, id] of ids.entries()) {
    let value = file.links.get(id);
    const path = `$.links.${id}`;
    const endsOfLink = { from: endIdentity(input.links[i]!.from), to: endIdentity(input.links[i]!.to) };
    if (busOf.has(id)) { if (value === undefined) links.push({ id, index: i, ends: endsOfLink, bus: busOf.get(id)! }); continue; }
    if (value === undefined) continue;
    const link = input.links[i]!;
    const invalidPorts = (['from', 'to'] as const).filter(which => {
      const end = link[which];
      if (!('group' in end) || end.port === undefined || placement.has(endpointPort(end)!)) return false;
      // The input reader already checks the declaration. Keep the layout check safe for programmatic inputs too.
      return !input.groups[end.group]?.ports?.filter(p => p.name === end.port)[(end.ordinal ?? 1) - 1];
    });
    for (const which of invalidPorts) error('port-unknown', `$.links[${i}].${which}`, `unknown group port ${endpointText(link[which])}`, [id, endpointText(link[which])]);
    if (invalidPorts.length) continue;
    const undrawn = [link.from, link.to].filter(end => 'group' in end && !groupRect.get(end.group)).map(end => (end as { group: string }).group);
    for (const g of new Set(undrawn)) error('group-empty', path, `link ${id} ends at group ${g}, which has no members and no rectangle; give ${g} a rectangle under groups`, [id, g]);
    if (undrawn.length) continue;
    if (value === 'auto' || 'auto' in value) {
      warning('link-auto', path, `link ${id} has no coarse route; the fallback router places it`);
      links.push({ id, index: i, ends: endsOfLink, ...(value === 'auto' ? {} : { labelPosition: value.labelPosition }) });
      continue;
    }
    const fromRect = endRect(link.from, nodeRect, groupRect), toRect = endRect(link.to, nodeRect, groupRect);
    if (!fromRect || !toRect) continue; // a missing node is already an error
    // An end on a declared port is P: its side and position come from the port list.
    const placeEnd = (end: Endpoint, v: LinkEnd, which: 'from' | 'to'): LinkEnd | undefined => {
      const key = endpointPort(end);
      const place = key ? placement.get(key) : undefined;
      if (place && !v.port) { error('port-side', path, `the ${which} end ${endpointText(end)} is a declared port, so its side comes from ports.${portSlotOwner(place).id}; write P for this end, not ${v.side}${v.position ?? ''}`, [id, endpointText(end)]); return undefined; }
      // An existing port-list error explains this unplaced declared port.
      if (!place && v.port && end.port !== undefined) {
        const owner = 'group' in end ? end.group : end.node;
        if (rejectedPortLists.has(`$.ports.${owner}`) && ('group' in end || input.nodes[end.node]?.ports.some(p => p.name === end.port))) return undefined;
      }
      if (!place && v.port) { error('port-side', path, `the ${which} end ${endpointText(end)} is not on a placed declared port; write its side N, E, S or W in place of P`, [id, endpointText(end)]); return undefined; }
      return place ? { side: place.side, position: place.order, port: true } : v;
    };
    const fromEnd = placeEnd(link.from, value.from, 'from'), toEnd = placeEnd(link.to, value.to, 'to');
    if (!fromEnd || !toEnd) continue;
    value = { ...value, from: fromEnd, to: toEnd };
    let bad = false;
    for (const c of value.via) {
      const max = c.axis === 'h' ? rows : cols;
      if (c.index > max) { bad = true; error('channel-range', path, `channel ${channelName(c)} is out of range; the last ${c.axis === 'h' ? 'row' : 'column'} is ${max}, so use ${c.axis}0 to ${c.axis}${max}`, undefined, channelName(c)); }
    }
    const from = attach(link.from, value.from, id, 'from'), to = attach(link.to, value.to, id, 'to');
    const self = from.owner.kind === 'group' && from.placed && from.point === to.point;
    if (self && !value.via.some(c => c.axis !== adjacentChannel(fromRect, from.side).axis)) {
      error('route-turn', path, `self-link ${id} on ${from.point} needs a perpendicular via channel to return to the same port`, [id, from.point]);
      continue;
    }
    // A direct link has no channels: no route shape, no segment, no jump to check in cell space.
    if (value.corner) {
      // An inward leg starts on the frame itself. Its corner can fall anywhere in the
      // member span, so only the measured route can decide facing and obstruction.
      const inner = exitSide(input, from, to) !== from.side || exitSide(input, to, from) !== to.side;
      const legs = inner && adjacentChannel(fromRect, from.side).axis !== adjacentChannel(toRect, to.side).axis
        ? [] : cornerCells(fromRect, toRect, from.side, to.side);
      if (typeof legs === 'string') { error('corner-sides', path, `link ${id}: ${legs}`, [id]); continue; }
      const own = [link.from, link.to].flatMap(e => 'node' in e ? [e.node] : []);
      // A leg runs at its port line, somewhere in the span of its end. Here a node is an error only when it covers that
      // whole span, so it blocks every port line; the router checks the measured legs (route-through-node).
      const across: ('rows' | 'cols')[] = value.from.side === 'E' || value.from.side === 'W' ? ['rows', 'cols'] : ['cols', 'rows'];
      const covers = (n: CellRect, leg: CellRect, axis: 'rows' | 'cols') => n[axis].start <= leg[axis].start && n[axis].end >= leg[axis].end;
      const hit = nodes.filter(n => !own.includes(n.id) && legs.some((c, k) => intersects(n.rect, c) && covers(n.rect, c, across[k]!))).map(n => n.id);
      if (hit.length) { error('corner-blocked', path, `the corner route of ${id} goes across node ${hit.join(', ')}; use a coarse route with channels, or move the node`, [id, ...hit], legs.map(c => `cell ${cellText(c)}`).join(', ')); continue; }
    }
    if (value.inline) {
      const why = inlineProblem(link.from, link.to, fromRect, toRect, value.from.side, value.to.side);
      if (why) { error('link-inline', path, `link ${id}: ${why}`, [id]); continue; }
    }
    const channels = value.direct || value.corner ? [] : fullRoute(adjacentChannel(fromRect, value.from.side), value.via, adjacentChannel(toRect, value.to.side));
    for (const e of routeShapeErrors(channels)) {
      // A self-link returns along its first channel. No other repeat is allowed.
      if (self && e.kind === 'repeat' && e.channel === channels.at(-1)) continue;
      bad = true;
      if (e.kind === 'repeat') error('channel-repeat', path, `channel ${channelName(e.channel)} is two times in the full route ${channels.map(channelName).join(' ')}; a route uses each channel one time (the first and the last channel come from the sides)`, undefined, channelName(e.channel));
      else error('route-turn', path, `${channelName(e.a)} and ${channelName(e.b)} are next to each other in the full route ${channels.map(channelName).join(' ')}; channels of the same letter can follow only at the start or the end (a jump); put a ${e.a.axis === 'h' ? 'v' : 'h'} channel between them`, undefined, `${channelName(e.a)} ${channelName(e.b)}`);
    }
    if (bad) continue;
    const { segments, jumps } = routeParts(channels, fromRect, toRect);
    for (const jump of jumps) {
      const cells = jumpCells(jump, jump.at === 'start' ? fromRect : toRect);
      const hit = nodes.filter(n => intersects(n.rect, cells)).map(n => n.id);
      if (hit.length) {
        error('jump-blocked', path, `the ${jump.at === 'start' ? 'first' : 'last'} step jumps from ${channelName(jump.from)} to ${channelName(jump.to)} across cells ${cellText(cells)}, but node ${hit.join(', ')} is there; add a via channel so that the link goes around`, [id, ...hit], `cell ${cellText(cells)}`);
      }
    }
    for (const s of segments) for (const n of nodes) {
      if (blocks(n.rect, s)) error('channel-blocked', path, `the route goes along ${channelName(s.channel)} through node ${n.id} at ${cellText(n.rect)}, which spans across that channel; use another channel, or give ${n.id} a smaller span`, [id, n.id], channelName(s.channel));
    }
    const sideAxis = (side: Side) => side === 'N' || side === 'S' ? 'h' as const : 'v' as const;
    const centre = (r: CellRect, side: Side) => { const t = along(r, sideAxis(side)); return t.start + t.end - 1; };
    const next = (k: number) => segments.length === 1 ? undefined : 2 * segments[k]!.channel.index;
    // Direct link: toward is where the line between the two centres crosses the adjacent channel ("Port order").
    const directToward = (own: CellRect, other: CellRect, side: Side) => {
      const across = along(own, sideAxis(side) === 'h' ? 'v' : 'h'), otherAcross = along(other, sideAxis(side) === 'h' ? 'v' : 'h');
      const a0 = centre(own, side), a1 = centre(other, side), d = across.end - across.start + 1;
      const out = (side === 'S' || side === 'E' ? 1 : -1) * (otherAcross.start + otherAcross.end - across.start - across.end);
      return a0 + (a1 - a0) * d / Math.max(out, d);
    };
    if (value.direct) {
      orderKeys.set(from, { id, toward: directToward(fromRect, toRect, value.from.side), other: centre(toRect, value.from.side) });
      orderKeys.set(to, { id, toward: directToward(toRect, fromRect, value.to.side), other: centre(fromRect, value.to.side) });
    } else if (value.corner) {
      orderKeys.set(from, { id, toward: centre(toRect, value.from.side), other: centre(toRect, value.from.side) });
      orderKeys.set(to, { id, toward: centre(fromRect, value.to.side), other: centre(fromRect, value.to.side) });
    } else {
      orderKeys.set(from, { id, toward: next(1) ?? centre(toRect, value.from.side), other: centre(toRect, value.from.side) });
      orderKeys.set(to, { id, toward: next(segments.length - 2) ?? centre(fromRect, value.to.side), other: centre(fromRect, value.to.side) });
    }
    for (const [end, attachEnd] of [[link.from, from], [link.to, to]] as const) {
      ends.push(attachEnd);
      endPath.set(attachEnd, path);
      if (end.port === undefined) continue;
      const prev = shared.get(attachEnd.point);
      if (!prev) { shared.set(attachEnd.point, { side: attachEnd.side, ...(attachEnd.position === undefined ? {} : { position: attachEnd.position }), path }); continue; }
      if (prev.side !== attachEnd.side) error('port-side', path, `port ${endpointText(end)} is on side ${prev.side} in ${prev.path.slice(8)} but on side ${attachEnd.side} here; a named port has one side, so use ${prev.side}`, [id, endpointText(end), prev.path.slice(8)]);
      else if (attachEnd.position !== undefined && prev.position !== undefined && prev.position !== attachEnd.position) error('port-position', path, `port ${endpointText(end)} has position ${prev.position} in ${prev.path.slice(8)} but ${attachEnd.position} here; give one position or none`, [id, endpointText(end), prev.path.slice(8)]);
      else if (attachEnd.position !== undefined) prev.position = attachEnd.position;
    }
    links.push({ id, index: i, ...(value.labelPosition === undefined ? {} : { labelPosition: value.labelPosition }), route: { from, to, via: canonicalVia(channels), channels, segments, jumps, ...(value.direct ? { direct: true as const } : {}), ...(value.inline ? { inline: true as const } : {}), ...(value.corner ? { corner: true as const } : {}) } });
  }

  // align: a straight link between two align sides has no one outcome (each end would follow the other).
  const alignSide = new Set(slots.filter(x => x.align).map(x => `${portSlotOwner(x).id} ${x.side}`));
  for (const l of links) {
    const r = l.route;
    if (!r || !r.from.placed || !r.to.placed || !alignableRoute(input, r)) continue;
    if (alignSide.has(`${r.from.owner.id} ${r.from.side}`) && alignSide.has(`${r.to.owner.id} ${r.to.side}`)) {
      alignOff.add(`${r.from.owner.id} ${r.from.side}`).add(`${r.to.owner.id} ${r.to.side}`);
      error('port-align', `$.links.${l.id}`, `link ${l.id} joins ${r.from.point.replace(/#1$/, '')} and ${r.to.point.replace(/#1$/, '')}, which are both on sides with align; each end would follow the other, so remove align from ports.${r.from.owner.id} ${r.from.side} or from ports.${r.to.owner.id} ${r.to.side}`, [l.id, r.from.point, r.to.point]);
    }
  }

  // Bus taps are attachment points: one for each bus on a side of a node. A named port of a member link is not drawn
  // on its own, so another link cannot use it.
  const buses = resolveBuses(input, file, ids, members, nodes, { rows, cols }, error, placement);
  for (const bus of buses) {
    for (const tap of bus.taps) {
      ends.push(tap);
      endPath.set(tap, `$.buses.${bus.id}`);
      const r = nodeRect.get(tap.owner.id)!, t = tap.side === 'N' || tap.side === 'S' ? r.cols : r.rows;
      orderKeys.set(tap, { id: bus.id, toward: t.start + t.end - 1, other: t.start + t.end - 1 });
    }
    const reported = new Set<string>();
    for (const id of bus.links) for (const end of [input.links[index.get(id)!]!.from, input.links[index.get(id)!]!.to]) {
      const point = endpointPort(end);
      if (point === undefined) continue;
      const used = shared.get(point);
      if (placement.has(point)) continue; // a placed port is drawn: the bus taps it, and other links may end on it too
      if (used && !reported.has(point)) { reported.add(point); error('bus-member', `$.buses.${bus.id}`, `port ${endpointText(end)} is used by bus ${bus.id} (link ${id}) and by ${used.path.slice(8)}; a bus draws its own tap, so give ${used.path.slice(8)} another port, or take ${id} out of the bus`, [bus.id, id, used.path.slice(8)]); }
    }
  }

  // Each slot of a port list (a port with or without a link, or a gap) holds its position on its side.
  for (const slot of slots) {
    const owner = portSlotOwner(slot);
    const end: AttachEnd = { owner, point: slot.point, side: slot.side, position: slot.order, placed: true, order: 0 };
    ends.push(end);
    endPath.set(end, `$.ports.${owner.id}`);
  }

  // Port positions: 1..k on each side of each owner, each number one time.
  const sides = new Map<string, Map<string, number | undefined>>();
  for (const end of ends) {
    const key = `${end.owner.kind} ${end.owner.id} ${end.side}`;
    const points = sides.get(key) ?? new Map<string, number | undefined>();
    sides.set(key, points);
    const position = end.position ?? points.get(end.point);
    points.set(end.point, position);
  }
  for (const end of ends) {
    if (end.position === undefined) continue;
    // A slot holds its place from the port list; a clash is reported on the other end.
    if (endPath.get(end)!.startsWith('$.ports.')) continue;
    const points = sides.get(`${end.owner.kind} ${end.owner.id} ${end.side}`)!;
    const path = endPath.get(end)!;
    if (end.position > points.size) { error('port-position', path, `position ${end.position} on side ${end.side} of ${end.owner.id} is too high; that side has ${points.size} attachment point${points.size === 1 ? '' : 's'}, so use 1 to ${points.size}`, [path.slice(8), end.owner.id]); continue; }
    const same = [...points].filter(([p, n]) => n === end.position && p !== end.point).map(([p]) => p);
    if (same.length) error('port-position', path, `position ${end.position} on side ${end.side} of ${end.owner.id} is also used by ${same.map(p => pointText(p)).join(', ')}; give each attachment point its own number`, [path.slice(8), end.owner.id, ...same]);
  }

  if (!issues.some(i => i.severity === 'error')) {
    if (links.length !== ids.length) {
      // The public ParseResult maps can be edited independently of the parser's diagnostics.
      const resolved = new Set(links.map(link => link.id));
      for (const id of ids) if (!resolved.has(id)) {
        error('link-missing', `$.links.${id}`, `link ${id} could not be resolved; check its route and the cells and ports of both ends`, [id]);
      }
    } else assignOrder(sides, ends, orderKeys);
  }
  return done({ rows, cols, nodes, groups, links, ...(buses.length ? { buses } : {}), ...(slots.length ? { ports: slots } : {}) });
}

/**
 * The final position of each attachment point ("Port order" in the format). Numbers from the file stay.
 * The other points fill the free positions in the order of their key: the mean `toward`, then the mean `other`
 * (half-track units along the side), then the smallest link id (code-unit order).
 */
function assignOrder(sides: Map<string, Map<string, number | undefined>>, ends: AttachEnd[], keys: Map<AttachEnd, { id: string; toward: number; other: number }>): void {
  const byPoint = new Map<string, AttachEnd[]>();
  for (const end of ends) {
    const k = `${end.owner.kind} ${end.owner.id} ${end.side} ${end.point}`;
    byPoint.set(k, [...(byPoint.get(k) ?? []), end]);
  }
  const mean = (list: AttachEnd[], f: (k: { toward: number; other: number }) => number) => list.reduce((a, e) => a + f(keys.get(e)!), 0) / list.length;
  for (const [sideKey, points] of sides) {
    const order = new Map<string, number>();
    for (const [point, position] of points) if (position !== undefined) order.set(point, position);
    const free = [...points.keys()].filter(p => !order.has(p)).map(point => {
      const list = byPoint.get(`${sideKey} ${point}`)!;
      return { point, toward: mean(list, k => k.toward), other: mean(list, k => k.other), id: list.map(e => keys.get(e)!.id).sort()[0]! };
    }).sort((a, b) => a.toward - b.toward || a.other - b.other || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const used = new Set(order.values());
    let n = 1;
    for (const f of free) { while (used.has(n)) n++; order.set(f.point, n); used.add(n); }
    for (const point of points.keys()) for (const end of byPoint.get(`${sideKey} ${point}`)!) end.order = order.get(point)!;
  }
}

function pointText(point: string): string {
  if (point.endsWith(':bus')) return `the tap of bus ${point.slice(0, -4)}`;
  const gap = /^(.+):gap:([NESW]):(\d+)$/.exec(point);
  if (gap) return `the gap at slot ${gap[3]} of ports.${gap[1]} ${gap[2]}`;
  return point.includes(':') ? `link ${point.replace(/:(from|to)$/, ' ($1 end)')}` : `port ${point}`;
}

/**
 * The cells that a corner link crosses ("Corner link" in the format): the leg from the `from` side, at the `from` port
 * line, to the column or row of the `to` end, and the leg along that column or row into the `to` side. A port line is
 * the full span of its end (as for a jump). Returns a message when the sides are not perpendicular or do not face.
 */
function cornerCells(a: CellRect, b: CellRect, fs: Side, ts: Side): CellRect[] | string {
  const horizontal = (s: Side) => s === 'E' || s === 'W';
  if (horizontal(fs) === horizontal(ts)) return `a corner needs one side of N or S and one side of E or W; ${fs} ${ts} are parallel, so use a coarse route or direct`;
  const span = (start: number, end: number) => ({ start, end });
  if (horizontal(fs)) {
    // Leg 1 along the rows of a to the columns of b; leg 2 down or up the columns of b.
    const cols = fs === 'E' ? (b.cols.start > a.cols.end ? span(a.cols.end + 1, b.cols.end) : undefined) : (b.cols.end < a.cols.start ? span(b.cols.start, a.cols.start - 1) : undefined);
    const rows = ts === 'N' ? (a.rows.end < b.rows.start ? span(a.rows.start, b.rows.start - 1) : undefined) : (a.rows.start > b.rows.end ? span(b.rows.end + 1, a.rows.end) : undefined);
    if (!cols) return `side ${fs} of the from end does not face the to end; the to end must be ${fs === 'E' ? 'right' : 'left'} of it`;
    if (!rows) return `side ${ts} of the to end does not face the from end; the from end must be ${ts === 'N' ? 'above' : 'below'} it`;
    return [{ rows: a.rows, cols }, { rows, cols: b.cols }];
  }
  const rows = fs === 'S' ? (b.rows.start > a.rows.end ? span(a.rows.end + 1, b.rows.end) : undefined) : (b.rows.end < a.rows.start ? span(b.rows.start, a.rows.start - 1) : undefined);
  const cols = ts === 'W' ? (a.cols.end < b.cols.start ? span(a.cols.start, b.cols.start - 1) : undefined) : (a.cols.start > b.cols.end ? span(b.cols.end + 1, a.cols.end) : undefined);
  if (!rows) return `side ${fs} of the from end does not face the to end; the to end must be ${fs === 'S' ? 'below' : 'above'} it`;
  if (!cols) return `side ${ts} of the to end does not face the from end; the from end must be ${ts === 'W' ? 'left' : 'right'} of it`;
  return [{ rows, cols: a.cols }, { rows: b.rows, cols }];
}

function endRect(end: Endpoint, nodes: Map<string, CellRect>, groups: Map<string, CellRect | undefined>): CellRect | undefined {
  return 'group' in end ? groups.get(end.group) : nodes.get(end.node);
}

function attach(end: Endpoint, value: LinkEnd, linkId: string, which: 'from' | 'to'): AttachEnd {
  const owner = 'group' in end ? { kind: 'group' as const, id: end.group } : { kind: 'node' as const, id: end.node };
  const point = endpointKey(end, linkId, which);
  return { owner, point, side: value.side, ...(value.position === undefined ? {} : { position: value.position }), ...(value.port ? { placed: true as const } : {}), order: 0 };
}

const slotText = (name: string, ordinal: number) => ordinal === 1 ? name : `${name}#${ordinal}`;

/** The port list of each owner against its declared ports: one place for each declared port, and the gaps. */
function resolvePorts(input: InputDocument, file: LayoutFile, parsed: ParseResult, groupIds: string[],
  error: (code: IssueCode, path: string, message: string, ids?: string[]) => void) {
  const placement = new Map<string, ResolvedPortSlot>();
  const slots: ResolvedPortSlot[] = [];
  const portPath = '$.ports.';
  const syntaxPaths = new Set(parsed.issues
    .filter(issue => issue.code === 'port-syntax' && issue.severity === 'error' && issue.path.startsWith(portPath))
    .map(issue => issue.path));
  // Invalid entries have a syntax issue but no map value. The map is authoritative for entries with values.
  const authoredIds = new Set([...(parsed.keys.ports ?? [])].filter(id => file.ports?.has(id) || syntaxPaths.has(portPath + id)));
  for (const id of file.ports?.keys() ?? []) authoredIds.add(id);
  for (const path of syntaxPaths) authoredIds.add(path.slice(portPath.length));
  for (const id of authoredIds) {
    if (!Object.hasOwn(input.nodes, id) && !Object.hasOwn(input.groups, id)) {
      error('port-unknown', `$.ports.${id}`, `${id} is not a node or group of the input file; remove ports.${id}`, [id]);
    }
  }
  const owners = [
    ...Object.entries(input.nodes).map(([id, node]) => ({ id, kind: 'node' as const, declared: node.ports })),
    ...groupIds.map(id => ({ id, kind: 'group' as const, declared: input.groups[id]!.ports ?? [] })),
  ];
  for (const { id, kind, declared } of owners) {
    const owner = kind === 'node' ? { node: id } : { group: id };
    const list = file.ports?.get(id), path = `$.ports.${id}`;
    const name = `${kind} ${id}`;
    if (!declared.length) { if (list) error('port-unknown', path, `${name} declares no ports in the input file; remove ports.${id}`, [id]); continue; }
    const counts = new Map<string, number>();
    const keys = declared.map(p => { const n = (counts.get(p.name) ?? 0) + 1; counts.set(p.name, n); return slotText(p.name, n); });
    if (!list) {
      if (!syntaxPaths.has(path)) error('port-unplaced', path, `${name} declares ${declared.length} port${declared.length === 1 ? '' : 's'} (${keys.slice(0, 6).join(' ')}${keys.length > 6 ? ' ...' : ''}), but ports has no entry for it; add "${id}: <side> <port> ...", with each port one time`, [id]);
      continue;
    }
    const seen = new Set<string>();
    for (const g of list) {
      const align = g.align ? { align: true as const } : {};
      for (const [i, slot] of g.slots.entries()) {
        const order = i + 1;
        if ('gap' in slot) { slots.push({ ...owner, side: g.side, order, point: `${id}:gap:${g.side}:${order}`, ...align }); continue; }
        const text = slotText(slot.name, slot.ordinal);
        if (slot.ordinal > (counts.get(slot.name) ?? 0)) {
          error('port-unknown', path, `${text} is not a declared port of ${name}; its ports are ${keys.slice(0, 8).join(' ')}${keys.length > 8 ? ' ...' : ''}${counts.has(slot.name) ? `; ${slot.name} is declared ${counts.get(slot.name)} time${counts.get(slot.name) === 1 ? '' : 's'}` : ''}`, [id, text]);
          continue;
        }
        if (seen.has(text)) { error('port-repeat', path, `port ${text} of ${name} is in the list two times; give each port one place`, [id, text]); continue; }
        seen.add(text);
        const point = portPoint(id, slot.name, slot.ordinal);
        const resolved: ResolvedPortSlot = { ...owner, side: g.side, order, point, port: { name: slot.name, ordinal: slot.ordinal }, ...align };
        placement.set(point, resolved);
        slots.push(resolved);
      }
    }
    const missing = keys.filter(k => !seen.has(k));
    if (missing.length) error('port-unplaced', path, `${name} has ${missing.length} declared port${missing.length === 1 ? '' : 's'} without a place: ${missing.slice(0, 6).join(' ')}${missing.length > 6 ? ' ...' : ''}; add each one to a side in ports.${id}`, [id, ...missing.slice(0, 6)]);
  }
  return { placement, slots };
}

function unknownLinkMessage(input: InputDocument, ids: string[], key: string) {
  const m = /^(.+)~(.+?)(@\d+)?$/.exec(key);
  if (m) {
    const reversed = `${m[2]}~${m[1]}${m[3] ?? ''}`;
    if (ids.includes(reversed)) return { message: `${key} is not a link key; the link is [${m[2]}, ${m[1]}] in the input file, so use the key ${reversed}`, ids: [key, reversed] };
    const named = input.links.findIndex(l => l.id !== undefined && [`${endpointText(l.from)}~${endpointText(l.to)}`, `${endpointText(l.to)}~${endpointText(l.from)}`].includes(`${m[1]}~${m[2]}`));
    if (named >= 0) return { message: `${key} is not a link key; the link between these ends has the id ${input.links[named]!.id}, so use that key`, ids: [key, input.links[named]!.id!] };
  }
  return { message: `${key} is not a link of the input file; use the link id, or <from>~<to> with the ends as in the input file`, ids: [key] };
}

/** A route that can be one straight line: direct, or one channel segment without a jump or corner. */
export function straightRoute(r: { direct?: true; corner?: true; segments: unknown[]; jumps: unknown[] }): boolean {
  return r.direct === true || (!r.corner && r.segments.length === 1 && r.jumps.length === 0);
}

/** A bare frame end uses the free tracks of its side and has no fixed target place. */
export function alignableRoute(input: InputDocument, r: Parameters<typeof straightRoute>[0] & { from: AttachEnd; to: AttachEnd }): boolean {
  const target = (end: AttachEnd) => !onFrame(end.owner) || end.placed === true;
  return straightRoute(r) && target(r.from) && target(r.to)
    && exitSide(input, r.from, r.to) === opposite[exitSide(input, r.to, r.from)];
}

/** Why an inline link cannot be one straight line between its two sides (see "Inline link"), or undefined. */
function inlineProblem(from: Endpoint, to: Endpoint, a: CellRect, b: CellRect, fs: Side, ts: Side): string | undefined {
  if (!('node' in from) || !('node' in to)) return 'an inline link joins two node ends; use direct or a coarse route for a group end';
  if (ts !== opposite[fs]) return `inline needs opposite sides (S N, N S, E W or W E); ${fs} ${ts} are not opposite, so use direct, corner or a coarse route`;
  const faces = fs === 'S' ? a.rows.end < b.rows.start : fs === 'N' ? a.rows.start > b.rows.end : fs === 'E' ? a.cols.end < b.cols.start : a.cols.start > b.cols.end;
  if (!faces) return `side ${fs} of the from end does not face the to end; the to end must be ${{ S: 'below', N: 'above', E: 'right of', W: 'left of' }[fs]} it`;
  const axis = fs === 'N' || fs === 'S' ? 'cols' : 'rows';
  if (a[axis].start > b[axis].end || b[axis].start > a[axis].end) return `the two ends share no ${axis === 'cols' ? 'column' : 'row'} (${cellText(a)} and ${cellText(b)}), so no straight line joins sides ${fs} and ${ts}; give one node a span over a ${axis === 'cols' ? 'column' : 'row'} of the other, or use direct`;
  return undefined;
}

/** Union-find over ids: the set of each id is named by its first member in `order`. */
function unionSets(order: string[], pairs: [string, string][]): Map<string, string> {
  const parent = new Map<string, string>();
  const find = (x: string): string => { let r = x; while (parent.get(r) !== undefined && parent.get(r) !== r) r = parent.get(r)!; return r; };
  for (const [a, b] of pairs) { if (!parent.has(a)) parent.set(a, a); if (!parent.has(b)) parent.set(b, b); parent.set(find(a), find(b)); }
  const first = new Map<string, string>();
  for (const id of order) if (parent.has(id) && !first.has(find(id))) first.set(find(id), id);
  const result = new Map<string, string>();
  for (const id of order) if (parent.has(id)) result.set(id, first.get(find(id))!);
  return result;
}

/**
 * Size words (`height=`, `width=`): the size sets of the nodes. Each node of a set with two or more nodes gets the id
 * of the first node of the set (input order) on that axis. A node with `fill` over more than one track of that axis
 * cannot be in a set: `fill` gives its size from the span.
 */
function sizeSets(nodes: ResolvedNode[], file: LayoutFile, error: (code: IssueCode, path: string, message: string, ids?: string[]) => void): void {
  const byId = new Map(nodes.map(n => [n.id, n]));
  for (const axis of ['height', 'width'] as const) {
    const pairs: [string, string][] = [];
    for (const n of nodes) {
      const other = file.nodeSizes?.get(n.id)?.[axis];
      if (other === undefined) continue;
      const path = `$.nodes.${n.id}`;
      if (other === n.id) { error('node-size', path, `${axis}=${other} names the node itself; name another node, for example a neighbour in the same row`, [n.id]); continue; }
      if (!byId.has(other)) { error('node-size', path, `${axis}=${other}: ${other} is not a node of the layout file; name a node`, [n.id, other]); continue; }
      pairs.push([n.id, other]);
    }
    const sets = unionSets(nodes.map(n => n.id), pairs);
    const tracks = axis === 'height' ? 'rows' : 'cols';
    const bad = new Set<string>();
    for (const [id, root] of sets) {
      const n = byId.get(id)!;
      if (n.fill && n.rect[tracks].end > n.rect[tracks].start && !bad.has(root)) {
        bad.add(root);
        const members = [...sets].filter(([, r]) => r === root).map(([m]) => m);
        error('node-size', `$.nodes.${id}`, `node ${id} has fill over ${tracks === 'rows' ? 'rows' : 'columns'} ${n.rect[tracks].start}-${n.rect[tracks].end}, so its span gives its ${axis}, and it is in the ${axis} set ${members.join(', ')}; there is no one ${axis}, so remove fill from ${id} or the ${axis}= word, or give the other nodes the same span with fill`, [id, ...members.filter(m => m !== id)]);
      }
    }
    for (const [id, root] of sets) if (!bad.has(root)) byId.get(id)![axis] = root;
  }
}

const EDGE_CHANNEL: Record<Side, (r: CellRect) => string> = {
  N: r => `h${r.rows.start - 1}`, S: r => `h${r.rows.end}`, W: r => `v${r.cols.start - 1}`, E: r => `v${r.cols.end}`,
};

/**
 * Edge words (`N=<group>` ...): the edge sets of the frames. The groups of a set have their frame line on that side in
 * one channel, are not nested in each other, and get the id of the first group of the set (input order).
 */
function edgeSets(input: InputDocument, groups: ResolvedGroup[], file: LayoutFile, error: (code: IssueCode, path: string, message: string, ids?: string[]) => void): void {
  if (!file.groupEdges?.size) return;
  const byId = new Map(groups.map(g => [g.id, g]));
  const nested = (a: string, b: string) => groupAncestors(input, a).includes(b) || groupAncestors(input, b).includes(a);
  const sides: Side[] = ['N', 'E', 'S', 'W'];
  let bad = false;
  for (const side of sides) {
    const pairs: [string, string][] = [];
    for (const [id, words] of file.groupEdges) {
      const other = words[side];
      if (other === undefined || !Object.hasOwn(input.groups, id)) continue;
      const path = `$.groups.${id}`;
      if (!byId.has(id)) { error('group-edge', path, `group ${id} is not drawn (no members and no rectangle), so it has no frame line; remove ${side}=${other}`, [id]); bad = true; continue; }
      if (other === id) { error('group-edge', path, `${side}=${other} names the group itself; name a neighbour group whose ${side} frame line is in the same channel`, [id]); bad = true; continue; }
      if (!Object.hasOwn(input.groups, other) || !byId.has(other)) { error('group-edge', path, `${side}=${other}: ${other} is not a drawn group; name a group with a frame`, [id, other]); bad = true; continue; }
      pairs.push([id, other]);
    }
    const sets = unionSets(groups.map(g => g.id), pairs);
    const members = new Map<string, string[]>();
    for (const [id, root] of sets) members.set(root, [...(members.get(root) ?? []), id]);
    for (const [root, list] of members) {
      const channel = EDGE_CHANNEL[side](byId.get(root)!.rect);
      const off = list.filter(id => EDGE_CHANNEL[side](byId.get(id)!.rect) !== channel);
      const pair = list.flatMap((a, i) => list.slice(i + 1).filter(b => nested(a, b)).map(b => [a, b] as const))[0];
      const at = `$.groups.${list.find(id => file.groupEdges!.get(id)?.[side] !== undefined) ?? root}`;
      if (off.length) {
        error('group-edge', at, `the ${side} frame lines of the edge set ${list.join(', ')} are in different channels: ${list.map(id => `${id} in ${EDGE_CHANNEL[side](byId.get(id)!.rect)}`).join(', ')}; an edge word puts two lines of one channel at one line, so give the groups rectangles with that ${side} edge in one channel`, list);
        bad = true;
      } else if (pair) {
        const [a, b] = groupAncestors(input, pair[0]).includes(pair[1]) ? [pair[1], pair[0]] : pair;
        error('group-edge', at, `group ${a} is an ancestor of group ${b}, and both are in the ${side} edge set ${list.join(', ')}; a parent frame line is always outside its child, so remove the edge word`, list);
        bad = true;
      } else if (list.length > 1) for (const id of list) byId.get(id)!.edges = { ...byId.get(id)!.edges, [side]: root };
    }
  }
  if (bad) return;
  // Sets that need a group inside and outside one line cannot hold.
  const isAncestor = (a: string, d: string) => groupAncestors(input, d).includes(a);
  const edges: [Side, (g: ResolvedGroup) => number][] = [['N', g => g.rect.rows.start - 1], ['S', g => g.rect.rows.end], ['W', g => g.rect.cols.start - 1], ['E', g => g.rect.cols.end]];
  for (const [side, edge] of edges) {
    const { failed } = edgeSlots(groups, edge, isAncestor, g => g.edges?.[side]);
    for (const index of failed) {
      // The authored entries in this channel: only they can be changed, and the error names them (review 19).
      const authored = groups.filter(g => edge(g) === index && file.groupEdges!.get(g.id)?.[side] !== undefined).map(g => g.id);
      const words = authored.map(id => `groups.${id} (${side}=${file.groupEdges!.get(id)![side]})`);
      const channel = `${side === 'N' || side === 'S' ? 'h' : 'v'}${index}`;
      error('group-edge', `$.groups.${authored[0]}`, `the ${side} edge words ${words.join(', ')} cannot all hold in channel ${channel}: together they put a group outside and inside the same frame line (a parent line is always outside its child); remove one of these edge words`, [...new Set(authored.flatMap(id => [id, file.groupEdges!.get(id)![side]!]))]);
    }
  }
}
