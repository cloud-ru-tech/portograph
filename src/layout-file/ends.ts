import { leavesInward, onFrame } from '../attachment.js';
import { endpointText, linkIds } from '../link-id.js';
import type { Endpoint, InputDocument } from '../schema.js';
import { fail } from '../validation.js';
import { portSlotOwner } from './types.js';
import type { AttachEnd, ResolvedLayout, Side } from './types.js';

export const opposite: Record<Side, Side> = { N: 'S', S: 'N', E: 'W', W: 'E' };

export const endIdentity = (end: Endpoint) => ('group' in end ? 'group:' : 'node:') + endpointText(end);
export const portPoint = (id: string, name: string, ordinal: number) => `${id}.${name}#${ordinal}`;
export const endpointPort = (end: Endpoint) => end.port === undefined ? undefined
  : portPoint('group' in end ? end.group : end.node, end.port, end.ordinal ?? 1);
export const endpointKey = (end: Endpoint, link: string, which: 'from' | 'to') => endpointPort(end) ?? `${link}:${which}`;

/** Use the topology parent chain even when an intermediate owner has no drawn box. */
export function within(input: InputDocument, frame: string, id: string): boolean {
  return leavesInward(frame, id, key => input.nodes[key]?.group ?? input.groups[key]?.parent);
}

/** The physical side locates the port. The exit tells which way a particular link leaves it. */
export function exitSide(input: InputDocument, end: Pick<AttachEnd, 'owner' | 'side'>, other: Pick<AttachEnd, 'owner'>): Side {
  return onFrame(end.owner) && within(input, end.owner.id, other.owner.id)
    ? opposite[end.side] : end.side;
}

/** A resolved layout can outlive an edit to the input. Check identities, including idle slots
 * and links with an explicit id (the id alone says nothing about either end). */
export function checkTopology(input: InputDocument, layout: ResolvedLayout): void {
  const stale = (path: string) => fail(path, 'Resolved layout does not match this topology. Check the layout file again.', 'layout-topology');
  const groups = new Set(layout.groups.map(g => g.id));
  for (const g of layout.groups) if (!input.groups[g.id] || input.groups[g.id]!.parent !== g.parent) stale(`$.groups.${g.id}`);
  for (const n of layout.nodes) if (!input.nodes[n.id] || input.nodes[n.id]!.group !== n.group) stale(`$.nodes.${n.id}`);
  const declared = new Set<string>();
  for (const [id, owner] of [...Object.entries(input.groups), ...Object.entries(input.nodes)]) {
    const occurrences = new Map<string, number>();
    for (const p of owner.ports ?? []) {
      const ordinal = (occurrences.get(p.name) ?? 0) + 1;
      occurrences.set(p.name, ordinal);
      declared.add(portPoint(id, p.name, ordinal));
    }
  }
  const slots = new Map<string, Side>();
  for (const slot of layout.ports ?? []) {
    const owner = portSlotOwner(slot);
    if (onFrame(owner) ? !groups.has(owner.id) : !input.nodes[owner.id]) stale(`$.ports.${owner.id}`);
    if (!slot.port) continue;
    if (slot.point !== portPoint(owner.id, slot.port.name, slot.port.ordinal) || !declared.delete(slot.point)) stale(`$.ports.${owner.id}`);
    slots.set(slot.point, slot.side);
  }
  for (const key of declared) stale(`$.ports.${key.split('.')[0]}`);
  const ids = linkIds(input), seen = new Set<string>();
  if (layout.links.length !== ids.length) stale('$.links');
  for (const l of layout.links) {
    const path = `$.links.${l.id}`;
    if (ids[l.index] !== l.id || seen.has(l.id)) stale(path);
    seen.add(l.id);
    for (const which of ['from', 'to'] as const) {
      const end = input.links[l.index]![which], point = endpointKey(end, l.id, which);
      const actual = l.route?.[which];
      if ('group' in end && (!groups.has(end.group) || (end.port !== undefined && !slots.has(point)))) stale(path);
      if (!actual) {
        if (l.ends?.[which] !== endIdentity(end)) stale(path);
      } else if (actual.point !== point || actual.owner.kind !== ('group' in end ? 'group' : 'node')
        || actual.owner.id !== ('group' in end ? end.group : end.node)
        || slots.has(point) !== !!actual.placed || (actual.placed && slots.get(point) !== actual.side)) stale(path);
    }
  }
}
