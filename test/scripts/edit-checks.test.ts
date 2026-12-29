import { describe, expect, it } from 'vitest';
import { autoLayout, linkIds, makeNetwork, parse, placementReport, restoreAutoLayout, saveAutoLayout } from '../../src/index.js';
import type { Drawing } from '../../src/auto/types.js';
import { editProblems } from '../../scripts/edit-checks.mjs';

const base = 'portograph: 3\nnodes: {a: {ports: [p]}, b: {}, c: {}}\nlinks: [[a, b], [b, c]]';
/** One edit with its result. `origin` as in `edited`. */
function edit(text: string, origin: number[], from = base) {
  const doc = parse(from), next = parse(text), saved = saveAutoLayout(doc, autoLayout(doc).recommended.drawing), search = autoLayout(next, { previous: saved, incremental: true });
  return structuredClone({ doc, next, ids: linkIds(doc), nextIds: linkIds(next), origin, report: search.incremental!, old: restoreAutoLayout(doc, saved), drawing: search.recommended.drawing });
}
const removal = () => edit(base.replace(', [b, c]', ''), [0]), addition = () => edit(base.replace('[b, c]', '[b, c], [a.p, c]'), [0, 1, -1]);
const checks = (e: ReturnType<typeof edit>, levelOne: (more: number, firm?: boolean, order?: string) => Drawing | undefined = () => undefined) => Object.keys(editProblems({ makeNetwork, placementReport }, e, levelOne));

