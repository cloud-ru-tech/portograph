import { autoCountNotes, wrapDropsOf, wrapProofHolds, wrapRefusalText } from '../layout/wrap-refusal-proof.js';
import { bundleOrderConflicts } from '../layout/wrap-bundle-order.js';
import { orderedFrameIds } from '../model/declaration-order.js';
import type { PortRef } from '../model/document.js';
import type { LayoutGroup, LayoutLink, LayoutModel, Owner, WrapDecline, WrapInput, WrapRequest } from '../model/layout.js';
import { compareId, portId, portIdName } from '../layout/skeleton-graph.js';
import { linkIds } from '../model/link-ids.js';
import { equal } from '../model/json-equality.js';
import { acceptsTestWrapRefusals, hasAutoWrap, markTestWrapRefusals } from '../layout/read/lines.js';
import { AUTO_WRAP_UNIT_CAP, autoFirstFitHolds, autoWrapChoiceFault, failedAutoSelectionFault } from '../layout/wrap-auto.js';
import { autoAllowanceFault } from '../layout/wrap-width-proof.js';
import { stageReached } from '../model/layout.js';
import { wrapUnits } from '../layout/wrap-unit.js';

export { wrapUnits };

type Requested = WrapRequest['requested'];
type WrapSource = { source: string; requested: Requested; cells: string[]; hasChild: boolean };
type Decline = Pick<Extract<WrapRequest, { state: 'declined' }>, 'state' | 'reason' | 'owners'>;
type WrapWay = 'inside-unit' | 'between-units' | 'level' | 'up' | 'down';
type WrapEnd = { link: LayoutLink; own: PortRef; far: PortRef; way: WrapWay };

function wrapSources(model: LayoutModel): WrapSource[] {
  const { groups, frames = {} } = model.document;
  const sources: WrapSource[] = [];
  for (const [source, group] of Object.entries(groups)) if (group.lines !== undefined) {
    sources.push({ source, requested: group.lines, cells: [source], hasChild: false });
  }
  for (const source of orderedFrameIds(model.document)) {
    const frame = frames[source]!;
    if (frame.lines === undefined) continue;
    sources.push({ source, requested: frame.lines, cells: [...frame.cells], hasChild: false });
  }
  if (sources.length === 0) return sources;
  const parents = new Set([...Object.values(groups), ...Object.values(frames)].map(item => item.parent));
  // Source id is the total order. A source exists once, as a group or a frame.
  return sources.sort((a, b) => compareId(a.source, b.source))
    .map(source => ({ ...source, hasChild: parents.has(source.source) }));
}

type LinkEnd = Omit<WrapEnd, 'way'>;

/** Allocate wrap-only link IDs. Drawn links keep their existing IDs and order. */
function wrapLinkIds(model: LayoutModel): string[] {
  const ends = new Map<number, { layer: LayoutLink['layer']; ports: string[] }>();
  for (const link of model.links) {
    const record = ends.get(link.sourceIndex) ?? { layer: link.layer, ports: [] };
    const { from, to } = link.attachments!;
    record.ports.push(JSON.stringify([portId(from), portId(to)]));
    ends.set(link.sourceIndex, record);
  }
  const sources = model.document.links.map((link, index) => {
    const entry = ends.get(index);
    const meta = Object.entries(link.meta ?? {}).sort(([a], [b]) => compareId(a, b));
    const key = JSON.stringify([entry?.layer, link.class, entry?.ports.sort(compareId), link.label, link.route, link.weight, meta]);
    return { link, index, key };
  });
  // Source index is the last key only when the links have equal content for the same endpoint ID (R3).
  sources.sort((a, b) => compareId(a.key, b.key) || a.index - b.index);
  const ids = linkIds({ links: sources.map(source => source.link) });
  const bySource: string[] = [];
  sources.forEach((source, i) => { bySource[source.index] = ids[i]!; });
  return bySource;
}

