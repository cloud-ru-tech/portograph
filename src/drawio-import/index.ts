/**
 * `import-drawio`: read a drawio file that the owner edited, and write a layout file (see `docs/drawio-import.md`).
 *
 * The export carries the canonical layout text on the root cell. The import renders that layout again as a
 * reference, and compares each node, group, port and link cell by id with the edited file. What did not change
 * keeps its value from the carried layout. A moved node snaps to the grid; a changed link gets its sides and
 * channels from the edge; a changed port gets its side and order from the pill.
 *
 * An owner edit is never lost in silence: each edit that the layout format cannot give is a report, by name. The
 * result always passes the layout check: where an edit breaks it, the import steps back (and reports it).
 */
import type { Endpoint, InputDocument } from '../schema.js';
import { HAND_GROUP_PORTS_UNSUPPORTED, requireSupportedGroupPorts } from '../group-port-guard.js';
import { checkLayoutText, isNotApplied } from '../layout-file/check.js';
import type { LayoutCheck } from '../layout-file/check.js';
import { stringifyLayout, cellText } from '../layout-file/serialize.js';
import { routeLayout } from '../route/index.js';
import type { RouteOptions, RouteResult } from '../route/types.js';
import { renderDrawio } from '../render/drawio.js';
import { computeGeometry } from '../geometry/geometry.js';
import type { Geometry } from '../geometry/types.js';
import type { AttachEnd, Channel, LayoutIssue, ResolvedLayout, ResolvedPortSlot, Side, TitleAnchor } from '../layout-file/types.js';
import { AxisGrid } from './grid.js';
import { compareRenders, Locator } from './compare.js';
import type { Track } from './grid.js';
import { absoluteBox, edgePoints, readDrawio } from './model.js';
import type { Box, DrawioCell, Point } from './model.js';

export { readDrawio } from './model.js';

export interface ImportResult {
  /** The layout file text. It passes the layout check. */
  layout: string;
  /**
   * One line for each owner edit that the layout file does not give as drawn, `<kind> <cell id>: <what>`: the steps
   * back of the import (`auto`, `route`, `frame`, `title`, `revert`) and each difference of the final comparison
   * (`compare.ts`). Empty when the layout file gives each edit.
   */
  reports: string[];
  /** The errors of the router on the result. */
  errors: string[];
  /** What a hand layout does not apply (`size-not-applied`, `placement-not-applied`). It needs no acceptance. Absent when there is nothing to say. */
  warnings?: string[];
}

/** Two values that differ by at most this are the same pixel place. */
const SAME = 0.5;
/** A dragged group title within this distance of an anchor place is at that anchor. */
const TITLE_SAME = 8;
const owner = (end: Endpoint) => 'node' in end ? end.node : end.group;
const centre = (b: Box): Point => [b.x + b.w / 2, b.y + b.h / 2];
const boxMoved = (a: Box, b: Box) => Math.abs(a.x - b.x) > SAME || Math.abs(a.y - b.y) > SAME || Math.abs(a.w - b.w) > SAME || Math.abs(a.h - b.h) > SAME;
const round = (n: number) => Math.round(n);
const ANCHORS: TitleAnchor[] = (['top', 'bottom'] as const).flatMap(vertical => (['left', 'centre', 'right'] as const).map(horizontal => ({ vertical, horizontal })));
const anchorText = (a: TitleAnchor) => `${a.vertical} ${a.horizontal}`;

type Route = { from: AttachEnd; to: AttachEnd; via: Channel[]; direct?: true; inline?: true; corner?: true };
type Value = Route | 'auto';
/** The values that a link tries, in order, when the layout check rejects the one before. The last one is `auto`. */
interface LinkPlan { id: string; values: { value: Value; why?: string }[]; step: number }

interface Placed { id: string; rows: Track[]; cols: Track[]; fill?: true; box: Box; moved: boolean; resized: boolean }

