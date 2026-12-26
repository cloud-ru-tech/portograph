import { readClasses } from './class-style.js';
import { TITLE_SIDES } from './schema.js';
import type { Duo, Endpoint, Group, InputDocument, Link, Node, Port, Sheet, TitleSide, Viewport } from './schema.js';
import { aspect, fail, identifier, keys, labelString, list, map, own, put, readMeta, readYaml, role, string, strings } from './validation.js';
import type { WarningCollector } from './validation.js';
import { convertV2Root } from './convert.js';
import { readPlacement } from './placement/statements.js';
import { requirePossible } from './placement/compile.js';

const contentStringKeys = ['label', 'class'] as const;
const contentKeys = ['label', 'class', 'meta'] as const;
const groupKeys = [...contentKeys, 'parent', 'role', 'titleSide', 'ports'] as const;
const nodeKeys = [...contentKeys, 'group', 'role', 'description', 'icon', 'ports'] as const;
export const linkKeys = [...contentKeys, 'id'] as const;

/** The limits of a side of `sheet.viewport`, in CSS px. Below 100 px no screen shows a map. 16384 px is above
 * the width of a 16K display (15360), and a larger value is a mistake of the unit. */
export const VIEWPORT_SIDE = { min: 100, max: 16384 } as const;

function readViewport(value: unknown, path: string): Viewport {
  const fields = map(value, path);
  keys(fields, ['width', 'height'], path);
  const side = (key: 'width' | 'height') => {
    const size = fields.get(key);
    if (typeof size !== 'number' || !Number.isInteger(size) || size < VIEWPORT_SIDE.min || size > VIEWPORT_SIDE.max)
      fail(`${path}.${key}`, `Expected a whole number of CSS pixels from ${VIEWPORT_SIDE.min} to ${VIEWPORT_SIDE.max}`, 'INVALID_TYPE');
    return size;
  };
  return { width: side('width'), height: side('height') };
}

export function readTitleSide(value: unknown, path: string): TitleSide {
  for (const side of TITLE_SIDES) if (value === side) return side;
  fail(path, `Expected a titleSide: ${TITLE_SIDES.join(', ')}`, 'INVALID_TYPE');
}

