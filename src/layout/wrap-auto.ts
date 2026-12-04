import type { LayoutModel, WrapAutoChoice, WrapFailureMeasurement, WrapRequest } from '../model/layout.js';
import { stageReached } from '../model/layout.js';
import { boundingBox, near } from '../geometry/planar.js';
import { chooseLines, plainWrapSeatsHold, wrapFill, wrapLinesY } from './row-wrap.js';
import { wrapBoxInsets } from './regions.js';
import { compareId, nodeGap, portId } from './skeleton-graph.js';
import { wrapPillReach } from './read/lines.js';
import { autoProbeSeatsFault } from './placed-wrap.js';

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
  const members = new Set(request.units.flat());
  if (Object.keys(choice.preflight).length !== count) return fail('invalid preflight body owners');
  for (const member of choice.members) {
    if (!member || !members.delete(member.node) || !Number.isFinite(member.width) || member.width <= 0
      || !Number.isFinite(member.height) || member.height <= 0) return fail('invalid measured body');
    const node = choice.preflight[member.node], actual = model.nodes[member.node], bounds = node?.bounds;
    const authored = model.document.nodes[member.node]?.size;
    if (!node || node.id !== member.node || !actual || !bounds || !Number.isFinite(bounds.x) || !Number.isFinite(bounds.y)
      || !near(bounds.width, member.width) || !near(bounds.height, member.height) || !Array.isArray(node.ports)
      || (authored?.width !== undefined && member.width < authored.width)
      || (authored?.height !== undefined && member.height < authored.height)
      || node.strokeWidth !== actual.strokeWidth) return fail('invalid preflight body on ' + member.node);
    const ids = new Set(actual.ports.map(port => portId(port.ref)));
    if (choice.lines === 1 || rejected) for (const link of model.links) if (link.meshBus !== undefined) {
      // The one-line mesh bus can fold several resolved ports into one.
      // Its source endpoints still name the ports of the selected preflight.
      for (const end of [link.from, link.to]) if (end.node === member.node) ids.add(portId(end));
    }
    if (node.ports.some(port => !port?.ref || !ids.delete(portId(port.ref)) || !port.anchor
      || !Number.isFinite(port.anchor.x) || !Number.isFinite(port.anchor.y)) || ids.size) {
      return fail('invalid preflight ports on ' + member.node);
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
  const certificate = autoProbeSeatsFault(model, group, choice);
  if (certificate !== undefined) return fail(certificate);
  if (autoWrapChoice(choice, allowance) !== choice.lines) return fail('the preflight does not select this count');
  if (rejected || !stageReached(model.stage, 'sides-two')) return undefined;
  const owner = model.groups[group], row = model.rowWraps?.find(item => item.group === group);
  if (choice.lines > 1 && (owner?.rowOrder?.some((id, at) => id !== order[at]) || owner?.rowOrder?.length !== count)) {
    return fail('the row order changed');
  }
  const backing = choice.lines === 1 ? model.freeze?.wrapAutoBodies?.find(item => item.source === source) : undefined;
  const backingSizes = new Map(Array.isArray(backing?.members) ? backing.members.map(member => [member?.node, member]) : []);
  for (const member of choice.members) {
    const node = model.nodes[member.node], body = node?.bounds;
    const size = backing === undefined || model.stage === 'sides-two' ? body : backingSizes.get(member.node);
    if (size === undefined || !near(size.width, member.width) || !near(size.height, member.height)) return fail('body size differs on ' + member.node);
  }
  const memberIds = new Set(order), base = choice.probes[0]!;
  if (!('seats' in base)) return fail('one line has no seats');
  // Anonymous overlay ports do not add a room to the plan. Tie each rectangular
  // probe to its tight x bounds, not to the scalar width the selector read.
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
  if (choice.lines > 1) {
    if (!row || row.lines !== choice.lines) return fail('the installed count changed');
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
    || !Array.isArray(order) || order.length !== selection.members?.length || new Set(order).size !== order.length
    || Object.keys(attempted).length !== order.length || order.some(id => !Object.hasOwn(attempted, id))) return 'unproved attempted auto count';
  const why = autoWrapChoiceFault(model, request, selection, allowance, true);
  if (why !== undefined) return why;
  const probe = selection.probes[lines - 1]!;
  if (!('seats' in probe)) return 'refused attempt has no selected seats';
  const bodies = order.map(id => attempted[id]!);
  if (bodies.some(body => !body || ![body.x, body.y, body.width, body.height].every(Number.isFinite))) return 'invalid attempted body';
  const x = Math.min(...bodies.map(body => body.x)), y = Math.min(...bodies.map(body => body.y));
  const sx = Math.min(...probe.seats.map(seat => seat.x)), sy = Math.min(...probe.seats.map(seat => seat.y));
  const sizes = new Map(selection.members.map(member => [member.node, member]));
  if (order.some((id, at) => {
    const body = attempted[id]!, seat = probe.seats[at]!, size = sizes.get(id), measured = measurement.bodies?.[id];
    return !size || !near(body.width, size.width) || !near(body.height, size.height)
      || !near(body.x - x, seat.x - sx) || !near(body.y - y, seat.y - sy)
      || (measured !== undefined && (!near(body.x, measured.x) || !near(body.y, measured.y)
        || !near(body.width, measured.width) || !near(body.height, measured.height)));
  })) return 'attempted seats differ from the selected count';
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
