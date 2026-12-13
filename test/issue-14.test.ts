import { describe, expect, it } from 'vitest';
import { checkLayoutText, computeGeometry, parseInput, parseLayout, parseLinkValue, routeLayout, stringifyLayout } from '../src/index.js';
import { renderDrawio } from '../src/render/drawio.js';
import { importDrawio } from '../src/drawio-import/index.js';
import type { Box, InputDocument, RouteResult } from '../src/index.js';

// Issue 14: size words on nodes (height=, width=), edge words on groups (N= E= S= W=), and the link word inline.

const input = (groups: string, nodes: string, links: string[] = []) =>
  parseInput(`portograf: 1\ngroups: {${groups}}\nnodes:\n${nodes}\nlinks:\n${links.length ? links.map(l => `  - ${l}`).join('\n') : '  []'}\n`);
const flat = (ids: string[], extra: Record<string, string> = {}) =>
  ids.map(id => `  ${id}: {group: g${extra[id] ? `, ${extra[id]}` : ''}}`).join('\n');
const codes = (doc: InputDocument, layout: string) => checkLayoutText(doc, layout).errors.map(e => e.code);
const resolved = (doc: InputDocument, layout: string) => {
  const c = checkLayoutText(doc, layout);
  expect(c.errors).toEqual([]);
  return c.resolved!;
};
const nodeBox = (doc: InputDocument, layout: string, id: string): Box => computeGeometry(doc, resolved(doc, layout)).nodes.find(n => n.id === id)!.box;
const groupBox = (doc: InputDocument, layout: string, id: string): Box => computeGeometry(doc, resolved(doc, layout)).groups.find(g => g.id === id)!.box;
async function route(doc: InputDocument, layout: string): Promise<RouteResult> {
  return routeLayout(doc, resolved(doc, layout));
}
const points = (r: RouteResult, id: string) => r.routes.links.find(l => l.id === id)!.points;

describe('size words: height= and width= on a node', () => {
  const doc = input('g: {}', flat(['a', 'b', 'c'], { b: 'label: "two\\nlines\\nhigh"', c: 'label: a much longer label text' }));

  it('parses, joins sets, and writes the canonical form (first member in input order has no word)', () => {
    const r = resolved(doc, 'layout: 1\nnodes:\n  a: 1 1\n  b: 1 2 height=c\n  c: 1 3 height=a width=b\nlinks: {}\n');
    const text = stringifyLayout(r);
    expect(text).toContain('  a: 1 1\n');
    expect(text).toContain('  b: 1 2 height=a\n');
    expect(text).toContain('  c: 1 3 height=a width=b\n');
    expect(stringifyLayout(resolved(doc, text))).toBe(text);
  });

  it('gives each node of a set the largest content size; the other axis keeps its size', () => {
    const plain = 'layout: 1\nnodes:\n  a: 1 1\n  b: 1 2\n  c: 1 3\nlinks: {}\n';
    const before = { a: nodeBox(doc, plain, 'a'), b: nodeBox(doc, plain, 'b') };
    expect(before.b.h).toBeGreaterThan(before.a.h);
    const same = 'layout: 1\nnodes:\n  a: 1 1 height=b\n  b: 1 2\n  c: 1 3\nlinks: {}\n';
    const a = nodeBox(doc, same, 'a'), b = nodeBox(doc, same, 'b');
    expect(a.h).toBe(b.h);
    expect(b.h).toBe(before.b.h);
    expect(a.w).toBe(before.a.w);
    const wide = 'layout: 1\nnodes:\n  a: 1 1 width=c\n  b: 1 2\n  c: 1 3\nlinks: {}\n';
    expect(nodeBox(doc, wide, 'a').w).toBe(nodeBox(doc, wide, 'c').w);
    expect(nodeBox(doc, wide, 'a').w).toBeGreaterThan(before.a.w);
  });

  it('a node in another row: the box is centred in its cell, the track grows', () => {
    const layout = 'layout: 1\nnodes:\n  a: 2 1 height=b\n  b: 1 2\n  c: 1 3\nlinks: {}\n';
    const g = computeGeometry(doc, resolved(doc, layout));
    const a = g.nodes.find(n => n.id === 'a')!.box, row = g.rows[1]!;
    expect(a.h).toBe(g.nodes.find(n => n.id === 'b')!.box.h);
    expect(row.size).toBeGreaterThanOrEqual(a.h);
    expect(a.y + a.h / 2).toBeCloseTo(row.start + row.size / 2);
  });

  it('node-size: an unknown node, the node itself, a word two times, fill on the same axis', () => {
    for (const [nodes, part] of [
      ['a: 1 1 height=x\n  b: 1 2\n  c: 1 3', 'x is not a node'],
      ['a: 1 1 height=a\n  b: 1 2\n  c: 1 3', 'itself'],
      ['a: 1 1-2 fill height=b\n  b: 2 2\n  c: 1 3', ''],
      ['a: 1 1-2 fill width=b\n  b: 2 2\n  c: 1 3', 'fill'],
      ['a: 1-2 1 fill\n  b: 1 2 height=a\n  c: 1 3', 'fill'],
    ] as const) {
      const c = checkLayoutText(doc, `layout: 1\nnodes:\n  ${nodes}\nlinks: {}\n`);
      if (part === '') { expect(c.errors).toEqual([]); continue; } // fill over columns does not set the height
      expect(c.errors.map(e => e.code)).toEqual(['node-size']);
      expect(c.errors[0]!.message).toContain(part);
    }
    expect(parseLayout('layout: 1\nnodes:\n  a: 1 1 height=b height=c\nlinks: {}\n').issues.map(i => i.code)).toEqual(['cell-syntax']);
    expect(parseLayout('layout: 1\nnodes:\n  a: 1 1 tall\nlinks: {}\n').issues.map(i => i.code)).toEqual(['cell-syntax']);
  });
});

