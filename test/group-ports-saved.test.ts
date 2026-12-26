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
    ['a negative fan', d => { pin(d, 'yard.up').fan = -1; }, 'port yard.up fan must be a finite non-negative number'],
    ['a fan that is no number', d => { pin(d, 'yard.up').fan = null as never; }, 'port yard.up fan'],
    ['no fan', d => { delete pin(d, 'yard.trunk').fan; }, 'port yard.trunk fan is absent in the drawing and must be 9'],
    ['a wider fan', d => { pin(d, 'yard.trunk').fan = 14; }, 'port yard.trunk fan is 14 in the drawing and must be 9'],
    ['a fan on an idle port', d => { pin(d, 'yard.aux').fan = 9; }, 'port yard.aux fan is 9'],
    ['a fan on the port of a node', d => { pin(d, 'pine.a').fan = 9; }, 'port pine.a fan is 9'],
    ['an idle port that is active', d => { pin(d, 'yard.aux').active = true; }, 'port yard.aux active'],
    ['a used port that is idle', d => { pin(d, 'yard.up').active = false; }, 'port yard.up active'],
    ['a place off its frame', d => { const out = pin(d, 'yard.up').side; shift(d, 'yard.up', out === 'E' || out === 'W' ? 3 : 0, out === 'N' || out === 'S' ? 3 : 0); }, 'Detached port yard.up'],
    ['a missing port', d => { d.pins = d.pins.filter(p => p.id !== 'yard.aux'); }, 'port yard.aux is absent in the drawing'],
    ['a doubled port', d => { d.pins.push(structuredClone(pin(d, 'yard.aux'))); }, 'duplicate pin id yard.aux'],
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
    expect(() => pg.restoreAutoLayout(doc, forge(d => { d.items.push(structuredClone(d.items.find(b => b.id === 'pine')!)); }))).toThrow('duplicate item id pine');
    expect(() => pg.restoreAutoLayout(doc, forge(d => { d.items.push({ ...structuredClone(d.items.find(b => b.id === 'yard')!), id: 'other' }); }))).toThrow('group other is not in the input');
  });
});

