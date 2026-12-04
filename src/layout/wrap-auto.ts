import type { LayoutModel, WrapAutoChoice, WrapFailureMeasurement, WrapRequest } from '../model/layout.js';
import { stageReached } from '../model/layout.js';
import { boundingBox, near } from '../geometry/planar.js';
import { chooseLines, plainWrapSeatsHold, wrapFill, wrapLinesY } from './row-wrap.js';
import { wrapBoxInsets } from './regions.js';
import { compareId, nodeGap, portId } from './skeleton-graph.js';
import { wrapPillReach } from './read/lines.js';
import { autoProbeSeatsFault } from './placed-wrap.js';
import { autoDuoFrames, standingWrapUnits, wrapUnitBoxes } from './wrap-unit.js';

/** Per source, per fit run. Section 8 measures 373,176 unit pair visits at this bound. */
export const AUTO_WRAP_UNIT_CAP = 72;
type Box = { width: number; height: number };
type Seat = Extract<WrapAutoChoice['probes'][number], { seats: unknown }>['seats'][number];

export function autoWrapChoice(choice: WrapAutoChoice, allowance: number): number {
  const boxes = [undefined, ...choice.probes.map(probe => 'seats' in probe ? probeBox(choice, probe.seats) : undefined)];
  return chooseLines(boxes as [undefined, Box, ...(Box | undefined)[]], allowance);
}

function probeBox(choice: WrapAutoChoice, seats: readonly Seat[]): Box {
  const sizes = new Map(choice.members.map(member => [member.node, member]));
  const envelope = boundingBox(seats.map(({ node, x, y }) => {
    const { width, height } = sizes.get(node)!;
    return { x, y, width, height };
  }))!;
  return { width: Math.max(envelope.width + choice.inset.width, choice.inset.minWidth),
    height: envelope.height + choice.inset.height };
}

