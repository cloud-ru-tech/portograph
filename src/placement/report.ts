import type { Scene } from '../auto/types.js';
import type { InputWarning } from '../validation.js';
import type { CompiledPlacement, CompiledStatement } from './compile.js';
import type { Witness } from './heights.js';
import { gapText, measurePlacement, rangeText } from './measure.js';
import type { PlacementRecord } from './measure.js';
import { byCode, isRequired, statementPath, statementText } from './statements.js';
import type { Statement } from './statements.js';

/** What a drawing shows of each authored statement, for a person and for a tool. It reads the one measurement (`measure.ts`). */

/** Why a preference can hold in no drawing: the required statements against it, and one sentence for each frame that joins them. */
export interface PlacementConflict {
  statements: (Pick<Statement, 'operator' | 'ids'> & { path: string })[];
  facts: string[];
}
export interface PlacementOutcome extends Pick<PlacementRecord, 'operator' | 'ids' | 'strength' | 'held' | 'range' | 'gap' | 'limiting'> {
  /** The authored statement, as a path of the input. */
  path: string;
  /** Only on a preference that contradicts the requirements. It has no cost in the ranking and is no miss. */
  conflict?: PlacementConflict;
}

/** In canonical order, so that the authored order of the statements changes only the paths. */
const conflictOf = (statement: CompiledStatement, { statements, facts }: Witness): PlacementConflict => ({
  statements: statements.filter(s => s.key !== statement.key).sort((a, b) => byCode(a.key, b.key)).map(s => ({ path: statementPath(s), operator: s.operator, ids: s.ids })),
  facts: [...facts].sort(byCode),
});

/** The outcome of each statement on a valid scene, in canonical order. A statement on missing geometry has none. */
export function placementOutcomes(compiled: CompiledPlacement, scene: Scene): PlacementOutcome[] {
  const conflicts = new Map(compiled.proof.conflicts.map(c => [c.statement.key, conflictOf(c.statement, c.witness)]));
  return measurePlacement(compiled, scene).records.map(({ operator, ids, strength, held, range, gap, limiting, index, key }) => {
    const conflict = conflicts.get(key);
    return {
      path: statementPath({ index }), operator, ids, strength, held, ...(range === undefined ? {} : { range }), ...(gap === undefined ? {} : { gap }),
      ...(limiting ? { limiting } : {}), ...(conflict ? { conflict } : {}),
    };
  });
}

function conflictWarning(outcome: Pick<PlacementOutcome, 'path' | 'operator' | 'ids'>, { statements, facts }: PlacementConflict): InputWarning {
  return {
    code: 'PLACEMENT_CONFLICT', path: outcome.path, severity: 'warning',
    message: [`Preferred ${statementText(outcome)} contradicts required ${statements.map(s => `${s.path} ${statementText(s)}`).join(' and ')}.`, ...facts].join(' '),
  };
}

/** One warning for each preference that contradicts the requirements. The input alone proves it. */
export const conflictWarnings = ({ proof }: CompiledPlacement): InputWarning[] =>
  proof.conflicts.map(({ statement, witness }) => conflictWarning({ ...statement, path: statementPath(statement) }, conflictOf(statement, witness)));

function outcomeText({ operator, ids, strength, held, range, gap, limiting }: PlacementOutcome) {
  const text = `${isRequired({ strength }) ? 'Required' : 'Preferred'} ${statementText({ operator, ids })} ${held ? 'holds' : 'missed'}.`;
  const others = limiting?.filter(id => !ids.includes(id)) ?? [];
  // Two nodes of a row need no name; of a longer or a joined row, name the ends of the range.
  if (range !== undefined) return `${text} Centre range ${rangeText(range)}${limiting && (ids.length > 2 || others.length) ? ` between ${limiting.join(' and ')}` : ''}.`;
  if (gap === undefined) return text + ' No other member to compare.';
  // An expanded statement names the member that it meets.
  return `${text} Minimum gap ${gapText(gap)}${others.length ? ` to ${others.join(' and ')}` : ''}.`;
}

/**
 * One event for each outcome: a warning for a miss, the warning of a proven conflict (never a miss as well), and
 * information for a statement that holds.
 */
export const outcomeEvents = (outcomes: readonly PlacementOutcome[]): InputWarning[] => outcomes.map(outcome => outcome.conflict
  ? conflictWarning(outcome, outcome.conflict)
  : { code: outcome.held ? 'PLACEMENT_HELD' : 'PLACEMENT_MISSED', path: outcome.path, severity: outcome.held ? 'info' : 'warning', message: outcomeText(outcome) });
