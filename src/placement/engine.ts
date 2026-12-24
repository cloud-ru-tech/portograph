import type { Engine } from '../auto/types.js';
import type { InputDocument } from '../schema.js';
import { fail } from '../validation.js';
import type { InputWarning } from '../validation.js';
import type { CompiledPlacement } from './compile.js';

/** Only the grid engine gets attempts that solve the relations, so a filter without it is refused or named. */

const excludesGrid = (engine: Engine | undefined) => engine === 'free' || engine === 'general';

export function engineAllowed({ statements }: CompiledPlacement, engine: Engine | undefined): void {
  if (excludesGrid(engine) && statements.some(s => s.strength === 'required'))
    fail('$.placement', `Required placement needs grid. Remove --engine ${engine} or use --engine grid.`, 'PLACEMENT_ENGINE');
}

/** A sheet with preferences alone keeps the filter. A required relation is an error instead (`engineAllowed`). */
export function engineWarning(doc: InputDocument, engine: Engine | undefined): InputWarning | undefined {
  if (!excludesGrid(engine) || !doc.placement?.length || doc.placement.some(r => (r.strength ?? 'required') === 'required')) return;
  return { code: 'PLACEMENT_FILTERED', path: '$.placement', severity: 'warning',
    message: `--engine ${engine} excludes grid attempts. Preferences still count.` };
}
