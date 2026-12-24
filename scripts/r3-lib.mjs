/**
 * What `npm run r3` and the tests share: the same sheet with one block of its input in the reverse
 * order, a form of the drawing that does not depend on incidental input order, and the first place where two drawings differ
 * (CODING_STANDARDS.md, R3).
 */
import { isMap, isSeq, parseDocument } from 'yaml';

/** Leading spaces of a line. */
const indentOf = (line) => line.length - line.trimStart().length;
const isBlank = (line) => line.trim() === '';
const isComment = (line) => line.trimStart().startsWith('#');

/**
 * The YAML with the entries of the top-level block `key:` (`links`, `nodes` or `groups`) in the reverse order.
 * A block (`links:` alone on its line, or with a comment) is reversed in the text: an entry is a line at the
 * block's own indent with the deeper lines under it, so a record that spans lines moves whole. Comment lines
 * before the first entry stay in place; later ones go with the entry above them. A flow block
 * (`links: [[a, b], [b, c]]`) is reversed through the YAML document and written again.
 * Throws when the block is absent, holds fewer than two entries, or cannot be reversed
 * (an anchor in the block would stand after its alias): a reversal that changes nothing, or breaks
 * the sheet, would let a test pass or fail without testing.
 */
export function reversed(yaml, key) {
  const lines = yaml.split('\n');
  const start = lines.findIndex((line) => line.startsWith(`${key}:`) && /^\s*(#.*)?$/.test(line.slice(key.length + 1)));
  const inline = start < 0 && lines.some((line) => line.startsWith(`${key}:`));
  if (start < 0 && !inline) throw new Error(`reversed: no top-level \`${key}:\` block`);
  const text = inline ? reversedFlow(yaml, key) : reversedBlock(lines, start, key);
  // The result must parse when the input does: an alias that now comes before its anchor is a named skip, not a layout error.
  if (readable(yaml) && !readable(text)) {
    throw new Error(`reversed: reversing \`${key}:\` puts an alias before its anchor (an anchor inside the block)`);
  }
  return text;
}

/**
 * The YAML with the statements of `placement:` in the reverse order, and the members of each `sameRow` too. The order of an `above` has a
 * meaning and stays. Throws when that changes nothing. A sheet without the key has nothing to reverse (`hasPlacement`).
 */
export function reversedPlacement(yaml) {
  const document = parseDocument(yaml);
  if (document.errors.length > 0) throw new Error(`reversed: the sheet does not parse: ${document.errors[0].message}`);
  const list = document.get('placement', true);
  const rows = isSeq(list) ? list.items.flatMap((item) => (isMap(item) && isSeq(item.get('sameRow', true)) ? [item.get('sameRow', true)] : [])) : [];
  if (!isSeq(list) || (list.items.length < 2 && rows.length === 0)) throw new Error('reversed: `placement:` has one statement without a row; reversing it changes nothing');
  list.items.reverse();
  for (const row of rows) row.items.reverse();
  return document.toString();
}
export const hasPlacement = (yaml) => /^placement\s*:/m.test(yaml);

/** True when the YAML parses and every alias finds its anchor (the library reports an alias before its anchor only when it reads the values). */
function readable(yaml) {
  const document = parseDocument(yaml);
  if (document.errors.length > 0) return false;
  try {
    document.toJS();
    return true;
  } catch {
    return false;
  }
}

/** The text path of `reversed`: `lines[start]` is the `key:` line of a block. */
function reversedBlock(lines, start, key) {
  // The block ends at the first line that is not blank, not indented, not a comment and not a `- ` item at column 0.
  let end = start + 1;
  while (end < lines.length && (isBlank(lines[end]) || indentOf(lines[end]) > 0 || isComment(lines[end]) || /^-(\s|$)/.test(lines[end]))) end++;
  while (end > start + 1 && (isBlank(lines[end - 1]) || (isComment(lines[end - 1]) && indentOf(lines[end - 1]) === 0))) end--;
  const body = lines.slice(start + 1, end);
  const entryLine = (line) => !isBlank(line) && !isComment(line);
  const first = body.findIndex(entryLine);
  if (first < 0) throw new Error(`reversed: \`${key}:\` has no entry`);
  const base = indentOf(body[first]);
  const entries = [];
  for (const line of body.slice(first)) {
    if (entryLine(line) && indentOf(line) === base) entries.push([line]);
    else entries.at(-1).push(line);
  }
  if (entries.length < 2) throw new Error(`reversed: \`${key}:\` has fewer than two entries; reversing it changes nothing`);
  return [...lines.slice(0, start + 1), ...body.slice(0, first), ...entries.reverse().flat(), ...lines.slice(end)].join('\n');
}

/** The document path of `reversed`: the key's value is on the `key:` line (a flow list or map); the document is written again. */
function reversedFlow(yaml, key) {
  const document = parseDocument(yaml);
  if (document.errors.length > 0) throw new Error(`reversed: the sheet does not parse: ${document.errors[0].message}`);
  const node = document.get(key, true);
  if (!isSeq(node) && !isMap(node)) throw new Error(`reversed: \`${key}:\` is not a list or a map`);
  if (node.items.length < 2) throw new Error(`reversed: \`${key}:\` has fewer than two entries; reversing it changes nothing`);
  node.items.reverse();
  try {
    return document.toString();
  } catch (error) {
    // The library cannot write an alias that stands before its anchor.
    throw new Error(`reversed: reversing \`${key}:\` puts an alias before its anchor (an anchor inside the block): ${error instanceof Error ? error.message : String(error)}`, { cause: error });
  }
}

const shown = (value) => {
  const text = JSON.stringify(value) ?? String(value);
  return text.length > 60 ? `${text.slice(0, 57)}...` : text;
};

/** Two numbers are the same when they differ by float noise only: the sums of a reordered input add in another order. */
const sameNumber = (a, b) => Math.abs(a - b) <= 1e-6 * Math.max(1, Math.abs(a), Math.abs(b));

/** The fields that name an element of a list; a list in which one of them is unique is a set. */
const IDENTITY = ['id', 'node'];

/** The elements of a list by identity: the first field of IDENTITY that every element has as a string and no two share; else `undefined` (the list is ordered). */
function byIdentity(list) {
  for (const field of IDENTITY) {
    if (!list.every((item) => typeof item === 'object' && item !== null && typeof item[field] === 'string')) continue;
    const map = new Map(list.map((item) => [`${field} ${item[field]}`, item]));
    if (map.size === list.length) return map;
  }
  return undefined;
}

/**
 * Every difference between two JSON values, in document order, as `{ path, left, right }` with a
 * description of the first one at hand: `$.nodes.c1.bounds.x: 10 != 12`. Keys of `a` come first, then
 * keys only `b` has. Numbers within 1e-6 are the same. A list of objects that all have a unique `id`
 * or `node` (labels, links, the frozen topology) is a set: it is compared by that name, since the
 * order of such a list follows the input order by construction.
 */
export function* differences(a, b, path = '$') {
  if (a === b) return;
  if (typeof a === 'number' && typeof b === 'number' && sameNumber(a, b)) return;
  const object = (value) => typeof value === 'object' && value !== null;
  if (!object(a) || !object(b) || Array.isArray(a) !== Array.isArray(b)) {
    yield `${path}: ${shown(a)} != ${shown(b)}`;
    return;
  }
  if (Array.isArray(a)) {
    const left = byIdentity(a), right = byIdentity(b);
    if (left !== undefined && right !== undefined) {
      for (const [id, item] of left) {
        if (right.has(id)) yield* differences(item, right.get(id), `${path}[${id}]`);
        else yield `${path}[${id}]: present != absent`;
      }
      for (const id of right.keys()) if (!left.has(id)) yield `${path}[${id}]: absent != present`;
      return;
    }
    for (let index = 0; index < Math.min(a.length, b.length); index++) yield* differences(a[index], b[index], `${path}[${index}]`);
    if (a.length !== b.length) yield `${path}: length ${a.length} != ${b.length}`;
    return;
  }
  for (const key of [...Object.keys(a), ...Object.keys(b).filter((name) => !(name in a))]) {
    if (!(key in a) || !(key in b)) yield `${path}.${key}: ${key in a ? 'present' : 'absent'} != ${key in b ? 'present' : 'absent'}`;
    else yield* differences(a[key], b[key], `${path}.${key}`);
  }
}

/** The first difference of `differences(a, b)` whose description does not match `allowed`, or `undefined` when there is none. */
export function firstDifference(a, b, allowed) {
  for (const found of differences(a, b)) if (allowed === undefined || !allowed.test(found)) return found;
  return undefined;
}

/** The input blocks whose order has no geometric meaning (docs/schema-input.md): each one is reversed, and the drawing must not change. */
export const INCIDENTAL = ['links', 'nodes', 'groups'];

const at = (value) => value.toFixed(3);

/**
 * The drawing without the names that follow input order. What stays is what the input order cannot meaningfully change (docs/schema-input.md:
 * port occurrence order and `primaryPath` order are never reversed):
 * - a derived link id loses its `@k` suffix, which counts parallel links in link order (contract section 2.1, src/link-id.ts);
 * - an unnamed or frame terminal is named by its owner and its centre, not by the index of its link;
 * - a mesh bus is named by its class and its member links, not by the index of its first member, and a tap by its bus;
 * - the lists of items, terminals and cables are sorted, so two parallel links that only exchange their ids compare the same.
 */
export function canonicalDrawing(drawing) {
  const linkId = (id) => (id.includes('~') ? id.replace(/@\d+$/, '') : id);
  const meshes = new Map();
  for (const item of drawing.items ?? []) {
    if (item.kind !== 'mesh') continue;
    const members = (item.mesh ?? []).map(([id, from, to]) => [linkId(id), from, to]).sort((a, b) => (JSON.stringify(a) < JSON.stringify(b) ? -1 : 1));
    meshes.set(item.id, { id: `mesh ${item.class} ${members.map(([id]) => id).join(',')}`, members });
  }
  const owner = (id) => meshes.get(id)?.id ?? id;
  const pins = new Map((drawing.pins ?? []).map((pin) => [pin.id, pin]));
  const pinKey = (id) => {
    const pin = pins.get(id);
    if (pin === undefined) return `missing ${id}`;
    if (pin.kind === 'named') return pin.id;
    return `${pin.kind} ${owner(pin.owner)} ${at(pin.x + pin.w / 2)},${at(pin.y + pin.h / 2)}`;
  };
  const sorted = (list, key) => [...list].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  const items = sorted((drawing.items ?? []).map((item) => ({
    ...item,
    id: owner(item.id),
    ...(item.parent === undefined ? {} : { parent: owner(item.parent) }),
    ...(item.mesh === undefined ? {} : { mesh: meshes.get(item.id).members }),
  })), (item) => item.id);
  const terminals = sorted((drawing.pins ?? []).map((pin) => ({ ...pin, id: pinKey(pin.id), owner: owner(pin.owner) })), (pin) => pin.id);
  const links = sorted((drawing.links ?? []).map((wire) => {
    const tap = pins.get(wire.to) !== undefined && meshes.has(pins.get(wire.to).owner);
    return { ...wire, id: tap ? `tap ${owner(pins.get(wire.to).owner)}` : linkId(wire.id), from: pinKey(wire.from), to: pinKey(wire.to) };
  }), (wire) => `${wire.id} ${wire.from} ${wire.to} ${(wire.points ?? []).map((p) => `${at(p.x)},${at(p.y)}`).join(' ')}`);
  return { ...drawing, items, pins: terminals, links };
}

/** A JSON value with the keys of every map sorted. */
function sortedKeys(value) {
  if (Array.isArray(value)) return value.map(sortedKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, sortedKeys(value[key])]));
}

