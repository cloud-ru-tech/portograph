import { onFrame } from '../attachment.js';
import { safeText } from '../input-difference.js';
import { knownLabelStyle } from './port-label.js';
import { knownOuterEnds, takesOuterEnd } from './terminal.js';
import type { Body, Caption, Drawing, Face, Point, Rect, Terminal, Wire } from './types.js';

/** The structure of a drawing that comes from a file or from a caller (CODING_STANDARDS R5, R6): the one check of the types
 * and the values of its fields. Restore, save, score, every export and `--previous` ask it before they read a field, so no
 * lookup by a side, a colour or an id gets a value of another type. It knows no topology, and it judges no layout.
 *
 * Each check gives the first fault as text, or undefined. A record is named by its id, and the records are read in the
 * order of their ids, so the text does not depend on the order in the file. No text of the author but an id is shown. */

export const FACES: ReadonlySet<unknown> = new Set<Face>(['N', 'E', 'S', 'W']);
const ITEM_KINDS: ReadonlySet<unknown> = new Set<Body['kind']>(['node', 'group', 'mesh']);
const PIN_KINDS: ReadonlySet<unknown> = new Set<Terminal['kind']>(['named', 'anonymous', 'frame']);

type Fields = Record<string, unknown>;
type Check = (value: unknown) => boolean;

const isRecord = (value: unknown): value is Fields => typeof value === 'object' && value !== null && !Array.isArray(value);
const isText: Check = value => typeof value === 'string';
const isName = (value: unknown): value is string => typeof value === 'string' && value.length > 0;
const isNumber = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value);
const isCount: Check = value => isNumber(value) && Number.isInteger(value) && value >= 0;
const isRoom: Check = value => isNumber(value) && value >= 0;
const isFlag: Check = value => typeof value === 'boolean';

export function isValidRect(value: unknown): value is Rect {
  if (!isRecord(value)) return false;
  const { x, y, w, h } = value;
  return isNumber(x) && isNumber(y) && isNumber(w) && isNumber(h) && w > 0 && h > 0 && Number.isFinite(x + w) && Number.isFinite(y + h);
}
const isPoint = (value: unknown): value is Point => isRecord(value) && isNumber(value.x) && isNumber(value.y);
const isCaption = (value: unknown): value is Caption => isRecord(value) && isText(value.text) &&
  [value.w, value.h, value.font, value.lineHeight].every(n => isNumber(n) && n > 0) && (value.weight === 400 || value.weight === 700);
const isMesh: Check = value => Array.isArray(value) && all(value, member => Array.isArray(member) && member.length === 3 && all(member, isText));

const BOX = 'must have finite coordinates and positive dimensions', CAPTION = 'must be a valid caption', TEXT = 'must be a string';
const oneOf = (...words: string[]): [Check, string] => [value => words.includes(value as string), `must be ${words.join(' or ')}`];
/** Whether every index of a list passes. `Array.every` skips a hole, and a hole reads as undefined later. */
const all = (list: readonly unknown[], check: Check): boolean => Array.from(list).every(value => check(value));
/** A field, whether it can be absent, its check and what it must be. */
type Rule = [field: string, need: 'required' | 'optional', check: Check, must: string];

const ITEM: Rule[] = [
  ['parent', 'optional', isName, 'must be a non-empty string'],
  ['title', 'required', isCaption, CAPTION], ['titleBox', 'required', isValidRect, BOX], ['description', 'optional', isCaption, CAPTION],
  ['margin', 'required', isRoom, 'must be a finite non-negative number'],
  ...['role', 'class', 'icon', 'cardIcon', 'stackedIcon', 'duoId'].map((field): Rule => [field, 'optional', isText, TEXT]),
  ['contentStyle', 'optional', ...oneOf('stacked', 'card')], ['titleSide', 'optional', ...oneOf('top', 'bottom')],
  ['mesh', 'optional', isMesh, 'must be a list of three strings each'],
];
const PIN: Rule[] = [
  ['owner', 'required', isName, 'must be a non-empty string'],
  ['kind', 'required', value => PIN_KINDS.has(value), 'must be named, anonymous or frame'],
  ['active', 'required', isFlag, 'must be a boolean'], ['side', 'required', value => FACES.has(value), 'must be N, E, S or W'],
  ['class', 'optional', isText, TEXT], ['textRotation', 'optional', value => value === -90, 'must be -90 or absent'],
  ['fan', 'optional', isRoom, 'must be a finite non-negative number'], ['label', 'optional', isCaption, CAPTION],
  ['turn', 'optional', value => value === 'always', 'must be always or absent'],
  ['labelStyle', 'optional', knownLabelStyle, 'must be compact or absent'],
];
const LINK: Rule[] = [
  ['from', 'required', isName, 'must be a non-empty string'], ['to', 'required', isName, 'must be a non-empty string'],
  ['primary', 'required', isFlag, 'must be a boolean'], ['solid', 'optional', isFlag, 'must be a boolean'],
  ['points', 'required', value => Array.isArray(value) && value.length >= 2 && all(value, isPoint), 'must contain at least 2 finite points'],
  ['label', 'optional', isCaption, CAPTION], ['labelBox', 'optional', isValidRect, BOX],
  ['labelSegment', 'optional', isCount, 'must be a non-negative integer'],
  ['class', 'optional', isText, TEXT], ['dash', 'optional', isText, TEXT],
  ['trace', 'optional', isCount, 'must be a non-negative integer'],
  ['outerEnds', 'optional', knownOuterEnds, 'must be from, to or both'],
];

