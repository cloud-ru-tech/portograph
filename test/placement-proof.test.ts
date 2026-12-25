import { describe, expect, it } from 'vitest';
import { autoLayout, makeNetwork, parseInput, parseTopology, parseWithDiagnostics } from '../src/index.js';
import type { InputDocument, PlacementRelation } from '../src/index.js';
import { compilePlacement } from '../src/placement/compile.js';
import { provePlacement, solveHeights } from '../src/placement/heights.js';
import { measurePlacement } from '../src/placement/measure.js';
import type { Body, Scene } from '../src/auto/types.js';

/** A document from parents: `a: 'g'` is a node in g, `g: '^top'` a group in top, `g: '^'` a root group. */
function tree(shape: Record<string, string>, placement: PlacementRelation[]): InputDocument {
  const groups: InputDocument['groups'] = {}, nodes: InputDocument['nodes'] = {};
  for (const [id, at] of Object.entries(shape)) {
    if (at.startsWith('^')) groups[id] = at.length > 1 ? { parent: at.slice(1) } : {};
    else nodes[id] = { group: at, ports: [] };
  }
  return { portograf: 1, groups, nodes, links: [], placement };
}
const prove = (doc: InputDocument) => provePlacement(compilePlacement(doc)!);
const keys = (doc: InputDocument) => prove(doc).contradiction?.statements.map(s => s.key);
/** The sheet of the design document. */
const sheet = { west: '^', east: '^', rack: '^west', a: 'west', b: 'east', c: 'rack', d: 'east' };

