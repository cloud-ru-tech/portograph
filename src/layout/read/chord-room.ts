import type { LayoutModel, Owner, RoomGuards, RunTally } from '../../model/layout.js';
import { sceneCounters } from '../../score/scene.js';
import { SCENE_COUNTER_KEYS } from '../../score/types.js';
import { overlayFreeGroups } from '../columns.js';
import { effectiveLayer, paintedWires } from '../../score/model.js';
import { overlayCrossingPairs } from './crossings.js';
import { compareId } from '../skeleton-graph.js';
import { DEFAULT_STROKE_WIDTHS } from '../../theme/geometry.js';
import type { Rect } from '../../model/geometry.js';
import { drawnTally, unifiedCompare, countOfTally, removedLinks } from '../turn-measure.js';
import { added, gateFindings } from '../trial-findings.js';
import { FINAL_STAGES } from '../mutation.js';
import { PLACEMENT_EPS } from '../tolerance.js';
import { isTally, sameTally } from './move-before-grow.js';

/**
 * Room in x for the straight chord (field-2026-12 ticket 45, owner ruling 2026-12-02 "Room in x"): the judge, the notes and the record check of
 * the room choice. The choice itself is made by the command (`roomChoice` in `pipeline/index.ts`); the step that takes the room is
 * `stepOverChords` (`chord-clear.ts`), which reads the record `LayoutModel.chordRoom`.
 */

/** The note of a command that published the run with room. Stage `placement`, severity `info`. */
export const CHORD_ROOM_TAKEN = 'CHORD_ROOM_TAKEN';
/** The note of a command whose trial with room completed and was not kept; it names the reason. Stage `placement`, severity `info`. */
export const CHORD_ROOM_DECLINED = 'CHORD_ROOM_DECLINED';
/** The note of a command whose trial with room decided nothing (a spent budget, a refusal, an error). Stage `placement`; `info` or `warning`. */
export const CHORD_ROOM_TRIAL_SKIPPED = 'CHORD_ROOM_TRIAL_SKIPPED';
/** The note of a command that ran no trial with room because the sheet is above the size cap (`ROOM_SIZE_CAP`). Stage `placement`, severity `info`. */
export const CHORD_ROOM_SIZE_CAPPED = 'CHORD_ROOM_SIZE_CAPPED';
/**
 * The size cap of the room trial, in nodes plus links (`liftSize`): the cap of the lift trials (`LIFT_SIZE_CAP`, 150), for the same reason. A
 * trial is one more whole pipeline run, and the sheets above the cap are the ones a run takes minutes for (the corpus has two, the NTP
 * sheet and a 151-item sheet; every sheet at or under the cap lays out in under 20 s). A count, not a clock (R4).
 * Read the live export: copying the value while the modules load can read it before `lift` sets it.
 */
export { LIFT_SIZE_CAP as ROOM_SIZE_CAP } from '../lift.js';
/** The stage of the four notes: the command writes them, the record check reads them. */
export const ROOM_STAGE = 'placement';

/**
 * Test only: `beforeTrial` runs when the room choice starts its trial run, so a test can count the trials and expire a budget; `afterTrial`
 * reads the run with room before the judge does, so a test can measure a run that is declined; `sizeCap` replaces `ROOM_SIZE_CAP`, so a test
 * reaches the cap on a small sheet.
 */
export const roomChoiceTest: { beforeTrial?: () => void; afterTrial?: (room: LayoutModel) => void; sizeCap?: number } = {};

/**
 * The groups that take room in x (field-2026-12 ticket 45): a plain group (no frame, no flank, no bar, no parent and no child group) with no
 * routed link out, on any tier. A group with no link at all is one of them. The one predicate of the rule (R1): the step reads it for its
 * movers (`stepOverChords`), the trigger of the room choice for the groups that ask (`roomAsked`), and the record check for the groups a
 * choice names (`chordRoomFault`).
 */
export function roomyGroups(model: LayoutModel): Set<string> {
  return new Set([...overlayFreeGroups(model, undefined)].filter(id => model.groups[id]!.frame === undefined));
}

