import type { Drawing } from '../src/auto/types.js';
import type { InputDocument } from '../src/schema.js';
/** Seeded edits of a topology; see `edit-lib.mjs`. */
export const EDITS: string[];
export const JOINS: Record<string, number>;
export function seeded(seed: string): () => number;
export function edited(source: InputDocument, kind: string, seed: string, ids: string[], drawing?: Drawing): { doc: InputDocument; target: string; origin: number[]; parts?: string[] } | undefined;
