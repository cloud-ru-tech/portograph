/**
 * The draw.io export of the automatic engine against the binding contract, schema 1
 * (docs/drawio-binding-contract.md). A reader such as a Grafana panel binds to these ids and attributes.
 */
import { describe, expect, it } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { autoLayout } from '../src/auto/index.js';
import { autoDrawioDiagnostics, bindDrawing, bindingLinkIds, type Meta } from '../src/auto/bind.js';
import { renderAutoDrawio } from '../src/auto/render.js';
import type { Drawing } from '../src/auto/types.js';
import type { InputDocument } from '../src/schema.js';

/** A topology as the reader gives it, with the fields the binding reads stated. */
type End = { group: string } | { node: string; port?: string; ordinal?: number };
interface Doc {
  [key: string]: unknown;
  meta?: Meta;
  groups: Record<string, { [key: string]: unknown; meta?: Meta }>;
  nodes: Record<string, { [key: string]: unknown; label?: string; meta?: Meta; ports: { name: string; class?: string; meta?: Meta }[] }>;
  links: { id?: string; from: End; to: End; class?: string; label?: string; meta?: Meta }[];
  duos?: Record<string, { nodes: [string, string]; label?: string; meta?: Meta }>;
}
const lay = (doc: Doc): Drawing => autoLayout(doc as unknown as InputDocument, { fast: true }).recommended.drawing;

interface File { text: string; objects: XmlElement[]; cells: XmlElement[] }
function read(text: string): File {
  const errors: string[] = [];
  const xml = new DOMParser({ onError: (level, message) => { errors.push(`${level}: ${message}`); } }).parseFromString(text, 'text/xml');
  expect(errors).toEqual([]);
  return { text, objects: Array.from(xml.getElementsByTagName('object')), cells: Array.from(xml.getElementsByTagName('mxCell')) };
}
const attributes = (e: XmlElement): Record<string, string> =>
  Object.fromEntries(Array.from({ length: e.attributes.length }, (_, i) => [e.attributes.item(i)!.name, e.attributes.item(i)!.value]));
const bound = (file: File, kind: string, id: string): XmlElement => {
  const found = file.objects.filter(o => o.getAttribute('pg-kind') === kind && o.getAttribute('pg-id') === id);
  expect(found, `${kind} ${id}`).toHaveLength(1);
  return found[0]!;
};
const inner = (e: XmlElement): XmlElement => e.getElementsByTagName('mxCell')[0]!;
/** The id of every cell, bound or bare. */
const ids = (file: File): string[] => [...file.objects, ...file.cells].map(e => e.getAttribute('id')).filter((id): id is string => !!id);
/** The binding a reader sees: kind and the identity attributes of every bound cell. */
const identities = (file: File): string[] => file.objects.filter(o => o.hasAttribute('pg-kind'))
  .map(o => ['pg-kind', 'pg-id', 'pg-of', 'pg-node', 'pg-port', 'pg-from', 'pg-to', 'pg-class', 'pg-side', 'pg-symbol', 'id']
    .map(key => `${key}=${o.getAttribute(key) ?? ''}`).join(' ')).sort();

/** Two frames, a child frame, repeated port names, parallel links, an authored id, an anonymous end and a group end. */
const site = (): Doc => ({
  portograf: 1,
  title: 'Site',
  meta: { site: 'lab', datasource: 'victoriametrics' },
  groups: {
    core: { label: 'Core', meta: { map: 'core-site' } },
    rack: { label: 'Rack', parent: 'core' },
    edge: {},
  },
  nodes: {
    sw1: {
      group: 'rack', class: 'switch pg-w-2 access switch', label: 'Switch 1', description: '192.0.2.1',
      meta: { job: 'node-sw1', instance: 'sw1:9100', up: true },
      ports: [{ name: 'eth', class: 'downlink up', meta: { ifname: 'eth0' } }, { name: 'eth', meta: { ifname: 'eth1' } }, { name: 'mgmt' }],
    },
    srv1: { group: 'rack', class: 'server', ports: [{ name: 'eth0' }, { name: 'eth1' }] },
    isp: { group: 'edge', class: 'provider', ports: [] },
  },
  links: [
    { from: { node: 'sw1', port: 'eth', ordinal: 1 }, to: { node: 'srv1', port: 'eth0' }, class: 'poe pg-x', meta: { capacity: 1e9, tooltip: '<b>uplink</b>' } },
    { from: { node: 'sw1', port: 'eth', ordinal: 2 }, to: { node: 'srv1', port: 'eth1' }, label: '10G' },
    { from: { node: 'sw1' }, to: { node: 'isp' } },
    { from: { node: 'sw1' }, to: { node: 'isp' }, meta: { device: 'bond0.20' } },
    { id: 'transit', from: { node: 'isp' }, to: { group: 'core' }, meta: { bind: 'wan' } },
  ],
});

