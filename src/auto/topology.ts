import { differenceText, firstDifference, type Difference } from '../input-difference.js';
import type { InputDocument } from '../schema.js';
import { PlacementError } from '../placement/error.js';
import { canonicalStatements } from '../placement/statements.js';
import { digest } from './digest.js';

/** The part of a document that a saved layout depends on: its digest, and where two of them differ. */

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * `doc` as JSON holds it (an `undefined` field is no field), without `sheet.viewport` and `minScreenPx`: they only
 * warn, so a saved layout does not depend on them. The key order stays. With `prune`, a map that had entries and
 * lost all of them by this removal is gone; a map that was empty stays.
 */
function unwarned(doc: InputDocument, prune: boolean): InputDocument {
  const edit = (value: unknown, child: (key: string, value: unknown) => unknown): unknown => {
    if (!isRecord(value)) return value;
    const entries = Object.entries(value);
    const next = entries.flatMap(([key, held]) => { const kept = child(key, held); return kept === undefined ? [] : [[key, kept]]; });
    return prune && entries.length && !next.length ? undefined : Object.fromEntries(next);
  };
  const without = (value: unknown, leaf: string) => edit(value, (key, held) => key === leaf ? undefined : held);
  return edit(JSON.parse(JSON.stringify(doc)), (key, value) => key === 'sheet' ? without(value, 'viewport')
    : key === 'classes' ? edit(value, (_, style) => edit(style, (field, text) => field === 'line' ? text : without(text, 'minScreenPx')))
    : value) as InputDocument;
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

/** Equal to `digest(doc)` for a document without relations and without the warning fields. */
export const topologyDigest = (doc: InputDocument): string => digest(projection(unwarned(doc, true)));

/** Whether a saved digest belongs to `doc`. A `sheet` or `classes` with no entry left can stand in the saved
 * layout as an empty map or not at all, so both are tried. No tried form holds a warning field. */
export function sameTopology(saved: unknown, doc: InputDocument): boolean {
  let forms = [projection(unwarned(doc, true))];
  for (const key of ['sheet', 'classes']) forms = forms.flatMap(form => {
    if (Object.keys(form[key] ?? {}).length) return [form];
    const { [key]: _empty, ...rest } = form;
    return [rest, { ...rest, [key]: {} }];
  });
  return forms.some(form => saved === digest(form));
}

/** Whether an absent map and the `held` map at `path` are the same to a message. */
type Same = (path: readonly string[], held: unknown) => boolean;

/** A map of maps with nothing in them. */
const hollow = (value: unknown): boolean => isRecord(value) && Object.values(value).every(hollow);

/** Only `sheet`, `classes` and the maps of a class entry can hold nothing but warning fields. Every other empty map,
 * such as a group, is content. */
const emptied: Same = (path, held) => (path[0] === 'classes' || (path.length === 1 && path[0] === 'sheet')) && hollow(held);

/** The forms that `sameTopology` takes as one: `sheet` or `classes` with no entry, or none. */
const bare: Same = (path, held) => path.length === 1 && (path[0] === 'sheet' || path[0] === 'classes')
  && isRecord(held) && !Object.keys(held).length;

/** `value` without each map that `other` does not have and that is `same` as absent. */
function aligned(value: unknown, other: unknown, same: Same, path: readonly string[] = []): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, held]) => {
    const at = [...path, key], both = isRecord(other) && Object.hasOwn(other, key);
    return !both && same(at, held) ? [] : [[key, both ? aligned(held, other[key], same, at) : held]];
  }));
}

/** The first difference of the two documents without their warning fields, in the key order of `doc`. */
function topologyDifference(before: InputDocument, doc: InputDocument): Difference | undefined {
  const compare = (prune: boolean, same: Same) => {
    const old = projection(unwarned(before, prune)), now = projection(unwarned(doc, prune));
    return firstDifference(aligned(old, now, same), aligned(now, old, same));
  };
  // The second look is at what the digest reads: a typed class without a field differs there, so it has a path.
  return compare(false, emptied) ?? compare(true, bare);
}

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
    const found = topologyDifference(before, doc);
    return new Error(found ? text(differenceText(found))
      : 'The topology digest of the saved layout is damaged or modified. Run portograph layout again.');
  } catch {
    // An absent or damaged saved document has no topology to compare. The digests already differ.
    return new Error(text('its input is absent or damaged'));
  }
}
