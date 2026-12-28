// What an incremental layout may move, and what its report calls an edit, comes from the difference of the two topologies.
// From the second review: 17 of the 21 tests failed before the corrections, and the others guard what worked.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, linkIds, parseTopology, placementReport, restoreFinalLayout, saveAutoLayout, stringifyInput, type IncrementalReport } from '../src/index.js';
import type { InputDocument } from '../src/schema.js';
import type { Drawing } from '../src/auto/types.js';
import { edited } from '../scripts/edit-lib.mjs';

const doc = (text: string) => parseTopology('portograph: 3\n' + text);
const drawn = (d: InputDocument) => autoLayout(d).recommended.drawing;
const first = (d: InputDocument) => saveAutoLayout(d, drawn(d));
function redraw(d: InputDocument, previous: string): { drawing: Drawing; report: IncrementalReport } {
  const { recommended: { drawing }, incremental } = autoLayout(d, { previous, incremental: true });
  restoreFinalLayout(saveAutoLayout(d, drawing));
  return { drawing, report: incremental! };
}
const body = (d: Drawing, id: string) => d.items.find(b => b.id === id)!;
const box = (d: Drawing, id: string) => { const { x, y, w, h } = body(d, id); return { x, y, w, h }; };

describe('a removal', () => {
  it('moves nothing when a mesh bus dissolves and a link that stays gets a long way round', () => {
    const text = 'nodes: {a: {}, b: {}, c: {}, d: {}}\nlinks: [[a, b, {class: sync}], [a, c, {class: sync}], [b, c, {class: sync}]]', d = doc(text), old = structuredClone(drawn(d));
    // The bus stands below a row of its three nodes, and a high node d parts a from b.
    const at: Record<string, [number, number]> = { a: [0, 182], b: [180, 182], c: [270, 182], d: [90, 0] };
    for (const b of old.items) {
      [b.x, b.y] = at[b.id] ?? [-160, 460];
      if (b.id === 'd') b.h = 400;
      if (b.mesh) b.w = 500;
      b.titleBox.x = b.x + (b.mesh ? 6 : (b.w - b.titleBox.w) / 2);
      b.titleBox.y = b.y + (b.h - b.titleBox.h) / 2;
    }
    for (const w of old.links) {
      const from = old.pins.find(p => p.id === w.from)!, to = old.pins.find(p => p.id === w.to)!, x = body(old, from.owner).x + 24;
      Object.assign(from, { x: x - 3, y: 215, side: 'S' });
      Object.assign(to, { x: x - 3, y: 457, side: 'N' });
      w.points = [{ x, y: 218 }, { x, y: 460 }];
    }
    old.canvas = { x: -200, y: -50, w: 700, h: 650 };
    const { report } = redraw(doc(text.replace('[a, c, {class: sync}], ', '')), saveAutoLayout(d, old));
    expect(report).toMatchObject({ level: 1, movedNodes: [], resized: [], movedPorts: [], added: { links: [] }, removed: { links: ['a~c'] } });
    expect(report.gain).toBeUndefined();
  });
});

describe('a removal that dissolves a mesh bus', () => {
  const after = (name: string, kind: string) => { const path = `goldens/synthetic/${name}.yaml`, d = parseTopology(readFileSync(path, 'utf8')); return redraw(edited(d, kind, path, linkIds(d))!.doc, first(d)).report; };
  it.each(['a-foreign-frame-stays-out-of-a-bus-tier', 'a-mesh-over-two-rows-joins-its-bars-with-one-riser'])('grows no box for the single links: %s', name => {
    expect(after(name, 'remove-link')).toMatchObject({ level: 1, movedNodes: [], resized: [], movedPorts: [] });
  });
  it('tries the ends of a link without a route before it moves a node', () => {
    expect(after('a-mesh-over-three-rows-joins-its-bars-with-one-trunk', 'remove-link')).toMatchObject({ level: 1, movedNodes: [] });
  }, 30_000);
});

