import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import * as pg from '../src/index.js';
import { digest } from '../src/auto/digest.js';
import { makeNetwork, snapshotNetwork } from '../src/auto/network.js';
import { pinField } from '../src/auto/network-match.js';
import { stabilityCost } from '../src/auto/stability.js';
import { survivingRoutes } from '../src/auto/surviving.js';
import type { Body, Caption, Drawing, Face, Terminal } from '../src/auto/types.js';

/** What a saved layout holds of a port on a frame, how it is refused, and how `previous` reads it (ADR-0033). */

const fixture = (name: string) => readFileSync(`test/fixtures/group-ports/${name}`, 'utf8');
const sheet = fixture('a-saved-layout-holds-each-group-port.yaml');
const doc = pg.parse(sheet), saved = pg.saveAutoLayout(doc, pg.layout(doc, { fast: true }).drawing);

const sorted = (value: unknown): unknown => Array.isArray(value) ? value.map(sorted)
  : value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sorted(v)])) : value;
const reversed = (map: object) => Object.fromEntries(Object.entries(map).reverse());

describe('the saved layout of a sheet with ports on a frame', () => {
  it('replays to the same bytes', () => {
    const drawing = pg.restoreAutoLayout(doc, saved);
    expect(pg.saveAutoLayout(doc, drawing)).toBe(saved);
    expect(pg.saveAutoLayout(doc, pg.restoreAutoLayout(doc, pg.saveAutoLayout(doc, drawing)))).toBe(saved);
  });

  it('replays with sorted keys and with the maps of the input reversed', () => {
    const plain = pg.restoreAutoLayout(doc, saved), text = JSON.stringify(sorted(JSON.parse(saved)));
    const turned = { ...doc, nodes: reversed(doc.nodes), groups: reversed(doc.groups) } as typeof doc;
    for (const [input, source] of [[doc, text], [turned, saved], [turned, text]] as const) {
      const drawing = pg.restoreAutoLayout(input, source);
      expect(digest(drawing)).toBe(JSON.parse(saved).geometry);
      expect(pg.renderAutoSvg(drawing, 'light', {}, input)).toBe(pg.renderAutoSvg(plain, 'light', {}, doc));
      expect(pg.renderAutoDrawio(drawing, 'light', input)).toBe(pg.renderAutoDrawio(plain, 'light', doc));
      expect(JSON.parse(pg.saveAutoLayout(input, drawing)).topology).toBe(JSON.parse(saved).topology);
    }
  });
});

/** The saved layout after `edit`, with a repaired digest. */
function forge(edit: (d: Drawing) => void, source = saved) {
  const copy = JSON.parse(source);
  edit(copy.drawing);
  return JSON.stringify({ ...copy, geometry: digest(copy.drawing) });
}
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;
/** Move a port and the ends of its links, so that only the seat is wrong. */
function shift(d: Drawing, id: string, dx: number, dy: number) {
  const p = pin(d, id);
  p.x += dx; p.y += dy;
  for (const w of d.links) for (const [end, i] of [[w.from, 0], [w.to, w.points.length - 1]] as const)
    if (end === id) { w.points[i]!.x += dx; w.points[i]!.y += dy; }
}

