import { convertLineCss } from './convert-css.js';
import { stringifyInput } from './serialize.js';
import type { Duo, Endpoint, Group, InputDocument, Link, Meta, Node, Port, Role } from './schema.js';
import { parseTopology, readEndpoint, readLink, readTitleSide } from './parse.js';
import { aspect, fail, identifier, labelString, list, map, own, put, readMeta, readYaml, string, strings } from './validation.js';
import type { InputWarning } from './validation.js';

export interface DroppedField { path: string; reason: string }
export interface ConversionResult { document: InputDocument; dropped: DroppedField[]; warnings?: InputWarning[] }
interface SourceLink {
  from: Endpoint;
  to: Endpoint;
  options: Map<string, unknown>;
  id?: string;
  class?: string;
  label?: string;
  meta?: Meta;
  path: string;
  optionsPath: string;
}

/** Numeric tiers describe positions. Only semantic words can justify a role. */
const roleWords: Readonly<Record<string, Role>> = {
  core: 'core', backbone: 'core',
  aggregation: 'aggregation', aggregate: 'aggregation', agg: 'aggregation', distribution: 'aggregation',
  access: 'access',
  external: 'external', provider: 'external', providers: 'external', internet: 'external', wan: 'external',
};
function semanticRole(id: string, group: Map<string, unknown>): Role | undefined {
  const roles = new Set<Role>();
  const words = [id, group.get('label'), group.get('class')];
  for (const value of words) if (typeof value === 'string') {
    for (const word of value.toLowerCase().split(/[^a-z]+/)) {
      const role = Object.hasOwn(roleWords, word) ? roleWords[word] : undefined;
      if (role) roles.add(role);
    }
  }
  return roles.size === 1 ? [...roles][0] : undefined;
}

function canonicalValue(value: unknown): unknown {
  if (value instanceof Map) return Object.fromEntries([...value].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonicalValue(item)]));
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([key, item]) => [key, canonicalValue(item)]));
  }
  if (Array.isArray(value)) return value.map(canonicalValue);
  return value;
}

/** Matches canonicalLinkOrder in portograph/src/parse/link-order.ts.
 * Keep route, weight and metadata sort keys until v2 port allocation is complete. */
function orderV2(records: SourceLink[], groups: Map<string, unknown>, nodes: Map<string, unknown>, doc: InputDocument): SourceLink[] {
  const groupRank = new Map([...groups.keys()].map((id, i) => [id, i]));
  const declared = [...nodes.keys()];
  const nodeRank = new Map(declared.map((id, i) => [id, i]));
  const grouped = [...declared].sort((a, b) => groupRank.get(doc.nodes[a]!.group)! - groupRank.get(doc.nodes[b]!.group)! || nodeRank.get(a)! - nodeRank.get(b)!);
  const ranks = new Map([...grouped, ...groups.keys()].map((id, i) => [id, i]));
  const rank = (e: Endpoint): number => ranks.get('node' in e ? e.node : e.group) ?? -1;
  const portRank = (e: Endpoint): number => {
    if (!('node' in e) || e.port === undefined || e.ordinal === undefined) return -1;
    let count = 0;
    return doc.nodes[e.node]?.ports.findIndex(p => p.name === e.port && ++count === e.ordinal) ?? -1;
  };
  const endText = (e: Endpoint): string => JSON.stringify('group' in e ? e : {
    node: e.node, ...(e.port === undefined ? {} : { name: e.port }), ...(e.ordinal === undefined ? {} : { ordinal: e.ordinal }),
  });
  const keyed = records.map(record => {
    const f = rank(record.from), t = rank(record.to), pf = portRank(record.from), pt = portRank(record.to);
    const ft = endText(record.from), tt = endText(record.to);
    const flip = f > t || (f === t && ft > tt);
    const o = record.options;
    return {
      record, ranks: flip ? [t, f, pt, pf] : [f, t, pf, pt],
      text: JSON.stringify([flip ? tt : ft, flip ? ft : tt, record.class ?? null, o.get('route') ?? null, record.label ?? null,
        o.get('weight') ?? null, record.id ?? null, canonicalValue(record.meta ?? null), flip ? 1 : 0]),
    };
  });
  keyed.sort((a, b) => {
    for (let i = 0; i < a.ranks.length; i++) if (a.ranks[i] !== b.ranks[i]) return a.ranks[i]! - b.ranks[i]!;
    return a.text < b.text ? -1 : a.text > b.text ? 1 : 0;
  });
  return keyed.map(item => item.record);
}