function indexEnds(model: LayoutModel) {
  const groups = new Map<string, LinkEnd[]>();
  const portLinks = new Map<string, Set<string>>();
  const sourceIds = wrapLinkIds(model), linkOwnerIds = new Map<string, string>();
  const sides = new Map(Object.values(model.nodes).flatMap(node => node.ports.map(port => [portId(port.ref), port.side] as const)));
  for (const link of model.links) {
    const { from, to } = link.attachments!;
    const source = sourceIds[link.sourceIndex]!;
    // A group endpoint expands into several members of the same authored link.
    const owner = link.from.group === undefined && link.to.group === undefined
      ? source : source + '[' + from.node + '->' + to.node + ']';
    linkOwnerIds.set(link.id, owner);
    for (const [own, far] of [[from, to], [to, from]] as const) {
      const group = model.document.nodes[own.node]!.group, id = portId(own);
      const ends = groups.get(group) ?? [];
      ends.push({ link, own, far });
      groups.set(group, ends);
      const links = portLinks.get(id) ?? new Set<string>();
      links.add(owner);
      portLinks.set(id, links);
    }
  }
  const bundleOwnerIds = new Map(model.bundles.map(bundle =>
    [bundle.id, 'bundle:' + JSON.stringify(bundle.members.map(id => linkOwnerIds.get(id)!).sort(compareId))]));
  return { groups, portLinks, sides, linkOwnerIds, bundleOwnerIds };
}

function classify(model: LayoutModel, group: LayoutGroup, units: readonly string[][], ends: readonly LinkEnd[]): WrapEnd[] {
  const membership = new Map(units.flatMap((unit, i) => unit.map(node => [node, i] as const)));
  return ends.map(end => {
    const farUnit = membership.get(end.far.node);
    if (farUnit !== undefined) return { ...end, way: farUnit === membership.get(end.own.node) ? 'inside-unit' : 'between-units' };
    const far = model.groups[model.document.nodes[end.far.node]!.group]!;
    if (far.tier === group.tier || far.flank?.of === group.id) return { ...end, way: 'level' };
    return { ...end, way: far.tier! < group.tier! ? 'up' : 'down' };
  });
}

function dropsOf(ends: readonly WrapEnd[]): WrapEnd[] {
  return ends.filter(end => end.link.layer === 'routed' && (end.way === 'up' || end.way === 'down'));
}

function ownersOf(kind: 'group' | 'link' | 'port' | 'bundle', ids: Iterable<string>): Owner[] {
  return [...new Set(ids)].sort(compareId).map(id => ({ kind, id }));
}

function endFaceOwners(drops: readonly WrapEnd[], sides: ReturnType<typeof indexEnds>['sides']): Owner[] {
  const wrong: string[] = [];
  for (const { own, far, way } of drops) {
    const face = way === 'up' ? 'top' : 'bottom';
    const ownId = portId(own), farId = portId(far);
    const ownSide = sides.get(ownId), farSide = sides.get(farId);
    if (ownSide !== undefined && ownSide !== face) wrong.push(ownId);
    if (farSide !== undefined && farSide !== (face === 'top' ? 'bottom' : 'top')) wrong.push(farId);
  }
  return ownersOf('port', wrong);
}

function sharedPortOwners(drops: readonly WrapEnd[], portLinks: ReturnType<typeof indexEnds>['portLinks']): Owner[] {
  const ownLinks = new Map<string, Set<string>>();
  const shared = new Map<string, Set<string>>();
  for (const { link, own, far } of drops) {
    const ownId = portId(own), farId = portId(far);
    const links = ownLinks.get(ownId) ?? new Set<string>();
    links.add(link.id);
    ownLinks.set(ownId, links);
    if (links.size > 1) shared.set(ownId, portLinks.get(ownId)!);
    const farLinks = portLinks.get(farId)!;
    if (farLinks.size > 1) shared.set(farId, farLinks);
  }
  const seen = new Set<string>();
  const owners: Owner[] = [];
  for (const id of [...shared.keys()].sort(compareId)) {
    owners.push({ kind: 'port', id });
    for (const link of [...shared.get(id)!].sort(compareId)) if (!seen.has(link)) {
      owners.push({ kind: 'link', id: link });
      seen.add(link);
    }
  }
  return owners;
}

