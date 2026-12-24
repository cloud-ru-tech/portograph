import { InputError } from '../validation.js';

export type PlacementErrorCode = 'PLACEMENT_VIOLATION' | 'PLACEMENT_MISMATCH';

/** A saved layout or drawing that does not agree with the relations of its topology. */
export class PlacementError extends Error {
  constructor(readonly code: PlacementErrorCode, message: string) {
    super(message);
    this.name = 'PlacementError';
  }
}

/** The search ran, or the geometry is there, and the result is not valid. Every other code is a fault of the input. */
const results = new Set(['PLACEMENT_EXHAUSTED', 'PLACEMENT_VIOLATION']);

/** The CLI status and diagnostic of a placement error, from its code, whatever phase raised it. Undefined for any other error. */
export function placementFailure(error: unknown) {
  if (!(error instanceof Error) || !('code' in error) || typeof error.code !== 'string' || !error.code.startsWith('PLACEMENT_')) return;
  const { code, message } = error;
  const input = error instanceof InputError ? { path: error.path, message: message.slice(error.path.length + 2) } : { message };
  return { status: results.has(code) ? 3 : 2, diagnostic: { code, ...input } };
}
