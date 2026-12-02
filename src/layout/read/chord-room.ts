import type { LayoutModel, RunTally } from '../../model/layout.js';
import { measuredTally, unifiedCompare, countOfTally, removedLinks } from '../turn-measure.js';
import { added, gateFindings } from '../trial-findings.js';
import { FINAL_STAGES } from '../mutation.js';
import { PLACEMENT_EPS } from '../tolerance.js';
import { isTally, sameTally } from './move-before-grow.js';
import { LIFT_SIZE_CAP } from '../lift.js';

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
 */
export const ROOM_SIZE_CAP = LIFT_SIZE_CAP;
/** The stage of the four notes: the command writes them, the record check reads them. */
export const ROOM_STAGE = 'placement';

/**
 * Test only: `beforeTrial` runs when the room choice starts its trial run, so a test can count the trials and expire a budget; `sizeCap`
 * replaces `ROOM_SIZE_CAP`, so a test reaches the cap on a small sheet.
 */
export const roomChoiceTest: { beforeTrial?: () => void; sizeCap?: number } = {};

/** The verdict of the room choice (`judgeRoomChoice`): whether the run with room publishes, why not, and the two tallies when both runs scored. */
export interface RoomChoice { keep: boolean; reason?: string; tallies?: { without: RunTally; with: RunTally } }

const counts = (tally: RunTally): string => { const count = countOfTally(tally); return `${count.bent} bent links, ${count.turns} turns and ${count.crossings} crossings`; };

/**
 * The one judge of the room choice: a whole-sheet choice, as the growth choice is (`judgeGrowthChoice`). The run with room is kept only when
 * all of these hold on the two published sheets:
 * - it draws every link the run without room draws (`removedLinks`, by identity);
 * - it is better by the unified order (`unifiedCompare`: fewer bent links over both layers, then fewer turns, then fewer crossings), so no
 *   sheet gets more bent links by the rule, and a room that buys nothing does not widen the sheet;
 * - it has no error-gate finding that the run without room does not have (`gateFindings`, by face);
 * - it is not wider than `limits.maxWidth`, the width limit of the publication fit (`FitLimits`): under `layout.maxWidth` (ADR-0024) the
 *   budget, or the width of the picked run when that run missed the budget. The aspect aim (ADR-0025) is no gate and refuses nothing.
 * A tie keeps the run without room, and so does a run that does not score.
 */
export function judgeRoomChoice(without: LayoutModel, room: LayoutModel, limits: { maxWidth?: number } = {}): RoomChoice {
  const base = measuredTally(without), trial = measuredTally(room);
  if (base === undefined || trial === undefined) return { keep: false, reason: 'one of the two runs does not score' };
  const tallies = { without: base, with: trial };
  const removed = removedLinks(without, room);
  if (removed.length > 0) return { keep: false, tallies, reason: `the run with the room removes ${removed.slice(0, 3).join(', ')}` };
  if (!(unifiedCompare(base, trial) < 0)) return { keep: false, tallies, reason: `the sheet is not better with the room by the unified order (${counts(trial)}, against ${counts(base)} without it)` };
  const errorsThen = gateFindings(without, 'error', 'face'), errorsNow = gateFindings(room, 'error', 'face');
  if (errorsThen === undefined || errorsNow === undefined) return { keep: false, tallies, reason: 'one of the two runs does not score' };
  const gates = added(errorsNow.findings, errorsThen.findings);
  if (gates.length > 0) return { keep: false, tallies, reason: `the run with the room has gate findings the run without it does not have (${gates.slice(0, 3).join('; ')})` };
  const width = room.canvas?.width ?? 0;
  if (limits.maxWidth !== undefined && width > limits.maxWidth + PLACEMENT_EPS)
    return { keep: false, tallies, reason: `the sheet is ${width.toFixed(2)} px wide with the room, past the width limit of ${limits.maxWidth.toFixed(2)} px` };
  return { keep: true, tallies };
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
 * What is wrong with the room record (`LayoutModel.chordRoom`) and its notes, or undefined (R5: the publication and the restore refuse a record
 * the command cannot have written). The check reads the record and measures the published sheet; it does not decide the choice again.
 * - No record: the run placed without room, so it has no taken note.
 * - A record without `choice`: the trial run, which the command has not judged. It has none of the four notes.
 * - A record with `choice`: exactly the shape `roomChoice` writes, on a final layout; the `with` tally is the one the judge's measure
 *   (`measuredTally`) reads on the published model now, and it is better than the `without` tally by the judge's comparator (`unifiedCompare`).
 *   The `without` tally is evidence only. One taken note names the two tallies. The record excuses no gate.
 */
export function chordRoomFault(model: Pick<LayoutModel, 'diagnostics' | 'chordRoom'> & Partial<LayoutModel>): string | undefined {
  const room = model.chordRoom as unknown;
  const notes = (code: string) => model.diagnostics.filter(note => note.code === code);
  const taken = notes(CHORD_ROOM_TAKEN);
  if (room === undefined) return taken.length ? 'a taken note without a record' : undefined;
  if (typeof room !== 'object' || room === null || Array.isArray(room)) return 'the record is not an object';
  if (notes(CHORD_ROOM_DECLINED).length || notes(CHORD_ROOM_TRIAL_SKIPPED).length || notes(CHORD_ROOM_SIZE_CAPPED).length) return 'a run with room that names a declined, a skipped or a capped trial';
  const keys = Object.keys(room).sort().join(',');
  if (keys === '') return taken.length ? 'a taken note without a choice' : undefined;
  if (keys !== 'choice') return 'the record has an unknown field';
  const choice = (room as { choice: unknown }).choice;
  if (typeof choice !== 'object' || choice === null || Array.isArray(choice) || Object.keys(choice).sort().join(',') !== 'with,without') return 'the choice is not a with and a without tally';
  const { with: kept, without } = choice as Record<string, unknown>;
  if (!isTally(kept) || !isTally(without)) return 'a tally of the choice is not a tally';
  if (model.stage === undefined || !FINAL_STAGES.includes(model.stage)) return `a choice on a ${model.stage} model, which is no final layout`;
  if (!(unifiedCompare(without, kept) < 0)) return 'a choice whose tally with the room is not better than its tally without it by the unified order';
  const measured = measuredTally(model as LayoutModel);
  if (measured === undefined || !sameTally(measured, kept)) return 'a choice whose tally with the room is not the tally of the published model';
  if (taken.length !== 1 || taken[0]!.severity !== 'info' || taken[0]!.message !== takenMessage({ without, with: kept })) return 'a choice that is not named once';
  if (taken[0]!.stage !== ROOM_STAGE) return `the taken note has the stage ${taken[0]!.stage}, not ${ROOM_STAGE}`;
  return undefined;
}
