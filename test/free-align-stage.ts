import type { LayoutSearch } from '../src/auto/ranking.js';

/** The search as it stood before free alignment, for tests of an earlier stage: when the pass
 * moved the leader, that leader is the first alternative (as the end correction never saw it,
 * it carries no outer end). Otherwise the search itself. */
export function beforeFreeAlign(r: LayoutSearch): LayoutSearch {
  if (!r.recommended.revisions?.includes('free-align')) return r;
  const [leader, ...rest] = r.alternatives;
  return { ...r, recommended: leader!, alternatives: rest };
}
