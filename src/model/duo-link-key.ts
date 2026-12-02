import type { Endpoint, NormalisedDocument, NormalisedLink, PortRef } from './document.js';
import { bindingIdBase } from './link-ids.js';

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

function sourceCohorts(links: readonly NormalisedLink[]): Iterable<number[]> {
  const cohorts = new Map<string, number[]>();
  for (const [index, link] of links.entries()) {
    if (link.id !== undefined) continue;
    const key = JSON.stringify(duoSourceKey(link));
    const cohort = cohorts.get(key);
    if (cohort === undefined) cohorts.set(key, [index]); else cohort.push(index);
  }
  return cohorts.values();
}

/** Input is in authored link order, not the parser's weight-sensitive allocation order. */
export function recordDuoOccurrences(links: readonly NormalisedLink[]): void {
  for (const cohort of sourceCohorts(links)) if (cohort.length > 1) {
    cohort.forEach((source, index) => { links[source]!.duoOccurrence = index + 1; });
  }
}

/** Validate the saved witness without assigning occurrences from the saved link array. */
export function validateDuoOccurrences({ duos, links }: NormalisedDocument): void {
  const refuse = (index: number, reason: string): never => {
    throw new Error(`Invalid duo occurrence at document.links[${index}] for ${bindingIdBase(links[index]!)}: ${reason}`);
  };
  for (const [index, link] of links.entries()) {
    if (Object.hasOwn(link, 'duoOccurrence') && (duos === undefined || link.id !== undefined)) {
      refuse(index, 'this source cannot carry an occurrence');
    }
  }
  if (duos === undefined) return;
  for (const cohort of sourceCohorts(links)) {
    if (cohort.length === 1) {
      const index = cohort[0]!;
      if (Object.hasOwn(links[index]!, 'duoOccurrence')) refuse(index, 'a singleton cannot carry an occurrence');
      continue;
    }
    const seen = new Set<number>();
    for (const index of cohort) {
      const value = links[index]!.duoOccurrence;
      if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > cohort.length) {
        refuse(index, `expected a number that is an integer from 1 through ${cohort.length}`);
      } else {
        if (seen.has(value)) refuse(index, `occurrence ${value} is repeated`);
        seen.add(value);
      }
    }
  }
}