describe('the rules of the edit corpus', () => {
  it('hold for a removal and for a new link', () => {
    expect(checks(removal())).toEqual([]);
    expect(checks(addition())).toEqual([]);
  });
  it('find a node that moves after a removal while a drawing without that exists', () => {
    const e = removal(), node = e.drawing.items.find(b => b.id === 'c')!, from = { x: node.x + node.w / 2, y: node.y + node.h / 2 };
    node.x += 10;
    e.report.movedNodes.push({ id: 'c', from, to: { ...from, x: from.x + 10 }, distance: 10 });
    expect(checks(e, (_more, firm) => firm ? e.drawing : undefined)).toEqual(['removal']);
    expect(checks(e)).toEqual([]);
  });
  it('find a level 2 without need', () => {
    const e = addition();
    e.report.level = 2;
    expect(checks(e, () => e.drawing)).toEqual(['need']);
    // An order of the growing nodes that the layout does not use proves it too.
    for (const only of ['plain', 'plain back']) expect(checks(e, (_more, _firm, order) => order === only ? e.drawing : undefined)).toEqual(['need']);
    expect(checks(e)).toEqual([]);
  });
  it('permit a level 2 with less motion that leaves alone all that the edit did not change', () => {
    const shift = (d: Drawing, id: string, by: number) => { d.items.find(b => b.id === id)!.x += by; return d; };
    const sample = () => { const e = edit('portograph: 3\ngroups: {g: {}}\nnodes: {a: {ports: [p]}, b: {}, c: {label: C2}, d: {group: g}}\nlinks: [[a, b], [b, c], [d, b]]', [0, 1, 2], 'portograph: 3\ngroups: {g: {}}\nnodes: {a: {ports: [p]}, b: {}, c: {label: C1}, d: {group: g}}\nlinks: [[a, b], [b, c], [d, b]]'); e.report.level = 2; return e; };
    const problems = (change: (d: Drawing) => unknown, way = 300) => { const e = sample(), first = shift(structuredClone(e.drawing), 'c', way); change(e.drawing); return checks(e, () => first).includes('need'); };
    expect(problems(() => {})).toBe(false);
    // The author changed c only.
    expect(problems(d => shift(d, 'c', 100))).toBe(false);
    expect(problems(d => shift(d, 'c', 100), 50)).toBe(true);
    expect(problems(d => shift(d, 'b', 10))).toBe(true);
    expect(problems(d => shift(d, 'g', 10))).toBe(true);
    expect(problems(d => { d.items.find(b => b.id === 'g')!.w += 10; })).toBe(false);
    expect(problems(d => { d.pins.find(p => p.owner === 'a' && p.active)!.y += 5; })).toBe(true);
  });
  it('permit a very short shift of an unchanged node that saves a changed one a long way', () => {
    const text = (c: string) => `portograph: 3\ngroups: {g: {}}\nnodes: {a: {ports: [p]}, b: {}, c: {label: ${c}}, d: {group: g}, e: {}}\nlinks: [[a.p, b], [b, c], [d, b], [b, e]]`;
    const shift = (d: Drawing, id: string, by: number) => { for (const r of [d.items.find(b => b.id === id)!, ...d.pins.filter(p => p.owner === id)]) r.x += by; return d; };
    // No node of the sheet stands in a line that a shift can leave.
    const sample = () => { const e = edit(text('C2'), [0, 1, 2, 3], text('C1')); e.report.level = 2; for (const d of [e.old, e.drawing]) for (const [i, id] of ['a', 'b', 'c', 'e'].entries()) d.items.find(b => b.id === id)!.y += 7 * i; return e; };
    const problems = (change: (d: Drawing) => unknown, way = 300) => { const e = sample(), first = shift(structuredClone(e.drawing), 'c', way); change(e.drawing); return checks(e, () => first).includes('need'); };
    const unit = (() => { const { items, pins } = makeNetwork(parse(text('C2'))), nodes = items.filter(b => b.kind !== 'group'); return Math.sqrt([...nodes, ...pins].reduce((n, r) => n + r.w * r.h, 0) / nodes.length); })();
    expect(problems(d => shift(d, 'a', 10))).toBe(false);
    expect(problems(d => shift(d, 'a', unit / 2 - 0.1))).toBe(false);
    expect(problems(d => shift(d, 'a', unit / 2 + 0.1))).toBe(true);
    // The way of c gets shorter by one size unit at least. The shift of a is so small that the motion in total is less too.
    expect(problems(d => shift(shift(d, 'a', 0.5), 'c', 299 - unit))).toBe(false);
    expect(problems(d => shift(shift(d, 'a', 0.1), 'c', 300.1 - unit))).toBe(true);
    // A port that does not go with its node, and a frame that leaves its place.
    expect(problems(d => { shift(d, 'a', 10); d.pins.find(p => p.id === 'a.p')!.y += 5; })).toBe(true);
    expect(problems(d => shift(d, 'g', 10))).toBe(true);
    // One more bend, detour or crossing.
    const link = (d: Drawing, points: (from: { x: number; y: number }, to: { x: number; y: number }) => { x: number; y: number }[]) => { const w = d.links[0]!; w.points = points(w.points[0]!, w.points.at(-1)!); };
    expect(problems(d => { shift(d, 'a', 10); link(d, (p, q) => [p, { x: (p.x + q.x) / 2 + 9, y: (p.y + q.y) / 2 + 9 }, q]); })).toBe(true);
    expect(problems(d => { shift(d, 'a', 10); const [p, q] = [d.links[1]!.points[0]!, d.links[1]!.points[1]!], m = { x: (p.x + q.x) / 2, y: (p.y + q.y) / 2 }; link(d, () => [{ x: m.x - (q.y - p.y), y: m.y + (q.x - p.x) }, { x: m.x + (q.y - p.y), y: m.y - (q.x - p.x) }]); })).toBe(true);
  });
  it('find a link that the report misses or invents', () => {
    const e = addition(), gone = removal();
    e.report.added.links = [];
    gone.report.removed.links.push('a~b');
    expect(checks(e)).toContain('links');
    expect(checks(gone)).toEqual(['links']);
  });
  it('tell parallel links with an id of the author apart by it', () => {
    const one = 'portograph: 3\nnodes: {a: {}, b: {}}\nlinks: [[a, b, {id: left}]]', two = one.replace(']]', '], [a, b, {id: right}]]');
    const less = () => edit(one, [0], two), more = () => edit(two, [0, -1], one), gone = less(), added = more(), hidden = more();
    expect([checks(less()), checks(more())]).toEqual([[], []]);
    gone.report.removed.links = ['left'];
    added.report.added.links = ['left'];
    added.report.reroutedLinks = [{ id: 'left', cause: 'new' }];
    expect(checks(gone)).toEqual(['links']);
    expect(checks(added)).toEqual(['links', 'report']);
    // The own list of unreliable links of the report excuses nothing.
    hidden.report.reroutedLinks = [];
    hidden.report.unreliable = [{ kind: 'link', id: 'right', reason: '' }];
    expect(checks(hidden)).toEqual(['report']);
  });
  it('permit each answer only where nothing tells the parallel links apart', () => {
    const two = 'portograph: 3\nnodes: {a: {}, b: {}}\nlinks: [[a, b], [a, b]]', less = () => edit(two.replace(', [a, b]', ''), [1], two), silent = less(), invented = less();
    expect(checks(less())).toEqual([]);
    expect(silent.report.unreliable).toHaveLength(1);
    silent.report.unreliable = [];
    invented.report.reroutedLinks.push({ id: 'a~b@2', cause: 'edited' });
    expect(checks(silent)).toEqual(['report']);
    expect(checks(invented)).toEqual(['report']);
  });
  it('find an added or removed node, group or port that the report misses', () => {
    const more = 'portograph: 3\ngroups: {g: {}}\nnodes: {a: {ports: [p]}, b: {}, c: {}, d: {group: g, ports: [q]}}\nlinks: [[a, b], [b, c]]';
    for (const list of ['nodes', 'groups', 'ports'] as const) {
      const added = edit(more, [0, 1]), removed = edit(base, [0, 1], more);
      expect([checks(added), checks(removed)]).toEqual([[], []]);
      expect([added.report.added[list].length, removed.report.removed[list].length]).toEqual([1, 1]);
      added.report.added[list] = [];
      removed.report.removed[list] = [];
      expect([checks(added), checks(removed)]).toEqual([['report'], ['report']]);
    }
  });
  it('find a false size of a mesh bus, an unknown link and a wrong place', () => {
    const mesh = 'portograph: 3\nnodes: {a: {}, b: {}, c: {}, d: {}}\nlinks: [[a, b, {class: sync}], [a, c, {class: sync}], [b, c, {class: sync}]]', sample = () => edit(mesh.replace(']]', '], [c, d]]'), [0, 1, 2, -1], mesh);
    const size = sample(), ghost = sample(), hidden = sample(), bus = size.drawing.items.find(b => b.mesh)!, { w, h } = bus;
    expect(checks(sample())).toEqual([]);
    size.report.resized.push({ id: bus.id, kind: 'mesh', from: { w: w - 4, h }, to: { w, h } });
    ghost.report.reroutedLinks.push({ id: 'ghost', cause: 'edited' });
    hidden.drawing.items.find(b => b.mesh)!.w += 4;
    for (const e of [size, ghost, hidden]) expect(checks(e)).toEqual(['report']);
    const wrong = sample(), node = wrong.drawing.items.find(b => b.id === 'd')!, to = { x: node.x + node.w / 2 + 10, y: node.y + node.h / 2 };
    node.x += 10;
    wrong.report.movedNodes.push({ id: 'd', from: to, to, distance: 0 });
    expect(checks(wrong)).toEqual(['report']);
  });
  it('find a cause that the edit does not have', () => {
    const e = addition(), link = 'a~b';
    e.drawing.links.find(w => w.id === link)!.points[0]!.x += 1;
    e.report.reroutedLinks.push({ id: link, cause: 'obstructed' });
    expect(checks(e)).toEqual([]);
    e.report.reroutedLinks.at(-1)!.cause = 'relaxed';
    expect(checks(e)).toEqual(['report']);
  });
  it('find a linked port that is relaxed at level 1', () => {
    const text = 'portograph: 3\ngroups: {g: {}, h: {}}\nnodes: {a: {group: g, ports: [p, q]}, b: {group: h, ports: [p]}, c: {group: g}}\nlinks: [[a.p, b.p]]', e = edit(text.replace('a: {group: g', 'a: {group: h'), [0], text);
    expect([e.report.level, checks(e)]).toEqual([1, []]);
    e.report.movedPorts.find(p => p.id === 'a.p')!.cause = 'relaxed';
    expect(checks(e)).toEqual(['report']);
  });
  it('take the removal of an idle port as a removal', () => {
    const sample = () => { const e = edit(base.replace('a: {ports: [p]}', 'a: {}'), [0, 1]), node = e.drawing.items.find(b => b.id === 'c')!, from = { x: node.x + node.w / 2, y: node.y + node.h / 2 }; return { e, node, from }; };
    const { e, node, from } = sample();
    expect(checks(e, (_more, firm) => firm ? e.drawing : undefined)).toEqual([]);
    node.x += 20;
    e.report.movedNodes.push({ id: 'c', from, to: { ...from, x: from.x + 20 }, distance: 20 });
    expect(checks(e, (_more, firm) => firm ? e.drawing : undefined)).toEqual(['removal']);
  });
  it('find a preferred relation that a level 2 gives up, with a gain and without one', () => {
    const e = addition(), related = parse(base.replace('[b, c]', '[b, c], [a.p, c]') + '\nplacement: [{sameRow: [a, b, c], strength: preferred}]'), moved = structuredClone(e.drawing), at = e.drawing.items.find(b => b.id === 'a')!.y;
    for (const b of e.drawing.items) b.y = at;
    for (const b of moved.items) b.y = b.id === 'c' ? at + 200 : at;
    const result = { ...e, next: related, drawing: moved, report: { ...e.report, level: 2 as const, gain: { crossings: 3, detours: 0 } } };
    expect(checks(result, () => e.drawing)).toContain('preference');
    expect(checks({ ...result, drawing: e.drawing }, () => e.drawing)).not.toContain('preference');
    const plain = { ...result, report: { ...result.report, gain: undefined } };
    expect(checks(plain, () => e.drawing)).toContain('preference');
    expect(checks({ ...plain, drawing: e.drawing }, () => e.drawing)).not.toContain('preference');
    // Without a drawing at level 1 there is nothing to compare, and a gain is not possible.
    expect(checks(plain)).not.toContain('preference');
    expect(checks(result)).toContain('preference');
  });
  it('find a change that the report misses and a false one', () => {
    const e = addition(), other = addition();
    e.drawing.items.find(b => b.id === 'b')!.w += 4;
    other.report.reroutedLinks.push({ id: 'a~b', cause: 'relaxed' });
    expect(checks(e)).toEqual(['report']);
    expect(checks(other)).toEqual(['report']);
  });
});