describe('a longer name', () => {
  const frame = 'groups: {g: {label: A, ports: [p]}}\nnodes: {a: {group: g}, b: {}}\nlinks: [[g.p, b]]';
  it.each([13, 20])('of a frame, %i letters, grows it on the side without the linked port', letters => {
    const d = doc(frame), old = drawn(d), { drawing, report } = redraw(doc(frame.replace('label: A', 'label: ' + 'A'.repeat(letters))), saveAutoLayout(d, old));
    expect(report).toMatchObject({ level: 1, movedNodes: [], movedPorts: [], reroutedLinks: [], resized: [{ id: 'g' }] });
    const was = box(old, 'g'), now = box(drawing, 'g'), { titleBox } = body(drawing, 'g');
    expect(now.x + now.w).toBeCloseTo(was.x + was.w);
    expect(titleBox.x + titleBox.w / 2).toBeCloseTo(now.x + now.w / 2, 0);
  });
  it('of a node grows it on the side without the linked port', () => {
    const text = 'nodes: {a: {ports: [p]}, b: {}}\nlinks: [[a.p, b]]', d = doc(text), old = drawn(d), { drawing, report } = redraw(doc(text.replace('{ports', '{label: a node with a long name, ports')), saveAutoLayout(d, old));
    expect(old.pins.find(p => p.id === 'a.p')!.side).toBe('E');
    expect(report).toMatchObject({ level: 1, movedPorts: [], reroutedLinks: [], resized: [{ id: 'a' }] });
    expect(box(drawing, 'b')).toEqual(box(old, 'b'));
  });
  it('of a node with linked ports on both sides moves the ports and no other node', () => {
    const text = 'nodes: {a: {ports: [p, q]}, b: {}, c: {}}\nlinks: [[b, a.p], [a.q, c]]\nplacement: [{sameRow: [a, b, c]}]', d = doc(text), old = structuredClone(drawn(d)), sides = old.pins.filter(p => p.owner === 'a').map(p => p.side).sort();
    const { report } = redraw(doc(text.replace('{ports', '{label: longer, ports')), saveAutoLayout(d, old));
    expect(sides).toEqual(['E', 'W']);
    expect(report).toMatchObject({ level: 2, movedNodes: [], resized: [{ id: 'a' }] });
    expect(report.movedPorts.map(p => p.id)).toEqual(['a.p', 'a.q']);
  });
});

describe('a preferred relation', () => {
  const file = 'goldens/synthetic/a-wrapped-row-separates-interline-overlay-tracks.yaml', sheet = parseTopology(readFileSync(file, 'utf8')), next = edited(sheet, 'add-link', file, linkIds(sheet))!.doc;
  it.each(['[far0, row0]', '[far0, far1]', '[far0, top1]'])('above: %s that the drawing at level 1 keeps is not given up for a gain', pair => {
    const related = (d: InputDocument) => parseTopology(stringifyInput(d) + `placement: [{above: ${pair}, strength: preferred}]\n`), before = related(sheet), after = related(next);
    const old = drawn(before), { drawing } = redraw(after, saveAutoLayout(before, old));
    expect(placementReport(before, old).filter(r => !r.held)).toEqual([]);
    expect(placementReport(after, drawing).filter(r => !r.held)).toEqual([]);
  });
  it.each([['a-node-with-four-uplinks-keeps-its-ports-at-the-face-end', 'rename-port', '[beam2, beam3]'], ['a-canton-band-seats-its-gap-in-stage-six', 'add-duo', '[e0, r2]']])('of the old drawing is kept by a repair at level 2: %s', (name, kind, pair) => {
    const path = `goldens/synthetic/${name}.yaml`, plain = parseTopology(readFileSync(path, 'utf8')), change = edited(plain, kind, path, linkIds(plain))!.doc;
    const related = (d: InputDocument) => { const c = structuredClone(d); c.placement = [...(c.placement ?? []), { above: JSON.parse(pair.replace(/\w+/g, '"$&"')) as [string, string], strength: 'preferred' }]; return parseTopology(stringifyInput(c)); };
    const { drawing, report } = redraw(related(change), saveAutoLayout(related(plain), drawn(plain)));
    expect(report.level).toBe(2);
    expect(report.gain).toBeUndefined();
    expect(placementReport(related(change), drawing).filter(r => !r.held)).toEqual([]);
  });
});

