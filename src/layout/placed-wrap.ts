import { orderedNodeIds } from '../model/model.js';
import type { LayoutModel, PlacedWrap, WrapRequest } from '../model/layout.js';
import { belowClearance, right, bottom } from '../geometry/planar.js';
import { compareId, nodeGap, bandGap } from './skeleton-graph.js';
import { moveGroup, skeletonBandFaults, stackBands } from './skeleton-geometry.js';
import { obstacleX } from './stagger.js';
import { fitRegionGroup } from './regions.js';
import { rebuildNodeGeometry } from './node-geometry.js';
import { wrapFill, wrapLinesY, wrapPlan } from './row-wrap.js';
import { rowGap } from './sides-two.js';
import { placedWrapOf } from './read/lines.js';
import { WrapPlacementRefusal } from './placement-refusal.js';
import { NO_MOVE_EPS, PLACEMENT_EPS } from './tolerance.js';

type Selected = Extract<WrapRequest, { state: 'wrap' }>;

function pillReach(model: LayoutModel, id: string, side: 'top' | 'bottom'): number {
  const node = model.nodes[id]!, box = node.bounds!;
  return Math.max(0, ...node.ports.flatMap(port => port.pill === undefined ? [] : [
    side === 'top' ? box.y - port.pill.bounds.y : bottom(port.pill.bounds) - bottom(box),
  ]));
}

function measureGaps(model: LayoutModel, order: readonly string[]): { pairs: number[][]; max: number } {
  let max = 0;
  const pairs = order.map((a, i) => order.map((b, j) => {
    const gap = j > i ? nodeGap(model, a, b) : 0;
    max = Math.max(max, gap);
    return gap;
  }));
  return { pairs, max };
}

function moveMember(model: LayoutModel, id: string, x: number, y: number): void {
  const node = model.nodes[id]!, box = node.bounds!;
  const dx = x - box.x, dy = y - box.y;
  box.x = x; box.y = y;
  for (const port of node.ports) if (port.anchor !== undefined) {
    port.anchor.x += dx; port.anchor.y += dy;
  }
}

function lineTops(tops: readonly number[], lines: number): number[] {
  const least = Array<number>(lines).fill(Infinity);
  for (const [at, top] of tops.entries()) {
    const line = at % lines;
    least[line] = Math.min(least[line]!, top);
  }
  return least;
}

const nearSize = (a: number, b: number): boolean => Math.abs(a - b) <= PLACEMENT_EPS;
const nearPosition = (a: number, b: number): boolean => Math.abs(a - b) <= NO_MOVE_EPS;

/** A later rule may move a wrapped row, but not one member without the rest (R2). */
export function checkWrappedMotion(before: LayoutModel, after: LayoutModel, rule: string): void {
  for (const wrap of before.rowWraps ?? []) {
    const members = wrap.units.flat();
    const first = members[0]!, old = before.nodes[first]!.bounds!, next = after.nodes[first]!.bounds!;
    const dx = next.x - old.x, dy = next.y - old.y;
    for (const id of members) {
      const a = before.nodes[id]!.bounds!, b = after.nodes[id]!.bounds!;
      if (!nearSize(b.width, a.width) || !nearSize(b.height, a.height)) {
        throw new Error(rule + ' cannot resize member ' + id + ' of wrapped row ' + wrap.group);
      }
      if (!nearPosition(b.x - a.x, dx) || !nearPosition(b.y - a.y, dy)) {
        throw new Error(rule + ' cannot move wrapped row ' + wrap.group + ' members ' + first + ' and ' + id + ' independently');
      }
    }
  }
}

