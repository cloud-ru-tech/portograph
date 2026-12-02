import { inPlacedWrap } from './read/lines.js';
import type { Rect } from '../model/geometry.js';
import type { LayoutGroup, LayoutLink, LayoutModel } from '../model/layout.js';
import { orderedNodeIds } from '../model/model.js';
import { EPS } from '../geometry/planar.js';
import { besideGap, frameColumns, overlayFreeGroups } from './columns.js';
import { groupShape } from './grid.js';
import { cellReach, deriveFrames, FRAME_TO_FRAME_GAP } from './frames.js';
import { chordsHold } from './frame-paths.js';
import { occupiedOverhang, selectAnchorTier } from './lanes.js';
import { holdsMove, holdsNodeMove } from './move-reservations.js';
import { rebuildNodeGeometry } from './node-geometry.js';
import { saveGroups } from './overlay-order.js';
import { sharedBlockers, straightChord } from './overlay-paths.js';
import { GROUP_PADDING, groupInsets } from './regions.js';
import { rowGap } from './sides-two.js';
import { moveGroup } from './skeleton-geometry.js';
import { bandGap, compareId } from './skeleton-graph.js';
import { PLACEMENT_EPS } from './tolerance.js';
import { chordDecision, CANVAS_GROWTH_SHARE, edge, rankShare, SLIDE_GROWTH, type AdoptedCopy, type Standing } from './decide.js';
import { nodeTier } from './read/tier.js';
import { memberRoom, standsInRootCanton } from './read/canton.js';
import { overlayCourse } from './courses.js';
import { tapVerdict } from './objective.js';
import { farEndRangeOutside } from './centre.js';
import { clampFarEndShift, nameFarEndClamp } from './seat-set.js';
import { linkVisible } from '../score/model.js';
import { liftSidesStand } from './lift.js';
import { paintedRect, paintReach, roomyGroups } from './read/chord-room.js';
import { linkStrokeWidth } from '../theme/geometry.js';
import type { Diagnostic } from '../model/layout.js';

/** The decision loop lives in `decide.ts`; these are re-exported for the callers and the tests that name them here. */
export { overlayCrossings, pickRankMove, spent, type AdoptedCopy, type RankMove } from './decide.js';

/** Read the feasible chord step candidates, nearest first and with the smaller coordinate first on a tie. */
export function chordStepCandidates(edges: readonly number[], at: number, ok: (x: number) => boolean): number[] {
  const byCoordinate: number[] = [];
  edges.forEach((x, index) => {
    if (Number.isFinite(x)) byCoordinate.push(index);
  });
  // Use the source index as the last key when coordinates coincide.
  byCoordinate.sort((a, b) => edges[a]! - edges[b]! || a - b);

  // An edge yields to any earlier source index within tolerance, even when that earlier edge cannot move.
  // The stack keeps increasing source indices in coordinate order. Each pop finds the nearest earlier
  // index to its right. The top after the pops is the nearest earlier index to the left of the current edge.
  const stack: number[] = [];
  const duplicate = new Uint8Array(edges.length);
  for (const index of byCoordinate) {
    const x = edges[index]!;
    let left = stack.at(-1);
    while (left !== undefined && left > index) {
      if (x - edges[left]! <= PLACEMENT_EPS) duplicate[left] = 1;
      stack.pop();
      left = stack.at(-1);
    }
    if (left !== undefined && x - edges[left]! <= PLACEMENT_EPS) duplicate[index] = 1;
    stack.push(index);
  }

  return edges.filter((x, index) => ok(x) && Math.abs(x - at) > PLACEMENT_EPS && Number.isFinite(x) && duplicate[index] === 0)
    .sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || a - b);
}

/** A straight overlay chord, by its two ends, with the width of the stroke the link is painted with. */
export interface Chord { from: { x: number; y: number }; to: { x: number; y: number }; stroke: number }
/** A shape a chord must clear: its rectangle, and whether it is a pill (a pill is painted with an outline). */
export interface ChordShape { rect: Rect; pill: boolean }

/** The overlay links the step reads. A member of a mesh bus is not a chord: it is neither straight nor bent (mesh-bus.md, section 4). */
const chordLinks = (model: LayoutModel): LayoutLink[] => model.links.filter(link => link.layer === 'overlay' && link.meshBus === undefined && link.attachments && !overlayCourse(model, link));

/**
 * The chords a group that takes room clears (field-2026-12 ticket 45, re-check 1): the chords the sheet draws, not those of a hidden overlay class
 * (`linkVisible`, the reader of the renderer). A hidden chord asks for no width. The trigger, the move and the settled check read this one list (R1).
 */
const drawnChords = (model: LayoutModel): LayoutLink[] => chordLinks(model).filter(link => linkVisible(model, link));

/** The groups that hold an end of a link. */
function linkedGroups(model: LayoutModel): Set<string> {
  const linked = new Set<string>();
  for (const link of model.links) if (link.attachments) for (const end of [link.attachments.from.node, link.attachments.to.node]) linked.add(model.document.nodes[end]!.group);
  return linked;
}

/**
 * The moves `dx` of a set of shapes that put one of them on a chord: open intervals.
 *
 * `painted` (field-2026-12 ticket 45, review 1): a shape is on a chord when the paint of the two meets, not only the bare rectangle and the
 * centre line. Each rectangle reaches out by `paintReach` on every side (`paintedRect`): the reach the scene counter of the score reads,
 * taken square at the corners, so a move outside the runs leaves the link at least that far from the shape and the counter does not count
 * it. The groups that take room read it, at the trigger and at the move; the other movers of the step keep the bare rectangle, as before
 * the ticket.
 */