/** The name of an item in a message: its kind and its id. */
export const itemName = (b: Pick<Body, 'id' | 'kind'>) => `${b.kind} ${safeText(b.id)}`;
export const portName = (id: string) => `port ${safeText(id)}`;
export const linkName = (id: string) => `link ${safeText(id)}`;
export const byId = <T extends { id: string }>(records: readonly T[]): T[] =>
  [...records].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

function brokenRule(record: Fields, rules: readonly Rule[]): string | undefined {
  for (const [field, need, check, must] of rules) {
    const value = record[field];
    if (value === undefined ? need === 'required' : !check(value)) return `${field} ${must}`;
  }
  return undefined;
}

/** The first field with a value of another type, the first record without an id, or the first id that is there twice. */
export function shapeFault(value: unknown): string | undefined {
  if (!isRecord(value)) return 'expected a drawing object';
  if (!isValidRect(value.canvas)) return `canvas ${BOX}`;
  if (value.title !== undefined && !isCaption(value.title)) return `title ${CAPTION}`;
  if (value.titleBox !== undefined && !isValidRect(value.titleBox)) return `titleBox ${BOX}`;
  const lists = [['items', 'an item'], ['pins', 'a pin'], ['links', 'a link']] as const;
  // The ids of all lists come first: every later text and lookup uses them.
  for (const [list, one] of lists) {
    const records = value[list];
    if (!Array.isArray(records)) return `${list} must be an array`;
    if (!all(records, isRecord)) return `${one} must be an object`;
    if (!records.every(record => isName(record.id))) return `${one} id must be a non-empty string`;
  }
  const { items, pins, links } = value as unknown as Drawing;
  for (const [noun, records] of [['item', items], ['pin', pins], ['link', links]] as const) {
    const ids = byId<{ id: string }>(records), double = ids.find((record, i) => record.id === ids[i + 1]?.id);
    if (double) return `duplicate ${noun} id ${safeText(double.id)}`;
  }
  for (const b of byId(items)) {
    if (!ITEM_KINDS.has(b.kind)) return `item ${safeText(b.id)} kind must be node, group or mesh`;
    if (!isValidRect(b)) return `${itemName(b)} ${BOX}`;
    const fault = brokenRule(b as unknown as Fields, ITEM);
    if (fault) return `${itemName(b)} ${fault}`;
    // Absent keeps the title clear of links; true lets a chord pass behind a group title.
    if (b.titleHalo !== undefined && (b.titleHalo !== true || b.kind !== 'group')) return `${itemName(b)} titleHalo must be true on a group or absent`;
  }
  for (const p of byId(pins)) {
    const fault = isValidRect(p) ? brokenRule(p as unknown as Fields, PIN) : BOX;
    if (fault) return `${portName(p.id)} ${fault}`;
  }
  for (const w of byId(links)) {
    const fault = brokenRule(w as unknown as Fields, LINK);
    if (fault) return `${linkName(w.id)} ${fault}`;
  }
  return undefined;
}

/** The first record that names another one that is not there or that cannot have it. Only for a drawing without a
 * `shapeFault`. */
export function referenceFault({ items, pins, links }: Drawing): string | undefined {
  const bodies = new Map(items.map(b => [b.id, b])), ports = new Map(pins.map(p => [p.id, p]));
  const ordered = byId(items), done = new Set<string>();
  for (const b of ordered) {
    if (b.parent === undefined) continue;
    const parent = bodies.get(b.parent);
    if (!parent) return `${itemName(b)} references unknown parent ${safeText(b.parent)}`;
    if (parent.kind !== 'group') return `the parent ${safeText(b.parent)} of ${itemName(b)} must be a group`;
  }
  for (const b of ordered) {
    const trail = new Set<string>();
    for (let id: string | undefined = b.id; id !== undefined && !done.has(id); id = bodies.get(id)!.parent) {
      if (trail.has(id)) return `cyclic group nesting involving ${safeText(id)}`;
      trail.add(id);
    }
    for (const id of trail) done.add(id);
  }
  for (const p of byId(pins)) {
    const owner = bodies.get(p.owner);
    if (!owner) return `${portName(p.id)} references unknown owner ${safeText(p.owner)}`;
    if (p.kind === 'frame' && !onFrame(owner)) return `frame pin ${safeText(p.id)} must belong to a group`;
  }
  const uses = new Map<string, number>();
  for (const w of links) for (const id of [w.from, w.to]) uses.set(id, (uses.get(id) ?? 0) + 1);
  for (const w of byId(links)) for (const end of ['from', 'to'] as const) {
    const pin = ports.get(w[end]);
    if (!pin) return `${linkName(w.id)} references unknown ${end} pin`;
    if (endIsOuter(w, end) && (!takesOuterEnd(pin, bodies.get(pin.owner)) || uses.get(pin.id) !== 1))
      return `${linkName(w.id)} outerEnds names port ${safeText(pin.id)}, which is not a named port of a node with one link`;
  }
  return undefined;
}
const endIsOuter = (w: Wire, end: 'from' | 'to') => w.outerEnds === end || w.outerEnds === 'both';

/** The first fault of the structure, for a caller that has no topology to compare. */
export const structureFault = (value: unknown): string | undefined => shapeFault(value) ?? referenceFault(value as Drawing);