export async function importDrawio(authored: InputDocument, drawio: string, options: RouteOptions = {}): Promise<ImportResult> {
  requireSupportedGroupPorts(authored, HAND_GROUP_PORTS_UNSUPPORTED);
  const edited = readDrawio(drawio);
  const root = edited.get('pg:root')?.attrs;
  const carried = root?.['pg-layout'];
  if (carried === undefined) throw new Error('the drawio file has no portograf layout on its root cell; export it with "portograph render <input.yaml> --layout <layout.yaml> -o <sheet>.drawio", and edit that file');
  // Before measured line breaks, only draw.io wrapped names. Use the same
  // sizing for both routes and all edit inference without changing the source.
  const legacy = root?.['pg-node-whitespace'] === undefined;
  const input = legacy ? { ...authored, sheet: { ...authored.sheet, nodeLabelWrap: 0 } } : authored;
  const check = checkLayoutText(input, carried);
  if (!check.resolved) throw new Error(`the layout in the drawio file does not fit the input file: ${check.errors[0]?.path} ${check.errors[0]?.message}`);
  const original = check.resolved;
  const routed = await routeLayout(input, original, options);
  const geometry = routed.geometry;
  // The export options are in the file: the reference and the result render as the export did.
  // An older export has no `pg-legend`: the legend option is unknown. The file then renders with a legend when it has
  // legend cells, and a missing legend cell is not a report (a deleted legend and an export without it look the same).
  const legendAttr = root?.['pg-legend'];
  const legendUnknown = legendAttr === undefined;
  const legend = legendUnknown ? [...edited.keys()].some(k => k.startsWith('pg:legend:')) : legendAttr !== '0';
  function renderCells(route: RouteResult) {
    const cells = readDrawio(renderDrawio(input, route.geometry, route.routes, { legend }));
    if (legacy) {
      for (const { id } of original.nodes) cells.get(id)!.style.set('whiteSpace', 'wrap');
    }
    return cells;
  }
  const reference = renderCells(routed);
  // The content size of each node: its box without `fill`.
  const content = new Map(computeGeometry(input, { ...original, nodes: original.nodes.map(({ fill: _fill, ...n }) => n) }).nodes.map(n => [n.id, n.box]));

  // drawio pixels = geometry pixels + offset.
  const first = geometry.nodes[0];
  const firstBox = first && absoluteBox(reference, first.id);
  const offset: Point = first && firstBox ? [firstBox.x - first.box.x, firstBox.y - first.box.y] : [0, 0];

  const groupIds = new Set(original.groups.map(g => g.id));
  const titles = groupTitles(input, original, geometry, reference, edited);
  const { ports: readPortsResult, changed: portsChanged } = readPorts(original, edited);

  // Where an edit of a node or of a port list breaks the layout check, and no link or group step corrects it, that
  // node keeps its carried cell (or port list). Each step back is a report.
  const reverted = new Set<string>(), keptPorts = new Set<string>(), keptFrames = new Set<string>();
  let state = attempt();
  for (let guard = 0; state.check.errors.length && guard <= (original.nodes.length + original.groups.length) * 2 + 2; guard++) {
    const ids = new Set(state.check.errors.flatMap(e => [...(e.ids ?? []), ...[/^\$\.(?:nodes|ports|groups)\.(.+)$/.exec(e.path)?.[1]].filter((x): x is string => !!x)]));
    let changed = false;
    for (const p of state.moved) if (ids.has(p.id) && !reverted.has(p.id)) { reverted.add(p.id); changed = true; }
    for (const n of portsChanged) if (ids.has(n) && !keptPorts.has(n)) { keptPorts.add(n); changed = true; }
    for (const g of state.frames) if (ids.has(g) && !keptFrames.has(g)) { keptFrames.add(g); changed = true; }
    if (!changed) {
      for (const g of state.frames) if (!keptFrames.has(g)) { keptFrames.add(g); changed = true; }
    }
    if (!changed) {
      for (const p of state.moved) if (!reverted.has(p.id)) { reverted.add(p.id); changed = true; }
      for (const n of portsChanged) if (!keptPorts.has(n)) { keptPorts.add(n); changed = true; }
    }
    if (!changed) break;
    state = attempt();
  }

  const reports = [...state.reports];
  if ((drawio.match(/<diagram\b/g) ?? []).length > 1) reports.push('pages pg:diagram: the import reads only the first page of the drawio file; the other pages are not read');
  for (const id of reverted) reports.push(`revert ${id}: the new cell does not pass the layout check, so the node keeps its cell ${cellText(original.nodes.find(n => n.id === id)!.rect)}`);
  for (const id of keptPorts) reports.push(`revert ${id}: the new port list does not pass the layout check, so the node keeps its port list`);
  for (const id of keptFrames) reports.push(`revert ${id}: the new frame does not pass the layout check, so the group keeps its carried frame`);
  // The import always writes a layout file: when no step back gives a valid layout, it is the carried layout.
  let resolved = state.check.resolved;
  if (!resolved) {
    reports.push(`revert pg:root: no step back gives a layout that passes the layout check (${state.check.errors.map(issueText).join('; ')}), so the layout file is the carried layout`);
    resolved = original;
  }

  // The result: route it, export it with the options of the export, and compare it with the edited file.
  const text = stringifyLayout(resolved);
  const result = await routeLayout(input, resolved, options);
  const errors = result.errors.map(e => `error ${e.code} ${e.link ?? ''}: ${e.message}`);
  const final = renderCells(result);
  const rFirst = result.geometry.nodes[0], rBox = rFirst && absoluteBox(final, rFirst.id);
  const rOffset: Point = rFirst && rBox ? [rBox.x - rFirst.box.x, rBox.y - rFirst.box.y] : [0, 0];
  const bands = (tracks: { start: number; size: number }[], off: number) => tracks.map(t => ({ start: t.start + off, end: t.start + t.size + off }));
  const reported = state.reported;
  for (const id of reverted) reported.add(`place ${id}`);
  for (const id of keptFrames) reported.add(`frame ${id}`);
  const exact = resolved === original;
  reports.push(...compareRenders({
    input, original, result: resolved, O: reference, E: edited, R: final, reported, changed, legendUnknown,
    edited: exact ? { rows: new Locator(bands(geometry.rows, offset[1])), cols: new Locator(bands(geometry.cols, offset[0])) }
      : { rows: new Locator(state.rows.bands()), cols: new Locator(state.cols.bands()) },
    rendered: { rows: new Locator(bands(result.geometry.rows, rOffset[1])), cols: new Locator(bands(result.geometry.cols, rOffset[0])) },
  }));
  const warnings = check.warnings.filter(isNotApplied).map(issueText);
  return { layout: text, reports, errors, ...(warnings.length ? { warnings } : {}) };

  /**
   * A cell changed when its box differs from the reference in absolute pixels, and also relative to the reference
   * place of its nearest ancestor group whose frame the owner resized. drawio keeps the relative place of a child when
   * the owner drags the left or top edge of its frame, so the child moves with that edge on the page; the owner did not
   * move it, and the import does not move it.
   */
  function changed(id: string): boolean {
    const ref = absoluteBox(reference, id), cur = absoluteBox(edited, id);
    if (!ref || !cur) return true;
    if (!boxMoved(ref, cur)) return false;
    for (let p = edited.get(id)?.parent; p !== undefined; p = edited.get(p)?.parent) {
      const a = absoluteBox(reference, p), b = absoluteBox(edited, p);
      if (!a || !b || !groupIds.has(p)) continue;
      if (Math.abs(a.w - b.w) > SAME || Math.abs(a.h - b.h) > SAME) return boxMoved(ref, { ...cur, x: cur.x - b.x + a.x, y: cur.y - b.y + a.y });
    }
    return true;
  }

  /** One import with the current steps back: place the nodes, read the groups, links and ports, check and correct. */
  function attempt() {
    const reports: string[] = [];
    // Record the property covered by a fallback, independently of its message or display name.
    const reported = new Set<string>();
    const report = (kind: string, id: string, message: string, property = kind) => {
      reported.add(`${property} ${id}`);
      reports.push(`${kind} ${id}: ${message}`);
    };
    const emptyTrack = geometry.style?.emptyTrack ?? 64;
    const rows = new AxisGrid(geometry.rows, geometry.channels.filter(c => c.axis === 'h'), offset[1], emptyTrack);
    const cols = new AxisGrid(geometry.cols, geometry.channels.filter(c => c.axis === 'v'), offset[0], emptyTrack);
    const grid = (axis: 'h' | 'v') => axis === 'h' ? rows : cols;

    // Nodes.
    const placed = new Map<string, Placed>();
    const moved: Placed[] = [];
    for (const n of original.nodes) {
      const ref = absoluteBox(reference, n.id)!, cur = absoluteBox(edited, n.id);
      const p: Placed = { id: n.id, rows: [rows.oldTrack(n.rect.rows.start), rows.oldTrack(n.rect.rows.end)], cols: [cols.oldTrack(n.rect.cols.start), cols.oldTrack(n.rect.cols.end)],
        ...(n.fill ? { fill: true as const } : {}), box: cur ?? ref, moved: false, resized: false };
      placed.set(n.id, p);
      if (!cur) { report('missing', n.id, `the drawio file has no cell for this node; it keeps its cell ${cellText(n.rect)}`); continue; }
      if (!changed(n.id) || reverted.has(n.id)) continue;
      p.moved = true;
      const [cx, cy] = centre(cur), size = content.get(n.id)!;
      // On each axis: the same size keeps the span length. A changed size that the span gives with or without `fill`
      // keeps the span; another size takes the tracks that the box covers.
      // `fill` is one word for both axes: an axis that needs it wins; the size check at the end reports the other axis.
      const want: boolean[] = [];
      const axis = (g: AxisGrid, from: number, to: number, start: number, end: number, now: number, was: number, contentSize: number, mid: number): Track[] => {
        const length = end - start + 1;
        if (Math.abs(now - was) <= SAME) return g.snap(mid, length, now / 2);
        p.resized = true;
        const span = g.oldTrack(end).end - g.oldTrack(start).start;
        if (length > 1 && Math.abs(now - span) <= 1) { want.push(true); return g.snap(mid, length, now / 2); }
        if (Math.abs(now - contentSize) <= 1) { if (length > 1) want.push(false); return g.snap(mid, length, now / 2); }
        const covered = g.cover(from, to);
        want.push(covered.length > 1);
        return covered;
      };
      const r = axis(rows, cur.y, cur.y + cur.h, n.rect.rows.start, n.rect.rows.end, cur.h, ref.h, size.h, cy);
      const c = axis(cols, cur.x, cur.x + cur.w, n.rect.cols.start, n.rect.cols.end, cur.w, ref.w, size.w, cx);
      p.rows = [r[0]!, r.at(-1)!]; p.cols = [c[0]!, c.at(-1)!];
      if (want.includes(true)) p.fill = true; else if (want.length) delete p.fill;
      moved.push(p);
    }
    // A moved node that hits another node gets new tracks next to that node, on the side of its centre, as near to its
    // centre as the order lets them be.
    const span = (g: AxisGrid, t: Track[]) => [g.number(t[0]!), g.number(t[1]!)] as const;
    const hits = (a: Placed, b: Placed) => {
      const [ar0, ar1] = span(rows, a.rows), [br0, br1] = span(rows, b.rows), [ac0, ac1] = span(cols, a.cols), [bc0, bc1] = span(cols, b.cols);
      return Math.max(ar0, br0) <= Math.min(ar1, br1) && Math.max(ac0, bc0) <= Math.min(ac1, bc1);
    };
    const settled = [...placed.values()].filter(p => !p.moved);
    for (const p of moved) {
      const other = settled.find(q => hits(p, q));
      if (other) {
        const [px, py] = centre(p.box), [qx, qy] = centre(other.box);
        const dx = (px - qx) / Math.max(other.box.w, 1), dy = (py - qy) / Math.max(other.box.h, 1);
        const order: ('rows' | 'cols')[] = Math.abs(dx) >= Math.abs(dy) ? ['cols', 'rows'] : ['rows', 'cols'];
        let done = false;
        for (const axis of order) {
          const g = axis === 'rows' ? rows : cols, d = axis === 'rows' ? dy : dx, keep = p[axis];
          const [s, e] = span(g, keep);
          const at = axis === 'rows' ? py : px, half = (axis === 'rows' ? p.box.h : p.box.w) / 2;
          const added = g.insertNear(at, e - s + 1, half, d >= 0 ? { after: other[axis][1]! } : { before: other[axis][0]! });
          p[axis] = [added[0]!, added.at(-1)!];
          if (!settled.some(q => hits(p, q))) { done = true; break; }
          g.remove(added); p[axis] = keep;
        }
        // Still on the other node: the layout check rejects it, and the node steps back (a `revert` report).
        void done;
      }
      settled.push(p);
    }

    // Groups: a frame that did not change keeps its rectangle (or its default frame). A changed frame snaps its edges
    // to the tracks and gets an explicit rectangle. The final comparison reports an edge that is not where it is drawn.
    const groupChanged = new Set<string>();
    const groups = original.groups.map(g => {
      const cur = absoluteBox(edited, g.id);
      if (!changed(g.id) || !cur || keptFrames.has(g.id)) {
        return { g, explicit: g.explicit, rows: g.explicit ? [rows.oldTrack(g.rect.rows.start), rows.oldTrack(g.rect.rows.end)] : undefined, cols: g.explicit ? [cols.oldTrack(g.rect.cols.start), cols.oldTrack(g.rect.cols.end)] : undefined };
      }
      groupChanged.add(g.id);
      // An edge that the owner did not drag keeps the edge of the carried rectangle (a frame line is not at the middle of
      // its channel).
      const ref = absoluteBox(reference, g.id)!;
      const edge = (grid: AxisGrid, now: number, was: number, side: 'start' | 'end', track: number) =>
        Math.abs(now - was) <= SAME ? { track: grid.oldTrack(track), distance: 0, half: 0 } : grid.snapEdge(now, side);
      const edges = [edge(rows, cur.y, ref.y, 'start', g.rect.rows.start), edge(rows, cur.y + cur.h, ref.y + ref.h, 'end', g.rect.rows.end),
        edge(cols, cur.x, ref.x, 'start', g.rect.cols.start), edge(cols, cur.x + cur.w, ref.x + ref.w, 'end', g.rect.cols.end)];
      return { g, explicit: true, rows: [edges[0]!.track, edges[1]!.track], cols: [edges[2]!.track, edges[3]!.track] };
    });
    for (const t of titles.values()) if (t.report) reports.push(t.report);

    // Ports.
    const ports = readPortsResult && original.ports
      ? original.nodes.flatMap(n => keptPorts.has(n.id) ? original.ports!.filter(s => s.owner.kind === 'node' && s.owner.id === n.id) : readPortsResult.filter(s => s.owner.kind === 'node' && s.owner.id === n.id))
      : undefined;
    const portNodes = new Set([...portsChanged].filter(n => !keptPorts.has(n)));

    // Links.
    const portSide = new Map((ports ?? []).filter(s => s.port).map(s => [s.point, s.side]));
    const plans: LinkPlan[] = [];
    const auto = (why: string) => ({ value: 'auto' as const, why });
    for (const link of original.links) {
      if (link.bus) continue;
      const before: Value = link.route ? { from: link.route.from, to: link.route.to, via: link.route.via, ...(link.route.direct ? { direct: true as const } : {}), ...(link.route.inline ? { inline: true as const } : {}), ...(link.route.corner ? { corner: true as const } : {}) } : 'auto';
      const ref = reference.get(link.id), cur = edited.get(link.id);
      const ends = [input.links[link.index]!.from, input.links[link.index]!.to].map(owner);
      const endsChanged = ends.some(id => placed.get(id)?.moved || groupChanged.has(id) || portNodes.has(id));
      // What the step to the sides alone takes away: via channels, positions, `direct` or `corner`.
      const stripped = (v: Route) => [v.via.length ? 'its via channels' : '', v.from.position !== undefined || v.to.position !== undefined ? 'its end positions' : '', v.inline ? 'inline' : v.direct ? 'direct' : v.corner ? 'corner' : ''].filter(Boolean).join(', ');
      const plain = (v: Value): Value => v === 'auto' ? v : { from: { ...v.from, position: undefined }, to: { ...v.to, position: undefined }, via: [] };
      if (!cur || !ref) {
        if (!cur) report('missing', link.id, `the drawio file has no edge for this link; it keeps its route`);
        plans.push({ id: link.id, values: [{ value: before }, auto('its carried route does not pass the layout check')], step: 0 });
        continue;
      }
      if (!edgeChanged(reference, ref, edited, cur)) {
        plans.push({ id: link.id, values: before === 'auto' ? [{ value: before }]
          : [{ value: before }, ...(endsChanged ? [{ value: plain(before), ...(stripped(before) ? { why: `a node or a port at its end changed, and its route does not fit; it keeps only its sides ${before.from.side} ${before.to.side}, without ${stripped(before)}` } : {}) }] : []), auto(endsChanged ? 'a node or a port at its end moved, and its route and its sides do not fit the new cells' : 'its carried route does not pass the layout check')], step: 0 });
        continue;
      }
      const reconnected = cur.source !== ends[0] || cur.target !== ends[1];
      const derived = reconnected ? 'the edge has other ends than the input link; the import does not change content'
        : deriveRoute(input, link.id, link.index, before, cur, edited, portSide, cols, rows);
      if (typeof derived === 'string') {
        report('auto', link.id, derived, reconnected ? 'ends' : 'path');
        plans.push({ id: link.id, values: [{ value: 'auto' }], step: 0 });
      } else plans.push({ id: link.id, values: [{ value: derived }, auto('the route from the edge does not pass the layout check')], step: 0 });
    }

    // Write, check, and step back where the check rejects a value. Each pass takes one step for each rejected link
    // and group; the number of steps is finite.
    const number = (g: AxisGrid, t: Track[]) => ({ start: g.number(t[0]!), end: g.number(t[1]!) });
    const renumber = (c: Channel): Channel => ({ axis: c.axis, index: grid(c.axis).channel(c.index) });
    const explicitOff = new Set<string>();
    const build = (): ResolvedLayout => ({
      rows: original.rows, cols: original.cols,
      // Size words stay as carried: drawio has no word for them; a size that differs from the drawn size is a report.
      nodes: original.nodes.map(n => { const p = placed.get(n.id)!; return { id: n.id, rect: { rows: number(rows, p.rows), cols: number(cols, p.cols) }, ...(p.fill ? { fill: true as const } : {}), ...(n.height ? { height: n.height } : {}), ...(n.width ? { width: n.width } : {}) }; }),
      groups: groups.map(({ g, explicit, rows: r, cols: c }) => {
        const on = explicit && !explicitOff.has(g.id), titleAnchor = titles.get(g.id)?.anchor ?? g.titleAnchor;
        const { titleAnchor: _old, ...rest } = g;
        return { ...rest, explicit: on, rect: on ? { rows: number(rows, r!), cols: number(cols, c!) } : g.rect, ...(titleAnchor ? { titleAnchor } : {}) };
      }),
      links: original.links.map(l => {
        if (l.bus) return l;
        const plan = plans.find(p => p.id === l.id)!, value = plan.values[plan.step]!.value;
        if (value === 'auto') { const { route: _route, ...rest } = l; return rest; }
        return { ...l, route: { from: value.from, to: value.to, via: value.via.map(renumber), channels: [], segments: [], jumps: [], ...(value.direct ? { direct: true as const } : {}), ...(value.inline ? { inline: true as const } : {}), ...(value.corner ? { corner: true as const } : {}) } };
      }),
      ...(ports ? { ports } : {}),
      ...(original.buses ? { buses: original.buses.map(b => ({ ...b, trunk: b.trunk.map(renumber) })) } : {}),
    });
    let result: LayoutCheck = checkLayoutText(input, stringifyLayout(build()));
    for (;;) {
      let changed = false;
      const done = new Set<string>();
      for (const e of result.errors) {
        const link = /^\$\.links\.(.+)$/.exec(e.path)?.[1], group = /^\$\.groups\.(.+)$/.exec(e.path)?.[1];
        const plan = link === undefined || done.has(link) ? undefined : plans.find(p => p.id === link);
        if (plan && plan.step + 1 < plan.values.length) {
          done.add(plan.id);
          plan.step++;
          changed = true;
          const next = plan.values[plan.step]!;
          if (next.value === 'auto') report('auto', plan.id, `${next.why} (${e.code}: ${e.message})`, 'path');
          else if (next.why) report('route', plan.id, `${next.why} (${e.code}: ${e.message})`, 'path');
        } else if (group !== undefined && !groupChanged.has(group) && groups.some(g => g.g.id === group && g.explicit) && !explicitOff.has(group)) {
          // A carried rectangle that the moved nodes break: the frame comes from the members. A changed frame that the
          // check rejects keeps its carried frame (the steps back after this pass).
          explicitOff.add(group);
          changed = true;
          report('frame', group, `the rectangle of the layout file does not hold the new cells, so the frame comes from the members (${e.code}: ${e.message})`);
        }
      }
      if (!changed) break;
      result = checkLayoutText(input, stringifyLayout(build()));
    }

    // A snapped rectangle that equals the frame from the members is not written.
    for (const { g, explicit } of groups) {
      if (!groupChanged.has(g.id) || !explicit || explicitOff.has(g.id) || !result.resolved) continue;
      const mine = result.resolved?.groups.find(x => x.id === g.id)?.rect;
      explicitOff.add(g.id);
      const plain = checkLayoutText(input, stringifyLayout(build()));
      const theirs = plain.resolved?.groups.find(x => x.id === g.id)?.rect;
      if (plain.resolved && mine && theirs && cellText(mine) === cellText(theirs)) result = plain;
      else explicitOff.delete(g.id);
    }

    return { check: result, reports, reported, placed, moved, rows, cols, frames: [...groupChanged] };
  }
}

