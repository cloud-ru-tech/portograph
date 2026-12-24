import { differenceText, firstDifference, type Difference } from '../input-difference.js';
import type { InputDocument } from '../schema.js';
import { PlacementError } from '../placement/error.js';
import { canonicalStatements } from '../placement/statements.js';
import { digest } from './digest.js';

/** The part of a document that a saved layout depends on: its digest, and where two of them differ. */

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** A map without `key`, and `undefined` when nothing is left: an empty container is the same as an absent one. */
function without(value: object | undefined, key: string): Fields | undefined {
  const rest = Object.entries(value ?? {}).filter(([name, field]) => name !== key && field !== undefined);
  return rest.length ? Object.fromEntries(rest) : undefined;
}

/** `sheet.viewport` and `minScreenPx` only warn, so a saved layout does not depend on them: a changed value replays. */
function drawn(doc: InputDocument): InputDocument {
  const classes = Object.entries(doc.classes ?? {}).flatMap(([name, style]) => {
    const rest = without({ ...style, title: without(style.title, 'minScreenPx'), portLabel: without(style.portLabel, 'minScreenPx') }, '');
    return rest ? [[name, rest]] : [];
  });
  const { sheet, classes: _declared, ...others } = doc;
  const kept = without(sheet, 'viewport');
  return { ...others, ...(kept ? { sheet: kept } : {}), ...(classes.length ? { classes: Object.fromEntries(classes) } : {}) } as InputDocument;
}

/** Link and port order carry identity and stay. The order of `placement` and of its rows has no meaning. */
function projection(doc: InputDocument): Fields {
  const { placement: _authored, ...rest } = doc;
  const statements = canonicalStatements(doc);
  return {
    ...rest,
    ...(statements.length ? { placement: statements.map(({ operator, ids, strength }) => ({ [operator]: ids, strength })) } : {}),
  };
}

/** Equal to `digest(doc)` for a document without relations and without an empty `sheet` or `classes`. */
export const topologyDigest = (doc: InputDocument): string => digest(projection(drawn(doc)));

/** Whether a saved digest belongs to `doc`. Through 0.7 an authored empty `sheet` or `classes` was part of the
 * digest, so such a saved layout matches the document as authored. */
export const sameTopology = (saved: unknown, doc: InputDocument): boolean =>
  saved === topologyDigest(doc) || saved === digest(projection(doc));

/** The first statement, in canonical order, that differs, at its place in the supplied document. */
function placementDifference(saved: InputDocument, doc: InputDocument): Difference | undefined {
  const before = new Map(canonicalStatements(saved).map(s => [s.key, s])), after = canonicalStatements(doc);
  for (const s of after) {
    const old = before.get(s.key), keys = ['placement', s.index];
    if (!old) return { keys, before: undefined, after: s.ids };
    if (old.strength !== s.strength) return { keys: [...keys, 'strength'], before: old.strength, after: s.strength };
  }
  // Every supplied statement is in the saved layout, so the saved layout has one more.
  return before.size > after.length ? { keys: ['placement'], before: before.size, after: after.length } : undefined;
}

/**
 * Why a saved layout does not belong to `doc`: the first input path that differs in the canonical form. The saved
 * document is a claim (R5): it only words the error, and `differenceText` shows no text of the author.
 */
export function topologyMismatch(saved: unknown, doc: InputDocument): Error {
  const text = (reason: string) => `Saved layout belongs to a different topology: ${reason}. Run portograph layout again.`;
  try {
    if (!isRecord(saved)) throw new Error('No saved document');
    const before = saved as unknown as InputDocument, placed = placementDifference(before, doc);
    if (placed) return new PlacementError('PLACEMENT_MISMATCH', text(differenceText(placed)));
    const found = firstDifference(projection(drawn(before)), projection(drawn(doc)));
    return new Error(found ? text(differenceText(found))
      : 'The topology digest of the saved layout is damaged or modified. Run portograph layout again.');
  } catch {
    // An absent or damaged saved document has no topology to compare. The digests already differ.
    return new Error(text('its input is absent or damaged'));
  }
}
