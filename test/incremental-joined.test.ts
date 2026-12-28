// Edits that join more than one change, and what the report says about them. From the third review: every test failed before
// the corrections, but the ones that say so.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, linkIds, parseTopology, restoreFinalLayout, saveAutoLayout, stringifyInput, type IncrementalReport } from '../src/index.js';
import { makeNetwork } from '../src/auto/index.js';
import { levelOne } from '../src/auto/incremental/index.js';
import { matchPrevious } from '../src/auto/incremental/match.js';
import { linkContent, orderForSearch } from '../src/auto/order.js';
import type { InputDocument } from '../src/schema.js';
import type { Drawing } from '../src/auto/types.js';
import { edited } from '../scripts/edit-lib.mjs';

const doc = (text: string) => parseTopology('portograph: 3\n' + text);
const drawn = (d: InputDocument) => autoLayout(d).recommended.drawing;
function redraw(d: InputDocument, previous: string): { drawing: Drawing; report: IncrementalReport; saved: string } {
  const { recommended: { drawing }, incremental } = autoLayout(d, { previous, incremental: true }), saved = saveAutoLayout(d, drawing);
  restoreFinalLayout(saved);
  return { drawing, report: incremental!, saved };
}
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;

describe('a saved layout with its fields in another order', () => {
  const sorted = (text: string) => JSON.stringify(JSON.parse(text), (_, v: unknown) => v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a < b ? -1 : 1)) : v);
  const text = 'groups: {g: {label: Site}}\nnodes: {a: {group: g, label: One}, b: {group: g, ports: [{name: p, label: Eth1}]}, c: {}}\nlinks: [[a, b.p, {label: up}], [b, c]]';
  const d = doc(text), less = doc(text.replace(', [b, c]', '')), previous = saveAutoLayout(d, drawn(d)), other = sorted(previous);
  it('gives the same edit', () => {
    expect(other).not.toBe(previous);
    const edit = (saved: string) => matchPrevious(orderForSearch(makeNetwork(less)), restoreFinalLayout(saved).drawing).edit;
    expect(edit(other)).toEqual(edit(previous));
    expect(edit(other)).toMatchObject({ removal: true, wires: new Set() });
  });
  // The result was the same before too: this guards it.
  it('gives the same drawing', () => { expect(redraw(less, other).drawing).toEqual(redraw(less, previous).drawing); });
});

describe('a spare port that gets its first link', () => {
  const text = 'groups: {g: {label: A, ports: [p, q]}}\nnodes: {a: {group: g}, b: {}, c: {}}\nlinks: [[g.p, b], [g.q, c]]', idle = text.replace(', [g.q, c]', '');
  const start = saveAutoLayout(doc(text), drawn(doc(text))), previous = redraw(doc(idle), start).saved, before = restoreFinalLayout(previous).drawing;
  it.each(['c', 'b'])('holds no side of a frame that grows for a longer name: to %s', to => {
    const { drawing, report } = redraw(doc(text.replace('label: A', 'label: AAAAAAAAAAAA').replace('g.q, c', `g.q, ${to}`)), previous);
    expect(report).toMatchObject({ level: 1, movedNodes: [] });
    expect(report.resized.map(b => b.id)).toContain('g');
    expect(pin(drawing, 'g.p')).toMatchObject({ x: pin(before, 'g.p').x, y: pin(before, 'g.p').y });
    expect(pin(drawing, 'g.q').active).toBe(true);
  });
});

describe('independent changes that each need another choice than the first', () => {
  // A longer name grows a node on the left, on the right or on both sides, and its relation permits only one of them.
  const names = 'abcdef', at: Record<string, [number, number]> = { a: [0, 0], b: [120, 45], c: [200, 0], d: [320, 45], e: [400, 0], f: [520, 45] };
  // One pair worked before too.
  it.each([1, 2, 3])('gives a drawing with every node in place: %i pairs', pairs => {
    const text = `nodes: {${[...names].map(n => n + ': {}').join(', ')}}\nlinks: []\nplacement: [{above: [a, b]}, {above: [c, d]}, {above: [e, f]}]`, d = doc(text), old = structuredClone(drawn(d));
    for (const b of old.items) {
      const [x, y] = at[b.id]!;
      b.titleBox.x += x - b.x; b.titleBox.y += y - b.y; b.x = x; b.y = y;
    }
    old.canvas = { x: -100, y: -100, w: 700, h: 350 };
    const next = ['a', 'c', 'e'].slice(0, pairs).reduce((t, id) => t.replace(`${id}: {}`, `${id}: {label: "${id}\\nx\\ny\\nz"}`), text);
    const { report } = redraw(doc(next), saveAutoLayout(d, old));
    expect(report).toMatchObject({ level: 1, movedPorts: [], reroutedLinks: [] });
    expect(report.resized.map(b => b.id)).toEqual(['a', 'c', 'e'].slice(0, pairs));
  });
});