/**
 * How far the paint of a link of `stroke` px and of a shape reach toward each other (field-2026-12 ticket 45, review 1): half the stroke of
 * the link, and half the outline of a pill. It is the reach the scene counters of the score read (`sceneCounters`: `linkStrokeWidth / 2`, and
 * `DEFAULT_STROKE_WIDTHS.pill / 2` for a pill). The step over chords reads it for a group that takes room, at the trigger, at the move and on the settled copy of a candidate (R1).
 */
export const paintReach = (stroke: number, pill: boolean): number => stroke / 2 + (pill ? DEFAULT_STROKE_WIDTHS.pill / 2 : 0);
/** `rect` grown by `reach` on every side: a centre line outside it is at least `reach` from `rect`, so the paint of the two does not meet. */
export const paintedRect = <T extends Rect>(rect: T, reach: number): T => ({ ...rect, x: rect.x - reach, y: rect.y - reach, width: rect.width + 2 * reach, height: rect.height + 2 * reach });

/** The counts a room may not raise, in the order the judge reads them: the five scene counters, then the mixed crossings. */
export const ROOM_GUARD_KEYS = [...SCENE_COUNTER_KEYS, 'mixedCrossings'] as const satisfies readonly (keyof RoomGuards)[];
/** What each guard counts, as a reason names it. */
const GUARD_NAMES: Record<keyof RoomGuards, string> = {
  linkOverForeignPill: 'links over a foreign port pill', linkOverForeignName: 'links over a foreign node name', pillOverNodeName: 'port pills over a node name',
  pillOverPill: 'port pills over a port pill', nodeOutsideFrame: 'nodes outside the frame of their group', mixedCrossings: 'crossings of an overlay link and a routed link',
};

/**
 * The guards of a published sheet (review 1, blockers 1 and 6): the five scene counters as the score counts them (`sceneCounters`, with the
 * painted stroke of each link and the outline of each pill) and the crossings of one drawn overlay wire and one drawn routed wire (`drawnMixedCrossings`). The
 * judge and the record check read this one function (R1).
 */
export function roomGuards(model: LayoutModel): RoomGuards {
  const scene = sceneCounters(model);
  return { linkOverForeignPill: scene.linkOverForeignPill.length, linkOverForeignName: scene.linkOverForeignName.length, pillOverNodeName: scene.pillOverNodeName.length,
    pillOverPill: scene.pillOverPill.length, nodeOutsideFrame: scene.nodeOutsideFrame.length, mixedCrossings: drawnMixedCrossings(model) };
}

/**
 * The pairs of one routed and one overlay wire that the sheet draws and that cross (field-2026-12 ticket 45, re-check 1): the wires are the ones
 * the renderer paints (`paintedWires`, read from `drawnWires`, the reader of the renderer; R1). A hidden overlay class draws no wire, and a mesh
 * bus counts as its painted pieces, not as its logical members. A pair counts once (`overlayCrossingPairs`: one strict crossing of two pieces).
 * The lift judge keeps its own count of the stored paths (`mixedCrossings`, D-Q5); this guard reads the drawing only.
 */
export function drawnMixedCrossings(model: LayoutModel): number {
  const wires = paintedWires(model), routed = wires.filter(wire => wire.layer === 'routed'), overlay = wires.filter(wire => wire.layer === 'overlay');
  let found = 0;
  for (const a of routed) for (const b of overlay) found += overlayCrossingPairs([a.segments, b.segments]);
  return found;
}

/** The first guard that is higher with the room than without it, as a reason, or undefined when none rises. */
export function guardRise(without: RoomGuards, room: RoomGuards): string | undefined {
  const key = ROOM_GUARD_KEYS.find(item => room[item] > without[item]);
  return key === undefined ? undefined : `the count of ${GUARD_NAMES[key]} rises with the room (${room[key]}, against ${without[key]} without it)`;
}

/** The verdict of the room choice (`judgeRoomChoice`): whether the run with room publishes, why not, and the tallies and guards of both runs when both scored. */
export interface RoomChoice { keep: boolean; reason?: string; tallies?: { without: RunTally; with: RunTally }; guards?: { without: RoomGuards; with: RoomGuards } }

const counts = (tally: RunTally): string => { const count = countOfTally(tally); return `${count.bent} bent links, ${count.turns} turns and ${count.crossings} crossings`; };

