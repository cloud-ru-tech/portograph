import type { InputDocument } from '../schema.js';
import { canonicalStatements, statementPath } from '../placement/statements.js';
import { digest } from './digest.js';

/** The part of a document that a saved layout depends on, and its digest. */

type Fields = Record<string, unknown>;
const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);

/** `value` without `key`: the same object when it has no such key, undefined when nothing else was in it. */
function without(value: unknown, key: string): unknown {
  if (!isRecord(value) || !Object.hasOwn(value, key)) return value;
  const { [key]: _omitted, ...rest } = value;
  return Object.keys(rest).length ? rest : undefined;
}
function replace(value: Fields, key: string, next: unknown): Fields | undefined {
  if (next === value[key]) return value;
  return next === undefined ? without(value, key) as Fields | undefined : { ...value, [key]: next };
}

/** `sheet.viewport` and `minScreenPx` only make a warning, which a replay computes again. They change no drawing. */
function withoutScreen(doc: Fields): Fields {
  let result = replace(doc, 'sheet', without(doc.sheet, 'viewport'))!;
  if (!isRecord(doc.classes)) return result;
  let classes: Fields | undefined = doc.classes;
  for (const [name, style] of Object.entries(doc.classes)) {
    if (!isRecord(style)) continue;
    let kept: Fields | undefined = style;
    for (const text of ['title', 'portLabel']) if (kept) kept = replace(kept, text, without(kept[text], 'minScreenPx'));
    if (kept !== style && classes) classes = replace(classes, name, kept);
  }
  result = replace(result, 'classes', classes)!;
  return result;
}

/** Link and port order carry identity and stay. The order of `placement` and of its rows has no meaning. */
function projection(doc: InputDocument): Fields {
  const { placement: _authored, ...rest } = doc;
  const statements = canonicalStatements(doc);
  return {
    ...withoutScreen(rest),
    ...(statements.length ? { placement: statements.map(({ operator, ids, strength }) => ({ [operator]: ids, strength })) } : {}),
  };
}

/** Equal to `digest(doc)` for a document without relations and screen fields, as every saved layout through 0.7 has it. */
export const topologyDigest = (doc: InputDocument): string => digest(projection(doc));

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
function placementPath(saved: InputDocument, doc: InputDocument): string | undefined {
  const before = new Map(canonicalStatements(saved).map(s => [s.key, s])), after = canonicalStatements(doc);
  for (const s of after) {
    const old = before.get(s.key);
    if (!old) return statementPath(s);
    if (old.strength !== s.strength) return `${statementPath(s)}.strength`;
  }
  // Every supplied statement is in the saved layout, so the saved layout has one more.
  return before.size > after.length ? '$.placement' : undefined;
}

/** The first input path at which the topology of a saved layout differs from the supplied one. */
export function topologyDifference(saved: InputDocument, doc: InputDocument): { path: string; placement: boolean } | undefined {
  const placed = placementPath(saved, doc);
  if (placed) return { path: placed, placement: true };
  const path = firstPath(projection(saved), projection(doc), '$');
  return path === undefined ? undefined : { path, placement: false };
}
