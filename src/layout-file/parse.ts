import { isMap, isScalar, parseDocument } from 'yaml';
import type { Node as YamlNode, YAMLMap } from 'yaml';
import type { BusValue, EdgeWords, PortSlot, PortsValue, CellRect, Channel, IssueCode, LayoutFile, LayoutIssue, LinkEnd, LinkValue, Side, SizeWords, TitleAnchor, TrackRange } from './types.js';

const ROOT_FIELDS = ['layout', 'nodes', 'groups', 'ports', 'buses', 'links'];
/** The highest track number, channel number and port position. A larger number is an error, so no loop can run long. */
export const MAX_TRACK = 1000;

/**
 * `file` holds the entries without syntax errors. It is absent when the YAML or the root is not valid.
 * `keys` holds every key of each section, also the keys with syntax errors. A section is absent when it is not a map.
 */
export interface ParseResult {
  file?: LayoutFile;
  keys: { nodes?: Set<string>; groups?: Set<string>; links?: Set<string>; buses?: Set<string>; ports?: Set<string> };
  issues: LayoutIssue[];
}

class Issues {
  readonly list: LayoutIssue[] = [];
  error(code: IssueCode, path: string, message: string): void { this.list.push({ severity: 'error', code, path, message }); }
  warning(code: IssueCode, path: string, message: string): void { this.list.push({ severity: 'warning', code, path, message }); }
}

/** Track range `n` or `a-b`. Returns a message on a syntax error. */
function range(text: string): TrackRange | string {
  const m = /^(\d+)(?:-(\d+))?$/.exec(text);
  if (!m) return `"${text}" is not a track number or a range a-b`;
  if (m[1]!.length > 4 || (m[2] ?? '').length > 4) return `"${text}" has a track above ${MAX_TRACK}; the grid has at most ${MAX_TRACK} rows and ${MAX_TRACK} columns`;
  const start = Number(m[1]), end = m[2] === undefined ? start : Number(m[2]);
  if (start < 1 || end < 1) return `tracks start at 1; "${text}" has track 0`;
  if (start > MAX_TRACK || end > MAX_TRACK) return `"${text}" has a track above ${MAX_TRACK}; the grid has at most ${MAX_TRACK} rows and ${MAX_TRACK} columns`;
  if (m[2] !== undefined && start >= end) return `in a range a-b, a must be less than b; "${text}" is not valid (write "${Math.min(start, end)}" or a wider range)`;
  return { start, end };
}

/** Parse the cell syntax `<rows> <cols>`. Returns a message on a syntax error. */
export function parseCell(value: unknown): CellRect | string {
  if (typeof value === 'number') return `expected "<rows> <cols>", for example "3 2" or "3 2-4"; got one number ${value}`;
  if (typeof value !== 'string') return 'expected a cell "<rows> <cols>", for example "3 2" or "3 2-4"';
  const parts = value.trim().split(/\s+/);
  if (parts.length !== 2) return `expected "<rows> <cols>", for example "3 2" or "3 2-4"; got "${value}"`;
  const rows = range(parts[0]!), cols = range(parts[1]!);
  if (typeof rows === 'string') return `rows: ${rows}`;
  if (typeof cols === 'string') return `columns: ${cols}`;
  return { rows, cols };
}

const ID_WORD = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/**
 * Node value: a cell, then the words `fill`, `height=<node>` and `width=<node>`, each at most one time, in any order.
 * Returns a message on a syntax error.
 */
export function parseNodeValue(value: unknown): { rect: CellRect; fill?: true; sizes?: SizeWords } | string {
  if (typeof value !== 'string') return parseCell(value) as string;
  const parts = value.trim().split(/\s+/);
  const rect = parseCell(parts.slice(0, 2).join(' '));
  if (typeof rect === 'string') return parts.length > 2 ? `${rect}; after the cell only fill, height=<node> and width=<node> can follow` : rect;
  let fill: true | undefined;
  const sizes: SizeWords = {};
  for (const word of parts.slice(2)) {
    const m = /^(height|width)=(.*)$/.exec(word);
    if (word === 'fill' && !fill) fill = true;
    else if (m && ID_WORD.test(m[2]!) && sizes[m[1] as 'height' | 'width'] === undefined) sizes[m[1] as 'height' | 'width'] = m[2]!;
    else return `"${word}" is not valid after the cell "${parts.slice(0, 2).join(' ')}"; after the cell come fill, height=<node> and width=<node>, each at most one time, for example "2 6 height=core-sw"`;
  }
  return { rect, ...(fill ? { fill } : {}), ...(sizes.height || sizes.width ? { sizes } : {}) };
}

