/**
 * The SVG export of the automatic engine against the native SVG binding contract, schema 1
 * (docs/svg-binding-contract.md). The reader below is a consumer of the contract: it parses the XML and
 * reads only the documented `data-*` attributes. It never reads an element type, a `class` or the document order.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { parse as parseYaml, stringify } from 'yaml';
import { layout, render } from '../src/api.js';
import { parse } from '../src/input.js';
import { SVG_BINDING_SCHEMA } from '../src/auto/render.js';

interface Sheet { [key: string]: unknown; links: unknown[] }

const fixture = readFileSync(new URL('./fixtures/svg-contract/an-authored-link-id-keeps-its-ends.yaml', import.meta.url), 'utf8');
const svgOf = (yaml: string): string => render(layout(parse(yaml), { fast: true }));

/** Every element of the file with its attributes, in no meaningful order. */
function elements(svg: string): { root: XmlElement; all: XmlElement[] } {
  const errors: string[] = [];
  const xml = new DOMParser({ onError: (level, message) => { errors.push(`${level}: ${message}`); } }).parseFromString(svg, 'image/svg+xml');
  expect(errors).toEqual([]);
  return { root: xml.documentElement!, all: Array.from(xml.getElementsByTagName('*')) };
}

/** A consumer of the contract. */
function reader(svg: string) {
  const { root, all } = elements(svg);
  const kind = (name: string) => all.filter(e => e.getAttribute('data-pg-kind') === name);
  const one = (name: string, id: string): XmlElement => {
    const found = kind(name).filter(e => e.getAttribute('data-id') === id);
    expect(found, `${name} ${id}`).toHaveLength(1);
    return found[0]!;
  };
  /** Section 4.2: the port of an end, then its owner. */
  const end = (id: string) => {
    const port = one('port', id);
    return { port: id, owner: port.getAttribute('data-owner'), kind: port.getAttribute('data-kind') };
  };
  /** Section 4.3: the link element, else the bus that lists the ID. */
  const link = (id: string) => {
    const drawn = kind('link').filter(e => e.getAttribute('data-id') === id);
    expect(drawn.length, `link ${id}`).toBeLessThanOrEqual(1);
    if (drawn[0]) return { from: end(drawn[0].getAttribute('data-from')!), to: end(drawn[0].getAttribute('data-to')!) };
    for (const bus of kind('bus')) {
      const member = (JSON.parse(bus.getAttribute('data-members')!) as [string, string, string][]).find(entry => entry[0] === id);
      if (member) return { bus: bus.getAttribute('data-id')!, from: member[1], to: member[2] };
    }
    return undefined;
  };
  return { schema: root.getAttribute('data-pg-schema'), all, kind, one, end, link };
}

/** Section 2.3: the origin of a `data-id`. */
function origin(id: string): 'generated' | 'generated link' | 'named port' | 'supplied' | 'unknown' {
  if (id.includes(':')) return 'generated';
  if (id.includes('~')) return 'generated link';
  if (id.includes('.')) return 'named port';
  return /^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id) ? 'supplied' : 'unknown';
}

