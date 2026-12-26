import type { BindingDocument } from './drawio-binding.js';
import { fail } from './validation.js';

export const GROUP_PORTS_UNSUPPORTED = 'GROUP_PORTS_UNSUPPORTED';
export const HAND_GROUP_PORTS_UNSUPPORTED = 'group-ports-unsupported';
export const groupPortsUnsupported = 'Layout does not support group ports yet';

type GroupPortInput = Pick<BindingDocument, 'groups' | 'links'>;

/** Temporary guard until a layout can place named terminals on a frame. */
export function unsupportedGroupPortPath(doc: GroupPortInput): string | undefined {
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
  return undefined;
}

export function requireSupportedGroupPorts(doc: GroupPortInput | undefined, code = GROUP_PORTS_UNSUPPORTED): void {
  const path = doc && unsupportedGroupPortPath(doc);
  if (path !== undefined) fail(path, groupPortsUnsupported, code);
}