export function bannedFor(chords: readonly Chord[], shapes: readonly ChordShape[], painted: boolean): { low: number; high: number }[] {
  return chords.flatMap(({ from, to, stroke }) => shapes.flatMap(({ rect, pill }) => {
    const shape = painted ? paintedRect(rect, paintReach(stroke, pill)) : rect;
    const top = shape.y + EPS, floor = shape.y + shape.height - EPS, dy = to.y - from.y;
    let t0 = 0, t1 = 1;
    if (Math.abs(dy) <= EPS) { if (from.y <= top || from.y >= floor) return []; }
    else {
      const a = (top - from.y) / dy, b = (floor - from.y) / dy;
      t0 = Math.max(0, Math.min(a, b)); t1 = Math.min(1, Math.max(a, b));
      if (t1 - t0 <= 0) return [];
    }
    const xs = [from.x + (to.x - from.x) * t0, from.x + (to.x - from.x) * t1];
    return [{ low: Math.min(...xs) - shape.x - shape.width, high: Math.max(...xs) - shape.x }];
  }));
}

/** Whether a mover stands on a chord where it is: a banned run of moves holds the move of 0. */
const standsOn = (banned: readonly { low: number; high: number }[]): boolean => banned.some(({ low, high }) => low < -PLACEMENT_EPS && high > PLACEMENT_EPS);

/** The shapes of a set of nodes a chord must clear: each body and each named pill. */
function shapesOfNodes(model: LayoutModel, ids: readonly string[]): ChordShape[] {
  return ids.flatMap(id => {
    const node = model.nodes[id]!;
    return [{ rect: node.bounds!, pill: false }, ...node.ports.flatMap(port => port.pill && port.ref.anonymous !== true ? [{ rect: port.pill.bounds, pill: true }] : [])];
  });
}

/** The chords that pass over `tier` and are straight without `skip`: the reservations a mover must not stand on. */
function chordsOverTier(model: LayoutModel, overlays: readonly LayoutLink[], tier: number, skip: ReadonlySet<string>): Chord[] {
  const bare = sharedBlockers(model, skip);
  return overlays.flatMap(link => {
    const ends = [nodeTier(model, link.attachments!.from.node), nodeTier(model, link.attachments!.to.node)];
    if (!(Math.min(...ends) < tier && tier < Math.max(...ends))) return [];
    const chord = straightChord(model, link, bare);
    return chord ? [{ ...chord, stroke: linkStrokeWidth(link) }] : [];
  });
}

export { roomyGroups };

/** Whether a group that takes room stands, body or named pill, within the paint of an overlay chord that is straight without it. One reader for the trigger and the move (R1). */
function standsInPaint(model: LayoutModel, overlays: readonly LayoutLink[], group: LayoutGroup): boolean {
  return group.tier !== undefined && standsOn(bannedFor(chordsOverTier(model, overlays, group.tier, new Set(group.nodes)), shapesOfNodes(model, group.nodes), true));
}

/**
 * Whether an overlay chord that is drawn straight (straight with every shape of the sheet in place) passes within the paint of a body or a
 * named pill of `group`: the defect the scene counters count, read for one group. The settle that follows a move of the step places the
 * hubs of the chords again, so a candidate of a group that takes room is asked this on its settled copy (`RoomMove.clear`).
 */
function touchesPaint(model: LayoutModel, overlays: readonly LayoutLink[], group: LayoutGroup): boolean {
  return group.tier !== undefined && standsOn(bannedFor(chordsOverTier(model, overlays, group.tier, new Set()), shapesOfNodes(model, group.nodes), true));
}

/**
 * The groups that ask for room in x on a placed model (field-2026-12 ticket 45): each group of `roomyGroups` that stands, body or named pill,
 * within the paint of an overlay chord that is straight without it (`standsInPaint`, the predicate of the move). A group with no link asks
 * too (review 1). It is the trigger of the room choice of the command (`roomChoice`, `pipeline/index.ts`), read on the sheet a run without
 * room publishes: empty, and the command runs no trial. Sorted by id.
 */
export function roomAsked(model: LayoutModel): string[] {
  const overlays = drawnChords(model);
  if (!overlays.length) return [];
  return [...roomyGroups(model)].filter(id => standsInPaint(model, overlays, model.groups[id]!)).sort(compareId);
}

/**
 * The candidates of a group that takes room in x (field-2026-12 ticket 45), in the order the step asks them: of `candidates` (nearest first),
 * every x where the group stands on none of the chords, then the others. `banned` holds the moves that put the group on a chord, as open
 * intervals of dx (`bannedFor`, painted). An x that clears every chord is asked before an x that clears some of them, so the next clear x is
 * tried when the judge refuses the nearest one (review 1).
 */
export function clearFirst(candidates: readonly number[], at: number, banned: readonly { low: number; high: number }[]): number[] {
  const stands = (x: number): boolean => banned.some(({ low, high }) => x - at > low + PLACEMENT_EPS && x - at < high - PLACEMENT_EPS);
  return [...candidates.filter(x => !stands(x)), ...candidates.filter(stands)];
}

/**
 * How many orders of the groups of one tier that take room the step tries (`roomOrders`, R4: a count). Two groups have 2 orders and three
 * have 6, so every order of up to three groups is tried.
 */
const ROOM_ORDERS = 6;

/**
 * The orders in which the groups of one tier that take room are allocated (field-2026-12 ticket 45, review 1, R3). `items` is in the
 * canonical order (left to right, then by id). Up to three items: every order. More: each of the first `ROOM_ORDERS` items leads once, and
 * the rest follow in the canonical order. The list reads the canonical order only, so it does not depend on the order the groups are
 * declared or enumerated in.
 */
export function roomOrders<T>(items: readonly T[]): T[][] {
  if (items.length > 3) return items.slice(0, ROOM_ORDERS).map(lead => [lead, ...items.filter(item => item !== lead)]);
  const orders = (rest: readonly T[]): T[][] => rest.length <= 1 ? [[...rest]] : rest.flatMap((lead, index) => orders([...rest.slice(0, index), ...rest.slice(index + 1)]).map(tail => [lead, ...tail]));
  return orders(items);
}