describe('edge words: N= E= S= W= on a group', () => {
  // core over west; west holds hall and lab, whose frames touch the W and E edges of west.
  const doc = input('core: {}, west: {}, hall: {parent: west}, lab: {parent: west}, top: {}',
    '  c1: {group: core}\n  c2: {group: core}\n  h1: {group: hall}\n  l1: {group: lab}\n  t1: {group: top}');
  const cells = '  c1: 2 1\n  c2: 2 2\n  h1: 3 1\n  l1: 3 2\n  t1: 1 1';

  it('puts the frame lines of the set at the outer line: one width', () => {
    const plain = `layout: 1\nnodes:\n${cells}\nlinks: {}\n`;
    const a = groupBox(doc, plain, 'core'), b = groupBox(doc, plain, 'west');
    expect(a.x).toBeGreaterThan(b.x);
    const same = `layout: 1\nnodes:\n${cells}\ngroups:\n  core: W=west E=west\nlinks: {}\n`;
    const c = groupBox(doc, same, 'core'), w = groupBox(doc, same, 'west');
    expect(c.x).toBe(w.x);
    expect(c.w).toBe(w.w);
    expect(w).toEqual(b);
    // One edge only: the other edge keeps its line.
    const one = groupBox(doc, `layout: 1\nnodes:\n${cells}\ngroups:\n  core: W=west\nlinks: {}\n`, 'core');
    expect(one.x).toBe(w.x);
    expect(one.x + one.w).toBe(a.x + a.w);
  });

  it('parses after a rectangle and an anchor, and writes the canonical form', () => {
    const text = stringifyLayout(resolved(doc, `layout: 1\nnodes:\n${cells}\ngroups:\n  west: E=core W=core\n  core: bottom right\nlinks: {}\n`));
    expect(text).toContain('  core: bottom right\n');
    expect(text).toContain('  west: E=core W=core\n');
    expect(stringifyLayout(resolved(doc, text))).toBe(text);
    const both = stringifyLayout(resolved(doc, `layout: 1\nnodes:\n${cells}\ngroups:\n  core: 2 1-2 top centre W=west\nlinks: {}\n`));
    expect(both).toContain('  core: top centre\n  west: W=core\n'); // the first group of the set (input order) has no word
  });

  it('a parent of a raised group goes out with it', () => {
    const nested = input('p: {}, core: {parent: p}, west: {}, hall: {parent: west}',
      '  c1: {group: core}\n  h1: {group: hall}');
    const layout = 'layout: 1\nnodes:\n  c1: 1 1\n  h1: 2 1\ngroups:\n  core: W=west\nlinks: {}\n';
    const g = computeGeometry(nested, resolved(nested, layout));
    const p = g.groups.find(x => x.id === 'p')!.box, core = g.groups.find(x => x.id === 'core')!.box, west = g.groups.find(x => x.id === 'west')!.box;
    expect(core.x).toBe(west.x);
    expect(p.x).toBeLessThan(core.x);
  });

  it('group-edge: unknown, itself, two channels, an ancestor, a side two times', () => {
    for (const [groups, part] of [
      ['core: W=nope', 'nope is not a drawn group'],
      ['core: W=core', 'itself'],
      ['core: N=west', 'h1'],
      ['hall: W=west', 'ancestor'],
    ] as const) {
      const c = checkLayoutText(doc, `layout: 1\nnodes:\n${cells}\ngroups:\n  ${groups}\nlinks: {}\n`);
      expect(c.errors.map(e => e.code)).toEqual(['group-edge']);
      expect(c.errors[0]!.message).toContain(part);
    }
    expect(parseLayout(`layout: 1\nnodes:\n${cells}\ngroups:\n  core: W=west W=top\nlinks: {}\n`).issues.map(i => i.code)).toEqual(['group-title']);
    expect(parseLayout(`layout: 1\nnodes:\n${cells}\ngroups:\n  core: W=west top left\nlinks: {}\n`).issues.map(i => i.code)).toEqual(['group-title']);
  });
});

