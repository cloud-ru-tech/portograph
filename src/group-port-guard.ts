import { InputError } from './validation.js';

/** The route CLI still imports this formatter. Validation failures carry their own path. */
export const handGroupPortDiagnostic = (error: unknown): string | undefined =>
  error instanceof InputError ? error.message : undefined;