describe('a saved layout with a damaged record', () => {
  const plain = pg.parse('groups: {g: {ports: [p, q, r, s]}}\nnodes: {n: {}}\nlinks: [[n, g.p, {label: hello}]]');
  const good = pg.saveAutoLayout(plain, pg.layout(plain, { fast: true }).drawing);
  const link = 'n~g.p';
  type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** What each entry says about one drawing. Each must refuse it, with one message that has no text of the runtime. */
  const entries = (edit: (d: Any) => void) => {
    const file = forge(edit, good), copy = JSON.parse(file).drawing as Drawing;
    const said = (run: () => unknown) => { try { return `accepted ${JSON.stringify(run())?.slice(0, 40)}`; } catch (e) { return (e as Error).message; } };
    return {
      restore: said(() => pg.restoreAutoLayout(plain, file)), final: said(() => pg.restoreFinalLayout(file)),
      save: said(() => pg.saveAutoLayout(plain, copy)), score: pg.score({ document: plain, drawing: copy }).errors.join('; '),
      svg: said(() => pg.renderAutoSvg(copy, 'light', {}, plain)), drawio: said(() => pg.renderAutoDrawio(copy, 'light', plain)), png: said(() => pg.renderAutoPng(copy, 1, 'light', {}, plain)),
      previous: said(() => pg.autoLayout(plain, { fast: true, previous: file })),
    };
  };
  const port = (d: Any, id = 'g.s') => d.pins.find((p: Any) => p.id === id);
  const damaged: [string, (d: Any) => void, string][] = [
    ['a side in a list', d => { port(d).side = [port(d).side]; }, 'port g.s side must be N, E, S or W'],
    ['a side with the name of a built-in field', d => { port(d).side = 'constructor'; }, 'port g.s side must be N, E, S or W'],
    ['a trace colour that is a word', d => { d.links[0].trace = 'constructor'; }, `link ${link} trace must be a non-negative integer`],
    ['a trace colour in a list', d => { d.links[0].trace = [1]; }, `link ${link} trace must be a non-negative integer`],
    ['a negative margin', d => { d.items[0].margin = -1; }, 'group g margin must be a finite non-negative number'],
    ['no title box', d => { delete d.items[0].titleBox; }, 'group g titleBox must have finite coordinates and positive dimensions'],
    ['no points', d => { delete d.links[0].points; }, `link ${link} points must contain at least 2 finite points`],
    ['a point that is null', d => { d.links[0].points[0] = null; }, `link ${link} points must contain at least 2 finite points`],
    ['a coordinate that is text', d => { port(d).x = '3'; }, 'port g.s must have finite coordinates and positive dimensions'],
    ['a caption without text', d => { delete port(d).label.text; }, 'port g.s label must be a valid caption'],
    ['a font weight that is text', d => { d.links[0].label.weight = '400'; }, `link ${link} label must be a valid caption`],
    ['a description that is text', d => { d.items[0].description = 'x'; }, 'group g description must be a valid caption'],
    ['a class in a list', d => { port(d).class = ['uplink']; }, 'port g.s class must be a string'],
    ['a dash that is a number', d => { d.links[0].dash = 4; }, `link ${link} dash must be a string`],
    ['a solid flag that is text', d => { d.links[0].solid = 'no'; }, `link ${link} solid must be a boolean`],
    ['a label segment that is text', d => { d.links[0].labelSegment = '0'; }, `link ${link} labelSegment must be a non-negative integer`],
    ['an unknown content style', d => { d.items[0].contentStyle = 'toString'; }, 'group g contentStyle must be stacked or card'],
    ['an unknown title side', d => { d.items[0].titleSide = 'left'; }, 'group g titleSide must be top or bottom'],
    ['a record that is null', d => { d.pins.push(null); }, 'a pin must be an object'],
    ['an id that is an object', d => { d.pins.push({ ...port(d), id: { toString: 'x' } }); }, 'a pin id must be a non-empty string'],
    ['an empty id', d => { d.items.push({ ...d.items[0], id: '' }); }, 'an item id must be a non-empty string'],
    ['no list of ports', d => { d.pins = {}; }, 'pins must be an array'],
    ['no canvas', d => { delete d.canvas; }, 'canvas must have finite coordinates and positive dimensions'],
  ];
  it.each(damaged)('%s is refused by each entry alike', (_, edit, message) => {
    const { score, ...said } = entries(edit);
    expect(score).toBe(message);
    expect(said).toEqual({
      restore: `Invalid saved geometry: ${message}`, final: `Invalid saved geometry: ${message}`,
      save: `Cannot save invalid drawing: ${message}`, svg: `Cannot render drawing: ${message}`, drawio: `Cannot render drawing: ${message}`, png: `Cannot render drawing: ${message}`,
      previous: `Invalid previous geometry: ${message}`,
    });
  });

  const lists: [string, 'items' | 'pins' | 'links', string, (r: Any) => void][] = [
    ['item', 'items', 'g', r => { r.class = 'x'; }], ['pin', 'pins', 'g.p', r => { r.class = 'x'; }], ['link', 'links', link, r => { r.class = 'x'; }],
  ];
  it.each(lists)('names a doubled, an unknown and a missing %s, in each order of the records', (noun, list, id, change) => {
    const name = { item: 'group g', pin: 'port g.p', link: `link ${link}` }[noun]!;
    const at = (d: Any) => d[list].find((r: Any) => r.id === id);
    const message = (edit: (d: Any) => void) => entries(edit).restore.replace('Invalid saved geometry: ', '');
    for (const changed of [false, true]) for (const add of ['push', 'unshift'] as const) {
      expect(message(d => { const r = structuredClone(at(d)); if (changed) change(r); d[list][add](r); })).toBe(`duplicate ${noun} id ${id}`);
      expect(message(d => { const r = structuredClone(at(d)); if (changed) change(r); d[list][add]({ ...r, id: 'other\nline' }); }))
        .toBe(`${name.split(' ')[0]} other\\u000aline is not in the input`);
    }
    expect(message(d => { d[list] = d[list].filter((r: Any) => r.id !== id); })).toBe(`${name} is absent in the drawing`);
  });

  it('names the link and its field', () => {
    const message = (edit: (w: Any) => void) => entries(d => edit(d.links[0])).restore;
    expect(message(w => { w.label.text = 'private words'; })).toBe(`Invalid saved geometry: link ${link} label.text differs`);
    expect(message(w => { w.class = 'x'; })).toContain(`link ${link} class differs`);
    expect(message(w => { w.primary = true; })).toContain(`link ${link} primary differs`);
    expect(message(w => { [w.from, w.to] = [w.to, w.from]; })).toContain(`link ${link} from differs`);
    expect(message(w => { w.points[0].x += 9; })).toContain(`Missing or misattached link ${link}`);
  });

  it('gives one message for a forged fan', () => {
    expect(entries(d => { port(d).fan = 9; }).restore).toBe('Invalid saved geometry: port g.s fan is 9 in the drawing and must be absent');
  });

  it('is not replayed when a line of the input has lost its solid mark', () => {
    // Only `restoreAutoLayout` and save permit the old form without the mark (`auto-ink.test.ts`). The replay of a file on its own does not.
    const lines = 'classes: {sync: {line: solid}}\n';
    const mixed = pg.parse(lines + 'nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b, {class: sync}], [b, c, {class: sync}]]');
    const placed = pg.parse(lines + 'nodes: {a: {}, b: {}}\nlinks: [[a, b, {class: sync}]]\nplacement: [{sameRow: [a, b]}]');
    for (const doc of [mixed, placed]) {
      const file = forge(d => { const w = d.links.find(l => l.id === 'a~b')!; expect(w.solid).toBe(true); delete w.solid; }, pg.saveAutoLayout(doc, pg.layout(doc, { fast: true }).drawing));
      expect(() => pg.restoreFinalLayout(file)).toThrow('Invalid saved layout: Missing or misattached link a~b');
      const drawing = pg.restoreAutoLayout(doc, file);
      expect(pg.score({ document: doc, drawing }).errors).toEqual(['Missing or misattached link a~b']);
    }
  });

  it('is refused by name when a list has a hole', () => {
    const holes: [(d: Any) => void, string][] = [
      [d => { delete d.items[0]; }, 'an item must be an object'], [d => { delete d.pins[0]; }, 'a pin must be an object'], [d => { delete d.links[0]; }, 'a link must be an object'],
      [d => { delete d.links[0].points[0]; }, `link ${link} points must contain at least 2 finite points`],
      [d => { d.items[0].mesh = [['l', 'a', 'b']]; delete d.items[0].mesh[0]; }, 'group g mesh must be a list of three strings each'],
      [d => { d.items[0].mesh = [['l', 'a', 'b']]; delete d.items[0].mesh[0][1]; }, 'group g mesh must be a list of three strings each'],
    ];
    for (const [edit, message] of holes) {
      const drawing = structuredClone(JSON.parse(good).drawing) as Drawing;
      edit(drawing);
      expect(pg.score({ document: plain, drawing }).errors).toEqual([message]);
      expect(() => pg.saveAutoLayout(plain, drawing)).toThrow(`Cannot save invalid drawing: ${message}`);
      expect(() => pg.renderAutoSvg(drawing, 'light', {}, plain)).toThrow(`Cannot render drawing: ${message}`);
    }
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

  it('reads an idle port of a group', () => {
    const idle = (side: Face) => {
      const hall = body('hall', 'group', 100, 100, 300, 200);
      return drawn([hall], [{ ...port(hall, 'p', side, 100), active: false }]);
    };
    expect(stabilityCost(idle('E'), idle('W'))).toBe(1);
  });

  it('is the same for a sheet with no pin on a frame, also when a node takes the name of a group', () => {
    // `hall` has no link in one of the two drawings, because a group without a port takes none. So its kind decides nothing.
    const scene = (kind: Body['kind'], shift: number) => {
      const hall = body('hall', kind, 100, 100, 100, 60), pine = body('pine', 'node', 100 + shift, 400, 60, 40), oak = body('oak', 'node', 400, 100, 60, 40);
      const a = port(pine, 'a', 'N', 30), b = port(oak, 'b', 'S', 30);
      return drawn([hall, pine, oak], [a, b], [wire('l', a, b)]);
    };
    for (const [from, to] of [['node', 'group'], ['group', 'node']] as const) {
      expect(stabilityCost(scene(from, 0), scene(to, 0))).toBe(0);
      expect(stabilityCost(scene(from, 0), scene(to, 900))).toBeGreaterThan(0);
    }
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