const issueText = (e: LayoutIssue) => `${e.severity} ${e.code} ${e.path}: ${e.message}`;

/** An edge changed when its ends, its pinned points, its style or its line in absolute pixels changed. */
function edgeChanged(refCells: Map<string, DrawioCell>, a: DrawioCell, curCells: Map<string, DrawioCell>, b: DrawioCell): boolean {
  if (a.source !== b.source || a.target !== b.target) return true;
  for (const key of ['exitX', 'exitY', 'entryX', 'entryY']) {
    const x = a.style.get(key), y = b.style.get(key);
    if ((x === undefined) !== (y === undefined) || (x !== undefined && Math.abs(Number(x) - Number(y)) > 1e-3)) return true;
  }
  if ((a.style.get('edgeStyle') ?? 'none') !== (b.style.get('edgeStyle') ?? 'none')) return true;
  const p = edgePoints(refCells, a), q = edgePoints(curCells, b);
  return p.length !== q.length || p.some((pt, i) => Math.abs(pt[0] - q[i]![0]) > SAME || Math.abs(pt[1] - q[i]![1]) > SAME);
}

/**
 * The title anchor of each group whose title the owner changed: by the text alignment, or by a drag (the label
 * offset). A drag goes to the nearest anchor place; a place that no anchor gives is a report.
 */