describe('a new group in a new group', () => {
  it.each([['', '[]'], [', b: {}', '[[a, b]]']])('gives a drawing round an old group and an old node (%s)', (more, links) => {
    const previous = first(doc(`groups: {g: {}}\nnodes: {a: {group: g}${more}}\nlinks: ${links}`));
    for (const groups of ['{g: {parent: h}, h: {}, k: {parent: g}}', '{g: {}, h: {parent: g}, k: {parent: h}}', '{h: {}, i: {parent: h}, k: {parent: i}}']) {
      const { report } = redraw(doc(`groups: ${groups}\nnodes: {a: {group: k}${more}}\nlinks: ${links}`), previous);
      expect([1, 2]).toContain(report.level);
    }
  });
});

describe('the report of parallel links', () => {
  const make = (...circuits: string[]) => doc(`nodes: {a: {}, b: {}}\nlinks: [${circuits.map(c => `[a, b, {meta: {circuit: ${c}}}]`).join(', ')}]`), previous = first(make('alpha', 'beta'));
  const links = (...circuits: string[]) => { const { report } = redraw(make(...circuits), previous); return { added: report.added.links, removed: report.removed.links, fresh: report.reroutedLinks.filter(l => l.cause === 'new').map(l => l.id), unreliable: report.unreliable.map(u => u.id) }; };
  it('names the link that the author added', () => {
    expect(links('gamma', 'alpha', 'beta')).toEqual({ added: ['a~b'], removed: [], fresh: ['a~b'], unreliable: [] });
    expect(links('alpha', 'beta', 'gamma')).toEqual({ added: ['a~b@3'], removed: [], fresh: ['a~b@3'], unreliable: [] });
  });
  it('names the link that the author removed', () => {
    expect(links('beta')).toEqual({ added: [], removed: ['a~b'], fresh: [], unreliable: [] });
  });
  it('names both after an exchange', () => {
    expect(links('gamma', 'alpha')).toEqual({ added: ['a~b'], removed: ['a~b@2'], fresh: ['a~b'], unreliable: [] });
  });
  it('takes a label on one of two equal links as an edit of that link', () => {
    const two = 'nodes: {a: {}, b: {}}\nlinks: [[a, b], [a, b]]', { report } = redraw(doc(two.replace('[a, b]', '[a, b, {label: x}]')), first(doc(two)));
    expect(report).toMatchObject({ added: { links: [] }, removed: { links: [] } });
  });
  it('counts one more or one less of links that nothing tells apart', () => {
    const same = (n: number) => doc(`nodes: {a: {}, b: {}}\nlinks: [${Array(n).fill('[a, b]').join(', ')}]`), two = first(same(2));
    expect(redraw(same(3), two).report).toMatchObject({ added: { links: ['a~b@3'] }, removed: { links: [] } });
    expect(redraw(same(1), two).report).toMatchObject({ added: { links: [] }, removed: { links: ['a~b@2'] } });
  });
});

it('gives the cause spare to the first link of a port on a node that took another place', () => {
  const file = 'goldens/synthetic/a-wrapped-row-separates-interline-overlay-tracks.yaml', sheet = parseTopology(readFileSync(file, 'utf8')), next = edited(sheet, 'add-link', file, linkIds(sheet))!.doc;
  const { report } = redraw(next, first(sheet));
  expect(report.movedNodes.map(n => n.id)).toEqual(['far0']);
  expect(report.movedPorts.find(p => p.id === 'far0.dock')?.cause).toBe('spare');
});