/**
 * The one judge of the room choice: a whole-sheet choice, as the growth choice is (`judgeGrowthChoice`). The run with room is kept only when
 * all of these hold on the two published sheets:
 * - it draws every link the run without room draws (`removedLinks`, by identity);
 * - it is better by the unified order (`unifiedCompare`: fewer bent links over both layers, then fewer turns, then fewer crossings), so no
 *   sheet gets more bent links by the rule, and a room that buys nothing does not widen the sheet. The pairs of overlay links that cross are
 *   under this order (owner ruling 2026-10-04): a room that straightens a link may add such a pair;
 * - it has no error-gate finding that the run without room does not have (`gateFindings`, by face);
 * - none of its guards is higher (`roomGuards`, `guardRise`; review 1): a room puts no link on a foreign pill or a foreign node name, no pill
 *   on a name or a pill, no node outside its frame, and adds no crossing of an overlay link and a routed link. The unified order counts
 *   routed pairs and overlay pairs only, so the mixed pairs are a guard of this judge;
 * - it is not wider than `limits.maxWidth`, the width limit of the choice (`roomWidthLimit`): under `layout.maxWidth` (ADR-0024) the budget,
 *   or the width of the sheet without room when that sheet misses the budget. The aspect aim (ADR-0025) is no gate and refuses nothing.
 * A tie keeps the run without room, and so does a run that does not score.
 */
export function judgeRoomChoice(without: LayoutModel, room: LayoutModel, limits: { maxWidth?: number } = {}): RoomChoice {
  const base = drawnTally(without), trial = drawnTally(room);
  if (base === undefined || trial === undefined) return { keep: false, reason: 'one of the two runs does not score' };
  const tallies = { without: base, with: trial };
  const removed = removedLinks(without, room);
  if (removed.length > 0) return { keep: false, tallies, reason: `the run with the room removes ${removed.slice(0, 3).join(', ')}` };
  if (!(unifiedCompare(base, trial) < 0)) return { keep: false, tallies, reason: `the sheet is not better with the room by the unified order (${counts(trial)}, against ${counts(base)} without it)` };
  const errorsThen = gateFindings(without, 'error', 'face'), errorsNow = gateFindings(room, 'error', 'face');
  if (errorsThen === undefined || errorsNow === undefined) return { keep: false, tallies, reason: 'one of the two runs does not score' };
  const gates = added(errorsNow.findings, errorsThen.findings);
  if (gates.length > 0) return { keep: false, tallies, reason: `the run with the room has gate findings the run without it does not have (${gates.slice(0, 3).join('; ')})` };
  const guards = { without: roomGuards(without), with: roomGuards(room) };
  const rise = guardRise(guards.without, guards.with);
  if (rise !== undefined) return { keep: false, tallies, guards, reason: rise };
  const width = room.canvas?.width ?? 0;
  if (limits.maxWidth !== undefined && width > limits.maxWidth + PLACEMENT_EPS)
    return { keep: false, tallies, guards, reason: `the sheet is ${width.toFixed(2)} px wide with the room, past the width limit of ${limits.maxWidth.toFixed(2)} px` };
  return { keep: true, tallies, guards };
}

/** The text of the taken note (`CHORD_ROOM_TAKEN`): the two tallies, both layers summed. The record check builds it again from the record. */
export function takenMessage(choice: { without: RunTally; with: RunTally }): string {
  return `The sheet takes room in x for its straight overlay chords: ${counts(choice.with)} with the room, against ${counts(choice.without)} without it.`;
}

/** The text of the declined note (`CHORD_ROOM_DECLINED`). */
export function declinedMessage(reason: string): string {
  return `The sheet does not take room in x for its straight overlay chords: ${reason}.`;
}

/** The text of the size-cap note (`CHORD_ROOM_SIZE_CAPPED`). */
export function roomCappedMessage(size: number, cap: number): string {
  return `A group stands on a straight overlay chord, but the sheet has ${size} nodes and links, above the size cap of ${cap} for a trial with room in x, so the sheet is laid out without the room.`;
}

/** The text of the skipped-trial note (`CHORD_ROOM_TRIAL_SKIPPED`): it names the cause by code and message. */
export function roomSkippedMessage(cause: { code: string; message: string }): string {
  return `A group stands on a straight overlay chord, but the trial with room in x decided nothing (${cause.code}: ${cause.message}), so the sheet is laid out without the room.`;
}