describe('draw.io binding of an automatic drawing, schema 1', () => {
  const doc = site(), drawing = lay(doc);
  const file = read(renderAutoDrawio(drawing, 'auto', doc));

  it('writes one plain file with the schema and the root meta on cell 0', () => {
    expect(file.text.startsWith('<?xml version="1.0" encoding="UTF-8"?>\n<mxfile host="portograph"><diagram id="pg-diagram" name="Site"><mxGraphModel ')).toBe(true);
    const root = file.objects.find(o => o.getAttribute('id') === '0')!;
    // The pg- attributes come first, then the meta keys in sorted order.
    expect(Object.keys(attributes(root))).toEqual(['id', 'label', 'pg-schema', 'datasource', 'site']);
    expect(root.getAttribute('pg-schema')).toBe('1');
    expect(root.hasAttribute('pg-rules')).toBe(false);
    expect(file.text).not.toMatch(/UserObject|pg:/);
  });

  it('gives every cell one id and uses only the kinds of the contract', () => {
    const all = ids(file);
    expect(new Set(all).size).toBe(all.length);
    const kinds = new Set(file.objects.map(o => o.getAttribute('pg-kind')).filter(Boolean));
    for (const kind of kinds) expect(['node', 'port', 'link', 'link-label', 'node-icon', 'group', 'group-title', 'duo', 'duo-title']).toContain(kind);
    // A bound cell is an object around an mxCell that has no id and no value.
    for (const o of file.objects) {
      expect(inner(o).hasAttribute('id')).toBe(false);
      expect(inner(o).hasAttribute('value')).toBe(false);
    }
  });

  it('binds a node by its YAML id, with its class tokens, its symbol and its meta', () => {
    const sw1 = bound(file, 'node', 'sw1');
    expect(Object.keys(attributes(sw1))).toEqual(['id', 'label', 'pg-kind', 'pg-id', 'pg-class', 'pg-symbol', 'instance', 'job', 'up', 'tags']);
    expect(sw1.getAttribute('id')).toBe('pg-node~sw1');
    // Written order, each token once, no pg- token.
    expect(sw1.getAttribute('pg-class')).toBe('switch access');
    expect(sw1.getAttribute('pg-symbol')).toBe('switch pg-w-2 access switch');
    expect([sw1.getAttribute('job'), sw1.getAttribute('instance'), sw1.getAttribute('up')]).toEqual(['node-sw1', 'sw1:9100', 'true']);
    expect(bound(file, 'node', 'isp').getAttribute('pg-symbol')).toBe('provider');
    // The label is the name only. The other lines of the caption are an unbound text cell of the node.
    expect(sw1.getAttribute('label')).toBe('Switch 1');
    const described = file.cells.find(c => c.getAttribute('id') === 'pg-nodeDescription~sw1')!;
    expect(described.getAttribute('value')).toBe('192.0.2.1');
    expect(described.getAttribute('parent')).toBe('pg-node~sw1');
    expect(bound(file, 'node', 'srv1').getAttribute('label')).toBe('srv1');
  });

  it('binds every group, with its meta, and keeps the nesting', () => {
    const core = bound(file, 'group', 'core'), rack = bound(file, 'group', 'rack');
    expect(core.getAttribute('id')).toBe('pg-group~core');
    expect(core.getAttribute('map')).toBe('core-site');
    expect(core.getAttribute('label')).toBe('Core');
    expect(inner(rack).getAttribute('parent')).toBe('pg-group~core');
    expect(inner(bound(file, 'node', 'sw1')).getAttribute('parent')).toBe('pg-group~rack');
    expect(bound(file, 'group', 'edge').getAttribute('label')).toBe('edge');
    // No group-title cell: the title is the label of the group object, the first form of section 3.1.
    expect(file.objects.filter(o => o.getAttribute('pg-kind') === 'group-title')).toEqual([]);
  });

  it('binds a named port by node and name, with the ordinal of a repeated name', () => {
    const first = bound(file, 'port', 'sw1:eth'), second = bound(file, 'port', 'sw1:eth#2');
    expect(first.getAttribute('id')).toBe('pg-port~sw1~eth~1');
    expect(second.getAttribute('id')).toBe('pg-port~sw1~eth~2');
    expect(Object.keys(attributes(first))).toEqual(['id', 'label', 'pg-kind', 'pg-id', 'pg-node', 'pg-port', 'pg-class', 'pg-side', 'ifname']);
    expect([first.getAttribute('pg-node'), first.getAttribute('pg-port'), first.getAttribute('pg-class'), first.getAttribute('ifname')])
      .toEqual(['sw1', 'eth', 'downlink up', 'eth0']);
    expect(second.getAttribute('ifname')).toBe('eth1');
    expect(second.hasAttribute('pg-class')).toBe(false);
    const face = { N: 'top', S: 'bottom', W: 'left', E: 'right' } as const;
    const ports = file.objects.filter(o => o.getAttribute('pg-kind') === 'port');
    // Every declared port has a cell, a child of its node, and its resolved face. An anonymous port has none.
    expect(ports.map(p => p.getAttribute('pg-id')).sort()).toEqual(['srv1:eth0', 'srv1:eth1', 'sw1:eth', 'sw1:eth#2', 'sw1:mgmt']);
    for (const pin of drawing.pins.filter(p => p.kind === 'named')) {
      const cell = ports.find(p => p.getAttribute('pg-id') === pin.id.replace('.', ':'))!;
      expect(cell.getAttribute('pg-side')).toBe(face[pin.side]);
      expect(inner(cell).getAttribute('parent')).toBe(`pg-node~${pin.owner}`);
    }
  });

  it('gives a link the id of section 2.1 and its ends in YAML direction', () => {
    expect(bindingLinkIds(doc)).toEqual(['sw1:eth->srv1:eth0', 'sw1:eth#2->srv1:eth1', 'sw1->isp', 'sw1->isp@2', 'transit']);
    const first = bound(file, 'link', 'sw1:eth->srv1:eth0');
    expect(first.getAttribute('id')).toBe('pg-link~sw1:eth->srv1:eth0');
    expect(file.text).toContain('<object id="pg-link~sw1:eth-&gt;srv1:eth0"');
    expect(Object.keys(attributes(first))).toEqual(['id', 'label', 'pg-kind', 'pg-id', 'pg-from', 'pg-to', 'pg-class', 'capacity', 'tooltip', 'tags']);
    expect([first.getAttribute('pg-from'), first.getAttribute('pg-to'), first.getAttribute('pg-class')]).toEqual(['sw1:eth', 'srv1:eth0', 'poe']);
    // A number has the JavaScript form, and simple tooltip emphasis is preserved.
    expect(first.getAttribute('capacity')).toBe('1000000000');
    expect(first.getAttribute('tooltip')).toBe('<b>uplink</b>');
    expect([inner(first).getAttribute('source'), inner(first).getAttribute('target')]).toEqual(['pg-port~sw1~eth~1', 'pg-port~srv1~eth0~1']);
    const second = bound(file, 'link', 'sw1:eth#2->srv1:eth1');
    expect([second.getAttribute('pg-from'), second.getAttribute('pg-to')]).toEqual(['sw1:eth#2', 'srv1:eth1']);
    // A rotated caption stays bound to its own edge under schema 1.
    const labels=file.objects.filter(o=>o.getAttribute('pg-kind')==='link-label' &&
      o.getAttribute('pg-of')===second.getAttribute('pg-id'));
    expect([second,...labels].map(o=>o.getAttribute('label')).filter(Boolean)).toEqual(['10G']);
    for (const label of labels) expect(inner(label).getAttribute('parent')).toBe(second.getAttribute('id'));
    expect(file.objects.filter(o => o.getAttribute('pg-kind') === 'link')).toHaveLength(5);
  });

  it('ends a link of an anonymous port on the node cell and a group end on the group cell', () => {
    const plain = bound(file, 'link', 'sw1->isp'), parallel = bound(file, 'link', 'sw1->isp@2');
    for (const link of [plain, parallel]) {
      expect([link.getAttribute('pg-from'), link.getAttribute('pg-to')]).toEqual(['sw1', 'isp']);
      expect([inner(link).getAttribute('source'), inner(link).getAttribute('target')]).toEqual(['pg-node~sw1', 'pg-node~isp']);
      // The connector paints the dot of the end: no cell stands for an anonymous port.
      expect(inner(link).getAttribute('style')).toMatch(/startArrow=oval;startFill=1;startSize=\d+;endArrow=oval;endFill=1;endSize=\d+;/);
    }
    expect(parallel.getAttribute('device')).toBe('bond0.20');
    expect(plain.hasAttribute('device')).toBe(false);
    const transit = bound(file, 'link', 'transit');
    expect(transit.getAttribute('id')).toBe('pg-link~transit');
    expect([transit.getAttribute('pg-from'), transit.getAttribute('pg-to'), transit.getAttribute('bind')]).toEqual(['isp', 'core', 'wan']);
    expect([inner(transit).getAttribute('source'), inner(transit).getAttribute('target')]).toEqual(['pg-node~isp', 'pg-group~core']);
  });

  it('binds every edge end to a cell of the file', () => {
    const known = new Set(ids(file));
    const edges = file.cells.filter(c => c.getAttribute('edge') === '1');
    expect(edges).toHaveLength(drawing.links.length);
    for (const edge of edges) {
      expect(known.has(edge.getAttribute('source')!)).toBe(true);
      expect(known.has(edge.getAttribute('target')!)).toBe(true);
    }
  });

  it('writes the same file for a drawing that remembers its topology, and after a replay', () => {
    const copy = structuredClone(drawing);
    expect(renderAutoDrawio(bindDrawing(copy, doc))).toBe(file.text);
    expect(JSON.stringify(copy)).toBe(JSON.stringify(drawing));
    expect(renderAutoDrawio(JSON.parse(JSON.stringify(drawing)) as Drawing, 'auto', doc)).toBe(file.text);
  });

  it('gives the same identities from the drawing alone, without the meta', () => {
    const alone = read(renderAutoDrawio(structuredClone(drawing)));
    expect(identities(alone)).toEqual(identities(file));
    expect(alone.objects.find(o => o.getAttribute('id') === '0')!.getAttribute('pg-schema')).toBe('1');
    expect(alone.text).not.toMatch(/ifname=|job=|capacity=|datasource=/);
    expect(bound(alone,'node','sw1').getAttribute('label')).toBe('Switch 1');
    expect(alone.text).toContain('id="pg-nodeDescription~sw1" value="192.0.2.1"');
  });

  it('keeps every binding when the links are reordered', () => {
    const turned = site();
    turned.links = [turned.links[4]!, turned.links[1]!, turned.links[0]!, turned.links[2]!, turned.links[3]!];
    const other = read(renderAutoDrawio(lay(turned), 'auto', turned));
    const links = (f: File) => f.objects.filter(o => o.getAttribute('pg-kind') === 'link')
      .map(o => ['pg-id', 'pg-from', 'pg-to', 'pg-class', 'capacity', 'device', 'bind'].map(key => o.getAttribute(key) ?? '').join(' ')).sort();
    expect(links(other)).toEqual(links(file));
  });
});

