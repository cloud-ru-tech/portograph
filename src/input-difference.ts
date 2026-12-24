import { LABEL_TURNS, LINE_STYLES, PLACEMENT_STRENGTHS } from './schema.js';

/** One place where two JSON values differ. An absent value is `undefined`. */
export interface Difference { keys: (string | number)[]; before: unknown; after: unknown }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const field = (value: Record<string, unknown>, key: string) => Object.hasOwn(value, key) ? value[key] : undefined;

/** The first place where `before` and `after` differ. The values compare as a saved JSON file holds them: key order,
 * an `undefined` field and the sign of 0 are no difference, list order is one. The order of the keys of `after`
 * decides which place is first; keys of `before` alone follow in sorted order, so the answer does not depend on the
 * key order of a saved file. */
export function firstDifference(before: unknown, after: unknown, keys: (string | number)[] = []): Difference | undefined {
  if (before === after) return undefined;
  if (!isObject(before) || !isObject(after) || Array.isArray(before) !== Array.isArray(after)) return { keys, before, after };
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      const found = firstDifference(before[i], after[i], [...keys, i]);
      if (found) return found;
    }
    return undefined;
  }
  const only = Object.keys(before).filter(key => !Object.hasOwn(after, key)).sort();
  for (const key of [...Object.keys(after), ...only]) {
    const found = firstDifference(field(before, key), field(after, key), [...keys, key]);
    if (found) return found;
  }
  return undefined;
}

const LIMIT = { key: 40, path: 240 } as const;
const cut = (text: string, limit: number) => text.length > limit ? text.slice(0, limit - 3) + '...' : text;

/** A key or an id for a message: control, format and line separator characters escaped, and a limited length. */
export const safeText = (text: string): string => cut(text, LIMIT.key)
  .replace(/[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}]/gu, c => Array.from({ length: c.length }, (_, i) => '\\u' + c.charCodeAt(i).toString(16).padStart(4, '0')).join(''));

/** The path of a difference for a message, such as `$.classes.edge.title.fontSize`. */
export const pathText = (keys: readonly (string | number)[]): string =>
  cut('$' + keys.map(key => typeof key === 'number' ? `[${key}]` : '.' + safeText(key)).join(''), LIMIT.path);

/** The input fields whose value a message can show: a number, or one of the fixed words of the schema. Each other
 * field can hold text of the author, so a message gives its path only. `*` is any key. */
const SHOWN: [path: string, words: readonly string[]][] = [
  ['classes.*.title.fontSize', []],
  ['classes.*.portLabel.fontSize', []],
  ['classes.*.portLabel.turn', LABEL_TURNS],
  ['classes.*.line', LINE_STYLES],
  ['placement.*.strength', PLACEMENT_STRENGTHS],
  ['sheet.flow', ['TB', 'BT', 'LR', 'RL']],
  ['sheet.nodeContent', ['stacked', 'card']],
  ['sheet.nodeLabelWrap', []],
];

/** Whether `value` is absent, a number or one of `words`. A damaged file can hold any text in any field. */
export const showable = (value: unknown, words: readonly string[]): boolean =>
  value === undefined || typeof value === 'number' || (typeof value === 'string' && words.includes(value));

/** The text of a shown value. */
export const valueText = (value: unknown): string => value === undefined ? 'absent' : String(value);

/** What differs between a saved input and the supplied one. No text of the author is in it. */
export function differenceText({ keys, before, after }: Difference): string {
  const path = pathText(keys);
  const words = SHOWN.find(([pattern]) => {
    const parts = pattern.split('.');
    return parts.length === keys.length && parts.every((part, i) => part === '*' || part === keys[i]);
  })?.[1];
  return words && showable(before, words) && showable(after, words)
    ? `${path} is ${valueText(before)} in the saved layout and ${valueText(after)} in the input` : `${path} differs`;
}
