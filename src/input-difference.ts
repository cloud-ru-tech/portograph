/** One place where two JSON values differ. An absent value is `undefined`. */
export interface Difference { path: string; before: unknown; after: unknown }

const isObject = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null;
const field = (value: Record<string, unknown>, key: string) => Object.hasOwn(value, key) ? value[key] : undefined;

/** The first place where `before` and `after` differ, as a path such as `$.classes.edge.title.fontSize`.
 * The values compare as `digest` reads them: key order and an `undefined` field are no difference, list
 * order is one. The order of the keys of `after` decides which place is first; keys of `before` alone
 * follow in sorted order, so the answer does not depend on the key order of a saved file. */
export function firstDifference(before: unknown, after: unknown, path = '$'): Difference | undefined {
  if (Object.is(before, after)) return undefined;
  if (!isObject(before) || !isObject(after) || Array.isArray(before) !== Array.isArray(after)) return { path, before, after };
  if (Array.isArray(before) && Array.isArray(after)) {
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      const found = firstDifference(before[i], after[i], `${path}[${i}]`);
      if (found) return found;
    }
    return undefined;
  }
  const only = Object.keys(before).filter(key => !Object.hasOwn(after, key)).sort();
  for (const key of [...Object.keys(after), ...only]) {
    const found = firstDifference(field(before, key), field(after, key), `${path}.${key}`);
    if (found) return found;
  }
  return undefined;
}

/** A short text for one side of a difference. A map or a list is named, not printed. */
export function valueText(value: unknown): string {
  if (value === undefined) return 'absent';
  if (isObject(value)) return Array.isArray(value) ? 'a list' : 'a map';
  const text = JSON.stringify(value);
  return text.length > 60 ? text.slice(0, 57) + '...' : text;
}