describe('draw.io binding rules', () => {
  const drawing = lay(site());

  it('refuses a meta key that the contract reserves or that XML cannot carry', () => {
    for (const key of ['pg-kind', 'PG-x', 'id', 'Label', 'placeholders', 'xmlns', 'a b', '1st', '']) {
      const doc = site();
      doc.nodes['sw1']!.meta = { [key]: 'x' };
      expect(() => renderAutoDrawio(drawing, 'auto', doc), key).toThrow(/cannot write the meta key/);
    }
    const doc = site();
    doc.links[0]!.meta = { capacity: Infinity };
    expect(() => renderAutoDrawio(drawing, 'auto', doc)).toThrow(/cannot write the meta value of capacity/);
  });

  it('does not reserve tooltip and link, and keeps a tab or a newline of a value', () => {
    const doc = site();
    doc.nodes['isp']!.meta = { tooltip: 'a\tb\nc', link: 'https://example.net/' };
    const text = renderAutoDrawio(drawing, 'auto', doc);
    expect(text).toContain('link="https://example.net/" tooltip="a&#9;b&#10;c"');
    expect(bound(read(text), 'node', 'isp').getAttribute('tooltip')).toBe('a\tb\nc');
  });

  it('qualifies the symbol with the icon when one class is drawn with two icons', () => {
    const doc: Doc = {
      portograf: 1, groups: {},
      nodes: {
        r1: { group: '', class: 'router', ports: [] },
        r2: { group: '', class: 'router extra', icon: 'server', ports: [] },
        s1: { group: '', class: 'my:own', ports: [] },
        plain: { group: '', ports: [] },
      },
      links: [{ from: { node: 'r1' }, to: { node: 'r2' } }, { from: { node: 's1' }, to: { node: 'plain' } }],
    };
    const file = read(renderAutoDrawio(lay(doc), 'auto', doc));
    expect(bound(file, 'node', 'r1').getAttribute('pg-symbol')).toBe('router:router');
    expect(bound(file, 'node', 'r2').getAttribute('pg-symbol')).toBe('router:server');
    expect(bound(file, 'node', 'r2').getAttribute('pg-class')).toBe('router extra');
    expect(bound(file, 'node', 's1').getAttribute('pg-symbol')).toBe('my%253Aown');
    expect(bound(file, 'node', 'plain').hasAttribute('pg-symbol')).toBe(false);
    expect(bound(file, 'node', 'plain').hasAttribute('pg-class')).toBe(false);
  });

  it('binds the icon of a card node to its node', () => {
    const doc = site();
    doc['sheet'] = { nodeContent: 'card' };
    doc.nodes['srv1']!['icon'] = 'server';
    const file = read(renderAutoDrawio(lay(doc), 'auto', doc));
    const icons = file.objects.filter(o => o.getAttribute('pg-kind') === 'node-icon');
    expect(icons.map(o => `${o.getAttribute('id')} ${o.getAttribute('pg-of')}`).sort()).toEqual(['pg-icon~isp isp', 'pg-icon~srv1 srv1']);
    for (const icon of icons) {
      expect(icon.hasAttribute('pg-id')).toBe(false);
      expect(inner(icon).getAttribute('parent')).toBe(`pg-node~${icon.getAttribute('pg-of')}`);
    }
  });

  it('escapes the separator inside a part of a cell id and refuses a reused id', () => {
    const caption = { text: 'n', font: 12, weight: 700 as const, lineHeight: 16, w: 10, h: 16 };
    const node = { id: 'n', kind: 'node' as const, title: caption, margin: 0, x: 0, y: 0, w: 100, h: 60, titleBox: { x: 45, y: 22, w: 10, h: 16 } };
    const pin = (id: string, y: number) => ({ id, owner: 'n', side: 'E' as const, kind: 'named' as const, active: false, x: 90, y: y - 7, w: 20, h: 14 });
    const drawing: Drawing = { canvas: { x: 0, y: 0, w: 120, h: 60 }, items: [node], pins: [pin('n.a~b%', 20), pin('n.c#3', 40)], links: [] };
    const file = read(renderAutoDrawio(drawing));
    expect(bound(file, 'port', 'n:a~b%').getAttribute('id')).toBe('pg-port~n~a%7eb%25~1');
    expect(bound(file, 'port', 'n:a~b%').getAttribute('pg-port')).toBe('a~b%');
    expect(bound(file, 'port', 'n:c#3').getAttribute('id')).toBe('pg-port~n~c~3');
    // Two pins of one drawing that name one port would be one cell in draw.io: the export stops.
    drawing.pins.push(pin('a~b%', 50));
    expect(() => renderAutoDrawio(drawing)).toThrow(/cannot reuse the cell id pg-port~n~a%7eb%25~1/);
  });
});