/** A list as a multiset: its elements sorted by their JSON text, so a reordered list is the same and a changed element is named by its fields. */
const byText = (list) => list.map(sortedKeys).sort((a, b) => { const x = JSON.stringify(a), y = JSON.stringify(b); return x < y ? -1 : x > y ? 1 : 0; });

/**
 * The topology of a parsed document (`parse`) without the orders that have no meaning: groups and nodes by id, links as a multiset, each
 * peer set sorted, placement statements as a multiset with each row sorted. Port occurrence order, `primaryPath` order and `classes` order stay (docs/schema-input.md: they carry meaning).
 * Two texts with the same topology are a permutation of one map; R3 then compares their drawings.
 */
export function topologyKey(doc) {
  return JSON.stringify(sortedKeys({
    ...doc,
    groups: doc.groups ?? {},
    nodes: doc.nodes ?? {},
    links: byText(doc.links ?? []),
    ...(doc.peers === undefined ? {} : { peers: byText(doc.peers.map((set) => [...set].sort())) }),
    ...(doc.placement === undefined ? {} : { placement: byText(doc.placement.map((s) => (s.sameRow === undefined ? s : { ...s, sameRow: [...s.sameRow].sort() }))) }),
    ...(doc.classes === undefined ? {} : { classes: Object.entries(doc.classes) }),
  }));
}

