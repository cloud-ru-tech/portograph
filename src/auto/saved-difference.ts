import { showable, valueText } from '../input-difference.js';
import { byId, itemName, linkName, portName, referenceFault } from './drawing-structure.js';
import { bodyField, cableField, olderLines, pinField, placedSize } from './network-match.js';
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

/** The first record of the input that the drawing does not have, then the first one that only the drawing has
 * (CODING_STANDARDS R11). `shapeFault` refuses a doubled id before. */
function recordDifference<T extends { id: string }, D extends { id: string }>(expected: readonly T[], drawn: readonly D[], name: (record: T | D) => string): string | undefined {
  const known = new Set(expected.map(r => r.id)), present = new Set(drawn.map(r => r.id));
  const absent = expected.find(r => !present.has(r.id)), extra = byId(drawn).find(r => !known.has(r.id));
  return absent ? `${name(absent)} is absent in the drawing` : extra && `${name(extra)} is not in the input`;
}

/** The first field that the input measures or decides and that the drawing holds with another value, with the name of its
 * object. Undefined when these fields agree; then the geometry alone is wrong. */
function measuredDifference(net: Network, drawing: Drawing): string | undefined {
  const items = new Map(drawing.items.map(b => [b.id, b])), pins = new Map(drawing.pins.map(p => [p.id, p])), links = new Map(drawing.links.map(w => [w.id, w]));
  for (const item of net.items) {
    const b = items.get(item.id)!, field = bodyField(item, b);
    if (field) return fieldText(itemName(item), field, b, item);
  }
  for (const pin of net.pins) {
    const p = pins.get(pin.id)!, field = pinField(pin, p);
    if (field) return fieldText(portName(pin.id), field, p, { ...pin, ...placedSize(pin, p) });
  }
  for (const link of net.links) {
    const w = links.get(link.id)!;
    const field = w.from !== link.from ? 'from' : w.to !== link.to ? 'to' : cableField(link, w, olderLines(net));
    if (field) return fieldText(linkName(link.id), field, w, link);
  }
  return undefined;
}

/** The one cause to name when a drawing with a sound shape does not belong to the measured input: a record that is
 * missing or too many, a broken reference, or a field. Undefined when only the rules of stage 5 can judge it. */
export const inputDifference = (net: Network, drawing: Drawing): string | undefined =>
  recordDifference(net.items, drawing.items, itemName) ?? recordDifference(net.pins, drawing.pins, p => portName(p.id)) ??
  recordDifference(net.links, drawing.links, w => linkName(w.id)) ?? referenceFault(drawing) ?? measuredDifference(net, drawing);
