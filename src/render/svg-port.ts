export const SVG_BINDING_SCHEMA = '1';

/** Schema 1 port attributes, shared with the hand writer for sheets with group ports. */
export function svgPort(p: { id: string; owner: string; side: string; kind: string; active: boolean }) {
  return {
    'data-pg-kind': 'port', 'data-id': p.id, 'data-owner': p.owner, 'data-side': p.side, 'data-kind': p.kind,
    'data-active': String(p.active),
  };
}