function decline(model: LayoutModel, source: WrapSource, readIndex: () => ReturnType<typeof indexEnds>): Decline | undefined {
  const sourceOwners: Owner[] = [{ kind: 'group', id: source.source }];
  if (source.cells.length !== 1 || source.hasChild) return { state: 'declined', reason: 'ranks', owners: sourceOwners };
  const group = model.groups[source.cells[0]!]!;
  const units = wrapUnits(model, group);
  if (units.length < 2) return { state: 'declined', reason: 'one-unit', owners: sourceOwners };
  const index = readIndex();
  const linkOwners = (ends: readonly WrapEnd[]): Owner[] => ownersOf('link', ends.map(end => index.linkOwnerIds.get(end.link.id)!));
  const ends = classify(model, group, units, index.groups.get(group.id) ?? []);
  const outsideUnit = ends.filter(end => end.way !== 'inside-unit');
  const overlay = outsideUnit.filter(end => end.link.layer === 'overlay');
  const drops = dropsOf(outsideUnit);
  // Section 10 in order. Links inside a unit are neither between units nor drops.
  const rules: readonly [WrapDecline, () => Owner[]][] = [
    ['link-inside', () => linkOwners(ends.filter(end => (end.way === 'between-units' || end.own.node === end.far.node) && end.link.layer === 'routed'))],
    ['same-tier-link', () => linkOwners(ends.filter(end => end.way === 'level' && end.link.layer === 'routed'))],
    ['end-face', () => endFaceOwners(drops, index.sides)],
    ['shared-port', () => sharedPortOwners(drops, index.portLinks)],
    ['group-link', () => linkOwners(drops.filter(end => end.link.groupLink !== undefined))],
    ['overlay-option-off', () => model.document.layout?.overlayOverBodies === true ? [] : linkOwners(overlay)],
    ['bundle-order', () => {
      if (!drops.some(end => end.link.bundle !== undefined)) return [];
      const faults = bundleOrderConflicts(model, wrapDropsOf(model, group.id));
      return [...ownersOf('port', faults.flatMap(item => item.ports)),
        ...ownersOf('bundle', faults.flatMap(item => item.bundles.map(id => index.bundleOwnerIds.get(id)!)))];
    }],
  ];
  for (const [reason, readOwners] of rules) {
    const owners = readOwners();
    if (owners.length > 0) return { state: 'declined', reason, owners };
  }
  return undefined;
}

/** Stage 1 decides eligibility before the command's refusal or spent bit takes effect. */
function requestsOf(model: LayoutModel, budget: boolean): WrapRequest[] {
  let index: ReturnType<typeof indexEnds> | undefined;
  return wrapSources(model).map(source => {
    const { source: id, requested, cells } = source;
    const request = { source: id, requested, cells };
    if (requested === 1) return { ...request, state: 'one-line', why: 'key' };
    if (requested === 'auto' && !budget) return { ...request, state: 'one-line', why: 'no-budget' };
    const result = decline(model, source, () => index ??= indexEnds(model));
    if (result !== undefined) return { ...request, ...result };
    const group = cells[0]!, units = wrapUnits(model, model.groups[group]!);
    return { ...request, state: 'wrap', group, lines: requested === 'auto' ? 0 : Math.min(units.length, requested), units };
  });
}