describe('draw.io binding of a mesh bus and a duo', () => {
  const doc: Doc = {
    portograf: 1, groups: {},
    nodes: {
      a: { group: '', ports: [{ name: 'ntp', meta: { ifname: 'lo' } }] },
      b: { group: '', ports: [] },
      c: { group: '', ports: [] },
    },
    links: [
      { from: { node: 'a', port: 'ntp' }, to: { node: 'b' }, class: 'sync', label: 'clock', meta: { bind: 'ab' } },
      { from: { node: 'c' }, to: { node: 'b' }, class: 'sync', label: 'clock' },
      { id: 'third', from: { node: 'a', port: 'ntp' }, to: { node: 'c' }, class: 'sync', label: 'clock', meta: { bind: 'ac' } },
    ],
    duos: { pair: { nodes: ['a', 'b'], label: 'Pair', meta: { map: 'pair' } } },
  };
  const drawing = lay(doc), file = read(renderAutoDrawio(drawing, 'auto', doc));

  it('draws the bus without a link cell and without a binding on its pieces', () => {
    expect(drawing.items.filter(item => item.kind === 'mesh')).toHaveLength(1);
    expect(file.objects.filter(o => o.getAttribute('pg-kind') === 'link')).toEqual([]);
    const pieces = file.objects.filter(o => /^pg-bus(Stub)?~/.test(o.getAttribute('id')!));
    expect(pieces.length).toBeGreaterThanOrEqual(5);
    for (const piece of pieces) {
      expect(Object.keys(attributes(piece))).toEqual(['id', 'label', 'tooltip']);
      // The generated text names the member links by their stable ids.
      expect(piece.getAttribute('tooltip')).toBe('clock mesh (3 nodes)\na:ntp-&gt;b: a.ntp – b\nc-&gt;b: c – b\nthird: a.ntp – c');
    }
    // A named port of a member keeps its cell and its meta, and the tap of that node starts on it.
    expect(bound(file, 'port', 'a:ntp').getAttribute('ifname')).toBe('lo');
    const known = new Set(ids(file));
    const taps = file.cells.filter(c => c.getAttribute('edge') === '1');
    expect(taps).toHaveLength(3);
    for (const tap of taps) for (const end of ['source', 'target']) expect(known.has(tap.getAttribute(end)!)).toBe(true);
    expect(taps.map(tap => tap.getAttribute('source')).sort()).toEqual(['pg-node~b', 'pg-node~c', 'pg-port~a~ntp~1']);
    expect(file.text).not.toMatch(/bind=/);
  });

  it('reports the meta that the file cannot carry', () => {
    expect(autoDrawioDiagnostics(drawing, doc)).toEqual([
      { code: 'DRAWIO_BUS_MEMBER_DROPPED', severity: 'warning', message: expect.stringMatching(/Links: a:ntp->b; third$/) },
    ]);
    // A copy of the drawing has no record of its topology, so there is nothing to report.
    expect(autoDrawioDiagnostics(structuredClone(drawing))).toEqual([]);
    expect(autoDrawioDiagnostics(bindDrawing(structuredClone(drawing), site()))).toEqual([]);
  });

  it('binds a framed pair independently of its shared mesh',()=>{
    expect(bound(file,'duo','pair').getAttribute('map')).toBe('pair');
    expect(bound(file,'node','a').getAttribute('pg-duo')).toBe('pair');
    expect(bound(file,'node','b').getAttribute('pg-duo')).toBe('pair');
    expect(bound(file,'node','c').hasAttribute('pg-duo')).toBe(false);
    expect(file.text).toContain('pg-kind="duo-title" pg-of="pair"');
  });
  it('preserves different parents and reports an unframeable pair',()=>{
    const split=structuredClone(doc);
    split.groups={left:{},right:{}};
    split.nodes.a!.group='left';
    split.nodes.b!.group='right';
    const drawing=lay(split);
    expect(drawing.items.some(b=>b.duoId)).toBe(false);
    expect(autoDrawioDiagnostics(drawing,split)).toContainEqual(
      expect.objectContaining({code:'DRAWIO_DUO_DROPPED',message:expect.stringMatching(/Duos: pair$/)}));
  });
});