function groupTitles(input: InputDocument, original: ResolvedLayout, geometry: Geometry, reference: Map<string, DrawioCell>, edited: Map<string, DrawioCell>) {
  const out = new Map<string, { anchor: TitleAnchor; report?: string }>();
  for (const g of original.groups) {
    const ref = reference.get(g.id), cur = edited.get(g.id);
    if (!ref || !cur) continue;
    const before = g.titleAnchor ?? { vertical: 'top', horizontal: 'left' };
    let anchor: TitleAnchor = before, unsupported: string | undefined;
    if (ref.style.get('align') !== cur.style.get('align') || ref.style.get('verticalAlign') !== cur.style.get('verticalAlign')) {
      const h = cur.style.get('align'), v = cur.style.get('verticalAlign');
      anchor = { vertical: v === 'top' || v === 'bottom' ? v : before.vertical, horizontal: h === 'center' ? 'centre' : h === 'left' || h === 'right' ? h : before.horizontal };
      // A title anchor is top or bottom, and left, centre or right: another alignment has no anchor.
      const bad = [v !== undefined && v !== 'top' && v !== 'bottom' ? `verticalAlign=${v}` : '', h !== undefined && !['left', 'center', 'right'].includes(h) ? `align=${h}` : ''].filter(Boolean);
      if (bad.length) unsupported = `title ${g.id}: ${bad.join(', ')} has no title anchor (top or bottom, left, centre or right); the title gets ${anchorText(anchor)}`;
    }
    const dx = (cur.geometry?.offset[0] ?? 0) - (ref.geometry?.offset[0] ?? 0), dy = (cur.geometry?.offset[1] ?? 0) - (ref.geometry?.offset[1] ?? 0);
    if (Math.abs(dx) > SAME || Math.abs(dy) > SAME) {
      // The place of the title in its frame for each anchor, from the geometry with that anchor.
      const place = (a: TitleAnchor): Point => {
        const geo = anchorText(a) === anchorText(before) ? geometry
          : computeGeometry(input, { ...original, groups: original.groups.map(x => x.id === g.id ? { ...x, titleAnchor: a } : x) });
        const gg = geo.groups.find(x => x.id === g.id)!;
        return [gg.label.box.x - gg.box.x, gg.label.box.y - gg.box.y];
      };
      const start = place(anchor), dragged: Point = [start[0] + dx, start[1] + dy];
      const best = ANCHORS.map(a => ({ a, d: Math.hypot(place(a)[0] - dragged[0], place(a)[1] - dragged[1]) })).reduce((m, x) => x.d < m.d ? x : m);
      anchor = best.a;
      const report = best.d > TITLE_SAME ? `title ${g.id}: the dragged title is ${round(best.d)} px from the nearest anchor place; it gets ${anchorText(best.a)}` : undefined;
      out.set(g.id, { anchor, ...(report ?? unsupported ? { report: report ?? unsupported } : {}) });
    } else if (anchorText(anchor) !== anchorText(before) || unsupported) out.set(g.id, { anchor, ...(unsupported ? { report: unsupported } : {}) });
  }
  return out;
}