describe('a forged port on a frame with a repaired digest', () => {
  const opposite = { N: 'S', S: 'N', E: 'W', W: 'E' } as const;
  // `yard.up` has one link on each side, `yard.trunk` has a fan, `yard.aux` is idle.
  const cases: [string, (d: Drawing) => void, string][] = [
    ['another owner', d => { pin(d, 'yard.up').owner = 'shed'; }, 'port yard.up owner'],
    ['the port of a node', d => { pin(d, 'yard.up').owner = 'pine'; }, 'port yard.up owner'],
    ['an unnamed end', d => { pin(d, 'yard.up').kind = 'frame'; }, 'port yard.up kind'],
    ['another side', d => { const p = pin(d, 'yard.up'); p.side = opposite[p.side]; }, 'Detached port yard.up'],
    ['another width', d => { pin(d, 'yard.up').w += 4; }, 'port yard.up w is'],
    ['another height', d => { pin(d, 'yard.up').h += 4; }, 'port yard.up h is'],
    ['another label', d => { pin(d, 'yard.up').label!.text = 'down'; }, 'port yard.up label.text'],
    ['no label', d => { delete pin(d, 'yard.up').label; }, 'port yard.up label'],
    ['another font', d => { pin(d, 'yard.up').label!.font = 10; }, 'port yard.up label.font is'],
    ['another class', d => { pin(d, 'yard.up').class = 'mgmt'; }, 'port yard.up class'],
    ['a fan that the links do not make', d => { pin(d, 'yard.up').fan = 9; }, 'port yard.up fan is 9 in the drawing and must be absent'],
    ['a negative fan', d => { pin(d, 'yard.up').fan = -1; }, 'port yard.up fan is -1 in the drawing and must be absent'],
    ['a fan that is no number', d => { pin(d, 'yard.up').fan = null as never; }, 'port yard.up fan'],
    ['no fan', d => { delete pin(d, 'yard.trunk').fan; }, 'port yard.trunk fan is absent in the drawing and must be 9'],
    ['a wider fan', d => { pin(d, 'yard.trunk').fan = 14; }, 'port yard.trunk fan is 14 in the drawing and must be 9'],
    ['a fan on an idle port', d => { pin(d, 'yard.aux').fan = 9; }, 'port yard.aux fan is 9'],
    ['a fan on the port of a node', d => { pin(d, 'pine.a').fan = 9; }, 'port pine.a fan is 9'],
    ['an idle port that is active', d => { pin(d, 'yard.aux').active = true; }, 'port yard.aux active'],
    ['a used port that is idle', d => { pin(d, 'yard.up').active = false; }, 'port yard.up active'],
    ['a place off its frame', d => { const out = pin(d, 'yard.up').side; shift(d, 'yard.up', out === 'E' || out === 'W' ? 3 : 0, out === 'N' || out === 'S' ? 3 : 0); }, 'Detached port yard.up'],
    ['a missing port', d => { d.pins = d.pins.filter(p => p.id !== 'yard.aux'); }, 'port yard.aux is absent in the drawing'],
    ['a doubled port', d => { d.pins.push(structuredClone(pin(d, 'yard.aux'))); }, 'port yard.aux is in the drawing more than once'],
    ['an unknown port', d => { d.pins.push({ ...structuredClone(pin(d, 'yard.aux')), id: 'yard.other' }); }, 'port yard.other is not in the input'],
    ['another occurrence of its name', d => { pin(d, 'yard.lan#2').id = 'yard.lan#3'; }, 'port yard.lan#2 is absent in the drawing'],
  ];
  it.each(cases)('%s is refused by name', (_, edit, message) => {
    expect(() => pg.restoreAutoLayout(doc, forge(edit))).toThrow(message);
    expect(() => pg.restoreFinalLayout(forge(edit))).toThrow(message);
  });

  it('is refused also in the two styles of old versions', () => {
    // No version with bold labels, or without a content style, had ports on a frame. Such a file is no old layout.
    const plain = pg.parse('groups: {hall: {ports: [p, spare]}}\nnodes: {lamp: {}}\nlinks: []');
    const good = pg.saveAutoLayout(plain, pg.layout(plain, { fast: true }).drawing);
    // The exact bold labels come from the ports of a node with the same names.
    const node = pg.parse('nodes: {hall: {ports: [p, spare]}, lamp: {}}\nlinks: []'), twin = pg.layout(node, { fast: true }).drawing;
    for (const p of twin.pins) Object.assign(p.label!, { font: 10, weight: 700 });
    const labels = new Map(snapshotNetwork(node, twin).pins.map(p => [p.id, p.label!]));
    expect([...labels.values()].map(l => [l.font, l.weight])).toEqual([[10, 700], [10, 700]]);
    const bold = forge(d => { for (const p of d.pins) p.label = labels.get(p.id)!; }, good);
    expect(() => pg.restoreAutoLayout(plain, bold)).toThrow('port hall.p label.font is 10 in the drawing and must be 9');
    const bare = forge(d => { for (const b of d.items) delete b.contentStyle; }, good);
    expect(() => pg.restoreAutoLayout(plain, bare)).toThrow('node lamp contentStyle is absent in the drawing and must be stacked');
  });

  it('names a doubled and an unknown node or group too', () => {
    expect(() => pg.restoreAutoLayout(doc, forge(d => { d.items.push(structuredClone(d.items.find(b => b.id === 'pine')!)); }))).toThrow('node pine is in the drawing more than once');
    expect(() => pg.restoreAutoLayout(doc, forge(d => { d.items.push({ ...structuredClone(d.items.find(b => b.id === 'yard')!), id: 'other' }); }))).toThrow('group other is not in the input');
  });
});

