import { differenceText, firstDifference, type Difference } from '../input-difference.js';
import type { InputDocument } from '../schema.js';
import { PlacementError } from '../placement/error.js';
import { canonicalStatements } from '../placement/statements.js';
import { list } from '../validation.js';
import { digest } from './digest.js';

/** The part of a document that a saved layout depends on: its digest, and where two of them differ. */

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** An empty list has no group port content. Preserve the group and its other fields. */
export function omitEmptyGroupPorts(groups: InputDocument['groups']): InputDocument['groups'] {
  return Object.fromEntries(Object.entries(groups).map(([id, group]) => {
    const { ports, ...content } = group;
    return [id, ports !== undefined && !list(ports, `$.groups.${id}.ports`).length ? content : group];
  }));
}

/** `doc` as JSON holds it, without warning-only fields or empty group port lists.
 * The key order and the maps stay. */
function withoutIgnoredFields(doc: InputDocument): InputDocument {
  const plain = JSON.parse(JSON.stringify({ ...doc, groups: omitEmptyGroupPorts(doc.groups) })) as InputDocument;
  delete plain.sheet?.viewport;
  for (const style of Object.values(plain.classes ?? {})) {
    delete style.title?.minScreenPx;
    delete style.portLabel?.minScreenPx;
  }
  return plain;
}

/** `map` without each map in it that holds nothing, at any depth: in `classes`, that is no entry and no field. */
const filled = (map: object): Fields => Object.fromEntries(Object.entries(map).flatMap(([key, held]) => {
  const next: unknown = isRecord(held) ? filled(held) : held;
  return isRecord(next) && !Object.keys(next).length ? [] : [[key, next]];
}));

/** The form that the digest reads. `sheet` and `classes` are gone when they had entries and lost all of them; a map
 * that was empty stays. */
function normal(doc: InputDocument): InputDocument {
  const plain = withoutIgnoredFields(doc);
  if (doc.sheet?.viewport && !Object.keys(plain.sheet!).length) delete plain.sheet;
  if (plain.classes && Object.keys(plain.classes).length) {
    const classes = filled(plain.classes) as InputDocument['classes'];
    if (Object.keys(classes!).length) plain.classes = classes;
    else delete plain.classes;
  }
  return plain;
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

/** Equal to `digest(doc)` without relations, warning fields, or empty group port lists. */
export const topologyDigest = (doc: InputDocument): string => digest(projection(normal(doc)));

/** Whether a saved digest belongs to `doc`. A `sheet` or `classes` with no entry left can stand in the saved
 * layout as an empty map or not at all, so both are tried. No tried form holds a warning field. */
export function sameTopology(saved: unknown, doc: InputDocument): boolean {
  let forms = [projection(normal(doc))];
  for (const key of ['sheet', 'classes']) forms = forms.flatMap(form => {
    if (Object.keys(form[key] ?? {}).length) return [form];
    const { [key]: _empty, ...rest } = form;
    return [rest, { ...rest, [key]: {} }];
  });
  return forms.some(form => saved === digest(form));
}

/** A map of maps with nothing in them. */
const hollow = (value: unknown): boolean => isRecord(value) && Object.values(value).every(hollow);

/** `value` without each map that `other` does not have and that can be left of warning fields only: `sheet`,
 * `classes` and the maps of a class entry. Every other empty map, such as a group, is content. */
function aligned(value: unknown, other: unknown, path: readonly string[] = []): unknown {
  if (!isRecord(value)) return value;
  return Object.fromEntries(Object.entries(value).flatMap(([key, held]) => {
    const at = [...path, key], both = isRecord(other) && Object.hasOwn(other, key);
    const droppable = at[0] === 'classes' || (at.length === 1 && at[0] === 'sheet');
    return !both && droppable && hollow(held) ? [] : [[key, both ? aligned(held, other[key], at) : held]];
  }));
}

/** The first difference with ignored fields omitted, in the key order of `doc`. The maps stay,
 * so that a path reaches the field, and `aligned` makes what `sameTopology` takes as one show no difference. */
function topologyDifference(before: InputDocument, doc: InputDocument): Difference | undefined {
  const old = projection(withoutIgnoredFields(before)), now = projection(withoutIgnoredFields(doc));
  return firstDifference(aligned(old, now), aligned(now, old));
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
