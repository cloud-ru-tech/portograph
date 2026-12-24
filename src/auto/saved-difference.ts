import { differenceText, firstDifference, safeText, showable, valueText } from '../input-difference.js';
import type { InputDocument } from '../schema.js';
import { bodyField, pinField, placedSize } from './network-match.js';
import type { Drawing, Network } from './types.js';

/** Why a saved layout does not belong to `doc`: the first input path that differs. */
export function topologyDifference(saved: unknown, doc: InputDocument): string {
  if (typeof saved !== 'object' || saved === null) return 'the saved layout holds no input to compare';
  const found = firstDifference(saved, doc);
  // The topology digest differs, but the two topologies do not: the digest itself is wrong.
  return found ? differenceText(found) : 'its topology digest is damaged or modified';
}

/** The words of the drawing fields that a message can show. A caption text, a class or an icon is not shown. */
const WORDS: Record<string, readonly string[]> = { labelStyle: ['compact'], contentStyle: ['stacked', 'card'] };
const NUMBERS = /^(?:(?:label|title|description)\.(?:font|weight|lineHeight|w|h)|w|h|textRotation)$/;

const valueAt = (object: object, path: string): unknown =>
  path.split('.').reduce<unknown>((value, key) => (value as Record<string, unknown> | undefined)?.[key], object);

function fieldText(what: string, path: string, drawn: object, expected: object): string {
  const before = valueAt(drawn, path), after = valueAt(expected, path), words = WORDS[path] ?? [];
  return (words.length || NUMBERS.test(path)) && showable(before, words) && showable(after, words)
    ? `${what} ${path} is ${valueText(before)} in the drawing and must be ${valueText(after)}` : `${what} ${path} differs`;
}

/** The first field that the input measures or decides and that the drawing holds with another value,
 * with the name of its object. Undefined when these fields agree; then the geometry alone is wrong. */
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
  return undefined;
}
