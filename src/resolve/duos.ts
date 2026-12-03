import { duoPassFault, duoWitnessFault } from '../layout/read/duo-strip-witness.js';
import type { PortRef } from '../model/document.js';
import { checkedOrder, equal } from '../model/json-equality.js';
import { bindingIdBase } from '../model/link-ids.js';
import type { DuoDecline, LayoutDuo, LayoutDuos, LayoutLink, LayoutModel } from '../model/layout.js';
import { compareId, portId } from '../layout/skeleton-graph.js';
import { duoLinksByIdentity } from './duo-links.js';

type Member = {
  identity: string;
  bindingId: string;
  link: LayoutLink;
  order: [number | undefined, number | undefined];
  wrongSide: boolean;
};

type DuoInput = {
  identity: Pick<LayoutDuo, 'left' | 'right' | 'label' | 'titleSide'>;
  members: Member[];
  split: boolean;
  innerFace: boolean;
  sharedPort?: boolean;
};

/** Read the concrete attachments before a mesh bus can move their ports. */
function duoInputs(model: LayoutModel, source: NonNullable<LayoutModel['document']['duos']>): Map<string, DuoInput> {
  const inputs = new Map<string, DuoInput>();
  const ends = new Map<string, { duo: DuoInput; index: 0 | 1 }>();
  const ports = new Map<string, LayoutModel['nodes'][string]['ports'][number]>();
  for (const id of source.order) {
    const { nodes: [left, right], label, titleSide } = source.byId[id]!;
    const input: DuoInput = {
      identity: { left, right, ...(label === undefined ? {} : { label }), ...(titleSide === undefined ? {} : { titleSide }) },
      split: model.document.nodes[left]!.group !== model.document.nodes[right]!.group,
      members: [], innerFace: false,
    };
    inputs.set(id, input);
    ends.set(left, { duo: input, index: 0 });
    ends.set(right, { duo: input, index: 1 });
    for (const node of [left, right]) for (const port of model.nodes[node]!.ports) ports.set(portId(port.ref), port);
  }
  const facing = ['right', 'left'] as const;
  const identities = new Map([...duoLinksByIdentity(model)].map(([id, link]) => [link, id]));
  const duoPorts = new Set<string>();
  const readPort = (ref: PortRef) => ports.get(portId(ref))!;
  const seen = new Map<string, string>();
  const shared = new Set<string>();
  for (const link of model.links) {
    const { from, to } = link.attachments!;
    for (const ref of [from, to]) {
      if (!ends.has(ref.node)) continue;
      const key = portId(ref), previous = seen.get(key);
      if (previous !== undefined && previous !== link.id) shared.add(key);
      seen.set(key, link.id);
    }
    const a = ends.get(from.node), b = ends.get(to.node);
    if (a !== undefined && a.duo === b?.duo && a.index !== b.index) {
      const [left, right] = a.index === 0 ? [readPort(from), readPort(to)] : [readPort(to), readPort(from)];
      duoPorts.add(portId(from));
      duoPorts.add(portId(to));
      a.duo.members.push({ link, identity: identities.get(link)!, bindingId: bindingIdBase(model.document.links[link.sourceIndex]!),
        order: [left.authorOrder, right.authorOrder],
        wrongSide: (left.side !== undefined && left.side !== facing[0]) || (right.side !== undefined && right.side !== facing[1]) });
    } else {
      if (a !== undefined && readPort(from).side === facing[a.index]) a.duo.innerFace = true;
      if (b !== undefined && readPort(to).side === facing[b.index]) b.duo.innerFace = true;
    }
  }
  for (const [id, port] of ports) {
    const { duo, index } = ends.get(port.ref.node)!;
    if (port.side === facing[index] && !duoPorts.has(id)) duo.innerFace = true;
  }
  for (const input of inputs.values()) {
    input.sharedPort = input.members.some(({ link }) =>
      [link.attachments!.from, link.attachments!.to].some(ref => shared.has(portId(ref))));
  }
  return inputs;
}

const faces = [0, 1] as const;

/** Compare binding ids as text. Only expansion or a binding id collision needs another key. */
function compareMembers(a: Member, b: Member): number {
  // The stable identity separates directed members and parallel sources. If two bare links
  // differ only by weight, their authored occurrence is the last key (ticket 22, R3).
  return compareId(a.bindingId, b.bindingId) || compareId(a.identity, b.identity);
}