/** Bind the selector's observations to the source, stage-4 order and measured body ids. */
export function autoWrapChoiceFault(model: LayoutModel, request: Extract<WrapRequest, { state: 'wrap' }>,
  choice: WrapAutoChoice, allowance: number, rejected = false): string | undefined {
  const { source, group } = request;
  const fail = (why: string) => 'auto line count for ' + source + ': ' + why;
  const count = request.units.length;
  if (count > AUTO_WRAP_UNIT_CAP) return fail('the row exceeds the selector cap');
  if (!choice || choice.source !== source || !Number.isInteger(choice.lines) || choice.lines < 1 || choice.lines > count
    || !choice.inset || !['width', 'height', 'minWidth'].every(key => {
      const value = choice.inset[key as keyof typeof choice.inset];
      return Number.isFinite(value) && value >= 0;
    }) || !Array.isArray(choice.members) || !Array.isArray(choice.probes) || !choice.preflight || Array.isArray(choice.preflight)
    || choice.members.length !== count || choice.probes.length !== count) return fail('invalid preflight');
  const byFirst = new Map(request.units.map(unit => [unit[0]!, unit]));
  const standing: string[][] = [];
  for (const member of choice.members) {
    const unit = member && byFirst.get(member.node);
    if (!unit || !Number.isFinite(member.width) || member.width <= 0
      || !Number.isFinite(member.height) || member.height <= 0) return fail('invalid measured unit');
    byFirst.delete(member.node);
    standing.push(unit);
  }
  const memberIds = new Set(standing.flat());
  if (Object.keys(choice.preflight).length !== memberIds.size) return fail('invalid preflight body owners');
  for (const id of memberIds) {
    const node = choice.preflight[id], actual = model.nodes[id], bounds = node?.bounds;
    const authored = model.document.nodes[id]?.size;
    if (!node || node.id !== id || !actual || !bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)
      || !Array.isArray(node.ports) || (authored?.width !== undefined && bounds.width < authored.width)
      || (authored?.height !== undefined && bounds.height < authored.height)
      || node.strokeWidth !== actual.strokeWidth) return fail('invalid preflight body on ' + id);
    const ids = new Set(actual.ports.map(port => portId(port.ref)));
    if (choice.lines === 1 || rejected) for (const link of model.links) if (link.meshBus !== undefined) {
      // A one-line mesh bus can fold the resolved ports of a refused row into one.
      for (const end of [link.from, link.to]) if (end.node === id) ids.add(portId(end));
    }
    if (node.ports.some(port => !port?.ref || !ids.delete(portId(port.ref)) || !port.anchor
      || !Number.isFinite(port.anchor.x) || !Number.isFinite(port.anchor.y)) || ids.size) {
      return fail('invalid preflight ports on ' + id);
    }
  }
  const order = choice.members.map(item => item.node);
  for (const [at, probe] of choice.probes.entries()) {
    if (!probe || probe.lines !== at + 1) return fail('missing or duplicate count');
    if ('seats' in probe) {
      if (!Array.isArray(probe.seats) || probe.seats.length !== count
        || probe.seats.some((seat, index) => !seat || seat.node !== order[index] || !Number.isFinite(seat.x) || !Number.isFinite(seat.y))) {
        return fail('seats differ from the measured bodies');
      }
    } else if (at === 0 || !probe.failure || !['face-pitch', 'stem-pair', 'stem-blocked'].includes(probe.failure.kind)) {
      return fail('invalid count refusal');
    }
  }
  const certificate = autoProbeSeatsFault(model, group, choice, standing);
  if (certificate !== undefined) return fail(certificate);
  if (autoWrapChoice(choice, allowance) !== choice.lines) return fail('the preflight does not select this count');
  if (rejected || !stageReached(model.stage, 'sides-two')) return undefined;
  const owner = model.groups[group], row = model.rowWraps?.find(item => item.group === group);
  const bodyOrder = standing.flat();
  if (choice.lines > 1 && (owner?.rowOrder?.some((id, at) => id !== bodyOrder[at]) || owner?.rowOrder?.length !== bodyOrder.length)) {
    return fail('the row order changed');
  }
  const backing = choice.lines === 1 ? model.freeze?.wrapAutoBodies?.find(item => item.source === source) : undefined;
  const backingSizes = new Map(Array.isArray(backing?.members) ? backing.members.map(member => [member?.node, member]) : []);
  for (const id of bodyOrder) {
    const body = model.nodes[id]?.bounds, measured = choice.preflight[id]!.bounds!;
    const size = backing === undefined || model.stage === 'sides-two' ? body : backingSizes.get(id);
    if (size === undefined || !near(size.width, measured.width) || !near(size.height, measured.height)) return fail('body size differs on ' + id);
  }
  const base = choice.probes[0]!;
  if (!('seats' in base)) return fail('one line has no seats');
  // The full probe reader measures every frame. Singletons also have the
  // original independent rectangular and live-face line-height checks.
  if (standing.every(unit => unit.length === 1)) {
    const plain = order.every(node => model.nodes[node]!.ports.every(port => port.ref.anonymous === true))
      && !model.links.some(link => link.layer === 'routed' && link.attachments !== undefined
        && (memberIds.has(link.attachments.from.node) || memberIds.has(link.attachments.to.node)));
    if (plain) {
      const gap = (a: number, b: number) => nodeGap(model, order[a]!, order[b]!);
      for (const probe of choice.probes) if ('seats' in probe && !plainWrapSeatsHold(choice.members.map(member => member.width),
        probe.lines, probe.seats.map(seat => seat.x), gap, near)) return fail('a rectangular probe differs from its column bounds');
    }
    const units = choice.members.map((member, at) => ({ height: member.height, baselineTop: base.seats[at]!.y,
      topReach: wrapPillReach(model, member.node, 'top'), bottomReach: wrapPillReach(model, member.node, 'bottom') }));
    let maxGap = 0;
    for (const [at, id] of order.entries()) for (const later of order.slice(at + 1)) maxGap = Math.max(maxGap, nodeGap(model, id, later));
    for (const probe of choice.probes) if ('seats' in probe) {
      const { tops } = wrapLinesY(units, wrapFill(count, probe.lines), maxGap);
      if (probe.seats.some((seat, at) => !near(seat.y, tops[at]!))) return fail('a probe differs from its line heights');
    }
  }
  if (choice.lines > 1) {
    if (!row || row.lines !== choice.lines) return fail('the installed count changed');
    const boxes = wrapUnitBoxes(model, owner!, standing);
    if (boxes === undefined || boxes.some((box, at) => !near(box.width, choice.members[at]!.width)
      || !near(box.height, choice.members[at]!.height))) return fail('installed unit size differs');
    const probe = choice.probes[choice.lines - 1]!;
    if (!('seats' in probe)) return fail('the installed count has no seats');
    // The slot round trades member ids, not positions. Each index still names
    // the same slot of the period fill.
    const y = Math.min(...probe.seats.map(seat => seat.y)), x = Math.min(...probe.seats.map(seat => seat.x));
    if (probe.seats.some((seat, at) => !near(seat.x - x, row.offsets[at]!)
      || !near(seat.y - y, row.tops[at % row.lines]! + row.yOffsets[at]!))) return fail('the installed seats changed');
    if (model.stage === 'sides-two') {
      const inset = wrapBoxInsets(model, owner!, row.feedSpan);
      // The title of a canton can shift its floor to another cell after the wrap stands.
      if (!near(inset.width, choice.inset.width) || !near(inset.height, choice.inset.height)
        || (owner!.frame === undefined && !near(inset.minWidth, choice.inset.minWidth))) return fail('the reserved insets changed');
    }
  }
  return undefined;
}