function allocateV2(records: SourceLink[], doc: InputDocument): Map<SourceLink, { from: Endpoint; to: Endpoint }> {
  const used = new Set<Port>();
  const result = new Map(records.map(r => [r, { from: r.from, to: r.to }]));
  const passOf = (e: Endpoint): number => 'group' in e || e.port === undefined ? 3 : e.port === '*' ? 2 : e.ordinal === undefined ? 1 : 0;
  for (const pass of [0, 1, 2, 3]) for (const record of records) for (const side of ['from', 'to'] as const) {
    const end = record[side];
    if (passOf(end) !== pass || 'group' in end) continue;
    const node = own(doc.nodes, end.node);
    if (!node) fail(`${record.path}.${side}`, `Unknown node ${end.node}`, 'UNKNOWN_REFERENCE');
    let port: Port | undefined;
    if (end.port === '*') port = node.ports.find(p => !used.has(p));
    else if (end.port !== undefined) {
      const named = node.ports.filter(p => p.name === end.port);
      port = end.ordinal === undefined ? named.find(p => !used.has(p)) ?? named[0] : named[end.ordinal - 1];
      if (!port) fail(`${record.path}.${side}`, `Unknown port ${end.node}.${end.port}`, 'UNKNOWN_REFERENCE');
    }
    if (port) {
      used.add(port);
      const ordinal = node.ports.filter(p => p.name === port.name).indexOf(port) + 1;
      result.get(record)![side] = { node: end.node, port: port.name, ordinal };
    } else result.get(record)![side] = { node: end.node };
  }
  return result;
}