describe('contradiction proof', () => {
  it('proves a direct cycle, a transitive row, a containment conflict and an expanded ancestor conflict', () => {
    expect(keys(tree({ a: '', b: '' }, [{ above: ['a', 'b'] }, { above: ['b', 'a'] }]))).toEqual(['above a b', 'above b a']);
    expect(keys(tree({ a: '', b: '', c: '' }, [{ sameRow: ['a', 'b'] }, { sameRow: ['c', 'b'] }, { above: ['c', 'a'] }])))
      .toEqual(['sameRow a b', 'sameRow b c', 'above c a']);
    expect(keys(tree(sheet, [{ sameRow: ['a', 'b'] }, { above: ['west', 'east'] }]))).toEqual(['sameRow a b', 'above west east']);
    expect(keys(tree(sheet, [{ above: ['a', 'west'] }, { above: ['c', 'a'] }]))).toEqual(['above a west', 'above c a']);
  });

  it('accepts pure equalities, an empty expansion and the example of the design', () => {
    expect(prove(tree({ a: '', b: '', c: '' }, [{ sameRow: ['a', 'b'] }, { sameRow: ['b', 'c'] }, { sameRow: ['a', 'c'] }])).contradiction).toBeUndefined();
    const alone = tree({ g: '^', a: 'g' }, [{ above: ['a', 'g'] }]);
    expect(compilePlacement(alone)!.statements[0]!.pairs).toEqual([]);
    expect(prove(alone).contradiction).toBeUndefined();
    expect(prove(tree(sheet, [{ sameRow: ['a', 'b'] }, { above: ['a', 'west'] }, { above: ['b', 'east'], strength: 'preferred' }])))
      .toEqual({ conflicts: [] });
  });

  it('finds the two-statement witness beside a longer conflict, in every order', () => {
    const shape = { a: '', b: '', c: '', x: '', y: '' };
    const placement: PlacementRelation[] = [
      { above: ['a', 'b'] }, { above: ['b', 'c'] }, { above: ['c', 'a'] }, { above: ['x', 'y'] }, { sameRow: ['y', 'x'] },
    ];
    for (const order of [placement, [...placement].reverse()])
      expect(new Set(keys(tree(shape, order)))).toEqual(new Set(['above x y', 'sameRow x y']));
  });

  it('charges a multi-node row and an expanded ancestor statement once', () => {
    const row = tree({ a: '', b: '', c: '', d: '' }, [{ sameRow: ['a', 'b', 'c', 'd'] }, { above: ['d', 'a'] }]);
    expect(keys(row)).toEqual(['sameRow a b c d', 'above d a']);
    // a stands above three siblings; one of them must stand above a.
    const wide = tree({ g: '^', a: 'g', x: 'g', y: 'g', z: 'g' }, [{ above: ['a', 'g'] }, { above: ['z', 'a'] }]);
    expect(compilePlacement(wide)!.statements.find(s => s.key === 'above a g')!.pairs).toHaveLength(3);
    expect(keys(wide)).toEqual(['above a g', 'above z a']);
  });

  it('names the statements, the expansions and the containment in the reader', () => {
    const source = (placement: string) => `groups: {west: {}, east: {}, rack: {parent: west}}
nodes: {a: {group: west}, b: {group: east}, c: {group: rack}, d: {group: east}}
placement:
${placement}`;
    const read = (placement: string) => parseWithDiagnostics(source(placement)).diagnostics;
    expect(read('  - {sameRow: [a, b]}\n  - {above: [a, west]}\n  - {above: [d, b], strength: preferred}\n  - {above: [west, east]}\n')).toEqual([{
      code: 'PLACEMENT_CONTRADICTION', severity: 'error', path: '$.placement[3]', line: 7, column: 5,
      message: '$.placement[0] sameRow [a, b] conflicts with $.placement[3] above [west, east]. west contains a. east contains b.',
    }]);
    expect(read('  - {above: [a, west]}\n  - {sameRow: [a, c, d]}\n')[0]!.message).toBe(
      '$.placement[0] above [a, west] conflicts with $.placement[1] sameRow [a, c, d]. above [a, west] puts a over rack. rack contains c. sameRow [a, c, d] joins c and a.');
    expect(read('  - {above: [west, east]}\n  - {sameRow: [c, d]}\n')[0]!.message).toContain('west contains c through rack');
  });

  it('warns once for a preference that contradicts a requirement, and keeps preferences that conflict only with each other', () => {
    const source = `nodes: {a: {}, b: {}, c: {}}
placement: [{above: [b, a], strength: preferred}, {sameRow: [a, b]}, {above: [a, c], strength: preferred}, {above: [c, a], strength: preferred}]`;
    const result = parseWithDiagnostics(source);
    expect(result.ok).toBe(true);
    expect(result.diagnostics).toEqual([expect.objectContaining({
      code: 'PLACEMENT_CONFLICT', severity: 'warning', path: '$.placement[0]',
      message: 'Preferred above [b, a] contradicts required $.placement[1] sameRow [a, b].',
    })]);
    expect(prove(parseTopology(source)).conflicts.map(c => c.statement.key)).toEqual(['above b a']);
  });

  it('refuses direct library input before a search, and leaves the proof out of the hand reader', () => {
    const doc = tree({ a: '', b: '' }, [{ above: ['a', 'b'] }, { above: ['b', 'a'] }]);
    expect(() => autoLayout(doc)).toThrow(expect.objectContaining({ code: 'PLACEMENT_CONTRADICTION' }));
    const hand = 'portograph: 3\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nplacement: [{above: [a, b]}, {above: [b, a]}]\n';
    expect(parseInput(hand).placement).toHaveLength(2);
    expect(() => parseTopology(hand)).toThrow(expect.objectContaining({ code: 'PLACEMENT_CONTRADICTION' }));
  });
});

/** Boxes with the solved heights: a node of height 2 round its centre, each item in a column of its own inside its parents. */
function solvedScene(doc: InputDocument): Scene | undefined {
  const compiled = compilePlacement(doc)!, heights = solveHeights(compiled);
  if (!heights) return;
  const net = makeNetwork(doc);
  const items = net.items.map((item): Body => {
    const box = item.kind === 'node'
      ? { y: heights.get('centre ' + item.id)! - 1, h: 2 }
      : { y: heights.get('top ' + item.id)!, h: heights.get('bottom ' + item.id)! - heights.get('top ' + item.id)! };
    return { ...item, x: 0, w: 1, ...box, titleBox: { x: 0, y: 0, w: 1, h: 1 } };
  });
  return { items, pins: [] };
}