/**
 * Group value: optional rectangle, then an optional title anchor, then the edge words `N=<group>`, `E=`, `S=`, `W=`
 * (each side at most one time).
 */
export function parseGroupValue(value: unknown): { rect?: CellRect; titleAnchor?: TitleAnchor; edges?: EdgeWords } | { error: string } {
  const help = 'use "<rows> <cols>", "top|bottom left|centre|right", or both, for example "1-3 1-4 bottom right"; edge words such as W=west come last';
  if (typeof value !== 'string') return { error: `expected a group rectangle or title anchor; ${help}` };
  const all = value.trim().split(/\s+/);
  const first = all.findIndex(p => /^[NESW]=/.test(p));
  const parts = first < 0 ? all : all.slice(0, first);
  const edges: EdgeWords = {};
  for (const word of first < 0 ? [] : all.slice(first)) {
    const m = /^([NESW])=(.*)$/.exec(word);
    if (!m) return { error: `"${word}" comes after an edge word; write the rectangle and the title anchor first, then the edge words (for example "1 1-9 top left W=west")` };
    if (!ID_WORD.test(m[2]!)) return { error: `"${word}" is not an edge word; write <side>=<group id>, for example W=west` };
    if (edges[m[1] as Side] !== undefined) return { error: `side ${m[1]} has two edge words; a frame line has one edge set, so keep one` };
    edges[m[1] as Side] = m[2]!;
  }
  const words = Object.keys(edges).length ? { edges } : {};
  if (!parts.length) return words;
  const hasRect = /^\d/.test(parts[0]!);
  const rect = hasRect ? parseCell(parts.slice(0, 2).join(' ')) : undefined;
  if (typeof rect === 'string') return { error: `${rect}; ${help}` };
  const title = parts.slice(hasRect ? 2 : 0);
  if (hasRect && !title.length) return { rect, ...words };
  if (title.length !== 2 || !['top', 'bottom'].includes(title[0]!) || !['left', 'centre', 'right'].includes(title[1]!)) {
    return { error: `invalid group title anchor "${title.join(' ')}"; ${hasRect ? 'after a rectangle only top|bottom left|centre|right can follow; ' : ''} ${help}; spell centre with -re` };
  }
  return { ...(rect ? { rect } : {}), titleAnchor: { vertical: title[0] as TitleAnchor['vertical'], horizontal: title[1] as TitleAnchor['horizontal'] }, ...words };
}

/** A channel name `h<n>` or `v<n>`, with n from 0 to MAX_TRACK. */
export function parseChannel(text: string): Channel | undefined {
  const m = /^([hv])(0|[1-9]\d{0,3})$/.exec(text);
  return m && Number(m[2]) <= MAX_TRACK ? { axis: m[1] as 'h' | 'v', index: Number(m[2]) } : undefined;
}

/** A side with an optional position from 1 to MAX_TRACK. */
function parseEnd(text: string): LinkEnd | undefined {
  // `P`: the end is on a declared port; the check takes the side from the port list.
  if (text === 'P') return { side: 'N', port: true };
  const m = /^([NESW])([1-9]\d{0,3})?$/.exec(text);
  if (!m || Number(m[2] ?? 0) > MAX_TRACK) return undefined;
  return m[2] === undefined ? { side: m[1] as Side } : { side: m[1] as Side, position: Number(m[2]) };
}