function inputFault(model: LayoutModel, input: WrapInput, requests: readonly WrapRequest[], allowUnusedSpent: boolean, allowTest: boolean): string | undefined {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) return 'expected a record';
  if (Object.keys(input).some(key => key !== 'refused' && key !== 'spent' && key !== 'budget' && key !== 'auto')) return 'unknown field';
  if (Object.hasOwn(input, 'budget') && (input.budget !== true || !requests.some(request => request.requested === 'auto'))) {
    return 'budget must be true and name a sheet with lines: auto';
  }
  const eligible = new Set(requests.filter(request => request.state === 'wrap').map(request => request.source));
  const sources = new Set(requests.map(request => request.source));
  const auto = input.auto;
  const automatic = new Map(requests.filter(request => request.requested === 'auto').map(request => [request.source, request]));
  if (Object.hasOwn(input, 'auto')) {
    if (input.budget !== true || !auto || Array.isArray(auto) || !Number.isFinite(auto.limit) || auto.limit <= 0
      || Object.keys(auto).some(key => !['limit', 'allowances', 'choices', 'fits', 'basis', 'staggerTrial'].includes(key))) return 'invalid auto budget';
    if (Object.hasOwn(auto, 'staggerTrial') && auto.staggerTrial !== true) return 'invalid auto stagger trial';
    if (Object.hasOwn(auto, 'fits') && (auto.fits !== true || auto.allowances !== undefined || auto.choices !== undefined)) return 'invalid auto fits record';
    if (Object.hasOwn(auto, 'allowances')) {
      if (!auto.allowances || typeof auto.allowances !== 'object' || Array.isArray(auto.allowances)) return 'invalid auto allowances';
      for (const [source, value] of Object.entries(auto.allowances)) {
        if (!automatic.has(source) || !Number.isFinite(value) || value < 0) return 'invalid auto allowance for ' + source;
      }
    }
    const allowanceFault = autoAllowanceFault(model, auto);
    if (allowanceFault !== undefined) return allowanceFault;
    if (Object.hasOwn(auto, 'choices')) {
      if (!Array.isArray(auto.choices) || !auto.choices.length) return 'invalid auto choices';
      let prior: string | undefined;
      for (const choice of auto.choices) {
        const request = automatic.get(choice?.source), allowance = auto.allowances?.[choice?.source];
        if (request?.state !== 'wrap' || !Object.hasOwn(auto.allowances ?? {}, choice.source) || allowance === undefined
          || choice.lines === 1 || request.units.length > AUTO_WRAP_UNIT_CAP
          || (prior !== undefined && compareId(prior, choice.source) >= 0)) return 'unexpected or duplicate auto count for ' + choice?.source;
        const fault = autoWrapChoiceFault(model, request, choice, allowance);
        if (fault !== undefined) return fault;
        prior = choice.source;
      }
    }
  }
  for (const [source] of automatic) if (!Object.hasOwn(auto?.allowances ?? {}, source)) eligible.delete(source);
  if (Object.hasOwn(input, 'refused')) {
    if (!Array.isArray(input.refused) || input.refused.length === 0) return 'refused must be a nonempty list';
    let previous: string | undefined;
    for (const entry of input.refused) {
      if (entry === null || typeof entry !== 'object' || Object.keys(entry).some(key => !['source', 'refusal', 'text', 'proof'].includes(key))
        || typeof entry.source !== 'string' || typeof entry.text !== 'string' || entry.text.length === 0
        || typeof entry.refusal !== 'string') return 'malformed refusal';
      if (previous !== undefined && compareId(previous, entry.source) >= 0) return 'refusals must be unique and in source order at ' + entry.source;
      if (!sources.has(entry.source)) return 'the refusal names unkeyed source ' + entry.source;
      if (auto?.choices?.some(choice => choice.source === entry.source)) return 'auto source is placed and refused: ' + entry.source;
      if (!eligible.delete(entry.source)) return 'source ' + entry.source + ' cannot wrap';
      const request = requests.find(item => item.source === entry.source);
      const group = request?.state === 'wrap' ? request.group : undefined;
      const proof = entry.proof;
      if (proof?.allCounts !== undefined) {
        const { allCounts, ...claim } = proof, allowance = auto?.allowances?.[entry.source];
        if (request?.state !== 'wrap' || request.requested !== 'auto' || allCounts.lines !== 1 || allowance === undefined) {
          return 'invalid all-count refusal for ' + entry.source;
        }
        const fault = autoWrapChoiceFault(model, request, allCounts, allowance, true);
        const probes = allCounts.probes.slice(1), first = probes[0];
        if (fault !== undefined || first === undefined || !('failure' in first) || !equal(claim, first.failure)
          || probes.some(probe => 'seats' in probe)) return fault ?? 'not every count refused for ' + entry.source;
      }
      if (request?.state === 'wrap' && request.requested === 'auto' && proof?.measurement !== undefined) {
        const fault = failedAutoSelectionFault(model, request, proof.measurement, auto?.allowances?.[entry.source]);
        if (fault !== undefined) return 'source ' + entry.source + ': ' + fault;
      }
      if (entry.refusal === 'bands' || (entry.refusal === 'test' && allowTest)) {
        if (proof !== undefined) return 'source ' + entry.source + ' has unexpected proof for ' + entry.refusal;
      } else if (proof?.allCounts !== undefined) {
        if (proof.kind !== entry.refusal || entry.text !== wrapRefusalText(proof)) return 'invalid all-count refusal text for ' + entry.source;
      } else if (proof?.kind === 'no-gain') {
        const allowance = auto?.allowances?.[entry.source];
        const why = 'source ' + entry.source + ' cannot raise refusal no-gain';
        if (entry.refusal !== 'no-gain' || request?.state !== 'wrap' || request.requested !== 'auto' || allowance === undefined
          || proof.choice?.lines !== 1 || entry.text !== wrapRefusalText(proof)) return why;
        const fault = autoWrapChoiceFault(model, request, proof.choice, allowance);
        if (fault !== undefined) return why + ': ' + fault;
      } else if (group === undefined || proof === null || typeof proof !== 'object' || proof.kind !== entry.refusal
        || !wrapProofHolds(auto === undefined ? model : { ...model, wrapInput: input }, group, proof)
        || entry.text !== wrapRefusalText(proof)) {
        return 'source ' + entry.source + ' cannot raise refusal ' + entry.refusal + ' with those owners';
      }
      previous = entry.source;
    }
  }
  if (Object.hasOwn(input, 'spent') && (input.spent !== true || (!allowUnusedSpent && !eligible.size))) {
    return 'spent must be true and stop at least one wrap';
  }
  if (!allowUnusedSpent && !Object.keys(input).length) return 'empty input';
  return undefined;
}

