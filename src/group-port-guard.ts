import type { InputDocument } from './schema.js';

export const GROUP_PORTS_UNSUPPORTED = 'GROUP_PORTS_UNSUPPORTED';
export const groupPortsUnsupported = 'Layout does not support group ports yet';

/** Temporary guard until a layout can place named terminals on a frame. */
export function unsupportedGroupPortPath(doc: InputDocument): string | undefined {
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