/**
 * A straight overlay chord between two tiers is a reservation for the tiers between them (ticket 77, Q64). Run in 7f, after the
 * growth and the close-up have settled the columns. A group or a node on a tier strictly between the two ends of a chord that stands
 * on it moves along its tier to the nearest x that clears the chord; the chords that count are the ones straight without the mover.
 *
 * A group moves whole, inside its tier: it keeps the band gap to the groups, columns and lanes, stays inside its canton (less the group
 * margin) when it is a member of one, and stays inside the box of the whole layout, so the canvas does not widen. A group with a routed
 * link keeps its place in the order of its tier, so the move creates no crossing among the links it holds. A node moves inside the
 * box of its group, in the row it stands in, keeping the row gap to its neighbours.
 *
 * Room in x (field-2026-12 ticket 45): in a run whose model holds the record `chordRoom`, a plain group with no routed link out
 * (`roomyGroups`) has neither of the two limits above. It is a mover on the anchor tier too, the box of the layout is no wall for it, and its
 * settled judge has no width bound. Its candidates start with the nearest x on each side where it stands on none of the chords
 * (`clearFirst`). The command decides whether a run takes room, on the published sheets of two runs (`roomChoice`, `pipeline/index.ts`).
 * Such a group never moves to an x that turns the recorded side of a lifted component (`liftSidesStand`).
 *
 * A candidate is kept only when both of these hold:
 * - on the geometry after the move: the move holds (`laneSidesHold`: a lane keeps its side, a frozen chord stays clear of every body), and
 *   against the geometry before it (`judges.chordCheap`) the overlay links are better by the unified order (fewer bent links, then fewer
 *   turns, then fewer crossings) with no body newly on a frozen chord;
 * - on a copy of the model that `follow` has run, which is what the pipeline does next (the replays of the regions, the grid and the
 *   labels, then a round of the growth and the close-up), against the copy of the model without the move (`judges.chordSettled`, a lower rank
 *   `judges.rankSettled`): both layers better by the same unified order, so a straight link bent is no veto and the net count of bent
 *   links decides (ticket 146), no column drift, no width past the cap, no new G6 pair, no port out of the order of its far ends (G5), no new residual, no
 *   label room a replay would still grow, and no separation shortfall.
 * A frame of several cells (ticket 80) is the column pass's unit: it slides whole, every cell by the same dx, inside the slack its column
 * states (`frameColumns`), inside the box of the layout, between the plain groups and the lanes of its sub-tiers, and a node of one of its
 * cells moves alone inside the cell box when the frame edge (`cellReach`) stays as it is. The same acceptance judges both, on the settled
 * copy, so a slide the column pass would undo is never kept. A frame of a canton stays.
 * Otherwise the mover goes back and the next candidate is tried. A mover that has moved in an earlier round (`history`) is left
 * where it stands, so the rounds converge. Returns whether anything stayed moved.
 * The step never reads the clock (ticket 141): its work is bounded by counts (CHORD_TRIALS, SETTLED_TRIALS, one move per mover, CANTON_ROUNDS rounds).
 */