export function convertV2Root(root: Map<string, unknown>): { document: InputDocument; dropped: DroppedField[]; warnings: InputWarning[] } {
  if (root.get('portograph') !== 2) fail('$.portograph', 'Expected portograph: 2; legacy files and fixture collections are not v2 documents', 'VERSION');
  // Dropping a requirement would draw another meaning: refuse it before any field is dropped.
  if (root.has('placement')) fail('$.placement', 'Migrate v2 to portograph 3 before adding placement', 'PLACEMENT_VERSION');
  if (root.has('profile') && root.get('profile') !== 'network') fail('$.profile', 'Only the network profile is supported', 'UNSUPPORTED_PROFILE');
  const sourceGroups = map(root.get('groups'), '$.groups');
  const sourceNodes = map(root.get('nodes'), '$.nodes');
  const dropped: DroppedField[] = [];
  const warnings: InputWarning[] = [];
  const warn = (warning: InputWarning): void => { warnings.push(warning); };
  const dropAncestors = new Set<object>();
  // Include containers and every child field. Do not echo values into diagnostics.
  function drop(value: unknown, path: string, reason: string): void {
    const collection = value instanceof Map || Array.isArray(value);
    if (collection && dropAncestors.has(value)) fail(path, 'Cyclic YAML alias', 'CYCLIC_ALIAS');
    dropped.push({ path, reason });
    if (collection) dropAncestors.add(value);
    if (value instanceof Map) for (const [key, child] of value) drop(child, `${path}.${key}`, reason);
    else if (Array.isArray(value)) value.forEach((child, i) => drop(child, `${path}[${i}]`, reason));
    if (collection) dropAncestors.delete(value);
  }
  function omitted(fields: Map<string, unknown>, keep: string[], path: string, reason = 'Not part of the input content or intent'): void {
    for (const [key, value] of fields) if (!keep.includes(key)) drop(value, `${path}.${key}`, reason);
  }
  const doc: InputDocument = { portograf: 1, ...strings(root, ['title'], '$', warn), groups: {}, nodes: {}, links: [] };
  if (root.has('meta')) {
    const meta = readMeta(root.get('meta'), '$.meta');
    if (meta !== undefined) doc.meta = meta;
  }
  omitted(root, ['portograph', 'title', 'meta', 'layout', 'groups', 'nodes', 'duos', 'links', 'css'], '$');
  if (root.has('css')) {
    const css = string(root.get('css'), '$.css');
    doc.css = css;
    const converted = convertLineCss(css);
    if (Object.keys(converted.classes).length) doc.classes = converted.classes;
  }
  if (root.has('layout')) {
    const layout = map(root.get('layout'), '$.layout');
    if (layout.has('aspect')) doc.sheet = { aspect: aspect(layout.get('aspect'), '$.layout.aspect') };
    const content = layout.get('nodeContent');
    if (content === 'stacked' || content === 'card') doc.sheet = { ...doc.sheet, nodeContent: content };
    else if (layout.has('nodeContent')) drop(content, '$.layout.nodeContent', 'Unsupported node content style; only stacked and card are kept');
    omitted(layout, ['aspect', 'nodeContent'], '$.layout', 'Layout setting removed');
  }
  for (const [id, value] of sourceGroups) {
    const path = `$.groups.${id}`, fields = map(value, path);
    identifier(id, path);
    const group: Group = strings(fields, ['parent', 'label', 'class'], path, warn);
    if (fields.has('meta')) {
      const meta = readMeta(fields.get('meta'), `${path}.meta`);
      if (meta !== undefined) group.meta = meta;
    }
    if (fields.has('titleSide')) {
      group.titleSide = readTitleSide(fields.get('titleSide'), `${path}.titleSide`);
    }
    if (fields.has('tier')) {
      const role = semanticRole(id, fields);
      if (role) group.role = role;
      drop(fields.get('tier'), `${path}.tier`, role ? `Position removed; semantic words map to role ${role}` : 'Position removed; no unambiguous semantic role');
    }
    if (fields.has('canton')) {
      const parent = identifier(fields.get('canton'), `${path}.canton`);
      if (!sourceGroups.has(parent)) fail(`${path}.canton`, `Unknown group ${parent}`, 'UNKNOWN_REFERENCE');
      if (group.parent !== undefined && group.parent !== parent) fail(`${path}.canton`, 'canton conflicts with parent', 'CANTON_CONFLICT');
      group.parent = parent;
      drop(fields.get('canton'), `${path}.canton`, 'Moved to parent');
    }
    omitted(fields, ['parent', 'label', 'class', 'meta', 'titleSide', 'tier', 'canton'], path);
    put(doc.groups, id, group);
  }
  for (const [id, value] of sourceNodes) {
    const path = `$.nodes.${id}`, fields = map(value, path);
    identifier(id, path);
    if (own(doc.groups, id)) fail(path, 'An ID cannot name both a node and a group', 'NAMESPACE_COLLISION');
    const groupId = identifier(fields.get('group'), `${path}.group`);
    if (!sourceGroups.has(groupId)) fail(`${path}.group`, `Unknown group ${groupId}`, 'UNKNOWN_REFERENCE');
    const node: Node = {
      ...strings(fields, ['label', 'class', 'description', 'icon'], path, warn),
      group: groupId,
      ports: [],
    };
    if (fields.has('meta')) {
      const meta = readMeta(fields.get('meta'), `${path}.meta`);
      if (meta !== undefined) node.meta = meta;
    }
    if (fields.has('ports')) {
      let ports = fields.get('ports'), at = `${path}.ports`;
      if (ports instanceof Map) {
        omitted(ports, ['list'], at, 'Port placement removed');
        ports = ports.get('list');
        at += '.list';
      }
      node.ports = list(ports, at).map((value, i) => {
        const p = `${at}[${i}]`;
        if (typeof value === 'string') return { name: identifier(value, p) };
        const portFields = map(value, p);
        const meta = portFields.has('meta') ? readMeta(portFields.get('meta'), `${p}.meta`) : undefined;
        omitted(portFields, ['name', 'class', 'meta'], p);
        return {
          name: identifier(portFields.get('name'), `${p}.name`),
          ...strings(portFields, ['class'], p, warn),
          ...(meta !== undefined ? { meta } : {}),
        };
      });
    }
    omitted(fields, ['group', 'label', 'class', 'description', 'icon', 'meta', 'ports'], path);
    put(doc.nodes, id, node);
  }
  if (root.has('duos')) {
    const duos: Record<string, Duo> = {};
    const duoPeers: string[][] = [];
    const seenPairs = new Set<string>();
    const memberOf = new Map<string, string>();
    let count = 0;
    for (const [id, value] of map(root.get('duos'), '$.duos')) {
      const path = `$.duos.${id}`;
      identifier(id, path);
      const fields = map(value, path);
      const pair = list(fields.get('nodes'), `${path}.nodes`);
      if (pair.length !== 2) fail(`${path}.nodes`, 'Expected a list of two distinct node IDs', 'DUO_NODES');
      const left = identifier(pair[0], `${path}.nodes[0]`);
      const right = identifier(pair[1], `${path}.nodes[1]`);
      if (left === right) fail(`${path}.nodes`, `Expected two distinct node IDs, found ${left} twice`, 'DUO_NODES');
      if (!own(doc.nodes, left)) fail(`${path}.nodes[0]`, `Unknown node ${left}`, 'DUO_NODES');
      if (!own(doc.nodes, right)) fail(`${path}.nodes[1]`, `Unknown node ${right}`, 'DUO_NODES');
      for (const [i, member] of [left, right].entries()) {
        const owner = memberOf.get(member);
        if (owner !== undefined) fail(`${path}.nodes[${i}]`, `Node ${member} is already in duo ${owner}`, 'DUO_MEMBER');
        memberOf.set(member, id);
      }
      const duo: Duo = { nodes: [left, right] };
      if (fields.has('label')) {
        const label = labelString(fields.get('label'), `${path}.label`, warn);
        if (label.trim() !== '') duo.label = label;
      }
      if (fields.has('titleSide')) {
        duo.titleSide = readTitleSide(fields.get('titleSide'), `${path}.titleSide`);
      }
      if (fields.has('meta')) {
        const meta = readMeta(fields.get('meta'), `${path}.meta`);
        if (meta !== undefined) duo.meta = meta;
      }
      omitted(fields, ['nodes', 'label', 'titleSide', 'meta'], path);
      put(duos, id, duo);
      const sig = JSON.stringify([left, right].sort());
      if (!seenPairs.has(sig)) {
        seenPairs.add(sig);
        duoPeers.push([left, right]);
      }
      count++;
    }
    if (count > 0) {
      doc.duos = duos;
      doc.peers = duoPeers;
    }
  }
  const linkIds = new Set<string>();
  const records = root.has('links') ? list(root.get('links'), '$.links').map((value, i): SourceLink => {
    const path = `$.links[${i}]`, fields = readLink(value, path);
    let id: string | undefined;
    if (fields.options.has('id')) {
      id = identifier(fields.options.get('id'), `${fields.optionsPath}.id`);
      if (linkIds.has(id)) fail(`${fields.optionsPath}.id`, `Duplicate link ID ${id}`, 'DUPLICATE_LINK_ID');
      linkIds.add(id);
    }
    const textFields = strings(fields.options, ['class', 'label'], fields.optionsPath, warn);
    const meta = fields.options.has('meta') ? readMeta(fields.options.get('meta'), `${fields.optionsPath}.meta`) : undefined;
    omitted(fields.options, ['id', 'class', 'label', 'meta'], fields.optionsPath);
    return {
      ...fields,
      ...(id !== undefined ? { id } : {}),
      ...(textFields.class !== undefined ? { class: textFields.class } : {}),
      ...(textFields.label !== undefined ? { label: textFields.label } : {}),
      ...(meta !== undefined ? { meta } : {}),
      path,
      from: readEndpoint(fields.from, `${path}.from`, doc.groups, true),
      to: readEndpoint(fields.to, `${path}.to`, doc.groups, true),
    };
  }) : [];
  const ordered = orderV2(records, sourceGroups, sourceNodes, doc);
  const ends = allocateV2(ordered, doc);
  // Keep author link IDs intact for schema-1 bindings, even across object kinds.
  doc.links = records.map((r): Link => {
    const id = r.id;
    return {
      ...(id !== undefined ? { id } : {}),
      ...(r.class !== undefined ? { class: r.class } : {}),
      ...(r.label !== undefined ? { label: r.label } : {}),
      ...(r.meta !== undefined ? { meta: r.meta } : {}),
      ...ends.get(r)!,
    };
  });
  // Use the same public parser that will read the emitted file.
  return { document: parseTopology(stringifyInput(doc)), dropped, warnings };
}

export function convertV2(text: string): ConversionResult {
  const { document, dropped, warnings } = convertV2Root(readYaml(text));
  return warnings.length ? { document, dropped, warnings } : { document, dropped };
}
