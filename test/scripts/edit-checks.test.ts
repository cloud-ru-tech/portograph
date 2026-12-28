import { describe, expect, it } from 'vitest';
import { autoLayout, linkIds, parse, placementReport, restoreAutoLayout, saveAutoLayout } from '../../src/index.js';
import { editProblems } from '../../scripts/edit-checks.mjs';

const base = 'portograph: 3\nnodes: {a: {ports: [p]}, b: {}, c: {}}\nlinks: [[a, b], [b, c]]';
/** One edit with its result. `origin` as in `edited`. */
function edit(text: string, origin: number[]) {
  const doc = parse(base), next = parse(text), saved = saveAutoLayout(doc, autoLayout(doc).recommended.drawing), search = autoLayout(next, { previous: saved, incremental: true });
  return structuredClone({ doc, next, ids: linkIds(doc), nextIds: linkIds(next), origin, report: search.incremental!, old: restoreAutoLayout(doc, saved), drawing: search.recommended.drawing });
}
const removal = () => edit(base.replace(', [b, c]', ''), [0]), addition = () => edit(base.replace('[b, c]', '[b, c], [a.p, c]'), [0, 1, -1]);
const checks = (e: ReturnType<typeof edit>, levelOne: (more: number, firm?: boolean) => unknown = () => undefined) => Object.keys(editProblems({ placementReport }, e, levelOne));

describe('the rules of the edit corpus', () => {
  it('hold for a removal and for a new link', () => {
    expect(checks(removal())).toEqual([]);
    expect(checks(addition())).toEqual([]);
  });
  it('find a node that moves after a removal while a drawing without that exists', () => {
    const e = removal(), node = e.drawing.items.find(b => b.id === 'c')!, from = { x: node.x + node.w / 2, y: node.y + node.h / 2 };
    node.x += 10;
    e.report.movedNodes.push({ id: 'c', from, to: { ...from, x: from.x + 10 }, distance: 10 });
    expect(checks(e, (_more, firm) => firm)).toEqual(['removal']);
    expect(checks(e)).toEqual([]);
  });
  it('find a level 2 without need', () => {
    const e = addition();
    e.report.level = 2;
    expect(checks(e, () => e.drawing)).toEqual(['need']);
    expect(checks(e)).toEqual([]);
  });
  it('find a link that the report misses or invents', () => {
    const e = addition(), gone = removal();
    e.report.added.links = [];
    gone.report.removed.links.push('a~b');
    expect(checks(e)).toContain('links');
    expect(checks(gone)).toEqual(['links']);
  });
  it('find a preferred relation that a gain gives up', () => {
    const e = addition(), related = parse(base.replace('[b, c]', '[b, c], [a.p, c]') + '\nplacement: [{sameRow: [a, b, c], strength: preferred}]'), moved = structuredClone(e.drawing), at = e.drawing.items.find(b => b.id === 'a')!.y;
    for (const b of e.drawing.items) b.y = at;
    for (const b of moved.items) b.y = b.id === 'c' ? at + 200 : at;
    const result = { ...e, next: related, drawing: moved, report: { ...e.report, level: 2 as const, gain: { crossings: 3, detours: 0 } } };
    expect(checks(result, () => e.drawing)).toContain('preference');
    expect(checks({ ...result, drawing: e.drawing }, () => e.drawing)).not.toContain('preference');
  });
  it('find a change that the report misses and a false one', () => {
    const e = addition(), other = addition();
    e.drawing.items.find(b => b.id === 'b')!.w += 4;
    other.report.reroutedLinks.push({ id: 'a~b', cause: 'relaxed' });
    expect(checks(e)).toEqual(['report']);
    expect(checks(other)).toEqual(['report']);
  });
});
