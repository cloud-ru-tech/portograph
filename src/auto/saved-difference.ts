import { safeText, showable, valueText } from '../input-difference.js';
import { bodyField, pinField, placedSize } from './network-match.js';
import type { Drawing, Network } from './types.js';

/** The words of the drawing fields that a message can show. A caption text, a class or an icon is not shown. */
const WORDS: Record<string, readonly string[]> = { labelStyle: ['compact'], turn: ['always'], contentStyle: ['stacked', 'card'] };
const NUMBERS = /^(?:(?:label|title|description)\.(?:font|weight|lineHeight|w|h)|w|h|fan|textRotation)$/;

const valueAt = (object: object, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], object);

function fieldText(what: string, path: string, drawn: object, expected: object): string {
  const before = valueAt(drawn, path), after = valueAt(expected, path), words = WORDS[path] ?? [];
  return (words.length || NUMBERS.test(path)) && showable(before, words) && showable(after, words)
    ? `${what} ${path} is ${valueText(before)} in the drawing and must be ${valueText(after)}` : `${what} ${path} differs`;
}

/** The first record that is in the drawing twice, or that the input does not have (CODING_STANDARDS R11). */
function extraRecord<T extends { id: string }>(expected: readonly T[], drawn: readonly T[], what: (record: T) => string): string | undefined {
  const known = new Set(expected.map(r => r.id)), seen = new Set<string>();
  for (const record of drawn) {
    if (!known.has(record.id)) return `${what(record)} is not in the input`;
    if (seen.has(record.id)) return `${what(record)} is in the drawing more than once`;
    seen.add(record.id);
  }
  return undefined;
}

/** The first field that the input measures or decides and that the drawing holds with another value,
 * with the name of its object, else the first record that is too many. Undefined when these agree; then the
 * geometry alone is wrong. */
export function measuredDifference(net: Network, drawing: Drawing): string | undefined {
  const items = new Map(drawing.items.map(b => [b.id, b]));
  for (const item of net.items) {
    const b = items.get(item.id), what = `${item.kind} ${safeText(item.id)}`;
    if (!b) return `${what} is absent in the drawing`;
    const field = bodyField(item, b);
    if (field) return fieldText(what, field, b, item);
  }
  const pins = new Map(drawing.pins.map(p => [p.id, p]));
  for (const pin of net.pins) {
    const p = pins.get(pin.id), what = `port ${safeText(pin.id)}`;
    if (!p) return `${what} is absent in the drawing`;
    const field = pinField(pin, p);
    if (field) return fieldText(what, field, p, { ...pin, ...placedSize(pin, p) });
  }
  const kinds = new Set(['node', 'group', 'mesh']);
  return extraRecord(net.items, drawing.items, b => `${kinds.has(b.kind) ? b.kind : 'item'} ${safeText(String(b.id))}`)
    ?? extraRecord(net.pins, drawing.pins, p => `port ${safeText(String(p.id))}`);
}
