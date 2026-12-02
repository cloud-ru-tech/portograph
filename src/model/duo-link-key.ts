import type { Endpoint, NormalisedLink, PortRef } from './document.js';

/** Anonymous port numbers belong to the parser or to expansion, not to link identity. */
export function duoPortKey(ref: PortRef): readonly [string, string | null, number | null] {
  return ref.anonymous ? [ref.node, null, null] : [ref.node, ref.name, ref.ordinal];
}

const sourceEnd = (ref: Endpoint) => ref.group === undefined ? duoPortKey(ref) : [ref.group];

/** Directed source and authored content. The weight cannot move this key (duo design, Q2). */
export const duoSourceKey = (link: NormalisedLink) => [
  sourceEnd(link.from), sourceEnd(link.to), link.class, link.route, link.label,
  Object.entries(link.meta ?? {}).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0),
];

/** Input is in authored link order, not the parser's weight-sensitive allocation order. */
export function recordDuoOccurrences(links: readonly NormalisedLink[]): void {
  const cohorts = new Map<string, NormalisedLink[]>();
  for (const link of links) {
    if (link.id !== undefined) continue;
    const key = JSON.stringify(duoSourceKey(link));
    const cohort = cohorts.get(key);
    if (cohort === undefined) cohorts.set(key, [link]); else cohort.push(link);
  }
  for (const cohort of cohorts.values()) if (cohort.length > 1) {
    cohort.forEach((link, index) => { link.duoOccurrence = index + 1; });
  }
}
