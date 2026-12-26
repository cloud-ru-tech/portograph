import type { Endpoint, InputDocument } from './schema.js';

/** The owner ID, optionally followed by the port name and its ordinal. `#1` is omitted. */
export function endpointText(end: Endpoint): string {
  const owner = 'group' in end ? end.group : end.node;
  if (end.port === undefined) return owner;
  return (end.ordinal ?? 1) === 1 ? `${owner}.${end.port}` : `${owner}.${end.port}#${end.ordinal}`;
}

/**
 * The key of each link, in input order. A link with an `id` uses it.
 * A link without an `id` gets the derived link id `<from>~<to>`.
 * The second and later links with the same derived id get `@2`, `@3`, ...
 */
export function linkIds(doc: InputDocument): string[] {
  const seen = new Map<string, number>();
  return doc.links.map(link => {
    if (link.id !== undefined) return link.id;
    const base = `${endpointText(link.from)}~${endpointText(link.to)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return n === 1 ? base : `${base}@${n}`;
  });
}

/** The key of the link at `index` in `doc.links`. */
export function linkId(doc: InputDocument, index: number): string {
  const id = linkIds(doc)[index];
  if (id === undefined) throw new RangeError(`No link at index ${index}`);
  return id;
}