describe('an object of the edit without a place beside the others', () => {
  const edit = (name: string, change: (d: InputDocument) => void) => { const d = parseTopology(readFileSync(`goldens/synthetic/${name}.yaml`, 'utf8')), next = structuredClone(d); change(next); return redraw(parseTopology(stringifyInput(next)), saveAutoLayout(d, drawn(d))).report; };
  it('takes the room that another object of the edit left, and no other node moves', () => {
    const report = edit('a-refused-reseat-restores-its-frames', d => {
      d.nodes.l0!.group = 'eastc';
      d.groups.outer = { label: 'New site', parent: 'low' } as InputDocument['groups'][string];
      d.groups.inner = { label: 'New room', parent: 'outer' } as InputDocument['groups'][string];
      d.nodes.l2!.group = 'inner';
    });
    expect(report.level).toBe(1);
    expect(report.movedNodes.map(n => n.id)).toEqual(['l0', 'l2']);
  });
  it('takes a place in the free room before an untouched node moves', () => {
    // Level 2 moves the untouched node `peer` by 50 px here.
    const path = 'goldens/synthetic/shared-peer-port.yaml', d = parseTopology(readFileSync(path, 'utf8')), { doc: next, target } = edited(d, 'nest-group', path, linkIds(d))!;
    const { report } = redraw(parseTopology(stringifyInput(next)), saveAutoLayout(d, drawn(d)));
    expect(report.level).toBe(1);
    expect(report.movedNodes.map(n => n.id)).toEqual([target.split(' ')[0]]);
  });
  // The free room is 233 px away here. Level 2 moves one of the two nodes by 17 px, and nothing that the author did not change.
  it('stays near its old place when level 2 moves only that object, and less', () => {
    const report = edit('a-member-widened-after-pack', d => { d.duos = { pair: { nodes: ['core1', 'core2'], label: 'Pair' } } as InputDocument['duos']; });
    expect(report).toMatchObject({ level: 2, movedNodes: [{ id: 'core1' }] });
    expect(report.movedNodes[0]!.distance).toBeLessThan(20);
  });
  it('is in reach of the search that the edit corpus takes as the proof of level 2', () => {
    const d = parseTopology(readFileSync('goldens/synthetic/a-member-widened-after-pack.yaml', 'utf8')), next = structuredClone(d);
    next.duos = { pair: { nodes: ['core1', 'core2'], label: 'Pair' } } as InputDocument['duos'];
    const contents = (doc: InputDocument) => new Map(doc.links.map((link, i) => [linkIds(doc)[i]!, JSON.stringify(linkContent(link))]));
    expect(levelOne(orderForSearch(makeNetwork(parseTopology(stringifyInput(next)))), drawn(d), { now: contents(next), was: contents(d) })).toBeDefined();
  });
});

describe('the report of a changed link', () => {
  const again = (from: string, to: string) => { const d = doc(from); return redraw(doc(to), saveAutoLayout(d, drawn(d))).report; };
  it('has no route for a link of a mesh bus that turned round', () => {
    const text = 'nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b, {id: ab, class: sync}], [a, c, {class: sync}], [b, c, {class: sync}]]';
    expect(again(text, text.replace('[a, b,', '[b, a,'))).toMatchObject({ level: 0, reroutedLinks: [] });
  });
  it('has no route for a link whose port got another name', () => {
    const text = 'nodes: {a: {ports: [p]}, b: {}}\nlinks: [[a.p, b, {id: ab}]]';
    expect(again(text, text.replace('[p]', '[q]').replace('a.p', 'a.q')).reroutedLinks).toEqual([]);
  });
  it('gives the author as the cause when the edit changed the link and its route', () => {
    const text = 'groups: {g: {}, h: {}}\nnodes: {a: {group: g}, b: {group: h}}\nlinks: [[a, b, {id: ab}]]\nplacement: [{above: [g, h]}]', d = doc(text);
    const { incremental } = autoLayout(doc(text.replace('[g, h]', '[h, g]').replace('id: ab', 'id: ab, label: aaa')), { previous: saveAutoLayout(d, drawn(d)), incremental: { allowFull: true } });
    expect(incremental).toMatchObject({ level: 'full', reroutedLinks: [{ id: 'ab', cause: 'edited' }] });
  });
  it('gives the obstacle as the cause when a frame grew over a tap of a mesh bus', () => {
    const path = 'goldens/synthetic/a-mesh-over-two-rows-joins-its-bars-with-one-riser.yaml', d = parseTopology(readFileSync(path, 'utf8'));
    const { report } = redraw(edited(d, 'add-leaf-2', path, linkIds(d))!.doc, saveAutoLayout(d, drawn(d)));
    expect(report).toMatchObject({ level: 1, movedNodes: [], resized: [{ id: 'g1' }] });
    expect(new Set(report.reroutedLinks.map(l => l.cause))).toEqual(new Set(['new', 'obstructed']));
  });
});