/** Parse a link value `<from side> <to side> [<channel> ...]` or `auto`. Returns `{ error }` on a syntax error. */
export function parseLinkValue(value: unknown): LinkValue | { error: string } {
  if (typeof value !== 'string') return { error: 'expected "<from side> <to side> [<channel> ...]" or "auto", for example "S N" or "E N v4"' };
  const parts = value.trim().split(/\s+/);
  if (parts.some(p => p.includes('@') && !p.startsWith('@'))) return { error: 'write a space before @fraction, for example "S N direct @0.3" or "auto @0.4"' };
  let labelPosition: number | undefined;
  if (parts.some(p => p.startsWith('@'))) {
    const last = parts.pop()!;
    if (!/^@(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)$/.test(last) || parts.some(p => p.startsWith('@'))) {
      return { error: 'label position must be one trailing @fraction from 0 to 1, for example "S N direct @0.3"; use @0.5 or omit it for the middle' };
    }
    const value = Math.round(Number(last.slice(1)) * 1000) / 1000;
    if (value !== 0.5) labelPosition = value;
  }
  if (parts.length === 1 && parts[0] === 'auto') return labelPosition === undefined ? 'auto' : { auto: true, labelPosition };
  if (parts.length < 2) return { error: `expected two sides, for example "S N"; got "${value}"` };
  const from = parseEnd(parts[0]!), to = parseEnd(parts[1]!);
  const sideHelp = (text: string) => /^P\d+$/.test(text)
    ? `P takes no position number: the order of a declared port comes from its port list; write P`
    : `use P for an end on a declared port, or N, E, S or W with an optional position number from 1 to ${MAX_TRACK} such as N2`;
  if (!from) return { error: `from side "${parts[0]}" is not valid; ${sideHelp(parts[0]!)}` };
  if (!to) return { error: `to side "${parts[1]}" is not valid; ${sideHelp(parts[1]!)}` };
  if (parts.includes('direct')) {
    if (parts.length !== 3 || parts[2] !== 'direct') return { error: `"direct" must be the only word after the two sides, for example "S N direct"; a direct link has no channels; got "${value}"` };
    return { from, to, via: [], direct: true, ...(labelPosition === undefined ? {} : { labelPosition }) };
  }
  // `inline`: a direct link whose two ends are in line (see "Inline link" in the format).
  if (parts.includes('inline')) {
    if (parts.length !== 3 || parts[2] !== 'inline') return { error: `"inline" must be the only word after the two sides, for example "S N inline"; an inline link has no channels; got "${value}"` };
    return { from, to, via: [], direct: true, inline: true, ...(labelPosition === undefined ? {} : { labelPosition }) };
  }
  if (parts.includes('corner')) {
    if (parts.length !== 3 || parts[2] !== 'corner') return { error: `"corner" must be the only word after the two sides, for example "W N corner"; a corner link has no channels; got "${value}"` };
    return { from, to, via: [], corner: true, ...(labelPosition === undefined ? {} : { labelPosition }) };
  }
  const via: Channel[] = [];
  for (const text of parts.slice(2)) {
    const channel = parseChannel(text);
    if (!channel) return { error: `"${text}" is not a channel name; use h<n> (below row n) or v<n> (right of column n), n from 0 to ${MAX_TRACK}, for example h0 or v3` };
    via.push(channel);
  }
  return { from, to, via, ...(labelPosition === undefined ? {} : { labelPosition }) };
}

const PORTS_HELP = 'use groups of "<side> <slot> ...", where a slot is a port name (p1, 100G#2), a range (p1..p8, 100G#1..4) or a gap (-), for example "N up1 up2 S p1..p8 - p9..p12"';
const PORT_NAME = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

