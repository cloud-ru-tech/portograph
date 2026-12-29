import type { InputDocument } from '../src/schema.js';
import type { Drawing } from '../src/auto/types.js';
import type { IncrementalReport, makeNetwork, placementReport } from '../src/index.js';
/** The rules of an incremental layout; see `edit-checks.mjs`. */
export interface Edit { doc: InputDocument; next: InputDocument; ids: string[]; nextIds: string[]; origin: number[]; report: IncrementalReport; old: Drawing; drawing: Drawing }
export function editProblems(api: { makeNetwork: typeof makeNetwork; placementReport: typeof placementReport }, edit: Edit, levelOne: (more: number, firm?: boolean, order?: string, beside?: boolean) => Drawing | undefined): Record<string, string[]>;