function placeRow(model: LayoutModel, request: Selected): PlacedWrap {
  const group = model.groups[request.group]!, order = group.rowOrder!;
  const boxes = order.map(id => model.nodes[id]!.bounds!);
  const x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
  const units = boxes.map((box, at) => {
    const id = order[at]!, hull = obstacleX(model, id);
    return { width: box.width, height: box.height, baselineTop: box.y - y,
      topReach: pillReach(model, id, 'top'), bottomReach: pillReach(model, id, 'bottom'),
      lo: hull.low - box.x, hi: hull.high - box.x, up: [], down: [] };
  });
  const fill = wrapFill(units.length, request.lines), gaps = measureGaps(model, order);
  const { tops } = wrapLinesY(units, fill, gaps.max);
  for (const [at, id] of order.entries()) moveMember(model, id, boxes[at]!.x, y + tops[at]!);
  rebuildNodeGeometry(model, order, 'current');
  const gapsOnLine = order.map((id, at) => at < request.lines ? 0 : rowGap(model, order[at - request.lines]!, id, false));
  const plan = wrapPlan({ units, lines: request.lines, nodeGaps: gaps.pairs, rowGaps: gapsOnLine });
  if (plan.state !== 'placed') throw new Error('lost-lines: a wrap without routed ends in ' + request.source + ' refused ' + plan.reason);
  for (const [at, id] of order.entries()) moveMember(model, id, x + plan.offsets[at]!, y + plan.tops[at]!);
  rebuildNodeGeometry(model, order, 'current');
  fitRegionGroup(model, group);
  const top = lineTops(plan.tops, request.lines);
  return { group: group.id, lines: request.lines, units: order.map(id => [id]),
    widths: units.map(unit => unit.width), offsets: plan.offsets,
    tops: top.map(value => value - top[0]!),
    yOffsets: plan.tops.map((value, at) => value - top[at % request.lines]!),
    heights: units.map(unit => unit.height), held: [], stems: [] };
}

/** Stage 5 starts with final sides and sizes. It moves members, then closes up and stacks complete bands. */
export function placeRowWraps(model: LayoutModel, testRefusals?: ReadonlySet<string>): void {
  const requests = model.wrapRequests?.filter((item): item is Selected => item.state === 'wrap');
  if (!requests?.length) return;
  const refused = requests.filter(request => testRefusals?.has(request.source));
  if (refused.length) throw new WrapPlacementRefusal(refused.map(({ source }) =>
    ({ source, refusal: 'test', text: 'test refused the wrapped row ' + source })));

  const affected = new Set(requests.map(request => model.groups[request.group]!.tier));
  // Save the sibling order before a title floor or a shorter row changes the box x.
  const bands = model.tierBands.filter(band => affected.has(band.tier)).map(band =>
    band.groups.map(id => model.groups[id]!).sort((a, b) => a.bounds!.x - b.bounds!.x || compareId(a.id, b.id)));
  const placed = requests.map(request => placeRow(model, request));
  for (const groups of bands) {
    if (groups.some(group => group.frame !== undefined || group.flank !== undefined)) continue;
    let x = groups[0]!.bounds!.x;
    for (const group of groups) {
      moveGroup(model, group, x - group.bounds!.x, 0);
      x += group.bounds!.width + bandGap(model);
    }
  }
  stackBands(model, true);
  rebuildNodeGeometry(model, orderedNodeIds(model.document), 'current');
  // R3: both the failed predicates and the source owners are independent of declaration order.
  const groups = Object.fromEntries(Object.entries(model.groups).sort(([a], [b]) => compareId(a, b)));
  const faults = skeletonBandFaults({ ...model, groups });
  if (faults.length) {
    const refused = requests.flatMap(({ source, group }) => {
      const tier = model.groups[group]!.tier!;
      const texts = faults.filter(fault => fault.tiers.includes(tier)).map(fault => fault.text);
      return texts.length ? [{ source, refusal: 'bands' as const, text: texts.join('; ') }] : [];
    });
    if (refused.length) throw new WrapPlacementRefusal(refused);
    throw new Error(faults.map(fault => fault.text).join('; '));
  }
  model.rowWraps = placed;
}