export function wrapInputFault(model: LayoutModel, input: WrapInput | undefined = model.wrapInput): string | undefined {
  if (input === undefined) return undefined;
  // Only an auto request reads a budget-only record. Other inputs must prove source eligibility.
  if (input?.budget === true && Object.keys(input).length === 1 && hasAutoWrap(model.document)) return undefined;
  const fault = inputFault(model, input, requestsOf(model, input?.budget === true), false, acceptsTestWrapRefusals(model));
  if (fault !== undefined) return fault;
  if (input.auto?.fits === true && !autoFirstFitHolds(model, input.auto.limit)) {
    return 'auto fits requires a published canvas within the budget';
  }
  if (stageReached(model.stage, 'sides-two')) for (const request of model.wrapRequests ?? []) {
    if (request.state === 'wrap' && request.requested === 'auto'
      && !input.auto?.choices?.some(choice => choice.source === request.source && choice.lines === request.lines)) {
      return 'missing auto line count for ' + request.source;
    }
  }
  return undefined;
}

/** Stage 1 owns the requests. Read the attachments before any mesh bus rewrites them. */
export function planWraps(model: LayoutModel, input?: WrapInput, allowTest = false): void {
  const requests = requestsOf(model, input?.budget === true);
  if (input !== undefined) {
    const fault = inputFault(model, input, requests, true, allowTest);
    if (fault !== undefined) throw new Error('Invalid wrapInput: ' + fault);
  }
  if (!requests.length) return;
  const refused = new Map(input?.refused?.map(entry => [entry.source, entry]));
  const distinctOwners = new Set<string>();
  if (requests.some(request => request.state === 'declined' && request.reason === 'link-inside')) {
    const { linkOwnerIds } = indexEnds(model);
    for (const link of model.links) if (link.layer === 'routed' && link.attachments!.from.node !== link.attachments!.to.node) {
      distinctOwners.add(linkOwnerIds.get(link.id)!);
    }
  }
  const auto = input?.auto, choices = new Map(auto?.choices?.map(choice => [choice.source, choice.lines]));
  for (const choice of auto?.choices ?? []) model.diagnostics.push(...autoCountNotes(choice));
  let spent = false;
  model.wrapRequests = requests.map(request => {
    const { source, requested, cells } = request;
    const owner: Owner[] = [{ kind: 'group', id: source }];
    if (requested === 'auto' && input?.budget === true) {
      const count = cells.length === 1 ? wrapUnits(model, model.groups[cells[0]!]!).length : 0;
      if (count > AUTO_WRAP_UNIT_CAP) {
        model.diagnostics.push({ stage: 'placement', severity: 'info', code: 'ROW_WRAP_AUTO_SIZE_CAPPED', owners: owner,
          message: source + ' keeps one line. The row has ' + count + ' units and the selector limit is ' + AUTO_WRAP_UNIT_CAP + '.' });
        return { source, requested, cells, state: 'one-line', why: 'auto-capped' };
      }
      if (!Object.hasOwn(auto?.allowances ?? {}, source)) return { source, requested, cells, state: 'one-line', why: auto?.fits ? 'fits' : 'budget-probe' };
    }
    if (request.state === 'one-line' && request.why === 'no-budget') {
      model.diagnostics.push({ stage: 'model', severity: 'info', code: 'ROW_WRAP_NO_BUDGET',
        owners: owner, message: source + ' keeps one line because the command has no width budget.' });
    }
    if (request.state === 'declined') {
      const names = request.owners.map(item => item.kind === 'port' ? portIdName(item.id) : 'id' in item ? item.id : item.node);
      const detail = request.reason === 'overlay-option-off' ? ' (layout.overlayOverBodies is off)'
        : request.reason === 'link-inside' && names.some(id => distinctOwners.has(id)) ? ' (use duos: to keep an inner link in one unit)' : '';
      model.diagnostics.push({ stage: 'model', severity: 'warning', code: 'ROW_WRAP_DECLINED', owners: request.owners,
        message: source + ' keeps one line. Reason ' + request.reason + detail + '. Owners ' + names.join(', ') + '.' });
    }
    if (request.state !== 'wrap') return request;
    const entry = refused.get(source);
    if (entry === undefined && input?.spent !== true) return requested === 'auto' ? { ...request, lines: choices.get(source) ?? 0 } : request;
    const reason = entry?.refusal ?? 'retries-spent';
    const proof = entry?.proof;
    if (proof?.kind === 'no-gain') model.diagnostics.push(...autoCountNotes(proof.choice));
    if (proof?.kind === 'stem-shape') {
      owner.push({ kind: 'link', id: proof.link }, ...ownersOf('port', [proof.own, proof.far]));
      if (proof.witness.shape === 'foreign-lane') owner.push({ kind: 'link', id: proof.witness.link });
    }
    if (proof?.kind === 'bundle-bent' && proof.why === 'plain-path') {
      owner.push({ kind: 'link', id: proof.link });
    }
    if (proof?.kind === 'stem-blocked' && proof.blocker.kind === 'node-label') {
      owner.push({ kind: 'link', id: proof.link }, { kind: 'node', id: proof.blocker.id });
    }
    if (proof?.kind === 'stem-pair' && !('preflight' in proof)) {
      owner.push({ kind: 'node', id: proof.node }, ...ownersOf('link', [proof.top, proof.bottom]));
    }
    if (proof !== undefined && 'preflight' in proof) {
      const ends = proof.kind === 'stem-blocked' ? [proof.preflight.end] : proof.preflight.ends;
      owner.push(...[...new Set(ends.map(end => end.node))].sort(compareId).map(id => ({ kind: 'node' as const, id })),
        ...ownersOf('port', ends.map(end => end.port)),
        ...ownersOf('link', ends.map(end => end.link)));
    }
    if (proof?.kind === 'overlay-beyond-bar') owner.push(...ownersOf('group', proof.crossings.map(item => item.bar)),
      ...ownersOf('link', proof.crossings.map(item => item.link)));
    if (proof?.kind === 'bundle-order') owner.push(...ownersOf('port', proof.ports), ...ownersOf('bundle', proof.bundles));
    if (proof?.kind === 'overlay-crossed') owner.push(...ownersOf('link', proof.links));
    if (proof?.kind === 'overlay-pill') owner.push({ kind: 'link', id: proof.link }, { kind: 'port', id: proof.port });
    if (proof?.kind === 'label-side') owner.push(...[proof.link, ...proof.blockers].map(id => ({ kind: 'link' as const, id })));
    if (proof?.kind === 'bundle-bent') {
      owner.push({ kind: 'bundle', id: proof.bundle }, { kind: 'port', id: proof.port });
      if (proof.why === 'bar-neighbour') owner.push({ kind: 'link', id: proof.displaced.link }, { kind: 'port', id: proof.displaced.port });
    }
    model.diagnostics.push({ stage: 'model', severity: 'warning', code: 'ROW_WRAP_REFUSED', owners: owner,
      message: source + ' keeps one line. Refusal ' + reason + (entry === undefined ? '.' : '. ' + entry.text) });
    if (entry !== undefined) return { source, requested, cells, state: 'refused', refusal: entry.refusal, text: entry.text };
    spent = true;
    return { source, requested, cells, state: 'one-line', why: 'spent' };
  });
  const held: WrapInput = {
    ...(input?.budget === true ? { budget: true } : {}),
    ...(input?.refused !== undefined ? { refused: input.refused.map(entry => ({ ...entry })) } : {}),
    ...(spent ? { spent: true } : {}),
    ...(auto === undefined ? {} : { auto }),
  };
  if (Object.keys(held).length) model.wrapInput = held;
  if (held.refused?.some(entry => entry.refusal === 'test')) markTestWrapRefusals(model);
}