/**
 * The port lists from the pills: the side of each pill is the nearest side of its node box; the order is along the
 * side. A port without a pill stays on its carried side, after the port before it there, and is a report.
 */
function readPorts(original: ResolvedLayout, edited: Map<string, DrawioCell>) {
  const changed = new Set<string>();
  if (!original.ports) return { ports: undefined, changed };
  const out: ResolvedPortSlot[] = [];
  const sides: Side[] = ['N', 'E', 'S', 'W'];
  for (const n of original.nodes) {
    const own = original.ports.filter(s => s.owner.kind === 'node' && s.owner.id === n.id);
    if (!own.length) continue;
    const node = absoluteBox(edited, n.id);
    const seen: { slot: ResolvedPortSlot; side: Side; along: number }[] = [], missing: ResolvedPortSlot[] = [];
    for (const slot of own) {
      if (!slot.port) continue;
      const pill = absoluteBox(edited, `pg:port:${slot.point}`);
      if (!node || !pill) { missing.push(slot); continue; }
      const [x, y] = [pill.x + pill.w / 2 - node.x, pill.y + pill.h / 2 - node.y];
      const d: [Side, number][] = [['N', Math.abs(y)], ['E', Math.abs(node.w - x)], ['S', Math.abs(node.h - y)], ['W', Math.abs(x)]];
      const side = d.reduce((m, e) => e[1] < m[1] ? e : m)[0];
      seen.push({ slot, side, along: side === 'N' || side === 'S' ? x : y });
    }
    const now = new Map(sides.map(side => [side, seen.filter(s => s.side === side).sort((a, b) => a.along - b.along).map(s => s.slot)]));
    const was = new Map(sides.map(side => [side, own.filter(s => s.side === side && s.port).sort((a, b) => a.order - b.order)]));
    for (const slot of missing.sort((a, b) => a.order - b.order)) {
      const list = now.get(slot.side)!, carried = was.get(slot.side)!;
      const prev = carried.slice(0, carried.indexOf(slot)).reverse().find(s => list.includes(s));
      list.splice(prev ? list.indexOf(prev) + 1 : 0, 0, slot);
    }
    const same = sides.every(side => now.get(side)!.length === was.get(side)!.length && now.get(side)!.every((s, i) => s === was.get(side)![i]));
    if (same) { out.push(...own); continue; }
    changed.add(n.id);
    for (const side of sides) {
      const list = now.get(side)!;
      if (!list.length) continue;
      const template = own.filter(s => s.side === side).sort((a, b) => a.order - b.order);
      const align = template.some(s => s.align) ? { align: true as const } : {};
      // The same number of ports on the side: the gaps keep their slots. Else the side has no gaps.
      const slots = template.filter(s => s.port).length === list.length ? template.map(s => s.port ? list.shift()! : s) : list;
      slots.forEach((s, i) => out.push(s.port
        ? { owner: s.owner, side, order: i + 1, point: s.point, port: s.port, ...align }
        : { owner: s.owner, side, order: i + 1, point: `${n.id}:gap:${side}:${i + 1}`, ...align }));
    }
  }
  return { ports: out, changed };
}