/**
 * Why a tally of the room choice cannot be a tally of a run of this document, or undefined (field-2026-12 ticket 45, re-check 1, R5). Read
 * on the record and the document alone, with no replay: in each layer, no more bent links than the document has links of that layer, no more
 * bent links than turns (a bent link has at least one turn), and no turn without a bent link. The `without` tally is evidence of a run that
 * did not publish, so this is all a restore can check of it.
 */
export function impossibleTally(model: Pick<LayoutModel, 'links'>, tally: RunTally, side: 'with' | 'without'): string | undefined {
  for (const layer of ['routed', 'overlay'] as const) {
    const links = model.links.filter(link => effectiveLayer(link) === layer).length, { bent, turns } = tally[layer];
    if (bent > links) return `the ${side} tally has ${bent} bent ${layer} links, and the sheet has ${links} ${layer} links`;
    if (bent > turns) return `the ${side} tally has ${bent} bent ${layer} links and only ${turns} ${layer} turns`;
    if (turns > 0 && bent === 0) return `the ${side} tally has ${turns} ${layer} turns and no bent ${layer} link`;
  }
  return undefined;
}

/** Whether `value` is a set of guard counts: exactly the six keys, each a count. */
const isGuards = (value: unknown): value is RoomGuards => typeof value === 'object' && value !== null && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === [...ROOM_GUARD_KEYS].sort().join(',')
  && ROOM_GUARD_KEYS.every(key => Number.isInteger((value as Record<string, unknown>)[key]) && ((value as Record<string, number>)[key]!) >= 0);

/**
 * What is wrong with the room record (`LayoutModel.chordRoom`) and its notes, or undefined (R5: the publication and the restore refuse a record
 * the command cannot have written). The check reads the record and measures the published sheet; it does not decide the choice again.
 * - No record: the run placed without room, so it has no taken note.
 * - A record with no field: the trial run, which the command has not judged. It has none of the four notes. A restore refuses it on a final
 *   layout (`unjudgedRoom`).
 * - A record with `choice`: exactly the shape `roomChoice` writes, on a final layout. Its `groups` are found by id (R11): each is a group of the
 *   sheet that the rule may move (`roomyGroups`), none twice, and the one taken note names the same ids as its owners, in any order. The `with`
 *   tally is the one the judge's measure (`drawnTally`) reads on the published model now, and it is better than the `without` tally by the
 *   judge's comparator (`unifiedCompare`). The `with` guards are the counts of the published model (`roomGuards`), and none is higher than its
 *   `without` count. The `without` tally and guards are evidence only. The record excuses no gate.
 */