describe('native SVG binding contract, schema 1', () => {
  const written = parseYaml(fixture) as Sheet;
  const variants: [string, Sheet][] = [
    ['as written', written],
    ['with the links in reverse order', { ...written, links: [...written.links].reverse() }],
    ['with the parallel link wire-7 removed', { ...written, links: written.links.filter(link => !JSON.stringify(link).includes('wire-7')) }],
  ];

  it.each(variants)('an authored link ID keeps its two ends, %s', (_name, sheet) => {
    const file = reader(svgOf(stringify(sheet)));
    expect(file.schema).toBe('1');
    expect(file.link('wire-9')).toEqual({
      from: { port: 'A.p1', owner: 'A', kind: 'named' },
      to: { port: 'B.p1', owner: 'B', kind: 'named' },
    });
    // The isolated node has one element, no port and no link.
    file.one('node', 'C');
    expect(file.kind('port').filter(port => port.getAttribute('data-owner') === 'C')).toEqual([]);
    expect(file.kind('node').map(node => node.getAttribute('data-id')).sort()).toEqual(['A', 'B', 'C']);
    expect(file.kind('link').map(link => link.getAttribute('data-id')).sort())
      .toEqual(sheet.links.length === 2 ? ['wire-7', 'wire-9'] : ['wire-9']);
  });

  it('the fixture is the sheet of the rule: two parallel links with authored IDs and one isolated node', () => {
    const file = reader(svgOf(fixture));
    const ends = (id: string) => [file.one('link', id).getAttribute('data-from'), file.one('link', id).getAttribute('data-to')];
    expect(ends('wire-7')).toEqual(ends('wire-9'));
    expect(SVG_BINDING_SCHEMA).toBe('1');
  });

  /** Each kind of the contract: a group, a duo with a frame, a mesh bus, a group endpoint, unnamed ports, parallel generated IDs, a label. */
  const full = `
portograph: 3
groups:
  lab: {class: zone}
nodes:
  n1: {group: lab, ports: [sync, {name: spare, class: idle}], role: core, class: router}
  n2: {group: lab}
  n3: {group: lab}
  n4: []
duos:
  pair: {nodes: [n2, n3], label: Pair}
links:
  - [n1.sync, n2, {class: sync, id: s-12}]
  - [n1.sync, n3, {class: sync}]
  - [n2, n3, {class: sync}]
  - [n4, lab, {label: up, id: uplink}]
  - [n4, n1]
  - [n4, n1]
`;

  it('each bound element has a kind, and an ID is unique in its kind', () => {
    const file = reader(svgOf(full));
    const kinds = ['node', 'group', 'duo', 'port', 'link', 'link-label', 'bus', 'bus-tap'];
    for (const e of file.all) {
      const kind = e.getAttribute('data-pg-kind');
      if (kind === null) continue;
      expect(kinds).toContain(kind);
      if (kind !== 'link-label') expect(e.getAttribute('data-id'), kind).not.toBeNull();
    }
    for (const kind of kinds.filter(k => k !== 'link-label')) {
      const ids = file.kind(kind).map(e => e.getAttribute('data-id'));
      expect(ids.length, kind).toBeGreaterThan(0);
      expect(new Set(ids).size, kind).toBe(ids.length);
    }
  });

  it('a port names its owner, and each end of a link and of a bus tap has a port', () => {
    const file = reader(svgOf(full));
    expect(file.end('n1.sync')).toEqual({ port: 'n1.sync', owner: 'n1', kind: 'named' });
    const spare = file.one('port', 'n1.spare');
    expect([spare.getAttribute('data-owner'), spare.getAttribute('data-active'), spare.getAttribute('data-class')]).toEqual(['n1', 'false', 'idle']);
    expect(file.link('uplink')).toMatchObject({ from: { owner: 'n4', kind: 'anonymous' }, to: { owner: 'lab', kind: 'frame' } });
    for (const line of [...file.kind('link'), ...file.kind('bus-tap')]) {
      for (const key of ['data-from', 'data-to']) expect(file.end(line.getAttribute(key)!).owner).not.toBeNull();
    }
    const owners = new Set([...file.kind('node'), ...file.kind('group'), ...file.kind('bus')].map(e => e.getAttribute('data-id')));
    for (const port of file.kind('port')) {
      expect(owners.has(port.getAttribute('data-owner')), port.getAttribute('data-id')!).toBe(true);
      expect(['N', 'E', 'S', 'W']).toContain(port.getAttribute('data-side'));
    }
  });

  it('a bus lists its member links, and a member link has no link element', () => {
    const file = reader(svgOf(full));
    expect(file.kind('bus')).toHaveLength(1);
    const bus = file.kind('bus')[0]!;
    expect(file.link('s-12')).toEqual({ bus: bus.getAttribute('data-id'), from: 'n1.sync', to: 'n2' });
    expect(file.link('n2~n3')).toEqual({ bus: bus.getAttribute('data-id'), from: 'n2', to: 'n3' });
    expect((JSON.parse(bus.getAttribute('data-members')!) as string[][]).map(entry => entry[0]).sort()).toEqual(['n1.sync~n3', 'n2~n3', 's-12']);
    expect(file.kind('link').map(link => link.getAttribute('data-id')).sort()).toEqual(['n4~n1', 'n4~n1@2', 'uplink']);
    expect(file.link('no-such-link')).toBeUndefined();
    // One tap for each member node. One end of a tap is on the bus, the other on the node.
    const taps = file.kind('bus-tap').map(tap => [tap.getAttribute('data-from')!, tap.getAttribute('data-to')!].map(id => file.end(id).owner));
    for (const owners of taps) expect(owners.filter(owner => owner === bus.getAttribute('data-id'))).toHaveLength(1);
    expect(taps.flat().filter(owner => owner !== bus.getAttribute('data-id')).sort()).toEqual(['n1', 'n2', 'n3']);
    expect(bus.getAttribute('data-class')).toBe('sync');
  });

  it('the characters of an ID tell a supplied ID from a generated one', () => {
    const file = reader(svgOf(full));
    const origins = (kind: string) => Object.fromEntries(file.kind(kind).map(e => [e.getAttribute('data-id')!, origin(e.getAttribute('data-id')!)]));
    expect(origins('node')).toEqual({ n1: 'supplied', n2: 'supplied', n3: 'supplied', n4: 'supplied' });
    expect(origins('group')).toEqual({ lab: 'supplied' });
    expect(origins('duo')).toEqual({ pair: 'supplied' });
    expect(origins('link')).toEqual({ uplink: 'supplied', 'n4~n1': 'generated link', 'n4~n1@2': 'generated link' });
    expect(new Set(Object.values(origins('bus')))).toEqual(new Set(['generated']));
    expect(new Set(Object.values(origins('bus-tap')))).toEqual(new Set(['generated']));
    for (const port of file.kind('port')) {
      expect(origin(port.getAttribute('data-id')!), port.getAttribute('data-id')!)
        .toBe(port.getAttribute('data-kind') === 'named' ? 'named port' : 'generated');
    }
  });

  it('a parent, a duo frame, a link label and the optional attributes follow the contract', () => {
    const file = reader(svgOf(full));
    expect(file.one('node', 'n1').getAttribute('data-parent')).toBe('lab');
    expect(file.one('node', 'n4').hasAttribute('data-parent')).toBe(false);
    expect(file.one('duo', 'pair').getAttribute('data-parent')).toBe('lab');
    for (const id of ['n2', 'n3']) {
      const parent = file.one('node', id).getAttribute('data-parent')!;
      expect(parent).toBe(':duo:pair');
      file.one('duo', parent.slice(':duo:'.length));
    }
    expect(file.kind('link-label').map(label => label.getAttribute('data-cable'))).toEqual(['uplink']);
    const n1 = file.one('node', 'n1');
    expect([n1.getAttribute('data-role'), n1.getAttribute('data-class')]).toEqual(['core', 'router']);
    expect(file.one('group', 'lab').getAttribute('data-class')).toBe('zone');
    expect(file.one('node', 'n4').hasAttribute('data-class')).toBe(false);
  });

  it('two parallel links on unnamed ports have their own ports, and the same owners', () => {
    const file = reader(svgOf(full));
    const first = file.one('link', 'n4~n1'), second = file.one('link', 'n4~n1@2');
    for (const key of ['data-from', 'data-to']) {
      expect(first.getAttribute(key)).not.toBe(second.getAttribute(key));
      expect(file.end(first.getAttribute(key)!).kind).toBe('anonymous');
    }
    expect(file.link('n4~n1')).toMatchObject({ from: { owner: 'n4' }, to: { owner: 'n1' } });
    expect(file.link('n4~n1@2')).toMatchObject({ from: { owner: 'n4' }, to: { owner: 'n1' } });
  });

  /** Nested groups with a mesh inside the inner one, a generated link ID between named ports, a link class and an icon. */
  const nested = `
portograph: 3
groups:
  outer: {}
  inner: {parent: outer}
nodes:
  x: {group: inner, ports: [p, idle], icon: router}
  y: {group: inner, ports: [q]}
  z: {group: inner}
  w: {group: outer, ports: [r]}
links:
  - [x, y, {class: sync}]
  - [y, z, {class: sync}]
  - [x, z, {class: sync}]
  - [x.p, y.q, {class: backup}]
  - [w.r, z]
  - [w, z]
  - [w, z]
`;

  it('a group and a bus name their parent group', () => {
    const file = reader(svgOf(nested));
    expect(file.one('group', 'outer').hasAttribute('data-parent')).toBe(false);
    expect(file.one('group', 'inner').getAttribute('data-parent')).toBe('outer');
    expect(file.one('node', 'w').getAttribute('data-parent')).toBe('outer');
    expect(file.kind('bus')).toHaveLength(1);
    expect(file.kind('bus')[0]!.getAttribute('data-parent')).toBe('inner');
    // A bus at the root has no parent.
    const flat = reader(svgOf(nested.replace(/group: inner, |\{group: inner\}/g, match => match.startsWith('{') ? '[]' : '')));
    expect(flat.kind('bus')).toHaveLength(1);
    expect(flat.kind('bus')[0]!.hasAttribute('data-parent')).toBe(false);
  });

  it('a tap goes from the port on its member node to the joint on the bus, and has the class of the mesh', () => {
    const file = reader(svgOf(nested));
    const bus = file.kind('bus')[0]!.getAttribute('data-id');
    expect(file.kind('bus-tap')).toHaveLength(3);
    for (const tap of file.kind('bus-tap')) {
      expect(['x', 'y', 'z']).toContain(file.end(tap.getAttribute('data-from')!).owner);
      expect(file.end(tap.getAttribute('data-to')!)).toMatchObject({ owner: bus, kind: 'anonymous' });
      expect(tap.getAttribute('data-class')).toBe('sync');
    }
  });

  it('the class of a link, the icon of a node and the active mark of a port are written', () => {
    const file = reader(svgOf(nested));
    expect(file.one('link', 'x.p~y.q').getAttribute('data-class')).toBe('backup');
    expect(file.one('link', 'w.r~z').hasAttribute('data-class')).toBe(false);
    expect(file.one('node', 'x').getAttribute('data-icon')).toBe('router');
    expect(file.one('node', 'y').hasAttribute('data-icon')).toBe(false);
    expect(file.one('port', 'x.p').getAttribute('data-active')).toBe('true');
    expect(file.one('port', 'x.idle').getAttribute('data-active')).toBe('false');
    for (const port of file.kind('port').filter(port => port.getAttribute('data-kind') !== 'named')) expect(port.getAttribute('data-active')).toBe('true');
  });

  it('a generated link ID keeps its ends when the links are reordered; parallel links keep their set of IDs', () => {
    const sheet = parseYaml(nested) as Sheet;
    const ends = (file: ReturnType<typeof reader>, id: string) => {
      const link = file.link(id) as { from: { owner: string; port: string; kind: string }; to: { owner: string; port: string; kind: string } };
      // The ID of a named port follows from the YAML names. The ID of another port is generated, so only its owner is compared.
      return [link.from, link.to].map(end => end.kind === 'named' ? end.port : end.owner);
    };
    const written = reader(svgOf(stringify(sheet))), reversed = reader(svgOf(stringify({ ...sheet, links: [...sheet.links].reverse() })));
    const ids = ['w.r~z', 'w~z', 'w~z@2', 'x.p~y.q'];
    for (const file of [written, reversed]) {
      expect(file.kind('link').map(link => link.getAttribute('data-id')).sort()).toEqual(ids);
      expect(ends(file, 'x.p~y.q')).toEqual(['x.p', 'y.q']);
      expect(ends(file, 'w.r~z')).toEqual(['w.r', 'z']);
      expect(ends(file, 'w~z')).toEqual(['w', 'z']);
      expect(ends(file, 'w~z@2')).toEqual(['w', 'z']);
      expect((JSON.parse(file.kind('bus')[0]!.getAttribute('data-members')!) as string[][]).map(entry => entry.join(' ')).sort())
        .toEqual(['x~y x y', 'x~z x z', 'y~z y z']);
    }
  });
});