export function readEndpoint(value: unknown, path: string, groups: Record<string, Group>, version: 2 | 3 = 3): Endpoint {
  let fields: Map<string, unknown>;
  if (typeof value === 'string') {
    const match = /^([A-Za-z0-9][A-Za-z0-9_-]*)(?:\.([A-Za-z0-9][A-Za-z0-9_-]*|\*)(?:#([1-9][0-9]*))?)?$/.exec(value);
    if (!match) fail(path, version === 2 ? 'Invalid endpoint; use node, node.port, node.port#n or a group ID'
      : 'Invalid endpoint; use an owner ID, owner.port or owner.port#n', 'BAD_ENDPOINT');
    const [, id, port, ordinal] = match;
    // V2 recognizes only a bare group ID. Qualified short ends go to its node-port allocator.
    const kind = (version === 3 || port === undefined) && own(groups, id!) ? 'group' : 'node';
    fields = new Map<string, unknown>([[kind, id!]]);
    if (port !== undefined) fields.set('port', port);
    if (ordinal !== undefined) fields.set('ordinal', Number(ordinal));
  } else fields = map(value, path);
  keys(fields, ['group', 'node', 'port', 'ordinal'], path);
  const kind = fields.has('group') ? 'group' : 'node';
  if (kind === 'group' && version === 2 && fields.size !== 1) fail(path, 'A group endpoint has only group', 'BAD_ENDPOINT');
  if (kind === 'group' && fields.has('node')) fail(path, 'An endpoint cannot name both a group and a node', 'BAD_ENDPOINT');
  const id = identifier(fields.get(kind), `${path}.${kind}`);
  if (kind === 'group' && !own(groups, id)) {
    fail(fields.size === 1 ? path : `${path}.group`, `Unknown group ${id}`, 'UNKNOWN_REFERENCE');
  }
  const owner = kind === 'group' ? { group: id } : { node: id };
  if (!fields.has('port')) {
    if (fields.has('ordinal')) fail(`${path}.ordinal`, 'ordinal requires a named port', 'BAD_ENDPOINT');
    return owner;
  }
  const port = fields.get('port') === '*' && version === 2 ? '*' : identifier(fields.get('port'), `${path}.port`);
  let ordinal: number | undefined;
  if (fields.has('ordinal')) {
    const n = fields.get('ordinal');
    if (port === '*' || typeof n !== 'number' || !Number.isSafeInteger(n) || n < 1) fail(`${path}.ordinal`, 'Expected a positive safe integer on a named port', 'BAD_ENDPOINT');
    ordinal = n;
  }
  return { ...owner, port, ...(ordinal === undefined ? {} : { ordinal }) };
}

function checkedEndpoint(value: unknown, path: string, doc: InputDocument): Endpoint {
  const end = readEndpoint(value, path, doc.groups);
  const id = 'group' in end ? end.group : end.node;
  const owner = 'group' in end ? own(doc.groups, id) : own(doc.nodes, id);
  if (!owner) fail(path, `Unknown node ${id}`, 'UNKNOWN_REFERENCE');
  if (end.port === undefined) return end;
  const ordinal = end.ordinal ?? 1;
  const matches = owner.ports?.filter(p => p.name === end.port).length ?? 0;
  if (matches < ordinal) fail(path, `Unknown port ${id}.${end.port}#${ordinal}`, 'UNKNOWN_REFERENCE');
  return { ...end, ordinal };
}

function readPorts(value: unknown, path: string, onWarning?: WarningCollector): Port[] {
  return list(value, path).map((value, i) => {
    const at = `${path}[${i}]`;
    if (typeof value === 'string') return { name: identifier(value, at) };
    const port = map(value, at);
    keys(port, ['name', ...contentKeys], at);
    const meta = port.has('meta') ? readMeta(port.get('meta'), `${at}.meta`) : undefined;
    return {
      name: identifier(port.get('name'), `${at}.name`),
      ...strings(port, contentStringKeys, at, onWarning),
      ...(meta !== undefined ? { meta } : {}),
    };
  });
}

export interface LinkFields { from: unknown; to: unknown; options: Map<string, unknown>; optionsPath: string }
export function readLink(value: unknown, path: string): LinkFields {
  if (Array.isArray(value)) {
    if (value.length < 2 || value.length > 3) fail(path, 'Expected [from, to] or [from, to, options]', 'LINK_ENDPOINTS');
    return { from: value[0], to: value[1], options: value.length === 3 ? map(value[2], `${path}[2]`) : new Map(), optionsPath: `${path}[2]` };
  }
  const fields = map(value, path);
  const options = new Map([...fields].filter(([key]) => key !== 'from' && key !== 'to'));
  return { from: fields.get('from'), to: fields.get('to'), options, optionsPath: path };
}

function relations(value: unknown, path: string, doc: InputDocument): string[][] {
  const seen = new Set<string>();
  return list(value, path).map((item, index) => {
    const at = `${path}[${index}]`;
    const ids = list(item, at);
    if (ids.length < 2) fail(at, 'Expected at least two node IDs', 'INVALID_TYPE');
    const members = new Set<string>();
    const result = ids.map((id, i) => {
      const p = `${at}[${i}]`, name = identifier(id, p);
      if (!own(doc.nodes, name)) fail(p, `Unknown node ${name}; peers must name nodes`, 'UNKNOWN_REFERENCE');
      if (members.has(name)) fail(p, `Duplicate member ${name}`, 'DUPLICATE_MEMBER');
      members.add(name);
      return name;
    });
    const signature = JSON.stringify([...result].sort());
    if (seen.has(signature)) fail(at, 'Duplicate relation', 'DUPLICATE_RELATION');
    seen.add(signature);
    return result;
  });
}

function readDuos(value: unknown, doc: InputDocument, onWarning?: WarningCollector): Record<string, Duo> | undefined {
  const result: Record<string, Duo> = {};
  const memberOf = new Map<string, string>();
  let count = 0;
  for (const [id, item] of map(value, '$.duos')) {
    const path = `$.duos.${id}`;
    identifier(id, path);
    const fields = map(item, path);
    keys(fields, ['nodes', 'label', 'titleSide', 'meta'], path);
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
      const label = labelString(fields.get('label'), `${path}.label`, onWarning);
      if (label.trim() !== '') duo.label = label;
    }
    if (fields.has('titleSide')) {
      duo.titleSide = readTitleSide(fields.get('titleSide'), `${path}.titleSide`);
    }
    if (fields.has('meta')) {
      const meta = readMeta(fields.get('meta'), `${path}.meta`);
      if (meta !== undefined) duo.meta = meta;
    }
    put(result, id, duo);
    count++;
  }
  return count > 0 ? result : undefined;
}

/** Ensure every duo's node pair is represented in `doc.peers` without duplicating an existing peer pair. */
function mergeDuoPeers(doc: InputDocument): void {
  if (!doc.duos) return;
  const peers = doc.peers ? [...doc.peers] : [];
  const seen = new Set(peers.map(group => JSON.stringify([...group].sort())));
  for (const duo of Object.values(doc.duos)) {
    const sig = JSON.stringify([...duo.nodes].sort());
    if (!seen.has(sig)) {
      seen.add(sig);
      peers.push([duo.nodes[0], duo.nodes[1]]);
    }
  }
  if (peers.length) doc.peers = peers;
}

function primaryPath(value: unknown, doc: InputDocument): string[] {
  const ids = list(value, '$.primaryPath');
  if (!ids.length) fail('$.primaryPath', 'Expected at least one link ID', 'INVALID_TYPE');
  const used = new Set<string>();
  const byId = new Map(doc.links.filter(l => l.id !== undefined).map(l => [l.id!, l]));
  let tails: Set<string> | undefined;
  const owner = (end: Endpoint): string => 'node' in end ? end.node : end.group;
  return ids.map((value, i) => {
    const path = `$.primaryPath[${i}]`, id = identifier(value, path);
    const link = byId.get(id);
    if (!link) fail(path, `Unknown link ID ${id}`, 'UNKNOWN_REFERENCE');
    if (used.has(id)) fail(path, `Repeated link ${id}`, 'DUPLICATE_LINK_ID');
    used.add(id);
    const a = owner(link.from), b = owner(link.to);
    if (!tails) tails = new Set([a, b]);
    else {
      const next = new Set<string>();
      if (tails.has(a)) next.add(b);
      if (tails.has(b)) next.add(a);
      if (!next.size) fail(path, 'Links do not form a continuous path in this order', 'DISCONNECTED_PATH');
      tails = next;
    }
    return id;
  });
}

export function parseInput(text: string): InputDocument {
  return parseDocument(readYaml(text), false);
}

/** Automatic layouts have no compulsory enclosing frame. The empty parent
 * sentinel cannot collide with a legal group ID and never becomes a frame.
 * Accepts v3 (`portograph: 3` or headerless), v2 (`portograph: 2` via conversion), and `portograf: 1`. */
export function parseTopology(text: string): InputDocument {
  const root = readYaml(text);
  if (root.get('portograph') === 2 && !root.has('portograf')) {
    return convertV2Root(root).document;
  }
  return parseDocument(root, true);
}

export function parseDocument(root: Map<string, unknown>, auto: boolean, onWarning?: WarningCollector): InputDocument {
  keys(root, ['portograph', 'portograf', 'title', 'css', 'meta', 'sheet', 'classes', 'groups', 'nodes', 'duos', 'links', 'peers', 'primaryPath', 'placement'], '$');
  if (root.has('portograph') && root.has('portograf')) {
    fail('$.portograf', 'Cannot specify both portograph and portograf', 'VERSION_CONFLICT');
  }
  if (root.has('portograph')) {
    if (root.get('portograph') !== 3) fail('$.portograph', 'Expected portograph: 3', 'UNSUPPORTED_VERSION');
  } else if (root.has('portograf')) {
    if (root.get('portograf') !== 1) fail('$.portograf', 'Expected portograf: 1', 'UNSUPPORTED_VERSION');
  } else if (!auto) {
    fail('$.portograf', 'Expected portograph: 3 or portograf: 1', 'VERSION');
  }
  const doc: InputDocument = { portograf: 1, ...strings(root, ['title'], '$', onWarning), groups: {}, nodes: {}, links: [] };
  if (root.has('css')) doc.css = string(root.get('css'), '$.css');
  if (root.has('meta')) {
    const meta = readMeta(root.get('meta'), '$.meta');
    if (meta !== undefined) doc.meta = meta;
  }
  if (root.has('sheet')) {
    const fields = map(root.get('sheet'), '$.sheet');
    keys(fields, ['flow', 'aspect', 'nodeContent', 'nodeLabelWrap', 'viewport'], '$.sheet');
    const sheet: Sheet = {};
    if (fields.has('flow')) {
      const flow = fields.get('flow');
      if (flow !== 'TB' && flow !== 'BT' && flow !== 'LR' && flow !== 'RL') fail('$.sheet.flow', 'Expected TB, BT, LR or RL', 'INVALID_TYPE');
      sheet.flow = flow;
    }
    if (fields.has('aspect')) sheet.aspect = aspect(fields.get('aspect'), '$.sheet.aspect');
    if (fields.has('nodeContent')) {
      const style = fields.get('nodeContent');
      if (style !== 'stacked' && style !== 'card') fail('$.sheet.nodeContent', 'Expected stacked or card', 'INVALID_TYPE');
      sheet.nodeContent = style;
    }
    if (fields.has('nodeLabelWrap')) {
      const limit = fields.get('nodeLabelWrap');
      if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 0)
        fail('$.sheet.nodeLabelWrap', 'Expected a non-negative safe integer', 'INVALID_TYPE');
      sheet.nodeLabelWrap = limit;
    }
    if (fields.has('viewport')) sheet.viewport = readViewport(fields.get('viewport'), '$.sheet.viewport');
    doc.sheet = sheet;
  }
  if (root.has('classes')) {
    doc.classes = readClasses(root.get('classes'));
  }
  const sourceGroups = auto && !root.has('groups') ? new Map<string, unknown>() : map(root.get('groups'), '$.groups');
  for (const [id, value] of sourceGroups) {
    const path = `$.groups.${id}`;
    identifier(id, path);
    const fields = map(value, path);
    keys(fields, groupKeys, path);
    const group: Group = strings(fields, contentStringKeys, path, onWarning);
    if (fields.has('meta')) {
      const meta = readMeta(fields.get('meta'), `${path}.meta`);
      if (meta !== undefined) group.meta = meta;
    }
    if (fields.has('parent')) group.parent = identifier(fields.get('parent'), `${path}.parent`);
    if (fields.has('role')) group.role = role(fields.get('role'), `${path}.role`);
    if (fields.has('titleSide')) group.titleSide = readTitleSide(fields.get('titleSide'), `${path}.titleSide`);
    if (fields.has('ports')) {
      const ports = readPorts(fields.get('ports'), `${path}.ports`, onWarning);
      if (ports.length) group.ports = ports;
    }
    put(doc.groups, id, group);
  }
  // Walk each ancestry once. Iteration also handles deep, valid group trees.
  const finished = new Set<string>();
  for (const id of Object.keys(doc.groups)) {
    const chain = new Set<string>();
    let current: string | undefined = id;
    while (current !== undefined && !finished.has(current)) {
      const parent: string | undefined = own(doc.groups, current)!.parent;
      if (parent !== undefined && !own(doc.groups, parent)) fail(`$.groups.${current}.parent`, `Unknown group ${parent}`, 'UNKNOWN_REFERENCE');
      if (chain.has(current)) fail(`$.groups.${current}.parent`, 'Group parent cycle', 'GROUP_CYCLE');
      chain.add(current);
      current = parent;
    }
    for (const member of chain) finished.add(member);
  }
  for (const [id, value] of map(root.get('nodes'), '$.nodes')) {
    const path = `$.nodes.${id}`;
    identifier(id, path);
    if (own(doc.groups, id)) fail(path, 'An ID cannot name both a node and a group', 'NAMESPACE_COLLISION');
    const fields = auto && Array.isArray(value) ? new Map([['ports', value]]) : map(value, path);
    keys(fields, nodeKeys, path);
    const group = auto && !fields.has('group') ? '' : identifier(fields.get('group'), `${path}.group`);
    if (group && !own(doc.groups, group)) fail(`${path}.group`, `Unknown group ${group}`, 'UNKNOWN_REFERENCE');
    const node: Node = { ...strings(fields, [...contentStringKeys, 'description', 'icon'], path, onWarning), group, ports: [] };
    if (fields.has('meta')) {
      const meta = readMeta(fields.get('meta'), `${path}.meta`);
      if (meta !== undefined) node.meta = meta;
    }
    if (fields.has('role')) node.role = role(fields.get('role'), `${path}.role`);
    if (fields.has('ports')) node.ports = readPorts(fields.get('ports'), `${path}.ports`, onWarning);
    put(doc.nodes, id, node);
  }
  if (root.has('duos')) {
    const duos = readDuos(root.get('duos'), doc, onWarning);
    if (duos !== undefined) doc.duos = duos;
  }
  const ids = new Set<string>();
  if (root.has('links')) doc.links = list(root.get('links'), '$.links').map((value, i): Link => {
    const path = `$.links[${i}]`;
    const { from, to, options, optionsPath } = readLink(value, path);
    keys(options, linkKeys, optionsPath);
    const meta = options.has('meta') ? readMeta(options.get('meta'), `${optionsPath}.meta`) : undefined;
    const link: Link = {
      ...strings(options, contentStringKeys, optionsPath, onWarning),
      ...(meta !== undefined ? { meta } : {}),
      from: checkedEndpoint(from, `${path}.from`, doc),
      to: checkedEndpoint(to, `${path}.to`, doc),
    };
    if (options.has('id')) {
      link.id = identifier(options.get('id'), `${path}.id`);
      if (!auto && (own(doc.nodes, link.id) || own(doc.groups, link.id))) fail(`${path}.id`, 'An ID cannot name both a link and a node or group', 'NAMESPACE_COLLISION');
      if (ids.has(link.id)) fail(`${path}.id`, `Duplicate link ID ${link.id}`, 'DUPLICATE_LINK_ID');
      ids.add(link.id);
    }
    return link;
  });
  if (root.has('peers')) doc.peers = relations(root.get('peers'), '$.peers', doc);
  mergeDuoPeers(doc);
  if (root.has('primaryPath')) doc.primaryPath = primaryPath(root.get('primaryPath'), doc);
  const placement = root.has('placement') ? readPlacement(root.get('placement'), doc) : [];
  if (placement.length) {
    doc.placement = placement;
    // A hand layout takes its positions from the layout file: only the automatic reader proves them possible.
    if (auto) requirePossible(doc, onWarning);
  }
  return doc;
}