export function chordRoomFault(model: Pick<LayoutModel, 'diagnostics' | 'chordRoom'> & Partial<LayoutModel>): string | undefined {
  const room = model.chordRoom as unknown;
  const notes = (code: string) => model.diagnostics.filter(note => note.code === code);
  const taken = notes(CHORD_ROOM_TAKEN);
  const final = model.stage !== undefined && FINAL_STAGES.includes(model.stage);
  if (room === undefined) return taken.length ? 'a taken note without a record' : undefined;
  if (typeof room !== 'object' || room === null || Array.isArray(room)) return 'the record is not an object';
  if (notes(CHORD_ROOM_DECLINED).length || notes(CHORD_ROOM_TRIAL_SKIPPED).length || notes(CHORD_ROOM_SIZE_CAPPED).length) return 'a run with room that names a declined, a skipped or a capped trial';
  const keys = Object.keys(room);
  if (keys.length === 0) return taken.length ? 'a taken note without a choice' : undefined;
  if (keys.length !== 1 || keys[0] !== 'choice') return 'the record has an unknown field';
  const choice = (room as { choice: unknown }).choice;
  if (typeof choice !== 'object' || choice === null || Array.isArray(choice) || Object.keys(choice).sort().join(',') !== 'groups,guards,with,without') return 'the choice is not its groups, its guards and a with and a without tally';
  const { with: kept, without, groups, guards } = choice as Record<string, unknown>;
  if (!isTally(kept) || !isTally(without)) return 'a tally of the choice is not a tally';
  const impossible = impossibleTally(model as LayoutModel, without, 'without') ?? impossibleTally(model as LayoutModel, kept, 'with');
  if (impossible !== undefined) return impossible;
  if (typeof guards !== 'object' || guards === null || Array.isArray(guards) || Object.keys(guards).sort().join(',') !== 'with,without'
    || !isGuards((guards as Record<string, unknown>).with) || !isGuards((guards as Record<string, unknown>).without)) return 'the guards of the choice are not two sets of counts';
  // A guard cannot count more nodes outside their frame than the sheet has nodes.
  const nodes = Object.keys((model as LayoutModel).nodes ?? {}).length;
  for (const side of ['without', 'with'] as const) {
    const outside = ((guards as Record<string, RoomGuards>)[side]!).nodeOutsideFrame;
    if (outside > nodes) return `the ${side} guards count ${outside} nodes outside their frame, and the sheet has ${nodes} nodes`;
  }
  if (!Array.isArray(groups) || groups.some(id => typeof id !== 'string')) return 'the groups of the choice are not a list of ids';
  if (!final) return `a choice on a ${model.stage} model, which is no final layout`;
  // The groups, each by its id (R11): a group of the sheet that the rule may move, named once.
  const named = groups as string[];
  if (named.length === 0) return 'the choice names no group';
  const twice = named.find((id, index) => named.indexOf(id) !== index);
  if (twice !== undefined) return `the choice names the group ${twice} twice`;
  const sheet = model as LayoutModel, movers = roomyGroups(sheet);
  for (const id of named) {
    if (!Object.hasOwn(sheet.groups, id)) return `the choice names the group ${id}, which the sheet does not have`;
    if (!movers.has(id)) return `the choice names the group ${id}, which is no plain group without a routed link out`;
  }
  if (!(unifiedCompare(without, kept) < 0)) return 'a choice whose tally with the room is not better than its tally without it by the unified order';
  const measured = drawnTally(sheet);
  if (measured === undefined || !sameTally(measured, kept)) return 'a choice whose tally with the room is not the tally of the published model';
  const now = roomGuards(sheet), held = (guards as { with: RoomGuards; without: RoomGuards });
  if (ROOM_GUARD_KEYS.some(key => now[key] !== held.with[key])) return 'a choice whose guards with the room are not the counts of the published model';
  const rise = guardRise(held.without, held.with);
  if (rise !== undefined) return `a choice that a guard refuses: ${rise}`;
  if (taken.length !== 1 || taken[0]!.severity !== 'info' || taken[0]!.message !== takenMessage({ without, with: kept })) return 'a choice that is not named once';
  if (taken[0]!.stage !== ROOM_STAGE) return `the taken note has the stage ${taken[0]!.stage}, not ${ROOM_STAGE}`;
  // The owners of the note are the groups of the choice, matched by id and not by position (R11).
  const owners = taken[0]!.owners ?? [];
  const name = (owner: Owner): string => owner.kind === 'barCross' ? `${owner.node}/${owner.link}` : owner.id;
  const foreign = owners.find(owner => owner.kind !== 'group' || !named.includes(owner.id));
  if (foreign !== undefined) return `the taken note names ${name(foreign)}, which the choice does not name`;
  const ids = owners.map(name), again = ids.find((id, index) => ids.indexOf(id) !== index);
  if (again !== undefined) return `the taken note names ${again} twice`;
  const missing = [...named].sort(compareId).find(id => !ids.includes(id));
  if (missing !== undefined) return `the taken note does not name ${missing}`;
  return undefined;
}

/**
 * What is wrong with a room record that a restore reads and a publication of the pipeline does not (review 1, R5): a final layout whose record has
 * no `choice` is the trial run of a room choice. The command judges that run before it publishes it, so a saved final layout never holds it:
 * the file is unfinished or forged. The pipeline publishes the trial run itself (`publish`), so the check is the restore's alone.
 */
export function unjudgedRoom(model: Pick<LayoutModel, 'chordRoom' | 'stage'>): string | undefined {
  const room = model.chordRoom as unknown;
  return typeof room === 'object' && room !== null && !Array.isArray(room) && Object.keys(room).length === 0 && FINAL_STAGES.includes(model.stage)
    ? 'a final layout whose run with room the command did not judge' : undefined;
}
