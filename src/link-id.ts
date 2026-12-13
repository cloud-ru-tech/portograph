import type { Endpoint, InputDocument } from './schema.js';

/** The short text of a link end: `r1`, `r1.eth`, `r1.eth#2` or a group ID. `#1` is omitted. */
export function endpointText(end: Endpoint): string {
  if ('group' in end) return end.group;
  if (end.port === undefined) return end.node;
  return (end.ordinal ?? 1) === 1 ? `${end.node}.${end.port}` : `${end.node}.${end.port}#${end.ordinal}`;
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