describe('proof against boxes', () => {
  const shapes: Record<string, string>[] = [
    { a: '', b: '', c: '' },
    { g: '^', a: 'g', b: 'g', c: '' },
    { g: '^', h: '^g', a: 'h', b: 'g', c: '' },
    { g: '^', h: '^g', j: '^h', a: 'h', b: 'j', c: 'g' },
    { g: '^', h: '^', a: 'g', b: 'h', c: 'g', d: 'h' },
    { g: '^', e: '^g', a: 'g', b: '', c: 'g' },
  ];
  function statements(shape: Record<string, string>): PlacementRelation[] {
    const ids = Object.keys(shape), nodes = ids.filter(id => !shape[id]!.startsWith('^'));
    const list: PlacementRelation[] = ids.flatMap(a => ids.filter(b => b !== a).map((b): PlacementRelation => ({ above: [a, b] })));
    for (const [i, a] of nodes.entries()) for (const b of nodes.slice(i + 1)) list.push({ sameRow: [a, b] });
    if (nodes.length > 2) list.push({ sameRow: nodes.slice(0, 3) });
    return list;
  }

  it('gives boxes that measure as held, or a witness that fails alone while every proper subset passes', () => {
    let held = 0, failed = 0, chains = 0;
    for (const [s, shape] of shapes.entries()) {
      const all = statements(shape);
      // A fixed walk over sets of two to four statements.
      for (let i = 0; i < 400; i++) {
        const picked = [...new Set([i, i * 7 + 3, i * 13 + 5, ...(i % 3 ? [i * 29 + 11] : [])].map(n => n % all.length))].map(n => all[n]!);
        const doc = tree(shape, picked), { contradiction } = prove(doc);
        const scene = solvedScene(doc);
        if (!contradiction) {
          held++;
          for (const g of scene!.items) for (const b of scene!.items) if (b.parent === g.id) {
            expect(b.y, `${s}/${i}`).toBeGreaterThanOrEqual(g.y);
            expect(b.y + b.h, `${s}/${i}`).toBeLessThanOrEqual(g.y + g.h);
          }
          const { errors, records } = measurePlacement(compilePlacement(doc)!, scene!);
          expect(errors, `${s}/${i}`).toEqual([]);
          expect(records.filter(r => !r.held), `${s}/${i}`).toEqual([]);
          continue;
        }
        failed++;
        expect(scene).toBeUndefined();
        // The fewest edges keep each containment sentence on the one true path between its two items.
        for (const fact of contradiction.facts) {
          const [, outer, inner, through] = /^(\w+) contains (\w+?)(?: through (.*))?\.$/.exec(fact) ?? [];
          if (!outer) continue;
          const path: string[] = [];
          for (let up = shape[inner!]!.replace('^', ''); up !== outer; up = shape[up]!.replace('^', '')) path.unshift(up);
          expect(through ?? '', `${s}/${i}: ${fact}`).toBe(path.join(', '));
          chains++;
        }
        const witness = contradiction.statements.map(x => picked[x.index]!);
        expect(prove(tree(shape, witness)).contradiction, `${s}/${i}`).toBeDefined();
        for (const out of witness) {
          const rest = witness.filter(r => r !== out);
          if (rest.length) expect(prove(tree(shape, rest)).contradiction, `${s}/${i}`).toBeUndefined();
        }
      }
    }
    expect(held).toBeGreaterThan(300);
    expect(failed).toBeGreaterThan(300);
    expect(chains).toBeGreaterThan(100);
  });

  it('handles a deep valid tree without recursion', () => {
    const shape: Record<string, string> = { g0: '^' };
    for (let i = 1; i < 4000; i++) shape['g' + i] = '^g' + (i - 1);
    shape.a = 'g3999'; shape.b = '';
    expect(keys(tree(shape, [{ above: ['g0', 'b'] }, { sameRow: ['a', 'b'] }]))).toEqual(['above g0 b', 'sameRow a b']);
    expect(solveHeights(compilePlacement(tree(shape, [{ above: ['a', 'g0'] }, { above: ['g0', 'b'] }]))!)).toBeDefined();
  });
});