export function stepOverChords(model: LayoutModel, follow: ((probe: LayoutModel) => unknown) | undefined, history: Set<string> = new Set(), out?: { adopted?: AdoptedCopy }): boolean {
  const anchor = selectAnchorTier(model);
  // A member of a mesh bus is not a chord: it is neither straight nor bent, and the step does not read it (mesh-bus.md, section 4).
  const overlays = chordLinks(model);
  if (anchor === undefined || !overlays.length) return false;
  const columns = frameColumns(model);
  // Room in x (field-2026-12 ticket 45): a plain group with no routed link out is a mover on every tier, the anchor tier too, and the box
  // of the layout is no wall for it. 7f runs after the anchor tier has placed the other tiers, so its move changes no reference of theirs.
  const roomy = model.chordRoom === undefined ? new Set<string>() : roomyGroups(model);  // The one predicate of the rule (R1).
  const movable = new Set([...overlayFreeGroups(model, anchor, true), ...roomy]), free = new Set([...overlayFreeGroups(model, anchor), ...roomy]);
  const tierOf = (node: string): number => nodeTier(model, node);
  const linked = linkedGroups(model);
  const gap = bandGap(model);
  const all = Object.values(model.groups).filter(group => group.bounds);
  const world = { low: Math.min(...all.map(group => group.bounds!.x)), high: Math.max(...all.map(group => group.bounds!.x + group.bounds!.width)) };
  const tiers = [...new Set(all.map(group => group.tier!))].sort((a, b) => a - b);
  let moved = false;
  // The one decision loop of 7f (ticket 13, phase 3): the generators below name the candidates, `decision.choose` tries and keeps them.
  const decision = chordDecision(model, follow, overlays, history);

  const shapesOf = (ids: readonly string[]): ChordShape[] => shapesOfNodes(model, ids);
  const chordsOver = (tier: number, skip: ReadonlySet<string>): Chord[] => chordsOverTier(model, overlays, tier, skip);
  // A group that takes room clears the drawn chords only (`drawnChords`).
  const drawn = drawnChords(model);
  const outward = (before: Rect, now: Rect): number => Math.max(0, before.x - now.x) + Math.max(0, now.x + now.width - (before.x + before.width));
  /** Whether a cell stands in a frame of a canton: only there may its frame edge move out (the decision covers member frames and cantons). */
  const mayGrow = (group: LayoutGroup, before: Rect, now: Rect): boolean => {
    const budget = edge(model), by = outward(before, now);
    if (!standsInRootCanton(model, group)) return Math.abs(now.x - before.x) <= PLACEMENT_EPS && Math.abs(now.width - before.width) <= PLACEMENT_EPS;
    return by <= Math.min(SLIDE_GROWTH, CANVAS_GROWTH_SHARE * budget.base - budget.grown) + PLACEMENT_EPS;
  };
  // A frame of several cells slides whole inside its column slack (ticket 80): every cell takes the same dx, so the frame box, the
  // cell boxes and the rows stay as they are, and the column pass has nothing of its own to redo. The frame keeps its place among
  // the groups of its sub-tiers (the run between its neighbours' walls), inside the slack its column states, inside the box of the
  // whole layout. A member frame of a canton slides inside the canton wall. A flank or a bar does not slide.
  const frames = model.document.frames ?? {};
  const cellsOf = (id: string): string[] => [...frames[id]!.cells, ...Object.keys(frames).filter(child => frames[child]!.parent === id).flatMap(cellsOf)];
  // The units: a top-level frame in its column, or a member frame of a canton inside the canton's wall (the member's cells only).
  const units = columns.flatMap(column => frames[column.id]?.kind === 'canton'
    ? Object.keys(frames).filter(id => frames[id]!.parent === column.id).map(id => ({ id, column, member: true }))
    : frames[column.id]?.parent === undefined ? [{ id: column.id, column, member: false }] : []);
  for (const { id, column, member } of units) {
    const key = `frame:${id}`;
    if (history.has(key)) continue;
    const ids = member ? cellsOf(id) : [...column.cells];
    const cells = ids.map(cell => model.groups[cell]!).filter(group => group.bounds && group.nodes.length > 0);
    if (cells.length < 2 || cells.length !== ids.length || cells.some(cell => movable.has(cell.id) || cell.flank || model.document.groups[cell.id]?.shape === 'bar')) continue;
    const span = { from: Math.min(...cells.map(cell => cell.tier!)), to: Math.max(...cells.map(cell => cell.tier!)) };
    const nodes = cells.flatMap(cell => cell.nodes), skip = new Set(nodes);
    const banned = cells.flatMap(cell => bannedFor(chordsOver(cell.tier!, skip), shapesOf(cell.nodes), false));
    if (!banned.some(({ low, high }) => low < -PLACEMENT_EPS && high > PLACEMENT_EPS)) continue;
    const derived = deriveFrames(model), box = derived?.find(item => item.id === id)?.box;
    if (derived === undefined || box === undefined) continue;
    // The run of dx the frame may take: its column, the box of the layout, then the walls of the plain groups and the lanes of its sub-tiers.
    const reaches = cells.map(cell => ({ cell, reach: occupiedOverhang(model, cell) }));
    // A member of a canton stays inside the canton's wall, less the group margin, and 2 * GROUP_PADDING from the members that share a sub-tier.
    const wall = member ? column.wall : undefined;
    if (member && wall === undefined) continue;
    // A member that reserved an aligned extent may already stand past the wall on it (architecture-2 ticket 31): `memberRoom`, the one reader
    // of the member wall, gives the room the member window of 7c and the inner column pass give it.
    const room = wall === undefined ? { low: column.x, high: column.x + column.width } : memberRoom(model, wall, box, ids, GROUP_PADDING);
    const roomLow = room.low, roomHigh = room.high;
    // A slide of a canton member may pass the wall: the canton is derived from its members and grows with it, and the close-up packs its
    // neighbours again. The growth is capped for one slide and for all of them together.
    const budget = edge(model);
    const grow = member ? Math.max(0, Math.min(SLIDE_GROWTH, CANVAS_GROWTH_SHARE * budget.base - budget.grown)) : 0;
    let low = Math.max(roomLow - grow - box.x, world.low - grow - Math.min(...reaches.map(({ cell, reach }) => cell.bounds!.x - reach.left)));
    let high = Math.min(roomHigh + grow - box.x - box.width, world.high + grow - Math.max(...reaches.map(({ cell, reach }) => cell.bounds!.x + cell.bounds!.width + reach.right)));
    const walls: { low: number; high: number }[] = [];
    for (const item of all) {
      if (item.frame !== undefined || item.tier! < span.from || item.tier! > span.to) continue;
      const one = occupiedOverhang(model, item);
      walls.push({ low: item.bounds!.x - one.left - gap - (box.x + box.width), high: item.bounds!.x + item.bounds!.width + one.right + gap - box.x });
    }
    for (const lane of model.lanes) {
      if (lane.tier < span.from || lane.tier > span.to || (lane.bounds.x < box.x + box.width && lane.bounds.x + lane.bounds.width > box.x)) continue;
      walls.push({ low: lane.bounds.x - (box.x + box.width), high: lane.bounds.x + lane.bounds.width - box.x });
    }
    if (member) {
      const mine = new Set(cells.map(cell => cell.tier));
      for (const other of derived) {
        if (other.id === id || frames[other.id]!.parent !== column.id || !cellsOf(other.id).some(cell => mine.has(model.groups[cell]!.tier))) continue;
        walls.push({ low: other.box.x - FRAME_TO_FRAME_GAP - (box.x + box.width), high: other.box.x + other.box.width + FRAME_TO_FRAME_GAP - box.x });
      }
    }
    // A wall that already holds the frame's place pins it; a frame keeps its place in the order of the tiers it spans.
    if (walls.some(wall => wall.low < -PLACEMENT_EPS && wall.high > PLACEMENT_EPS)) continue;
    low = Math.max(low, ...walls.filter(wall => wall.high <= PLACEMENT_EPS).map(wall => wall.high));
    high = Math.min(high, ...walls.filter(wall => wall.low >= -PLACEMENT_EPS).map(wall => wall.low));
    const candidates = chordStepCandidates(banned.flatMap(({ low: from, high: to }) => [from, to]), 0, dx => dx >= low - PLACEMENT_EPS && dx <= high + PLACEMENT_EPS);
    if (!candidates.length) continue;
    const undo = saveGroups(model, cells);
    let refusal: { group: LayoutGroup; bounds: Rect }[] | undefined;
    const at = cells[0]!.bounds!.x;
    const placed = decision.choose(key, candidates, 0, dx => { for (const cell of cells) moveGroup(model, cell, dx, 0); }, undo, nodes, dx => {
      const proposed = cells.map(group => ({ group, bounds: { ...group.bounds!, x: group.bounds!.x + dx } }));
      if (holdsMove(model, proposed, false)) return true;
      if (refusal === undefined && !chordsHold(model, proposed, false)) refusal = proposed;
      return false;
    });
    if (placed) {
      moved = true;
      const dx = cells[0]!.bounds!.x - at;
      budget.grown += Math.max(0, roomLow - (box.x + dx), box.x + dx + box.width - roomHigh);
    } else if (refusal !== undefined) chordsHold(model, refusal, true);
  }

  /** A cell of a frame that the whole-group step leaves to the column pass: its nodes move alone, inside the cell's slack (ticket 80). */
  const cellOfFrame = (group: LayoutGroup): boolean => group.frame !== undefined && !movable.has(group.id) && !group.flank
    && model.document.groups[group.id]?.shape !== 'bar' && !frames[group.frame]?.kind?.startsWith('canton');
  /** A lower rank cell (ticket 146): a rank cell that is not the first of its frame, in rank order. */
  const lowerRank = (group: LayoutGroup): boolean => group.frame !== undefined && cellOfFrame(group) && frames[group.frame]!.cells.indexOf(group.id) > 0;
  const same = (a: Rect | undefined, b: Rect | undefined): boolean => a !== undefined && b !== undefined && ['x', 'y', 'width', 'height'].every(k => Math.abs(a[k as keyof Rect] - b[k as keyof Rect]) <= PLACEMENT_EPS);
  /**
   * What a move of a lower rank cell may do to its frames (ticket 146), read on the frames as they stand before the move. Outside a canton every
   * frame box stays. In a canton the top frame (the canton) may grow by the budget of ticket 80, and the member frame that holds the cell keeps its
   * wall: 2 * GROUP_PADDING from the member frames of its sub-tiers, the band gap from the plain groups, and the lanes.
   */
  const rankFrames = (group: LayoutGroup) => {
    const chain: string[] = [];
    for (let at: string | undefined = group.frame; at !== undefined; at = frames[at]!.parent) chain.push(at);
    const root = chain[chain.length - 1]!, canton = frames[root]!.kind === 'canton', unit = canton && chain.length > 1 ? chain[chain.length - 2]! : undefined;
    const boxes = (): Map<string, Rect> => new Map((deriveFrames(model) ?? []).map(item => [item.id, item.box]));
    const before = boxes();
    const tiersOf = new Set(unit === undefined ? [] : cellsOf(unit).map(id => model.groups[id]!.tier!));
    const walls: { low: number; high: number }[] = [];
    if (unit !== undefined) {
      for (const [id, box] of before) if (id !== unit && frames[id]!.parent === root && cellsOf(id).some(cell => tiersOf.has(model.groups[cell]!.tier!))) walls.push({ low: box.x - FRAME_TO_FRAME_GAP, high: box.x + box.width + FRAME_TO_FRAME_GAP });
      for (const item of all) {
        if (item.frame !== undefined || !tiersOf.has(item.tier!)) continue;
        const one = occupiedOverhang(model, item);
        walls.push({ low: item.bounds!.x - one.left - gap, high: item.bounds!.x + item.bounds!.width + one.right + gap });
      }
      for (const lane of model.lanes) if (tiersOf.has(lane.tier)) walls.push({ low: lane.bounds.x, high: lane.bounds.x + lane.bounds.width });
    }
    const grown = (now: Map<string, Rect>): number => outward(before.get(root)!, now.get(root)!);
    const hits = (box: Rect, wall: { low: number; high: number }): boolean => box.x < wall.high - PLACEMENT_EPS && box.x + box.width > wall.low + PLACEMENT_EPS;
    return {
      /** Whether the frames, as they stand now, are within what the move may do. */
      holds: (): boolean => {
        const now = boxes();
        if (!canton) return [...before].every(([id, box]) => same(box, now.get(id)));
        if (!before.has(root) || !now.has(root)) return false;
        const budget = edge(model);
        if (grown(now) > Math.min(SLIDE_GROWTH, rankShare(budget) - budget.grown) + PLACEMENT_EPS) return false;
        return unit === undefined || walls.every(wall => hits(before.get(unit)!, wall) || !hits(now.get(unit)!, wall));
      },
      /** What the canton grew by, for the budget. */
      grown: (): number => (canton ? grown(boxes()) : 0),
      /** The room a body may take: the x-extent of the bodies of the frame's other cells, child frames included, and what the budget allows past it. */
      room: (current: { low: number; high: number }): { low: number; high: number } => {
        const others = cellsOf(group.frame!).filter(id => id !== group.id).flatMap(id => model.groups[id]!.nodes.map(node => model.nodes[node]!.bounds!));
        const budget = edge(model), more = canton ? Math.max(0, Math.min(SLIDE_GROWTH, rankShare(budget) - budget.grown)) : 0;
        // A cell of a child frame can stand on the same tier, beside this one: its bodies are walls, with the band gap.
        const beside = cellsOf(group.frame!).filter(id => id !== group.id && model.groups[id]!.tier === group.tier).flatMap(id => model.groups[id]!.nodes.map(node => model.nodes[node]!.bounds!));
        const middle = (current.low + current.high) / 2;
        const leftWall = Math.max(-Infinity, ...beside.filter(body => body.x + body.width / 2 < middle).map(body => body.x + body.width + gap));
        const rightWall = Math.min(Infinity, ...beside.filter(body => body.x + body.width / 2 >= middle).map(body => body.x - gap));
        return { low: Math.max(leftWall, Math.min(current.low, ...others.map(body => body.x)) - more), high: Math.min(rightWall, Math.max(current.high, ...others.map(body => body.x + body.width)) + more) };
      },
    };
  };
  /** Says that a lower rank moved. */
  const noteRank = (id: string): void => {
    const picked = decision.takePicked();
    if (picked === undefined) return;
    model.diagnostics.push({
      stage: 'placement', severity: 'info', code: 'RANK_STEPPED_OFF_CHORD', owners: [{ kind: 'group', id }],
      message: `The lower rank ${id} moved ${Math.round(picked.dx * 10) / 10} px off the overlay chords of the ranks above: ${picked.gain} more straight overlay links, overlay crossings ${picked.crossings} to ${picked.after}.`,
    });
  };
  /**
   * The whole-group move of one mover of `tier`: the walls, the candidates and the choice. Returns whether the group stayed moved. `groups` are
   * the groups of the tier.
   */
  const moveWhole = (group: LayoutGroup, groups: readonly LayoutGroup[], tier: number): boolean => {
      const box = { ...group.bounds! };
      // A group that takes room (ticket 45) clears the paint of a chord (`bannedFor`, painted), as the trigger of the room choice reads it.
      const takesRoom = roomy.has(group.id);
      const banned = takesRoom ? bannedFor(chordsOverTier(model, drawn, tier, new Set(group.nodes)), shapesOf(group.nodes), true)
        : bannedFor(chordsOver(tier, new Set(group.nodes)), shapesOf(group.nodes), false);
      const reach = occupiedOverhang(model, group);
      const routedGroup = !free.has(group.id);
      let placed = false;
      const lower = lowerRank(group), keep = lower ? `rank:${group.id}` : group.id;
      const stands = !history.has(keep) && banned.some(({ low, high }) => low < -PLACEMENT_EPS && high > PLACEMENT_EPS);
      const rankGuard = lower && stands ? rankFrames(group) : undefined;
      if (stands) {
        // The walls, as moves of the group: the run of x a move may not put the group's occupied extent into.
        const walls: { low: number; high: number }[] = [];
        // A cell of a frame is bound by its frames' boxes (`sameFrames`), which the canvas holds, not by the box of the groups.
        // A group that takes room (ticket 45) is not bound by the box of the layout: the room its chords need is width the sheet owes.
        let inside = cellOfFrame(group) || takesRoom ? { low: -Infinity, high: Infinity } : { low: world.low + reach.left, high: world.high - box.width - reach.right };
        const cell = group.frame === undefined ? undefined : columns.find(column => column.cells.has(group.id));
        let skip = false;
        if (group.frame !== undefined && !cellOfFrame(group)) {
          const frames = model.document.frames!, derived = deriveFrames(model);
          const frame = derived?.find(item => item.id === group.frame);
          if (cell?.wall === undefined || frame === undefined) skip = true;
          else {
            // A member of a canton stands inside the canton, less the group margin, and 2 * GROUP_PADDING from the other frames of its sub-tier.
            const cellsOf = (id: string): string[] => [...frames[id]!.cells, ...Object.keys(frames).filter(child => frames[child]!.parent === id).flatMap(cellsOf)];
            // A member on its reserved aligned extent may stand past the wall (architecture-2 ticket 31): `memberRoom` is the one reader of the member wall.
            const lead = box.x - frame.box.x, span = frame.box.width, room = memberRoom(model, cell.wall, frame.box, cellsOf(group.frame), GROUP_PADDING);
            inside = { low: Math.max(world.low, room.low + lead), high: Math.min(world.high - box.width, room.high - span + lead) };
            for (const other of derived!) {
              if (other.id === group.frame || frames[other.id]!.parent !== cell.id || !cellsOf(other.id).some(id => model.groups[id]!.tier === tier)) continue;
              walls.push({ low: other.box.x - FRAME_TO_FRAME_GAP - span + lead, high: other.box.x + other.box.width + FRAME_TO_FRAME_GAP + lead });
            }
            for (const lane of model.lanes.filter(item => item.tier === tier)) walls.push({ low: lane.bounds.x - span + lead, high: lane.bounds.x + lane.bounds.width + lead });
          }
        } else {
          const width = box.width + reach.left + reach.right;
          const wall = (low: number, high: number, space: number): void => { walls.push({ low: low - space - width + reach.left, high: high + space + reach.left }); };
          for (const item of groups) {
            if (item === group) continue;
            const one = occupiedOverhang(model, item);
            wall(item.bounds!.x - one.left, item.bounds!.x + item.bounds!.width + one.right, gap);
          }
          for (const column of columns.filter(item => item.from <= tier && tier <= item.to && !(cellOfFrame(group) && item.cells.has(group.id)))) wall(column.x, column.x + column.width, besideGap(model, true, cellOfFrame(group)));
          for (const lane of model.lanes.filter(item => item.tier === tier)) wall(lane.bounds.x, lane.bounds.x + lane.bounds.width, 0);
        }
        if (!skip) {
          // A group that holds a routed link keeps its place in the order of its tier: the run between its neighbours' walls. A wall
          // that already holds the group's place is a wall on both sides, and the group stays.
          if (routedGroup) {
            if (walls.some(wall => wall.low < box.x - PLACEMENT_EPS && wall.high > box.x + PLACEMENT_EPS)) inside = { low: box.x, high: box.x };
            const below = walls.filter(wall => wall.high <= box.x + PLACEMENT_EPS).map(wall => wall.high);
            const above = walls.filter(wall => wall.low >= box.x - PLACEMENT_EPS).map(wall => wall.low);
            inside = { low: Math.max(inside.low, ...below), high: Math.min(inside.high, ...above) };
          }
          // A group that carries a far end of a seat set moves only with its set, as a whole, and only as far as the set stays in its room
          // (dense-16x9 ticket 36a): the replay of 7c the decision runs translates the set after it. A step past that is clamped to the room, named.
          const range = farEndRangeOutside(model, [group.id]), open = inside;
          if (range !== undefined) inside = { low: Math.max(inside.low, box.x + range.low), high: Math.min(inside.high, box.x + range.high) };
          const within = (run: { low: number; high: number }) => (x: number): boolean => x >= run.low - PLACEMENT_EPS && x <= run.high + PLACEMENT_EPS
            && !walls.some(({ low, high }) => x > low + PLACEMENT_EPS && x < high - PLACEMENT_EPS);
          const feasible = within(inside);
          // A lower rank asks the ends of the banned runs only, pushed out (ticket 146); the wall edges are no chord clearances.
          const edges = lower ? banned.flatMap(({ low, high }) => [box.x + low - PLACEMENT_EPS, box.x + high + PLACEMENT_EPS])
            : [...banned.flatMap(({ low, high }) => [box.x + low, box.x + high]), ...walls.flatMap(({ low, high }) => [low, high])];
          // The clamp: the edges of the set's room are candidates too, and a nearest edge past them is named.
          const nearest = chordStepCandidates(range === undefined ? edges : [...edges, inside.low, inside.high], box.x, feasible);
          // Room in x (ticket 45): every x where the group stands in the paint of none of the chords is asked first, nearest first. The
          // other edges follow: an x that clears some of the chords stands when no clear x passes the judge.
          const candidates = takesRoom ? clearFirst(nearest, box.x, banned) : nearest;
          if (range !== undefined) {
            const asked = chordStepCandidates(edges, box.x, within(open))[0];
            if (asked !== undefined && !feasible(asked)) nameFarEndClamp(model, 'the step over chords', group.id, asked - box.x, clampFarEndShift(range, asked - box.x).dx, range.why);
          }
          const undo = saveGroups(model, [group]);
          // A cell of a frame slides alone (ticket 80) only where every frame box stays as it is: the cell goes to the room its frame has beside it.
          const boxesBefore = cellOfFrame(group) ? deriveFrames(model)?.map(item => item.box) : undefined;
          const sameFrames = (): boolean => {
            if (boxesBefore === undefined) return true;
            const now = deriveFrames(model)?.map(item => item.box);
            return now !== undefined && now.length === boxesBefore.length && now.every((one, i) => ['x', 'y', 'width', 'height'].every(k => Math.abs(one[k as keyof Rect] - boxesBefore[i]![k as keyof Rect]) <= PLACEMENT_EPS));
          };
          // A group that takes room can pass a group of its tier, and so a lifted component or the unit beside one (ticket 45). The record of
          // the lift names the side the component stands on, and the validator refuses the other side (`validateGroupLifts`, R1): a move that
          // turns a side that stands is no candidate. The movers without room keep the order of their tier or the box of the layout, as before.
          const holdsSides = takesRoom && liftSidesStand(model);
          // The candidates ask without a report; a frozen chord is named once, for the nearest candidate it refused, when no candidate stays.
          let refusal: { group: LayoutGroup; bounds: Rect }[] | undefined;
          placed = decision.choose(keep, candidates, box.x, dx => moveGroup(model, group, dx, 0), undo, group.nodes, x => {
            const proposed = [{ group, bounds: { ...box, x } }];
            if (holdsMove(model, proposed, false)) return true;
            if (refusal === undefined && !chordsHold(model, proposed, false)) refusal = proposed;
            return false;
          }, () => (rankGuard === undefined ? sameFrames() : rankGuard.holds()) && (!holdsSides || liftSidesStand(model)), lower ? group.id : undefined,
          // On the settled copy of a candidate no chord that is drawn straight touches the paint of the group (`touchesPaint`): the settle
          // places the hubs of the chords again. An x that leaves the group on a chord that bends round it is still a candidate.
          takesRoom ? { clear: settled => !touchesPaint(settled, drawnChords(settled), settled.groups[group.id]!) } : undefined);
          if (placed && rankGuard !== undefined) { edge(model).grown += rankGuard.grown(); noteRank(group.id); }
          if (placed) moved = true;
          else if (refusal !== undefined) chordsHold(model, refusal, true);
        }
      }
      return placed;
  };
  /**
   * The groups of one tier that take room are allocated together (field-2026-12 ticket 45, review 1, R3). Each of them needs the clear x beside
   * the chords, and the place one takes is a wall for the next, so a first-come allocation gives a result that depends on the order the groups
   * are enumerated in. The step makes the allocation in each order of `roomOrders`, on the same state, and keeps the one result that is best
   * by the unified order, the narrower of equals (`decision.betterStanding`), the earlier order of equals. `rivals` is in the canonical order,
   * left to right and then by id. Returns whether a group stayed moved. Bound (R4): `ROOM_ORDERS` orders, one move for each group in each.
   */
  const allocateTogether = (rivals: LayoutGroup[], groups: readonly LayoutGroup[], tier: number): boolean => {
    const nodes = rivals.flatMap(group => group.nodes), was = moved;
    interface Outcome { standing: Standing; redo: () => void; state: unknown; keys: string[]; notes: Diagnostic[] }
    let best: Outcome | undefined, unmoved: Diagnostic[] | undefined;
    for (const order of roomOrders(rivals)) {
      const undo = saveGroups(model, rivals), mark = decision.mark(), had = new Set(history), noted = model.diagnostics.length;
      for (const group of order) moveWhole(group, groups, tier);
      const keys = [...history].filter(key => !had.has(key)), notes = model.diagnostics.splice(noted);
      const outcome: Outcome | undefined = keys.length === 0 ? undefined : { standing: decision.standing(), redo: saveGroups(model, rivals), state: decision.mark(), keys, notes };
      // The state goes back to where the tier began, so every order is allocated on the same sheet.
      undo();
      rebuildNodeGeometry(model, nodes, 'current');
      decision.reset(mark);
      for (const key of keys) history.delete(key);
      moved = was;
      unmoved ??= notes;
      tapVerdict('roomOrder', () => `${order.map(group => group.id).join(',')} moved=${keys.join(',') || '-'} ${outcome === undefined ? '-' : `${outcome.standing.overlay.bent + outcome.standing.routed.bent}/${outcome.standing.overlay.turns + outcome.standing.routed.turns}/${outcome.standing.crossings()}/${outcome.standing.growth.width.toFixed(2)}`}`);
      if (outcome !== undefined && (best === undefined || decision.betterStanding(outcome.standing, best.standing))) best = outcome;
    }
    // No order moved a group: the refusals of the canonical order are the ones the sheet names.
    if (best === undefined) { model.diagnostics.push(...unmoved ?? []); return false; }
    best.redo();
    rebuildNodeGeometry(model, nodes, 'current');
    decision.reset(best.state);
    for (const key of best.keys) history.add(key);
    model.diagnostics.push(...best.notes);
    moved = true;
    return true;
  };
  for (const tier of tiers) {
    const groups = all.filter(group => group.tier === tier);
    const over = overlays.some(link => {
      const ends = [tierOf(link.attachments!.from.node), tierOf(link.attachments!.to.node)];
      return Math.min(...ends) < tier && tier < Math.max(...ends);
    });
    if (!over) continue;
    // A mover holds a link; a group that takes room is a mover also with no link (ticket 45, review 1): `roomyGroups` is the one predicate.
    const movers = groups.filter(item => (movable.has(item.id) || cellOfFrame(item)) && (linked.has(item.id) || roomy.has(item.id)));
    // The groups of the tier that take room and stand on a chord compete for the clear x: two or more are allocated together, before the others.
    const rivals = movers.filter(item => roomy.has(item.id) && !history.has(item.id) && standsInPaint(model, drawn, item))
      .sort((a, b) => a.bounds!.x - b.bounds!.x || compareId(a.id, b.id));
    const allocated = new Set(rivals.length > 1 ? rivals.map(item => item.id) : []);
    if (allocated.size > 0) allocateTogether(rivals, groups, tier);
    for (const group of movers) {
      // Whole group. A group that was allocated with its rivals has had its one whole move.
      if (allocated.has(group.id) ? history.has(group.id) : moveWhole(group, groups, tier)) continue;
      // A node inside its group: the row stays in its order, and the node stays inside the box the group has (its slack).
      if (groupShape(model, group.id) !== 'row') continue;
      const order = [...(group.rowOrder ?? group.nodes)].sort((a, b) => model.nodes[a]!.bounds!.x - model.nodes[b]!.bounds!.x);
      const inset = groupInsets(model, group);
      // A cell of a frame: the whole row slides inside the cell box when its nodes cannot pass one another (ticket 80). The cell box and the frame stay.
      if (cellOfFrame(group) && order.length > 1 && !history.has(`row:${group.id}`)) {
        const ids = order, own = bannedFor(chordsOver(tier, new Set(ids)), shapesOf(ids), false);
        if (own.some(({ low, high }) => low < -PLACEMENT_EPS && high > PLACEMENT_EPS)) {
          const bodies = ids.map(id => model.nodes[id]!.bounds!);
          const room = { low: group.bounds!.x + inset.left - Math.min(...bodies.map(body => body.x)), high: group.bounds!.x + group.bounds!.width - inset.right - Math.max(...bodies.map(body => body.x + body.width)) };
          const candidates = chordStepCandidates(own.flatMap(({ low, high }) => [low, high]), 0, dx => dx >= room.low - PLACEMENT_EPS && dx <= room.high + PLACEMENT_EPS);
          const before = cellReach(model, group.id);
          const undo = saveGroups(model, [group]);
          const slide = (dx: number): void => {
            for (const id of ids) {
              const node = model.nodes[id]!;
              node.bounds!.x += dx;
              for (const port of node.ports) if (port.anchor) port.anchor.x += dx;
            }
          };
          const framed = (): boolean => mayGrow(group, before, cellReach(model, group.id));
          // The ticket-80 slide stays as it was for a lower rank too: it is not under the rank rule, since the rule would refuse moves main makes.
          if (candidates.length && decision.choose(`row:${group.id}`, candidates, 0, slide, undo, ids, dx => holdsNodeMove(model, group, ids, dx), framed)) {
            moved = true;
            edge(model).grown += outward(before, cellReach(model, group.id));
            continue;
          }
        }
      }
      const lowerCell = lowerRank(group);
      for (const [index, id] of order.entries()) {
        if (inPlacedWrap(model, id) || history.has(`node:${id}`)) continue;
        const node = model.nodes[id]!, body = { ...node.bounds! };
        const own = bannedFor(chordsOver(tier, new Set([id])), shapesOf([id]), false);
        if (!own.some(({ low, high }) => low < -PLACEMENT_EPS && high > PLACEMENT_EPS)) continue;
        // The room of a lower rank is the frame span, and what the budget allows past it (ticket 146): the row ends are not the cell box.
        const rankGuard = lowerCell ? rankFrames(group) : undefined;
        const room = rankGuard?.room({ low: group.bounds!.x + inset.left, high: group.bounds!.x + group.bounds!.width - inset.right });
        const lowest = index === 0 ? (room?.low ?? group.bounds!.x + inset.left) : model.nodes[order[index - 1]!]!.bounds!.x + model.nodes[order[index - 1]!]!.bounds!.width + rowGap(model, order[index - 1]!, id);
        const highest = index === order.length - 1 ? (room?.high ?? group.bounds!.x + group.bounds!.width - inset.right) - body.width
          : model.nodes[order[index + 1]!]!.bounds!.x - rowGap(model, id, order[index + 1]!) - body.width;
        if (highest - lowest < PLACEMENT_EPS) continue;
        const pad = lowerCell ? PLACEMENT_EPS : 0;
        const candidates = chordStepCandidates(own.flatMap(({ low, high }) => [body.x + low - pad, body.x + high + pad]), body.x, x => x >= lowest - PLACEMENT_EPS && x <= highest + PLACEMENT_EPS);
        const undo = saveGroups(model, [group]);
        // The box of a lower rank cell hugs its bodies as it did before the move: it follows a node that leaves it.
        const bodies = group.nodes.map(node => model.nodes[node]!.bounds!);
        const left = Math.min(...bodies.map(item => item.x)) - group.bounds!.x, right = group.bounds!.x + group.bounds!.width - Math.max(...bodies.map(item => item.x + item.width));
        const shift = (dx: number): void => {
          node.bounds!.x += dx;
          for (const port of node.ports) if (port.anchor) port.anchor.x += dx;
          if (!lowerCell) return;
          const now = group.nodes.map(other => model.nodes[other]!.bounds!), start = Math.min(...now.map(item => item.x)) - left;
          group.bounds = { ...group.bounds!, x: start, width: Math.max(...now.map(item => item.x + item.width)) + right - start };
        };
        // A frozen chord is a wall for a node as for a group: `attempt` refuses a candidate that puts a body on one.
        // A node of a cell moves only where the frame stays as it is: the frame edge stands off the outermost body (`cellReach`).
        const reach = cellOfFrame(group) ? cellReach(model, group.id) : undefined;
        const framed = (): boolean => rankGuard !== undefined ? rankGuard.holds() : reach === undefined || mayGrow(group, reach, cellReach(model, group.id));
        if (decision.choose(`node:${id}`, candidates, body.x, shift, undo, [id], x => holdsNodeMove(model, group, [id], x - body.x), framed, lowerCell ? group.id : undefined)) {
          moved = true;
          if (rankGuard !== undefined) { edge(model).grown += rankGuard.grown(); noteRank(id); }
          else if (reach !== undefined) edge(model).grown += outward(reach, cellReach(model, group.id));
        }
      }
    }
  }
  if (decision.tried()) rebuildNodeGeometry(model, orderedNodeIds(model.document), 'current');
  const adopted = moved && out !== undefined ? decision.adopted() : undefined;
  if (adopted !== undefined) out!.adopted = adopted;
  return moved;
}