/**
 * The R3 lines of one sheet: `{ lines: [[kind, text]], bad }`.
 * - `read()` gives the sheet text, `lay(text)` lays a text out and gives `{ saved, drawing }` (the saved layout text and the drawing),
 *   `describe(error)` words a failure, and `readWritten(text)` may give `{ saved }` from the corpus run of the same build.
 * - `topology(text)` gives `topologyKey` of a text and `migrate(text)` the equivalent v3 document. Both are optional (tests).
 * - `repeat`: the sheet as written is laid out again and must save to the same bytes as the corpus run (or as a first run here). A layout
 *   that depends on time, on a process or on hash order shows here.
 * - `links`, `nodes`, `groups` (`INCIDENTAL`), and `placement` on a sheet that has it: the block in the reverse order must give the same canonical drawing (`canonicalDrawing`).
 *   When the reversed text is not the same topology (a v2 wildcard or repeated port name takes its port in declaration order), the block
 *   is reversed in the migrated v3 document instead, which must then be the same topology, and its drawing is compared with the same
 *   written drawing; the line says so. A reversal that changes the topology in both forms is a failure, never a skip.
 * Each line is `SAME` (with a note in parentheses), `SKIP <reason>` (the block cannot be reversed: fewer than two entries, an anchor in it),
 * the first difference, or the failure. `bad` counts every line that is not SAME or SKIP. An unreadable sheet or a failed layout of the
 * written order is one `written` line.
 */
