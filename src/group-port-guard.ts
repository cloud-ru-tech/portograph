import type { BindingDocument } from './drawio-binding.js';
import type { ResolvedLayout } from './layout-file/types.js';
import { fail, InputError } from './validation.js';

export const HAND_GROUP_PORTS_UNSUPPORTED = 'group-ports-unsupported';
export const groupPortsUnsupported = 'Layout does not support group ports yet';

type GroupPortInput = Pick<BindingDocument, 'groups' | 'links'>;

/** The first path of `doc` that a stage without group ports cannot read, or `undefined`. */
export function unsupportedGroupPortPath(doc: GroupPortInput, layout?: Pick<ResolvedLayout, 'ports'>): string | undefined {
  for (const [id, group] of Object.entries(doc.groups)) {
    if (group.ports?.length) return `$.groups.${id}.ports`;
  }
  // A programmatic document can name a port it did not declare. Refuse that end too.
  for (const [index, link] of doc.links.entries()) {
    for (const side of ['from', 'to'] as const) {
      const end = link[side];
      if ('group' in end && end.port !== undefined) return `$.links[${index}].${side}`;
    }
  }
  // A resolved hand layout can outlive an edit to its topology.
  for (const slot of layout?.ports ?? []) if (slot.group !== undefined) return `$.ports.${slot.group}`;
  return undefined;
}

/** Temporary guard of the hand path, until its geometry can place a named port on a frame. */
export function requireSupportedGroupPorts(doc: GroupPortInput | undefined, code: string,
  layout?: Pick<ResolvedLayout, 'ports'>): void {
  const path = doc && unsupportedGroupPortPath(doc, layout);
  if (path !== undefined) fail(path, groupPortsUnsupported, code);
}

export const handGroupPortDiagnostic = (error: unknown): string | undefined =>
  error instanceof InputError && error.code === HAND_GROUP_PORTS_UNSUPPORTED ? `error ${error.code} ${error.message}` : undefined;