/** A refused routed attempt owns the exact selector result and the installed seats of that attempt. */
export function failedAutoSelectionFault(model: LayoutModel, request: Extract<WrapRequest, { state: 'wrap' }>,
  measurement: WrapFailureMeasurement, allowance: number | undefined): string | undefined {
  const { selection, attempted, lines, order } = measurement;
  if (selection === undefined || lines !== selection.lines || lines < 2 || allowance === undefined || !attempted
    || !Array.isArray(order) || order.length !== request.units.flat().length || new Set(order).size !== order.length
    || Object.keys(attempted).length !== order.length || order.some(id => !Object.hasOwn(attempted, id))) return 'unproved attempted auto count';
  const why = autoWrapChoiceFault(model, request, selection, allowance, true);
  if (why !== undefined) return why;
  const probe = selection.probes[lines - 1]!;
  if (!('seats' in probe)) return 'refused attempt has no selected seats';
  const standing = standingWrapUnits(request.units, order);
  if (standing === undefined || standing.some((unit, at) => unit[0] !== selection.members[at]!.node)) return 'invalid attempted unit order';
  const preflight = { ...model, nodes: { ...model.nodes, ...selection.preflight } };
  const boxes = wrapUnitBoxes(preflight, model.groups[request.group]!, standing, autoDuoFrames(preflight, request.group))!;
  const origins: { x: number; y: number }[] = [];
  for (const [at, unit] of standing.entries()) {
    const first = unit[0]!, start = selection.preflight[first]!.bounds!, moved = attempted[first]!, frame = boxes[at]!;
    if (!moved || !Number.isFinite(moved.x) || !Number.isFinite(moved.y)) return 'invalid attempted body';
    const dx = moved.x - start.x, dy = moved.y - start.y;
    for (const id of unit) {
      const original = selection.preflight[id]!.bounds!, body = attempted[id], measured = measurement.bodies?.[id];
      if (!body || !near(body.width, original.width) || !near(body.height, original.height)
        || !near(body.x, original.x + dx) || !near(body.y, original.y + dy)
        || (measured !== undefined && (!near(body.x, measured.x) || !near(body.y, measured.y)
          || !near(body.width, measured.width) || !near(body.height, measured.height)))) return 'attempted seats differ from the selected count';
    }
    origins.push({ x: frame.x + dx, y: frame.y + dy });
  }
  const x = Math.min(...origins.map(seat => seat.x)), y = Math.min(...origins.map(seat => seat.y));
  const sx = Math.min(...probe.seats.map(seat => seat.x)), sy = Math.min(...probe.seats.map(seat => seat.y));
  if (origins.some((seat, at) => !near(seat.x - x, probe.seats[at]!.x - sx)
    || !near(seat.y - y, probe.seats[at]!.y - sy))) return 'attempted seats differ from the selected count';
  return undefined;
}

export const autoChoiceOrder = (a: WrapAutoChoice, b: WrapAutoChoice): number => compareId(a.source, b.source);

export function oneLineAutoBodies(model: LayoutModel): NonNullable<NonNullable<LayoutModel['freeze']>['wrapAutoBodies']> {
  return (model.wrapInput?.refused ?? []).flatMap(entry => {
    if (entry.proof?.kind !== 'no-gain') return [];
    const request = model.wrapRequests?.find(item => item.source === entry.source);
    const row = model.groups[request!.cells[0]!]!;
    return [{ source: entry.source, members: row.rowOrder!.map(node => {
      const { width, height } = model.nodes[node]!.bounds!;
      return { node, width, height };
    }) }];
  });
}

/** Match the before-growth record by owner. At stage 5 the retry itself still has those sizes. */
export function autoBodiesFault(model: LayoutModel): string | undefined {
  const sources = model.wrapInput?.refused?.filter(item => item.refusal === 'no-gain').map(item => item.source) ?? [];
  const records = model.freeze?.wrapAutoBodies;
  if (!sources.length) return records === undefined ? undefined : 'unexpected auto body record';
  if (!Array.isArray(records) || records.length !== sources.length) return 'missing auto body records';
  const ids = new Set(sources);
  for (const record of records) {
    if (!record || !ids.delete(record.source) || !Array.isArray(record.members)) return 'unexpected or duplicate auto body source ' + record?.source;
    const request = model.wrapRequests?.find(item => item.source === record.source);
    const members = new Set(request === undefined ? [] : model.groups[request.cells[0]!]?.nodes);
    if (members.size !== record.members.length
      || record.members.some(item => !item || !members.delete(item.node)
        || !Number.isFinite(item.width) || item.width <= 0 || !Number.isFinite(item.height) || item.height <= 0)) {
      return 'invalid auto body owners for ' + record.source;
    }
    if (model.stage === 'sides-two' && record.members.some(({ node, width, height }) => {
      const box = model.nodes[node]?.bounds;
      return !box || !near(width, box.width) || !near(height, box.height);
    })) return 'auto body size differs on ' + record.source;
  }
  return undefined;
}

/** A width-fit run has no legacy stagger supplied by the outer width search. */
export function autoBudgetRunHolds(model: LayoutModel): boolean {
  return stageReached(model.stage, 'link-labels') && model.canvas !== undefined
    && model.wrapInput?.auto?.staggerTrial !== true
    && (model.staggerRows ?? []).every(row => model.document.layout?.autoArrange !== false
      && model.groupArrangements?.[row.group]?.chosen === 'stagger');
}

export function autoFirstFitHolds(model: LayoutModel, limit: number): boolean {
  return autoBudgetRunHolds(model) && model.canvas!.width <= limit;
}