describe('review 19: a conflicting edge set names the authored entries of its channel', () => {
  it('names groups.c and groups.d, not a parent without an entry or a valid set in another channel', () => {
    const doc = input('p: {}, c: {parent: p}, q: {}, d: {parent: q}, z: {}, zz: {}',
      '  c1: {group: c}\n  d1: {group: d}\n  z1: {group: z}\n  zz1: {group: zz}');
    const c = checkLayoutText(doc, 'layout: 1\nnodes:\n  c1: 1 1\n  d1: 1 3\n  z1: 2 1\n  zz1: 2 3\ngroups:\n  c: N=q\n  d: N=p\n  z: N=zz\nlinks: {}\n');
    expect(c.errors.map(e => e.code)).toEqual(['group-edge']);
    const e = c.errors[0]!;
    expect(e.path).toBe('$.groups.c');
    expect(e.message).toContain('groups.c (N=q)');
    expect(e.message).toContain('groups.d (N=p)');
    expect(e.message).toContain('h0');
    expect(e.message).not.toContain('groups.z');
    expect(new Set(e.ids)).toEqual(new Set(['c', 'q', 'd', 'p']));
  });
});

describe('inline link', () => {
  // Two bars: f (columns 1-6) above r (columns 4-5). The even place of the f end is not over the centre of r.
  const doc = input('g: {}', flat(['f', 'r', 'x', 'y']), ['[f, r]', '[f, x]', '[f, y]']);
  const cells = '  f: 1 1-6 fill\n  r: 3 4-5 fill\n  x: 3 1\n  y: 3 6';

  it('parses, writes back, and rejects channels with inline', () => {
    expect(parseLinkValue('S N inline')).toEqual({ from: { side: 'S' }, to: { side: 'N' }, via: [], direct: true, inline: true });
    expect(parseLinkValue('S2 N inline @0.3')).toMatchObject({ inline: true, labelPosition: 0.3 });
    for (const bad of ['S N inline v2', 'S N direct inline', 'inline S N']) expect(parseLinkValue(bad)).toHaveProperty('error');
    const text = stringifyLayout(resolved(doc, `layout: 1\nnodes:\n${cells}\nlinks: {f~r: S N inline, f~x: S N direct, f~y: S N direct}\n`));
    expect(text).toContain('f~r: S N inline\n');
    expect(stringifyLayout(resolved(doc, text))).toBe(text);
  });

  it('draws one line at the place of the end on the shorter side', async () => {
    const direct = await route(doc, `layout: 1\nnodes:\n${cells}\nlinks: {f~r: S N direct, f~x: S N direct, f~y: S N direct}\n`);
    expect(direct.errors).toEqual([]);
    const [p, q] = points(direct, 'f~r');
    expect(Math.abs(p![0] - q![0])).toBeGreaterThan(1); // the gap: a diagonal
    const r = await route(doc, `layout: 1\nnodes:\n${cells}\nlinks: {f~r: S N inline, f~x: S N direct, f~y: S N direct}\n`);
    expect(r.errors).toEqual([]);
    const [a, b] = points(r, 'f~r');
    const rb = r.geometry.nodes.find(n => n.id === 'r')!.box;
    expect(a![0]).toBeCloseTo(b![0], 6);
    expect(b![0]).toBeCloseTo(rb.x + rb.w / 2, 6); // r has one point on N: its even place is the centre
    expect(r.routes.links.find(l => l.id === 'f~r')!.direct).toBe(true);
  });

  it('on a tie of side lengths the to end moves; a slot of a port list never moves', async () => {
    // The slot side is the longer side, so without the slot rule the end on b would stay.
    const two = input('g: {}', flat(['a', 'b'], { a: 'ports: [p1, p2]' }), ['[a.p1, b]']);
    const layout = 'layout: 1\nnodes:\n  a: 1 1-4 fill\n  b: 3 1-2 fill\nports:\n  a: S p1 p2\nlinks: {a.p1~b: P N inline}\n';
    const r = await route(two, layout);
    expect(r.errors).toEqual([]);
    const [p, q] = points(r, 'a.p1~b');
    const slot = r.routes.ports!.find(x => x.id === 'a.p1#1')!;
    expect(p).toEqual(slot.at);
    expect(q![0]).toBeCloseTo(p![0], 6);
    const tie = input('g: {}', flat(['a', 'b', 'z']), ['[a, b]', '[a, z]']);
    const t = await route(tie, 'layout: 1\nnodes:\n  a: 1 1-3 fill\n  b: 3 1-3 fill\n  z: 2 4\nlinks: {a~b: S N inline, a~z: S W}\n');
    expect(t.errors).toEqual([]);
    const a = t.geometry.nodes.find(n => n.id === 'a')!.box;
    const [m, n] = points(t, 'a~b');
    expect(m![0]).toBeCloseTo(a.x + a.w / 3, 6); // the from end keeps its even place (1 of 2)
    expect(n![0]).toBeCloseTo(m![0], 6);
  });

  it('link-inline in the layout check: sides, facing, overlap, group end', () => {
    const lay = (links: string) => `layout: 1\nnodes:\n${cells}\nlinks: {${links}, f~x: S N direct, f~y: S N direct}\n`;
    for (const [links, part] of [
      ['f~r: S W inline', 'opposite'],
      ['f~r: N S inline', 'face'],
    ] as const) {
      const c = checkLayoutText(doc, lay(links));
      expect(c.errors.map(e => e.code)).toEqual(['link-inline']);
      expect(c.errors[0]!.message).toContain(part);
    }
    const apart = checkLayoutText(doc, `layout: 1\nnodes:\n  f: 1 1-2 fill\n  r: 3 4-5 fill\n  x: 3 1\n  y: 3 6\nlinks: {f~r: S N inline, f~x: S N direct, f~y: S N direct}\n`);
    expect(apart.errors.map(e => e.code)).toEqual(['link-inline']);
    expect(apart.errors[0]!.message).toContain('share');
    const grp = input('g: {}, h: {}', '  a: {group: g}\n  b: {group: h}', ['[a, h]']);
    expect(codes(grp, 'layout: 1\nnodes: {a: 1 1, b: 3 1}\nlinks: {a~h: S N inline}\n')).toEqual(['link-inline']);
  });

  it('link-inline from the router: the place breaks the order of the side, and a position number corrects it', async () => {
    // f S has three points: x (left), r (middle), y (right). With r first in order, its place is right of x.
    const bad = await route(doc, `layout: 1\nnodes:\n${cells}\nlinks: {f~r: S1 N inline, f~x: S N direct, f~y: S N direct}\n`);
    expect(bad.errors.map(e => e.code)).toEqual(['link-inline']);
    expect(bad.errors[0]!.message).toContain('f~x');
    const good = await route(doc, `layout: 1\nnodes:\n${cells}\nlinks: {f~r: S2 N inline, f~x: S N direct, f~y: S N direct}\n`);
    expect(good.errors).toEqual([]);
  });
});

describe('drawio round trip with the new words', () => {
  it('an export without an edit imports the same layout and no report', async () => {
    const doc = input('core: {}, west: {}, hall: {parent: west}, lab: {parent: west}',
      '  c1: {group: core}\n  c2: {group: core, label: "two\\nlines"}\n  h1: {group: hall}\n  l1: {group: lab}\n  f: {group: west}\n  r: {group: west}',
      ['[c1, h1]', '[f, r]']);
    const text = stringifyLayout(resolved(doc, 'layout: 1\nnodes:\n  c1: 1 1 height=c2\n  c2: 1 2\n  h1: 2 1\n  l1: 2 2\n  f: 3 1-2 fill\n  r: 5 2\ngroups:\n  core: W=west E=west\nlinks: {c1~h1: S N, f~r: S N inline}\n'));
    const c = checkLayoutText(doc, text);
    const routed = await routeLayout(doc, c.resolved!);
    expect(routed.errors).toEqual([]);
    const xml = renderDrawio(doc, routed.geometry, routed.routes, { layout: text, legend: true });
    const result = await importDrawio(doc, xml);
    expect(result.errors).toEqual([]);
    expect(result.reports).toEqual([]);
    expect(result.layout).toBe(text);
  });
});
