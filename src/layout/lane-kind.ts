import type { Course, Lane } from '../model/layout.js';

/**
 * What a lane is, as a run (architecture ticket 15, phase 5): a full-band `transit` run, a `gap` run in a free column, or a `perimeter` run beyond every unit, or a `span` corridor of a spanning chord (architecture ticket 22), which is a reservation and no run.
 * The side lane of tickets 118 and 119 is the one-band case of a column-gap lane that serves a lateral port, so its stored kind `side` reads as `gap`; its id and
 * the layout JSON do not change. This module imports no layout code, so every reader of lanes can use it without a cycle.
 */
export const laneRunKind = (lane: Pick<Lane, 'kind'>): 'transit' | 'gap' | 'perimeter' | 'span' =>
  lane.kind === 'perimeter' ? 'perimeter' : lane.kind === 'gap' || lane.kind === 'side' ? 'gap' : lane.kind === 'span' ? 'span' : 'transit';

/** The id of the span corridor of a spanning chord in one sub-tier. A leaf, so the ledger can name a corridor without loading the span rules. */
export const spanLaneId = (link: string, tier: number): string => `span:${link}:${tier}`;

/** Whether a lane is a column-gap run: a gap lane of a course, or a side lane. */
export const isGapRun = (lane: Pick<Lane, 'kind'>): boolean => laneRunKind(lane) === 'gap';

/** The column-gap lane of a gap course (`course-gap.ts`): one lane, index 0. */
export const gapLaneId = (link: string): string => `gap-lane:${link}:0`;
/** The two stem lanes of a row bypass (`course-bypass.ts`): index 0 for the `from` end and 1 for the `to` end. */
export const bypassLaneId = (link: string, index: 0 | 1): string => `gap-lane:${link}:${index}`;
/** The perimeter lane of a course (`course-lanes.ts`). */
export const perimeterLaneId = (link: string): string => `perimeter:${link}`;

/**
 * The lane ids a course can own, from its record alone: a bypass owns its two stems, a perimeter course its perimeter lane, a gap course its one
 * column-gap lane, and an approach (`shared-port`) or a `u-turn` course none. The lane writers name their lanes with the functions above, and a
 * restore that reads a lane id against the ledger reads this.
 */
export function courseLaneIds(course: Pick<Course, 'link' | 'kind' | 'runs'>): string[] {
  if (course.kind === 'shared-port' || course.kind === 'u-turn') return [];
  if (course.kind === 'bypass') return [bypassLaneId(course.link, 0), bypassLaneId(course.link, 1)];
  // `isGapCourse` of `course-gap.ts`; every other lane course reserves a perimeter lane (`reserveCourseLanes` of `lanes.ts`).
  return course.runs.includes('gap') && !course.runs.includes('perimeter') ? [gapLaneId(course.link)] : [perimeterLaneId(course.link)];
}