/** Two face orders disagree exactly when both order the same pair in strictly opposite ways. */
function authoredOrdersConflict(members: readonly Member[]): boolean {
  const common = members.filter(({ order }) => order[0] !== undefined && order[1] !== undefined);
  // Sort equal left orders by the right order. The last key is the link id.
  common.sort((a, b) => a.order[0]! - b.order[0]! || a.order[1]! - b.order[1]! || compareMembers(a, b));
  return common.some(({ order }, i) => i > 0 && common[i - 1]!.order[1]! > order[1]!);
}

type Check = (input: DuoInput, model: LayoutModel) => boolean;
const checks: readonly [DuoDecline, Check][] = [
  ['rank', input => input.split],
  ['route', (input, model) => input.members.some(({ link }) => {
    const route = model.document.links[link.sourceIndex]!.route;
    return route === 'bundle' || route === 'merge';
  })],
  ['side', input => input.members.some(member => member.wrongSide)],
  ['inner-face', input => input.innerFace],
  ['shared-port', input => input.sharedPort === true],
  ['order', input => authoredOrdersConflict(input.members)],
];

function hasAuthoredOrder(members: readonly Member[]): boolean {
  return members.some(({ order }) => order.some(value => value !== undefined));
}

/** Consume one ready link at a time. Both writer and reader use the same tie-break. */
function stackReader(members: readonly Member[]): () => string {
  const pending = [...members].sort(compareMembers);
  return () => {
    const floor = faces.map(face => pending.reduce((min, item) => Math.min(min, item.order[face] ?? Infinity), Infinity));
    const i = pending.findIndex(item => faces.every(face => item.order[face] === undefined || item.order[face] === floor[face]));
    if (i < 0) throw new Error('Duo stack has conflicting authored orders');
    return pending.splice(i, 1)[0]!.identity;
  };
}

function membership(input: DuoInput): Pick<LayoutDuo, 'left' | 'right' | 'label' | 'titleSide' | 'links'> {
  return { ...input.identity, links: input.members.map(member => member.identity).sort(compareId) };
}

/** Write every authored decision once. Downstream readers use only kept records. */
export function resolveDuos(model: LayoutModel): void {
  const source = model.document.duos;
  if (source === undefined) return;
  const records = new Map<string, LayoutDuo>();
  for (const [id, input] of duoInputs(model, source)) {
    const reason = checks.find(([, test]) => test(input, model))?.[0];
    const base = membership(input);
    if (reason !== undefined) {
      records.set(id, { ...base, state: 'declined', reason });
      model.diagnostics.push({ stage: 'model', severity: 'warning', code: 'DUO_DECLINED',
        message: `Duo ${id} is declined. Reason ${reason}.`, owners: [{ kind: 'duo', id }] });
    } else {
      const stack = hasAuthoredOrder(input.members)
        ? { kind: 'authored' as const, links: input.members.map(stackReader(input.members)) }
        : { kind: 'free' as const };
      records.set(id, { ...base, state: 'kept', stack });
    }
  }
  model.duos = { byId: Object.fromEntries(records), order: [...source.order] };
}

export function keptDuoEntries(model: LayoutModel): [string, Extract<LayoutDuo, { state: 'kept' }>][] {
  if (model.duos === undefined) return [];
  const refused = new Set(model.duoInput?.refused.map(entry => entry.id));
  return model.duos.order.flatMap(id => {
    const duo = model.duos!.byId[id]!;
    return duo.state === 'kept' && !refused.has(id) ? [[id, duo]] : [];
  });
}

export const keptDuos = (model: LayoutModel) => keptDuoEntries(model).map(([, duo]) => duo);