it('compares the fan of a port with the measured one', () => {
  const net = makeNetwork(doc), trunk = net.pins.find(p => p.id === 'yard.trunk')!;
  const drawn = pin(JSON.parse(saved).drawing, 'yard.trunk');
  expect(trunk.fan).toBe(9);
  expect(pinField(trunk, drawn)).toBeUndefined();
  expect(pinField(trunk, { ...drawn, fan: 14 })).toBe('fan');
});

const caption = (text: string): Caption => ({ text, w: 40, h: 14, font: 12, weight: 700, lineHeight: 14 });
const body = (id: string, kind: Body['kind'], x: number, y: number, w: number, h: number, parent?: string): Body =>
  ({ id, kind, x, y, w, h, margin: 0, title: caption(id), titleBox: { x: x + 4, y: y + 4, w: 40, h: 14 }, ...(parent ? { parent } : {}) });
function port(owner: Body, name: string, side: Face, along: number, kind: Terminal['kind'] = 'named'): Terminal {
  const x = side === 'W' ? owner.x : side === 'E' ? owner.x + owner.w : owner.x + along;
  const y = side === 'N' ? owner.y : side === 'S' ? owner.y + owner.h : owner.y + along;
  return { id: `${owner.id}.${name}`, owner: owner.id, kind, active: true, side, x: x - 10, y: y - 7, w: 20, h: 14 };
}
const drawn = (items: Body[], pins: Terminal[], links: Drawing['links'] = []): Drawing =>
  ({ canvas: { x: 0, y: 0, w: 2000, h: 2000 }, items, pins, links });
const wire = (id: string, from: Terminal, to: Terminal): Drawing['links'][number] =>
  ({ id, from: from.id, to: to.id, primary: false, points: [from, to].map(p => ({ x: p.x + 10, y: p.y + 7 })) });

describe('the stability cost of ports on a frame', () => {
  for (const kind of ['node', 'group'] as const) it(`reads the side and the order of the ports of a ${kind}`, () => {
    const owner = body('hall', kind, 100, 100, 300, 200);
    const at = (...ports: [string, Face, number][]) => drawn([owner], ports.map(([name, side, along]) => port(owner, name, side, along)));
    const before = at(['p', 'N', 40], ['q', 'N', 100]);
    expect(stabilityCost(before, at(['p', 'N', 60], ['q', 'N', 200]))).toBe(0);
    expect(stabilityCost(before, at(['p', 'N', 200], ['q', 'N', 60]))).toBeCloseTo(0.45, 9);
    expect(stabilityCost(before, at(['p', 'N', 40], ['q', 'E', 60]))).toBeCloseTo(0.25, 9);
    expect(stabilityCost(before, at(['p', 'S', 40], ['q', 'S', 100]))).toBeCloseTo(0.55, 9);
  });

  it('reads no unnamed end, no repeated name and no port of a frame in another group', () => {
    const hall = body('hall', 'group', 100, 100, 300, 200);
    const dot = (side: Face) => drawn([hall], [port(hall, 'x', side, 50, 'frame')]);
    expect(stabilityCost(dot('N'), dot('S'))).toBeUndefined();
    const twice = (side: Face) => drawn([hall], [port(hall, 'p', side, 50), port(hall, 'p#2', side, 90)]);
    expect(stabilityCost(twice('N'), twice('S'))).toBeUndefined();
    const yard = body('yard', 'group', 0, 0, 900, 900), inner = { ...hall, parent: 'yard' };
    expect(stabilityCost(drawn([yard, hall], [port(hall, 'p', 'N', 50)]), drawn([yard, inner], [port(inner, 'p', 'S', 50)]))).toBeUndefined();
  });

  it('does not take a node for the group of the same name', () => {
    // `hall` was a node with port `p`, now it is a group with port `p`. Its neighbour `pine` then has another link.
    const scene = (kind: Body['kind'], pineX: number) => {
      const hall = body('hall', kind, 100, 100, 100, 60), pine = body('pine', 'node', pineX, 400, 60, 40);
      const oak = body('oak', 'node', 400, 100, 60, 40), elm = body('elm', 'node', 400, 400, 60, 40);
      const p = port(hall, 'p', 'S', 50), a = port(pine, 'a', 'N', 30);
      return drawn([hall, pine, oak, elm], [p, a], [wire('l', p, a)]);
    };
    // Only `oak` and `elm` stay comparable, and they did not move.
    expect(stabilityCost(scene('node', 100), scene('group', 700))).toBe(0);
    expect(stabilityCost(scene('node', 100), scene('node', 700))).toBeGreaterThan(0);
  });
});

