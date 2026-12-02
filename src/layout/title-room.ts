import type { AuthoredTitleSide, LayoutGroup, LayoutModel } from '../model/layout.js';
import type { GroupTitleSide } from '../model/document.js';
import { orderedFrameIds, orderedGroupIds } from '../model/model.js';
import { FONT_FAMILY, measureText, type TextMeasurement } from '../text/index.js';
import { GROUP_LABEL_LINK_CLEARANCE } from '../theme/geometry.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { isCantonFrame } from './read/canton.js';
import { automaticFrameTitleEdge } from './read/title-edge.js';

/** The group title type and the margins round it. `bands.ts` re-exports it; this leaf module lets `regions.ts` read it without an import cycle. */
export const GROUP_LABEL_GEOMETRY = {
  fontFamily: FONT_FAMILY,
  fontSize: 12,
  fontWeight: 700 as const,
  horizontalInset: 8,
  verticalInset: 4,
  bandExtra: 8,
  /** Shortest outward routing checkpoint stage 8 may use for an ordinary attachment. */
  routerStem: 15,
  /** G6 node clearance; stage 8 expands each node obstacle by this plus the two half strokes. */
  nodeClearance: 10,
  /** Keeps a required entry point strictly outside a stroke-aware obstacle, not on its boundary. */
  entryTolerance: 0.25,
} as const;

/** A group or frame title as stage 7f measures and draws it. */
export function measureTitle(label: string): TextMeasurement {
  return measureText(label, { fontSize: GROUP_LABEL_GEOMETRY.fontSize, weight: GROUP_LABEL_GEOMETRY.fontWeight });
}

/**
 * How far past a forbidden range a title's left edge is placed to be clear of it. `placeGroupTitles` (`bands.ts`) counts a blocker
 * within one tolerance of the title as meeting it, so clearing one costs two: at `high + PLACEMENT_EPS` the range is still a hit
 * (stress ticket 19 measured the difference of one tolerance on the Enterprise NTP sheet).
 */
export const LABEL_CLEARANCE_STEP = 2 * PLACEMENT_EPS;

/**
 * The width a title asks of the box that holds it: the measured title, on each side the larger of the horizontal inset and the title's
 * link-free margin (`GROUP_LABEL_LINK_CLEARANCE`; both are 8 px), and one clearance step beyond it. A lane stands on the box edge and the
 * margin is kept to it, so the side takes whichever of the two is wider and the two constants cannot drift apart; `placeGroupTitles`
 * refuses an x within one tolerance of a forbidden range: the step on each side is the room the refusal takes.
 */
export function titleRoom(label: string): number {
  return measureTitle(label).width + 2 * (Math.max(GROUP_LABEL_GEOMETRY.horizontalInset, GROUP_LABEL_LINK_CLEARANCE) + LABEL_CLEARANCE_STEP);
}

/**
 * The rank cell that holds a frame's label band: the frame's own cell on the sub-tier that is the
 * frame's extreme one on that edge, counting the cells of its child frames. The room is reserved in
 * that cell and nowhere else. `undefined` when a child frame holds the edge.
 */
export function frameHost(model: LayoutModel, frame: string, side: 'top' | 'bottom'): string | undefined {
  const frames = model.document.frames!;
  const tier = (cell: string): number => model.groups[cell]!.tier!;
  const all = orderedFrameIds(model.document).filter(id => id === frame || frames[id]!.parent === frame).flatMap(id => frames[id]!.cells);
  const extreme = (side === 'top' ? Math.min : Math.max)(...all.map(tier));
  return frames[frame]!.cells.find(cell => tier(cell) === extreme);
}

/**
 * The authored side wins when the frame can host it. A canton can use either side because the sub-tier holds its band.
 * For other frames, if no own cell holds the requested edge, record the refusal and use ADR-0011's automatic choice.
 * The automatic choice tries the edge with fewer routed ends, then the other edge. Neither edge may have a host.
 */
export function frameTitleChoice(model: LayoutModel, frame: string): {
  side: GroupTitleSide | undefined;
  host?: string;
  refused?: GroupTitleSide;
} {
  const requested = model.document.frames![frame]!.titleSide;
  const held = requested === undefined ? undefined : model.freeze?.titleSides?.find(title => title.group === frame);
  if (held !== undefined) return { side: held.side ?? undefined, ...(held.host === undefined ? {} : { host: held.host }),
    ...(held.refused === true ? { refused: requested! } : {}) };
  if (isCantonFrame(model, frame)) return { side: requested ?? automaticFrameTitleEdge(model, frame) };
  if (requested !== undefined) {
    const host = frameHost(model, frame, requested);
    if (host !== undefined) return { side: requested, host };
  }
  const automatic = automaticFrameTitleEdge(model, frame), other = automatic === 'top' ? 'bottom' : 'top';
  const preferred = frameHost(model, frame, automatic), host = preferred ?? frameHost(model, frame, other);
  const side = preferred !== undefined ? automatic : host !== undefined ? other : undefined;
  return { side, ...(host === undefined ? {} : { host }), ...(requested === undefined ? {} : { refused: requested }) };
}