/** Parse a port list (see "Ports" in the format). Returns `{ error }` on a syntax error. */
export function parsePortsValue(value: unknown): PortsValue | { error: string } {
  if (typeof value !== 'string' || !value.trim()) return { error: `expected one string; ${PORTS_HELP}` };
  const groups: PortsValue = [];
  for (const token of value.trim().split(/\s+/)) {
    if (/^[NESW]$/.test(token)) {
      if (groups.some(g => g.side === token)) return { error: `side ${token} is given two times; write all ports of a side in one group` };
      groups.push({ side: token as Side, slots: [] });
      continue;
    }
    const group = groups.at(-1);
    if (!group) return { error: `"${token}" comes before a side; start with N, E, S or W; ${PORTS_HELP}` };
    // `align` right after the side letter is the word; a port named align is written align#1.
    if (token === 'align') {
      if (group.slots.length || group.align) return { error: `"align" comes right after the side letter, one time (for example "E align p1..p8"); a port named align is written align#1` };
      group.align = true;
      continue;
    }
    if (token === '-') { group.slots.push({ gap: true }); continue; }
    const range = /^(.+)\.\.(.+)$/.exec(token);
    if (range) {
      const [, left, right] = range as unknown as [string, string, string];
      const ord = /^([A-Za-z0-9][A-Za-z0-9_-]*)#([1-9]\d{0,3})$/.exec(left);
      if (ord) {
        if (!/^[1-9]\d{0,3}$/.test(right) || Number(right) <= Number(ord[2])) return { error: `"${token}" is not a range; an ordinal range is name#a..b with b greater than a, for example 100G#1..4` };
        for (let n = Number(ord[2]); n <= Number(right); n++) group.slots.push({ name: ord[1]!, ordinal: n });
        continue;
      }
      const a = /^([A-Za-z0-9_-]*?)(\d+)$/.exec(left), b = /^([A-Za-z0-9_-]*?)(\d+)$/.exec(right);
      if (!a || !b || a[1] !== b[1] || !PORT_NAME.test(left) || Number(b[2]) <= Number(a[2]) || Number(b[2]) - Number(a[2]) > 1000) return { error: `"${token}" is not a range; a name range is <prefix><a>..<prefix><b> with b greater than a, for example p1..p8 or eth01..eth48` };
      const width = a[2]!.startsWith('0') ? a[2]!.length : 0;
      const lo = Number(a[2]), hi = Number(b[2]);
      const nameAt = (n: number) => `${a[1]}${String(n).padStart(width, '0')}`;
      // Exact integers only, and the expansion must start and end with the names as written (p1..p03 is an error).
      if (!Number.isSafeInteger(lo) || !Number.isSafeInteger(hi) || nameAt(lo) !== left || nameAt(hi) !== right) return { error: `"${token}" is not a range; the first and the last name must have the same form, for example p1..p8 or eth01..eth48` };
      for (let k = 0; k <= hi - lo; k++) group.slots.push({ name: nameAt(lo + k), ordinal: 1 });
      continue;
    }
    const m = /^([A-Za-z0-9][A-Za-z0-9_-]*)(?:#([1-9]\d{0,3}))?$/.exec(token);
    if (!m) return { error: `"${token}" is not a port name, a range or a gap; ${PORTS_HELP}` };
    group.slots.push({ name: m[1]!, ordinal: Number(m[2] ?? 1) });
  }
  for (const g of groups) {
    if (!g.slots.length) return { error: `side ${g.side} has no ports; remove it, or give it ports` };
    if ((g.slots[0] as PortSlot & { gap?: true }).gap || (g.slots.at(-1) as PortSlot & { gap?: true }).gap) return { error: `side ${g.side} starts or ends with a gap (-); a gap is only between ports` };
  }
  return groups;
}

const BUS_HELP = 'use "<trunk channels> <tap side> [<node>=<side> ...] class <class>" or "... links <link id> ...", for example "h10 N class sync" or "h4 v6 S r3=N links r1~r2 r1~r3 r2~r3"';

/** Parse a bus value (see "Bus" in the format). Returns `{ error }` on a syntax error. */
export function parseBusValue(value: unknown): BusValue | { error: string } {
  if (typeof value !== 'string') return { error: `expected one string; ${BUS_HELP}` };
  const parts = value.trim().split(/\s+/);
  let labelPosition: number | undefined;
  // Only a last word that starts with @ is the label position: a derived link id can hold @ (a~b@2).
  if (parts.at(-1)?.startsWith('@')) {
    const last = parts.pop()!;
    if (!/^@(?:0(?:\.\d+)?|1(?:\.0+)?|\.\d+)$/.test(last)) return { error: 'label position must be one trailing @fraction from 0 to 1, for example "h10 N class sync @0.3"' };
    const v = Math.round(Number(last.slice(1)) * 1000) / 1000;
    if (v !== 0.5) labelPosition = v;
  }
  const trunk: Channel[] = [];
  let i = 0;
  for (; i < parts.length; i++) {
    const c = parseChannel(parts[i]!);
    if (!c) break;
    trunk.push(c);
  }
  if (!trunk.length) return { error: `the value must start with the trunk: one or more channel names (h<n> or v<n>); got "${parts[0] ?? ''}"; ${BUS_HELP}` };
  const side = parts[i];
  if (!side || !/^[NESW]$/.test(side)) return { error: `after the trunk channels comes the tap side N, E, S or W; got "${side ?? ''}"; ${BUS_HELP}` };
  i++;
  const taps = new Map<string, LinkEnd>();
  for (; i < parts.length && parts[i]!.includes('='); i++) {
    // The full word: a node id, one =, and a compass side with an optional position. P is not a tap side: a tap on a
    // declared port takes its side from the port list.
    const m = /^([A-Za-z0-9][A-Za-z0-9_-]*)=([NESW])([1-9]\d{0,3})?$/.exec(parts[i]!);
    if (!m) return { error: `"${parts[i]}" is not a tap override; write <node>=<side>, with the side N, E, S or W and an optional position, for example r3=S or r3=S2` };
    const node = m[1]!, e: LinkEnd = { side: m[2] as Side, ...(m[3] ? { position: Number(m[3]) } : {}) };
    if (taps.has(node)) return { error: `node ${node} has two tap overrides; keep one` };
    taps.set(node, e);
  }
  const word = parts[i], rest = parts.slice(i + 1);
  if (word === 'class') {
    if (rest.length !== 1) return { error: `"class" takes one class name, for example "class sync"; got "${rest.join(' ')}"` };
    return { trunk, side: side as Side, taps, members: { class: rest[0]! }, ...(labelPosition === undefined ? {} : { labelPosition }) };
  }
  if (word === 'links') {
    if (rest.length < 2) return { error: 'a bus has at least two member links; after "links" give two or more link ids' };
    return { trunk, side: side as Side, taps, members: { links: rest }, ...(labelPosition === undefined ? {} : { labelPosition }) };
  }
  return { error: `expected "class <class>" or "links <link id> ..." for the members; got "${word ?? ''}"; ${BUS_HELP}` };
}

function entries(issues: Issues, node: YamlNode | null | undefined, path: string, what: string, required: boolean): [string, unknown, string][] | undefined {
  if (node === undefined) {
    if (required) issues.error('section', path, `missing section ${path.slice(2)}; it maps each ${what} ID to its value`);
    return undefined;
  }
  if (node === null || (isScalar(node) && node.value === null)) return [];
  if (!isMap(node)) { issues.error('section', path, `expected a map of ${what} IDs`); return undefined; }
  const result: [string, unknown, string][] = [];
  for (const pair of (node as YAMLMap).items) {
    const key = isScalar(pair.key) ? pair.key.value : undefined;
    if (typeof key !== 'string' && typeof key !== 'number') { issues.error('section', path, `expected scalar ${what} IDs as keys`); continue; }
    const value = pair.value;
    const scalar = isScalar(value) ? value.value : value == null ? null : value;
    result.push([String(key), isScalar(value) || value == null ? scalar : '[not a scalar]', `${path}.${key}`]);
  }
  return result;
}

/** Syntax step: read the YAML text and check the shape of each value. It does not read the input file. */
export function parseLayout(text: string): ParseResult {
  const issues = new Issues();
  // stringKeys: a key such as 01, true or null stays the string that the writer wrote (as in the input parser).
  const doc = parseDocument(text, { uniqueKeys: false, stringKeys: true, prettyErrors: false });
  if (doc.errors.length) {
    issues.error('yaml', '$', `invalid YAML: ${doc.errors[0]!.message}`);
    return { keys: {}, issues: issues.list };
  }
  const root = doc.contents;
  if (!isMap(root)) {
    issues.error('section', '$', 'expected a map with the fields layout, nodes, groups, links');
    return { keys: {}, issues: issues.list };
  }
  const fields = new Map<string, YamlNode | null>();
  for (const pair of root.items) {
    const key = isScalar(pair.key) ? String(pair.key.value) : '?';
    if (!ROOT_FIELDS.includes(key)) issues.error('root-field', `$.${key}`, `unknown field ${key}; the root fields are ${ROOT_FIELDS.join(', ')}`);
    else if (fields.has(key)) issues.error('root-field', `$.${key}`, `field ${key} is given two times`);
    else fields.set(key, pair.value as YamlNode | null);
  }
  const version = fields.get('layout');
  if (!(isScalar(version) && version.value === 1)) issues.error('version', '$.layout', 'expected "layout: 1"');

  const file: LayoutFile = { layout: 1, nodes: new Map(), groups: new Map(), links: new Map() };
  const keys: ParseResult['keys'] = {};
  const nodeList = entries(issues, fields.get('nodes'), '$.nodes', 'node', true);
  if (nodeList) {
    const seen = keys.nodes = new Set<string>();
    for (const [id, value, path] of nodeList) {
      if (seen.has(id)) { issues.error('node-duplicate', path, `node ${id} is placed two times; keep one entry`); continue; }
      seen.add(id);
      // A node cell can have words after it: `fill` (the box fills its span), `height=<node>`, `width=<node>`.
      const node = parseNodeValue(value);
      if (typeof node === 'string') { issues.error('cell-syntax', path, node); continue; }
      file.nodes.set(id, node.rect);
      if (node.fill) (file.nodeFill ??= new Set()).add(id);
      if (node.sizes) (file.nodeSizes ??= new Map()).set(id, node.sizes);
    }
  }
  const groupList = entries(issues, fields.get('groups'), '$.groups', 'group', false);
  file.groupTitles = new Map();
  const seenGroups = groupList ? keys.groups = new Set<string>() : new Set<string>();
  for (const [id, value, path] of groupList ?? []) {
    if (seenGroups.has(id)) { issues.error('group-duplicate', path, `group ${id} is given two times; keep one entry`); continue; }
    seenGroups.add(id);
    const group = parseGroupValue(value);
    if ('error' in group) issues.error('group-title', path, group.error);
    else {
      if (group.rect) file.groups.set(id, group.rect);
      if (group.titleAnchor) file.groupTitles.set(id, group.titleAnchor);
      if (group.edges) (file.groupEdges ??= new Map()).set(id, group.edges);
    }
  }
  const portList = entries(issues, fields.get('ports'), '$.ports', 'node or group', false);
  if (portList) {
    const seen = keys.ports = new Set<string>();
    file.ports = new Map();
    for (const [id, value, path] of portList) {
      // Two entries: neither is used, so no follow-up error comes from the one that the author removes.
      if (seen.has(id)) { issues.error('port-syntax', path, `the ports of ${id} are given two times; keep one entry`); file.ports.delete(id); continue; }
      seen.add(id);
      const ports = parsePortsValue(value);
      if ('error' in ports) issues.error('port-syntax', path, ports.error);
      else file.ports.set(id, ports);
    }
  }
  const busList = entries(issues, fields.get('buses'), '$.buses', 'bus', false);
  if (busList) {
    const seen = keys.buses = new Set<string>();
    file.buses = new Map();
    for (const [id, value, path] of busList) {
      if (seen.has(id)) { issues.error('bus-syntax', path, `bus ${id} is given two times; keep one entry`); continue; }
      seen.add(id);
      const bus = parseBusValue(value);
      if ('error' in bus) issues.error('bus-syntax', path, bus.error);
      else file.buses.set(id, bus);
    }
  }
  const linkList = entries(issues, fields.get('links'), '$.links', 'link', true);
  const seenLinks = linkList ? keys.links = new Set<string>() : new Set<string>();
  for (const [id, value, path] of linkList ?? []) {
    if (seenLinks.has(id)) { issues.error('link-duplicate', path, `link ${id} is given two times; keep one entry`); continue; }
    seenLinks.add(id);
    const link = parseLinkValue(value);
    if (typeof link === 'object' && 'error' in link) issues.error('link-syntax', path, link.error);
    else file.links.set(id, link);
  }
  return { file, keys, issues: issues.list };
}