/** One net under the writers. Compare the reserved geometry with the installed geometry, not with a new plan. */
export function validateRowWraps(model: LayoutModel): void {
  const requests = model.wrapRequests?.filter((item): item is Selected => item.state === 'wrap') ?? [];
  if (!requests.length && model.rowWraps === undefined) return;
  const named = (group: string, rule: number, text: string): never => { throw new Error('lost-lines: ' + group + ' rule ' + rule + ' (' + text + ')'); };
  if (!Array.isArray(model.rowWraps) || !requests.length) named('rowWraps', 1, 'unexpected or missing record list');
  const selected = new Set(requests.map(request => request.group)), seen = new Set<string>();
  for (const wrap of model.rowWraps!) {
    if (wrap === null || typeof wrap !== 'object' || !selected.has(wrap.group) || seen.has(wrap.group)) named(wrap?.group ?? 'rowWraps', 1, 'unexpected or duplicate group');
    seen.add(wrap.group);
  }
  for (const request of requests) {
    const id = request.group, group = model.groups[id], wrap = placedWrapOf(model, id);
    const fail = (rule: number, text: string): never => named(id, rule, text);
    if (wrap === undefined || wrap.lines !== request.lines || request.lines !== Math.min(request.units.length, Number(request.requested))) {
      fail(1, 'missing record or wrong line count');
    }
    const { units, offsets, tops, yOffsets, widths, heights, lines, held, stems } = wrap!;
    const order = group?.rowOrder, count = request.units.length;
    const validUnits = Array.isArray(units) && units.length === count
      && units.every(unit => Array.isArray(unit) && unit.length === 1 && typeof unit[0] === 'string');
    if (!validUnits || order === undefined || order.length !== count || !units.every(([node], at) => node === order[at])
      || request.units.some(([node]) => !order.includes(node!))) fail(2, 'units do not match rowOrder and the request');
    const boxes = order!.map(node => model.nodes[node]?.bounds);
    if (boxes.some(box => box === undefined)) fail(3, 'a unit has no bounds');
    const measured = boxes as NonNullable<(typeof boxes)[number]>[];
    const x = Math.min(...measured.map(box => box.x));
    const top = lineTops(measured.map(box => box.y), lines);
    for (const [field, stored, actual, near] of [
      ['widths', widths, measured.map(box => box.width), nearSize],
      ['heights', heights, measured.map(box => box.height), nearSize],
      ['offsets', offsets, measured.map(box => box.x - x), nearPosition],
      ['tops', tops, top.map(y => y - top[0]!), nearPosition],
      ['yOffsets', yOffsets, measured.map((box, at) => box.y - top[at % lines]!), nearPosition],
    ] as const) {
      if (!Array.isArray(stored) || stored.length !== actual.length
        || !stored.every((value, at) => Number.isFinite(value) && near(value, actual[at]!))) fail(3, field);
    }
    const gaps = measureGaps(model, order!);
    for (let line = 1; line < lines; line++) {
      const above = order!.filter((_, at) => at % lines === line - 1), below = order!.filter((_, at) => at % lines === line);
      const low = Math.max(...above.map(node => bottom(model.nodes[node]!.bounds!)));
      const gap = gaps.max + Math.max(...above.map(node => pillReach(model, node, 'bottom')))
        + Math.max(...below.map(node => pillReach(model, node, 'top')));
      if (belowClearance(top[line]! - low, gap)) fail(4, 'line ' + (line + 1) + ' does not clear the line above');
    }
    for (const [j, b] of measured.entries()) for (let i = 0; i < j; i++) {
      const a = measured[i]!;
      if (Math.floor(i / lines) === Math.floor(j / lines)) {
        if (b.x < a.x - PLACEMENT_EPS) fail(5, 'units are out of order in one period');
      } else if (i % lines !== j % lines || j - i === lines) {
        const gap = j - i === lines ? rowGap(model, order![i]!, order![j]!, false) : gaps.pairs[i]![j]!;
        if (belowClearance(b.x - right(a), gap)) fail(5, order![j]! + ' does not clear ' + order![i]!);
      }
    }
    if (!Array.isArray(held) || held.length || !Array.isArray(stems) || stems.length
      || model.links.some(link => link.layer === 'routed' && link.attachments !== undefined
        && [link.attachments.from.node, link.attachments.to.node].some(node => model.document.nodes[node]?.group === id))) fail(8, 'a wrap without routed ends holds a routed end, cluster or stem');
  }
}
