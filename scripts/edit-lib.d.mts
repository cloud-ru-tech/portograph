import type { InputDocument } from '../src/schema.js';
/** Seeded edits of a topology; see `edit-lib.mjs`. */
export const EDITS: string[];
export function seeded(seed: string): () => number;
export function edited(source: InputDocument, kind: string, seed: string, ids: string[]): { doc: InputDocument; target: string; origin: number[] } | undefined;