export async function checkSheet({ read, readWritten = () => undefined, lay, describe, topology, migrate }) {
  const lines = [];
  let bad = 0;
  let source;
  let first;
  let earlier;
  try {
    source = read();
    earlier = readWritten(source);
    first = await lay(source);
  } catch (error) {
    return { lines: [['written', describe(error)]], bad: 1 };
  }
  try {
    const before = earlier?.saved ?? (await lay(source)).saved;
    const found = before === first.saved ? undefined : firstDifference(JSON.parse(before), JSON.parse(first.saved)) ?? 'the saved bytes differ';
    if (found !== undefined) bad++;
    lines.push(['repeat', found ?? 'SAME']);
  } catch (error) {
    bad++;
    lines.push(['repeat', describe(error)]);
  }
  const written = canonicalDrawing(first.drawing);
  let original;
  let migrated;
  const turn = (text, key) => (key === 'placement' ? reversedPlacement(text) : reversed(text, key));
  for (const key of hasPlacement(source) ? [...INCIDENTAL, 'placement'] : INCIDENTAL) {
    let text;
    try {
      text = turn(source, key);
    } catch (error) {
      lines.push([key, `SKIP ${error instanceof Error ? error.message : String(error)}`]);
      continue;
    }
    let note = '';
    try {
      if (topology !== undefined) {
        original ??= topology(source);
        const changed = firstDifference(JSON.parse(original), JSON.parse(topology(text)));
        if (changed !== undefined) {
          if (migrate === undefined) throw new Error(`the reversal changes the topology (${changed}) and no migration is given`);
          migrated ??= migrate(source);
          text = turn(migrated, key);
          const still = firstDifference(JSON.parse(original), JSON.parse(topology(text)));
          if (still !== undefined) throw new Error(`the reversal changes the topology in the migrated v3 document too: ${still}`);
          note = ` (reversed in the migrated v3 document: the reversal of the source changes the topology at ${changed})`;
        }
      }
      const found = firstDifference(written, canonicalDrawing((await lay(text)).drawing));
      if (found !== undefined) bad++;
      lines.push([key, found === undefined ? `SAME${note}` : `${found}${note}`]);
    } catch (error) {
      bad++;
      lines.push([key, describe(error)]);
    }
  }
  return { lines, bad };
}