/**
 * The route of a changed edge: the sides from the pinned ends, the channels from the waypoints. A string is the
 * reason for `auto`.
 */
function deriveRoute(input: InputDocument, id: string, index: number, before: Value, cell: DrawioCell, edited: Map<string, DrawioCell>,
  portSide: Map<string, Side>, cols: AxisGrid, rows: AxisGrid): Route | string {
  const link = input.links[index]!;
  const ends = [link.from, link.to] as const;
  const boxes = ends.map(e => absoluteBox(edited, owner(e)));
  if (!boxes[0] || !boxes[1]) return 'an end of the edge has no box in the drawio file';
  const points = edgePoints(edited, cell);
  const pin = (prefix: 'exit' | 'entry', box: Box): Point | undefined => {
    const x = cell.style.get(`${prefix}X`), y = cell.style.get(`${prefix}Y`);
    return x === undefined || y === undefined ? undefined : [box.x + Number(x) * box.w, box.y + Number(y) * box.h];
  };
  const p0 = pin('exit', boxes[0]), pn = pin('entry', boxes[1]);
  const towards = (box: Box, to: Point): Side => {
    const [cx, cy] = centre(box), vx = (to[0] - cx) / Math.max(box.w, 1), vy = (to[1] - cy) / Math.max(box.h, 1);
    return Math.abs(vx) > Math.abs(vy) ? (vx > 0 ? 'E' : 'W') : (vy > 0 ? 'S' : 'N');
  };
  const nearest = (box: Box, p: Point): Side => {
    const d: [Side, number][] = [['N', Math.abs(p[1] - box.y)], ['E', Math.abs(p[0] - box.x - box.w)], ['S', Math.abs(p[1] - box.y - box.h)], ['W', Math.abs(p[0] - box.x)]];
    return d.reduce((m, e) => e[1] < m[1] ? e : m)[0];
  };
  const end = (k: 0 | 1): AttachEnd => {
    const e = ends[k], box = boxes[k]!, pinned = k === 0 ? p0 : pn;
    const key = 'node' in e && e.port !== undefined ? `${e.node}.${e.port}#${e.ordinal ?? 1}` : undefined;
    const ownerOf = { kind: 'node' in e ? 'node' as const : 'group' as const, id: owner(e) };
    if (key && portSide.has(key)) return { owner: ownerOf, point: key, side: portSide.get(key)!, order: 0, placed: true };
    const next = (k === 0 ? points[0] : points.at(-1)) ?? centre(boxes[1 - k]!);
    const side = pinned ? nearest(box, pinned) : towards(box, next);
    const old = before === 'auto' ? undefined : k === 0 ? before.from : before.to;
    return { owner: ownerOf, point: `${id}:${k === 0 ? 'from' : 'to'}`, side, order: 0, ...(old && old.side === side && old.position !== undefined ? { position: old.position } : {}) };
  };
  const from = end(0), to = end(1);
  const across = (s: Side) => s === 'E' || s === 'W';
  const opposite = (a: Side, b: Side) => across(a) === across(b);
  const orthogonal = cell.style.get('edgeStyle') === 'orthogonalEdgeStyle';
  // An inline link stays inline while the drawn line is one straight line across two opposite sides that face each
  // other: the pins and each waypoint on one line (a waypoint on that line or an orthogonal style draws the same
  // line). `opposite` above also accepts two equal sides, so it is not the test here (review 19).
  if (before !== 'auto' && before.inline && p0 && pn && to.side === ({ N: 'S', S: 'N', E: 'W', W: 'E' } as const)[from.side]) {
    const k = across(from.side) ? 1 : 0, line = [p0, ...points, pn];
    const faces = from.side === 'S' ? pn[1] > p0[1] : from.side === 'N' ? pn[1] < p0[1] : from.side === 'E' ? pn[0] > p0[0] : pn[0] < p0[0];
    if (faces && line.every(p => Math.abs(p[k] - p0[k]) < 1)) return { from, to, via: [], direct: true, inline: true };
  }
  const flat = (a: Point, b: Point) => Math.abs(a[0] - b[0]) < 1 || Math.abs(a[1] - b[1]) < 1;
  // A line without an edge style is drawn as written: each part must be horizontal or vertical, and the first and the
  // last part must leave and enter across the side.
  if (!orthogonal && points.length) {
    const line = [...(p0 ? [p0] : []), ...points, ...(pn ? [pn] : [])];
    for (let i = 1; i < line.length; i++) if (!flat(line[i - 1]!, line[i]!)) return `the line has a part from ${fmt(line[i - 1]!)} to ${fmt(line[i]!)} that is not horizontal or vertical`;
    const leaves = (p: Point | undefined, w: Point, s: Side) => !p || (across(s) ? Math.abs(p[1] - w[1]) < 1 : Math.abs(p[0] - w[0]) < 1);
    if (!leaves(p0, points[0]!, from.side) || !leaves(pn, points.at(-1)!, to.side)) return 'the line does not leave or enter its node across the side';
  }
  if (!points.length) {
    // A straight line in drawio is `direct`, except when it is a straight channel link between facing sides.
    const straight = p0 && pn && flat(p0, pn);
    if (orthogonal) return { from, to, via: [] };
    // An inline link whose line is no longer straight across facing sides is direct (the test above keeps it inline).
    if (before !== 'auto' && before.direct) return { from, to, via: [], direct: true };
    if (straight && opposite(from.side, to.side) && before !== 'auto') return { from, to, via: [] };
    return { from, to, via: [], direct: true };
  }
  const channels: Channel[] = [];
  const add = (axis: 'h' | 'v', at: number): boolean => {
    const index = (axis === 'h' ? rows : cols).channelAt(at);
    if (index === undefined) return false;
    if (!channels.length || channels.at(-1)!.axis !== axis || channels.at(-1)!.index !== index) channels.push({ axis, index });
    return true;
  };
  if (points.length === 1) {
    const w = points[0]!;
    // One waypoint at the crossing of the two port lines between two sides that are not parallel: a corner.
    if (!opposite(from.side, to.side) && p0 && pn) {
      const corner: Point = across(from.side) ? [pn[0], p0[1]] : [p0[0], pn[1]];
      if (Math.abs(w[0] - corner[0]) < 1 && Math.abs(w[1] - corner[1]) < 1) return { from, to, via: [], corner: true };
    }
    if (!orthogonal) {
      // Drawn as written and checked above: a straight line through the waypoint.
      return opposite(from.side, to.side) ? { from, to, via: [] } : { from, to, via: [], corner: true };
    }
    // drawio segment handle: the part across the stub goes through the waypoint.
    return (across(from.side) ? add('v', w[0]) : add('h', w[1])) ? { from, to, via: channels } : `the waypoint ${fmt(w)} is not in a channel`;
  }
  const corners = points.slice(1).every((p, i) => flat(p, points[i]!));
  if (corners) {
    // The waypoints are the corners of the line: each part between two of them is in one channel.
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1]!, b = points[i]!;
      if (Math.abs(a[0] - b[0]) < 1 && Math.abs(a[1] - b[1]) < 1) continue;
      if (!(Math.abs(a[1] - b[1]) < 1 ? add('h', a[1]) : add('v', a[0]))) return `the waypoints ${fmt(a)} ${fmt(b)} are not in one channel`;
    }
  } else {
    // drawio segment handles: each waypoint gives the place of one part; the parts turn at each waypoint.
    let horizontal = !across(from.side);
    for (const p of points) {
      if (!(horizontal ? add('h', p[1]) : add('v', p[0]))) return `the waypoint ${fmt(p)} is not in a channel`;
      horizontal = !horizontal;
    }
  }
  return { from, to, via: channels };
}

const fmt = (p: Point) => `(${round(p[0])}, ${round(p[1])})`;