function titleRequests(model: LayoutModel): { group: string; side: GroupTitleSide; frame: boolean }[] {
  const { document } = model;
  const groups = orderedGroupIds(document).map(id => [id, document.groups[id]!] as const);
  const frames = orderedFrameIds(document).map(id => [id, document.frames![id]!] as const);
  return [groups, frames].flatMap((entries, index) =>
    entries.flatMap(([group, item]) => item.label !== undefined && item.titleSide !== undefined
      ? [{ group, side: item.titleSide, frame: index === 1 }] : []));
}

/** Freeze the decision once the sides and the frame hosts are final. */
export function freezeTitleSides(model: LayoutModel): AuthoredTitleSide[] {
  return titleRequests(model).map(({ group, side, frame }) => {
    if (!frame) return { group, side };
    const choice = frameTitleChoice(model, group);
    return { group, side: choice.side ?? null, ...(choice.host === undefined ? {} : { host: choice.host }),
      ...(choice.refused === undefined ? {} : { refused: true }) };
  });
}

/** An earlier published layout already stores its side and host in the band. Keep that decision on restore. */
export function titleSidesFromBands(model: LayoutModel): AuthoredTitleSide[] {
  return titleRequests(model).map(({ group, side: requested }) => {
    const band = model.labelBands.find(item => item.group === group);
    return { group, side: band?.side ?? null, ...(band?.host === undefined ? {} : { host: band.host }),
      ...(band?.side === requested ? {} : { refused: true }) };
  });
}

/** Match records by group ID, then check the request and eligible hosts without a port vote. */
export function validateTitleSides(model: LayoutModel): void {
  const requests = titleRequests(model), records = model.freeze!.titleSides;
  if (!requests.length && records === undefined) return;
  if (!Array.isArray(records) || (!requests.length && !records.length)) throw new Error('Invalid frozen title side records');
  const requestedIds = new Set(requests.map(request => request.group));
  const byGroup = new Map<string, AuthoredTitleSide>();
  for (const record of records) {
    const group = record?.group;
    if (typeof group !== 'string') throw new Error('Invalid frozen title side group ID');
    if (!requestedIds.has(group)) throw new Error(`Unexpected frozen title side of ${group}`);
    if (byGroup.has(group)) throw new Error(`Duplicate frozen title side of ${group}`);
    byGroup.set(group, record);
  }
  for (const { group, side: requested, frame } of requests) {
    const record = byGroup.get(group);
    if (record === undefined) throw new Error(`Missing frozen title side of ${group}`);
    const fail = (): never => { throw new Error(`Invalid frozen title side of ${group}`); };
    if (requested !== 'top' && requested !== 'bottom') fail();
    const { side, host, refused } = record;
    if (!frame || isCantonFrame(model, group)) {
      if (side !== requested || host !== undefined || refused !== undefined) fail();
      continue;
    }
    const askedHost = frameHost(model, group, requested);
    if (askedHost !== undefined) {
      if (side !== requested || host !== askedHost || refused !== undefined) fail();
      continue;
    }
    if (refused !== true || side === requested) fail();
    if (side === null) {
      if (host !== undefined || frameHost(model, group, requested === 'top' ? 'bottom' : 'top') !== undefined) fail();
    } else if ((side !== 'top' && side !== 'bottom') || host === undefined || frameHost(model, group, side) !== host) fail();
  }
}

/**
 * The width floor a title sets on the box that holds it (snack-theme ticket 157; architecture-2 ticket 54): a free group's own title, and
 * the title of a frame on the rank cell that hosts it (`frameHost`, on the edge `frameTitleChoice` reads). Group sizing reads it (`contentBox`)
 * from stage 5 on, so 7a reserves its lanes beside a box that already holds the title, and 7f only places it: no stage widens a box for a
 * title. A cell that hosts no title and a group without nodes have no floor (0). A canton's floor is its union's (`contentBox`).
 */
export function ownTitleFloor(model: LayoutModel, group: LayoutGroup): number {
  if (group.nodes.length === 0) return 0;
  if (group.frame === undefined) {
    const label = model.document.groups[group.id]?.label;
    return label ? titleRoom(label) : 0;
  }
  const label = model.document.frames?.[group.frame]?.label;
  return label && frameTitleChoice(model, group.frame).host === group.id ? titleRoom(label) : 0;
}