/** Shape and ownership of the command's refusal input. A diagnostic does not withdraw a seat. */
export function duoInputFault(model: LayoutModel): string | undefined {
  const input = model.duoInput;
  if (input === undefined) return undefined;
  if (input === null || typeof input !== 'object' || !Array.isArray(input.refused)) return 'expected a list of duo refusals';
  const guards = input.testStripGuards;
  if (guards !== undefined) {
    if (!Array.isArray(guards) || !guards.length || guards.some(id => typeof id !== 'string')) return 'unreadable test strip guards';
    if (guards.some((id, i) => i > 0 && guards[i - 1]! >= id)) return 'test strip guards are not sorted and unique';
    const stray = guards.find(id => model.duos?.byId[id]?.state !== 'kept');
    if (stray !== undefined) return `unexpected test strip guard for ${stray}`;
  }
  if (!input.refused.length && guards === undefined) return 'expected one or more duo refusals';
  const seen = new Set<string>();
  for (const entry of input.refused) {
    if (entry == null || typeof entry !== 'object' || typeof entry.id !== 'string' || !['seat', 'strip', 'pass'].includes(entry.reason) || typeof entry.text !== 'string' || !entry.text.length) return 'invalid duo refusal';
    const duo = model.duos?.byId[entry.id];
    if (duo?.state !== 'kept') return `unexpected duo refusal for ${entry.id}`;
    const fault = entry.reason === 'strip' ? duoWitnessFault(model, duo, entry) : entry.reason === 'pass' ? duoPassFault(model, duo, entry.link) : undefined;
    if (fault !== undefined) return `${entry.id}: ${fault}`;
    if (seen.has(entry.id)) return `duplicate duo refusal for ${entry.id}`;
    seen.add(entry.id);
  }
}

export function keptDuoLinkIds(model: LayoutModel): ReadonlySet<string> {
  const kept = keptDuos(model);
  if (kept.length === 0) return new Set();
  const links = duoLinksByIdentity(model);
  return new Set(kept.flatMap(duo => duo.links.map(id => links.get(id)!.id)));
}

function map(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function validStack(stack: unknown, members: readonly Member[]): boolean {
  if (!hasAuthoredOrder(members)) return equal(stack, { kind: 'free' });
  if (!map(stack) || Object.keys(stack).length !== 2 || stack.kind !== 'authored' || !Array.isArray(stack.links)
    || stack.links.length !== members.length) return false;
  const next = stackReader(members);
  return (stack.links as unknown[]).every(id => id === next());
}

/** Check the saved verdict against its premises. Never seat the stack again. */
function validateRecord(model: LayoutModel, id: string, value: unknown, input: DuoInput): void {
  const fault = (detail: string): never => { throw new Error(`Invalid model.duos record ${id}: ${detail}`); };
  if (!map(value)) return fault('expected a record');
  const { state, reason, stack, ...identity } = value;
  if (!equal(identity, membership(input))) return fault('members or title differ from the document');
  if (state !== 'declined' && state !== 'kept') return fault('invalid state');
  const decline = state === 'declined';
  for (const [name, test] of checks) {
    const claims = decline && reason === name;
    if (test(input, model) !== claims) return fault(`the ${name} premise contradicts the saved state or reason`);
    if (claims) {
      if (Object.hasOwn(value, 'stack')) return fault('a declined duo has no stack');
      return;
    }
  }
  if (decline || Object.hasOwn(value, 'reason')) return fault('invalid decline reason');
  if (!validStack(stack, input.members)) return fault('invalid stack order');
}

/** Match saved entries by id and give the rest of stage 1 the saved decision, not a new one. */
export function restoreDuos(model: LayoutModel, stored: LayoutDuos | undefined): void {
  const source = model.document.duos;
  if (source === undefined && stored === undefined) return;
  if (stored === undefined) throw new Error(`model.duos is missing record ${source!.order[0]}`);
  if (!map(stored) || Object.keys(stored).length !== 2 || !map(stored.byId)) throw new Error('Invalid model.duos: expected byId and order');
  const order = checkedOrder(stored.order, stored.byId, 'model.duos.order');
  for (const id of order) if (source === undefined || !Object.hasOwn(source.byId, id)) {
    throw new Error(`model.duos has unexpected record ${id}`);
  }
  if (source === undefined) throw new Error('Unexpected empty model.duos record');
  for (const id of source.order) if (!Object.hasOwn(stored.byId, id)) throw new Error(`model.duos is missing record ${id}`);
  for (const [i, id] of source.order.entries()) if (order[i] !== id) {
    throw new Error(`Invalid model.duos order at ${id}: differs from the authored order`);
  }
  for (const [id, input] of duoInputs(model, source)) validateRecord(model, id, stored.byId[id], input);
  model.duos = stored;
}
