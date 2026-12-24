import type { Engine } from '../auto/types.js';
import { fail } from '../validation.js';
import type { InputWarning } from '../validation.js';
import type { CompiledPlacement } from './compile.js';
import { isRequired } from './statements.js';
import type { Statement } from './statements.js';

/** Only the grid engine gets attempts that solve the relations, so a filter without it is refused or named. */

const excludesGrid = (engine: Engine | undefined) => engine === 'free' || engine === 'general';

export function engineAllowed({ requirements }: CompiledPlacement, engine: Engine | undefined): void {
  if (excludesGrid(engine) && requirements.length)
    fail('$.placement', `Required placement needs grid. Remove --engine ${engine} or use --engine grid.`, 'PLACEMENT_ENGINE');
}

/** A sheet with preferences alone keeps the filter. A required relation is an error instead (`engineAllowed`). */
export function engineWarning(statements: readonly Statement[], engine: Engine | undefined): InputWarning | undefined {
  if (!excludesGrid(engine) || !statements.length || statements.some(isRequired)) return;
  return { code: 'PLACEMENT_FILTERED', path: '$.placement', severity: 'warning',
    message: `--engine ${engine} excludes grid attempts. Preferences still count.` };
}