describe('a previous drawing with ports on a frame', () => {
  const base = pg.parse(sheet);
  const edits: [string, (text: string) => string][] = [
    ['a renamed port', t => t.replaceAll('yard.up', 'yard.gate').replace('[{name: up, class: uplink}', '[{name: gate, class: uplink}')],
    ['a new port', t => t.replace(', aux]', ', aux, gate]')],
    ['a removed port', t => t.replace(', aux]', ']')],
    ['a new link at a port', t => t.replace('links:\n', 'links:\n  - [lamp, yard.aux]\n')],
    ['a removed link', t => t.replace('  - [lamp.b, yard.trunk]\n', '')],
    ['a member in another group', t => t.replace('oak: {group: yard', 'oak: {group: shed')],
    ['a port in place of an unnamed end', t => t.replace('[lamp.c, yard]', '[lamp.c, yard.aux]')],
    ['an unnamed end in place of a port', t => t.replace('[lamp.a, yard.up]', '[lamp.a, yard]')],
  ];
  it.each(edits)('takes %s', (_, edit) => {
    const text = edit(sheet);
    expect(text).not.toBe(sheet);
    const next = pg.parse(text), { recommended } = pg.autoLayout(next, { previous: saved, fast: true });
    expect(pg.evaluate(makeNetwork(next), recommended.drawing).errors).toEqual([]);
    const again = pg.saveAutoLayout(next, recommended.drawing);
    expect(pg.saveAutoLayout(next, pg.restoreAutoLayout(next, again))).toBe(again);
  });

  it('keeps the routes of a sheet that lost one link, and no route when a node takes the name of a group', () => {
    const text = 'groups: {hall: {ports: [p]}}\nnodes: {lamp: {ports: [a]}, oak: {ports: [a, b]}}\nlinks: [[lamp.a, hall.p], [lamp.a, oak.a]]';
    const before = pg.layout(pg.parse(text), { fast: true }).drawing;
    const fewer = makeNetwork(pg.parse(text.replace(', [lamp.a, oak.a]', '')));
    expect(survivingRoutes(fewer, before)?.drawing.pins.find(p => p.id === 'hall.p')?.side).toBe(before.pins.find(p => p.id === 'hall.p')!.side);
    const node = makeNetwork(pg.parse('nodes: {hall: {ports: [p]}, lamp: {ports: [a]}, oak: {ports: [a, b]}}\nlinks: [[lamp.a, hall.p]]'));
    expect(survivingRoutes(node, before)).toBeUndefined();
  });

  it('is the same with sorted keys', () => {
    const edited = pg.parse(sheet.replace('links:\n', 'links:\n  - [lamp, yard.aux]\n'));
    const result = (previous: string) => digest(pg.autoLayout(edited, { previous, fast: true }).recommended.drawing);
    expect(result(JSON.stringify(sorted(JSON.parse(saved))))).toBe(result(saved));
    expect(base.groups.yard!.ports).toHaveLength(5);
  });
});
