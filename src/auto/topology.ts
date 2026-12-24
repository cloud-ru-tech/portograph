import type { InputDocument } from '../schema.js';
import { PlacementError } from '../placement/error.js';
import { canonicalStatements, statementPath } from '../placement/statements.js';
import { digest } from './digest.js';

/** The part of a document that a saved layout depends on: its digest, and where two of them differ. */

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** Link and port order carry identity and stay. The order of `placement` and of its rows has no meaning. */
function projection(doc: InputDocument): Fields {
  const { placement: _authored, ...rest } = doc;
  const statements = canonicalStatements(doc);
  return {
    ...rest,
    ...(statements.length ? { placement: statements.map(({ operator, ids, strength }) => ({ [operator]: ids, strength })) } : {}),
  };
}

/** Equal to `digest(doc)` for a document without relations, as every saved layout through 0.7 has it. */
export const topologyDigest = (doc: InputDocument): string => digest(projection(doc));

/** The first path that differs. The keys are sorted: the key order of a saved file has no meaning. */
function firstPath(a: unknown, b: unknown, path: string): string | undefined {
  if (Object.is(a, b)) return;
  const lists = Array.isArray(a) && Array.isArray(b);
  if (!lists && !(isRecord(a) && isRecord(b))) return path;
  const keys = lists ? Array.from({ length: Math.max(a.length, b.length) }, (_, i) => String(i))
    : [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  for (const key of keys) {
    const found = firstPath((a as Fields)[key], (b as Fields)[key], lists ? `${path}[${key}]` : `${path}.${key}`);
    if (found) return found;
  }
  return;
}

/** The first statement, in canonical order, that differs, at its place in the supplied document. */
function placementDifference(saved: InputDocument, doc: InputDocument): string | undefined {
  const before = new Map(canonicalStatements(saved).map(s => [s.key, s])), after = canonicalStatements(doc);
  for (const s of after) {
    const old = before.get(s.key);
    if (!old) return statementPath(s);
    if (old.strength !== s.strength) return `${statementPath(s)}.strength: it is ${old.strength} in the saved layout and ${s.strength} in the input`;
  }
  // Every supplied statement is in the saved layout, so the saved layout has one more.
  return before.size > after.length ? '$.placement' : undefined;
}

/**
 * Why a saved layout does not belong to `doc`. The saved document is a claim (R5): it only words the error. The text
 * gives paths and words of the schema, never a label or a `meta` value of the author.
 */
export function topologyMismatch(saved: unknown, doc: InputDocument): Error {
  const advice = '. Run portograph layout again.';
  try {
    const placed = placementDifference(saved as InputDocument, doc);
    if (placed) return new PlacementError('PLACEMENT_MISMATCH', 'Saved topology differs at ' + placed + advice);
    const path = firstPath(projection(saved as InputDocument), projection(doc), '$');
    return new Error(path ? `Saved layout belongs to a different topology: ${path} differs${advice}`
      : 'The topology digest of the saved layout is damaged or modified' + advice);
  } catch {
    // A damaged saved document has no topology to compare. The digests already differ.
    return new Error('Saved layout belongs to a different topology' + advice);
  }
}
