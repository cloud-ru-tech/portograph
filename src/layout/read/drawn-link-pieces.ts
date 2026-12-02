import { EPS } from '../../geometry/planar.js';
import type { Bundle, LayoutLink, PathSegment, Point } from '../../model/index.js';
import { authoredChord } from '../authored-junction.js';

/** Merge runs of a bundle that really contain this member, as collinear intervals to remove. */
function trunkIntervals(bundle: Bundle | undefined, link: LayoutLink): PathSegment[] {
  if (!bundle?.mergeRuns) return [];
  return bundle.mergeRuns.filter(run => run.members.includes(link.id)).flatMap(run => run.path.segments);
}

/**
 * A member of a counted merge run keeps the shared trunk in its logical path, but the trunk is
 * painted once by its bundle. Subtract exactly the covered collinear intervals, so the member's own
 * approach and departure still draw and nothing is emitted twice.
 */
function withoutTrunks(link: LayoutLink, trunks: readonly PathSegment[]): PathSegment[] {
  if (!trunks.length) return [...(link.path?.segments ?? [])];
  const result: PathSegment[] = [];
  for (const segment of link.path?.segments ?? []) {
    const vertical = Math.abs(segment.to.x - segment.from.x) <= EPS;
    const horizontal = Math.abs(segment.to.y - segment.from.y) <= EPS;
    const at = (point: Point): number => vertical ? point.y : point.x;
    const fixed = (point: Point): number => vertical ? point.x : point.y;
    const covers = (!vertical && !horizontal) ? [] : trunks.filter(trunk =>
      (vertical ? Math.abs(trunk.to.x - trunk.from.x) <= EPS : Math.abs(trunk.to.y - trunk.from.y) <= EPS)
      && Math.abs(fixed(trunk.from) - fixed(segment.from)) <= EPS)
      .map(trunk => [Math.min(at(trunk.from), at(trunk.to)), Math.max(at(trunk.from), at(trunk.to))] as const)
      .sort((a, b) => a[0] - b[0]);
    if (!covers.length) { result.push(segment); continue; }
    const forward = at(segment.to) >= at(segment.from);
    const low = Math.min(at(segment.from), at(segment.to)), high = Math.max(at(segment.from), at(segment.to));
    const point = (value: number): Point => vertical ? { x: fixed(segment.from), y: value } : { x: value, y: fixed(segment.from) };
    let cursor = low;
    const keep: [number, number][] = [];
    for (const [start, end] of covers) {
      if (start > cursor + EPS) keep.push([cursor, Math.min(start, high)]);
      cursor = Math.max(cursor, end);
      if (cursor >= high - EPS) break;
    }
    if (cursor < high - EPS) keep.push([cursor, high]);
    for (const [start, end] of keep) {
      if (end - start <= EPS) continue;
      result.push({ ...segment, from: point(forward ? start : end), to: point(forward ? end : start) });
    }
  }
  return result;
}

/** Links whose own paths are drawn. A mesh member draws only as part of its bus. */
export function paintsOwnLink(link: LayoutLink): boolean {
  return link.technique !== 'stub' && link.path !== undefined && link.meshBus === undefined;
}

/** One link's own visible pieces. Its shared merge trunk or authored stem is painted separately. */
export function paintedLinkSegments(link: LayoutLink, bundle: Bundle | undefined): readonly PathSegment[] {
  const branch = authoredChord(link);
  return branch === undefined ? withoutTrunks(link, trunkIntervals(bundle, link)) : [branch];
}

/** Each visible merge trunk once, in bundle and run order. */
export function paintedMergeRuns(
  bundles: readonly Bundle[],
  links: ReadonlyMap<string, LayoutLink>,
  accepts: (link: LayoutLink) => boolean,
): { bundle: Bundle; run: NonNullable<Bundle['mergeRuns']>[number]; members: LayoutLink[] }[] {
  return bundles.flatMap(bundle => (bundle.mergeRuns ?? []).flatMap(run => {
    const members = run.members.map(id => links.get(id)).filter((link): link is LayoutLink => link !== undefined);
    return members.some(accepts) ? [{ bundle, run, members }] : [];
  }));
}
