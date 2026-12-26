import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkPicture, checkSheet, parseInput, routeLayout } from '../src/index.js';
import { renderSvg } from '../src/render/index.js';
import { renderMain } from '../src/render/cli.js';

// Regressions for cross-review 09 (.scratch/portograf-v1/reviews/09-review.md); fixtures from 09-out.
const path = (name: string) => fileURLToPath(new URL(`./fixtures/review-09/${name}`, import.meta.url));
const read = (name: string) => readFileSync(path(name), 'utf8');
async function routed(input: string, layout: string, text = read(`${input}.input.yaml`)) {
  const doc = parseInput(text), c = checkLayoutText(doc, read(`${layout}.layout.yaml`));
  expect(c.errors).toEqual([]);
  const r = await routeLayout(doc, c.resolved!);
  return { doc, c, r, sheet: await checkSheet(doc, read(`${layout}.layout.yaml`)) };
}
const points = (r: Awaited<ReturnType<typeof routed>>['r']) => Object.fromEntries(r.routes.links.map(l => [l.id, l.points]));
const alignDefect = (s: Awaited<ReturnType<typeof routed>>['sheet']) => s.defects.filter(d => d.code === 'port-align').map(d => ({ ids: [...d.ids].sort(), message: d.message }));

describe('B1: a slot in line with a bare end on another side with align', () => {
  it('the link ends where it is drawn: both ends at the even place of the bare end, as without align on the peer', async () => {
    const aligned = await routed('peer-align', 'peer-align'), plain = await routed('peer-align', 'peer-even');
    const [from, to] = [points(aligned.r)['sw.p~b']![0]!, points(aligned.r)['sw.p~b']!.at(-1)!];
    expect(from[1]).toBeCloseTo(to[1], 9);
    expect(points(aligned.r)).toEqual(points(plain.r));
    expect(aligned.sheet.defects).toEqual([]);
  });
});

describe('B2: the picture names each side of a bipartite bus truly', () => {
  it('two tap nodes on different sides with the same label: bus-name, in both partitions (no picture that hides the difference)', () => {
    for (const name of ['duplicate-label-ab', 'duplicate-label-ac']) {
      const c = checkLayoutText(parseInput(read(`${name}.input.yaml`)), read('duplicate-label-ab.layout.yaml'));
      expect(c.errors.map(e => e.code), name).toEqual(['bus-name']);
      expect(c.errors[0]!.ids).toEqual(expect.arrayContaining(['bar', 'b', 'c']));
      expect(c.errors[0]!.message).toContain('"leaf"');
    }
  });
  it('the same label on one side only is a true list', async () => {
    const text = read('duplicate-label-ab.input.yaml').replace('  d:\n    group: g\n', '  d:\n    group: g\n    label: x\n').replace('  a:\n    group: g\n', '  a:\n    group: g\n    label: x\n');
    // a and d now both show x, but a is on side {a, b} and d on {c, d}: still a conflict. Put the same label on b
    // instead (one side): the list names it.
    expect(checkLayoutText(parseInput(text), read('duplicate-label-ab.layout.yaml')).errors.map(e => e.code)).toEqual(['bus-name']);
    const one = read('duplicate-label-ab.input.yaml').replace('  c:\n    group: g\n    label: leaf\n', '  c:\n    group: g\n');
    const { r } = await routed('duplicate-label-ab', 'duplicate-label-ab', one.replace('  a:\n    group: g\n', '  a:\n    group: g\n    label: leaf\n'));
    expect(r.routes.buses![0]!.label).toBe('sync: each of leaf, leaf to each of 2');
  });
  it('a group label that a group of the other side also shows is not a side name', () => {
    const doc = parseInput(`portograf: 1
groups: {g1: {label: Site}, g2: {label: Site}, g3: {}}
nodes: {a1: {group: g1}, a2: {group: g1}, b1: {group: g2}, b2: {group: g3}}
links:
  - [a1, b1, {class: s}]
  - [a1, b2, {class: s}]
  - [a2, b1, {class: s}]
  - [a2, b2, {class: s}]
`);
    const c = checkLayoutText(doc, 'layout: 1\nnodes: {a1: 1 1, a2: 1 3, b1: 1 5, b2: 1 7}\nbuses:\n  bar: h1 S class s\nlinks: {}\n');
    expect(c.errors).toEqual([]);
    expect(c.resolved!.buses![0]!.label).toBe('s: each of a1, a2 to each of 2');
  });
});

describe('S1: near align targets do not depend on the link order', () => {
  it('two targets 1/3 px apart: one port-align in both orders, and the same places', async () => {
    const ab = await routed('near-ab', 'near-ab'), ba = await routed('near-ba', 'near-ba');
    expect(alignDefect(ab.sheet)).toHaveLength(1);
    expect(alignDefect(ab.sheet)).toEqual(alignDefect(ba.sheet));
    expect(ab.r.routes.ports).toEqual(ba.r.routes.ports);
  });
  it('three targets, the middle one first or an outer one first: the same report and places', async () => {
    const mid = await routed('first-middle', 'first-middle'), out = await routed('first-outer', 'first-outer');
    expect(alignDefect(mid.sheet)).toHaveLength(1);
    expect(alignDefect(mid.sheet)).toEqual(alignDefect(out.sheet));
    expect(mid.r.routes.ports).toEqual(out.r.routes.ports);
  });
  it('targets at the same place (within 0.01 px): no port-align, the slot and both ends in line, in both orders', async () => {
    const same = (name: string) => read(`${name}.input.yaml`).replace('    label: WWWiiii\n', '');
    for (const name of ['near-ab', 'near-ba']) {
      const { r, sheet } = await routed(name, name, same(name));
      expect(alignDefect(sheet), name).toEqual([]);
      for (const l of r.routes.links) expect(l.points[0]![0]).toBeCloseTo(l.points.at(-1)![0], 9);
    }
  });
});

describe('S2: a link between two perpendicular align sides is not a cycle', () => {
  it('the diagonal is valid and is the same as with align on one side only', async () => {
    const both = await routed('perpendicular-align', 'perpendicular-align'), plain = await routed('perpendicular-align', 'perpendicular-plain');
    expect(both.sheet.defects).toEqual([]);
    expect(points(both.r)).toEqual(points(plain.r));
  });
  it('two facing align slots are still the error', () => {
    const c = checkLayoutText(parseInput(read('align-both.input.yaml')), read('align-both.layout.yaml'));
    expect(c.errors.map(e => e.code)).toEqual(['port-align']);
  });
});

describe('S3: a side with align and no target keeps fixed even places', () => {
  it('fill does not move the bare end on that side', async () => {
    const { r, sheet } = await routed('align-idle-bare', 'align-idle-bare');
    const sw = r.geometry.nodes.find(n => n.id === 'sw')!.box;
    expect(r.routes.ports!.find(p => p.id === 'sw.idle#1')!.at[1]).toBeCloseTo(sw.y + sw.h / 3, 9);
    expect(r.routes.links[0]!.points[0]![1]).toBeCloseTo(sw.y + 2 * sw.h / 3, 9);
    expect(sheet.defects).toEqual([]);
  });
});

describe('S4: render --preview shows the even places of a failed alignment', () => {
  const out = mkdtempSync(join(tmpdir(), 'pg-preview-'));
  const run = async (name: string, preview: boolean) => {
    const file = join(out, `${name}-${preview}.svg`);
    const write = process.stderr.write;
    process.stderr.write = (() => true) as typeof process.stderr.write;
    try {
      const code = await renderMain(['render', path(`${name}.input.yaml`), '--layout', path(`${name}.layout.yaml`), '-o', file, ...(preview ? ['--preview'] : [])]);
      return { code, written: existsSync(file) };
    } finally { process.stderr.write = write; }
  };
  it('a router port-align and a layout-check port-align: no file without --preview; a file and exit 1 with it', async () => {
    try {
      for (const name of ['align-reverse', 'align-both']) {
        expect(await run(name, false), name).toEqual({ code: 1, written: false });
        expect(await run(name, true), name).toEqual({ code: 1, written: true });
      }
    } finally { rmSync(out, { recursive: true, force: true }); }
  });
  it('the layout-check preview draws both sides of the cycle without align', () => {
    const c = checkLayoutText(parseInput(read('align-both.input.yaml')), read('align-both.layout.yaml'));
    expect(c.resolved).toBeUndefined();
    expect(c.preview!.ports!.filter(s => s.align).map(s => `${s.owner.id} ${s.side}`)).toEqual([]);
  });
});

describe('S5: a multiline node label in a bus legend line', () => {
  it('the legend line is one line, inside the picture', async () => {
    const { doc, r } = await routed('multiline', 'multiline');
    const svg = renderSvg(doc, r.geometry, r.routes);
    const height = Number(/<svg[^>]* height="([\d.]+)"/.exec(svg)![1]);
    const line = /<tspan[^>]* y="([\d.]+)">sync 2 × 2: each of floor one core switch rack alpha, b to each of 2<\/tspan>/.exec(svg);
    expect(svg).toContain('each of floor one core switch rack alpha, b to each of 2');
    for (const y of [...svg.matchAll(/ y="([\d.]+)"/g)].map(m => Number(m[1]))) expect(y).toBeLessThanOrEqual(height);
    expect(Number(line![1])).toBeLessThan(height);
  });
});

describe('S6: the picture check sees a bus tap that stops short of the trunk', () => {
  it('a tap end 10 px off the trunk is a route-attachment defect', async () => {
    const fixture = (name: string) => readFileSync(new URL(`./fixtures/review-08/${name}`, import.meta.url), 'utf8');
    const doc = parseInput(fixture('bus-check.input.yaml')), c = checkLayoutText(doc, fixture('bus-check.layout.yaml'));
    const r = await routeLayout(doc, c.resolved!);
    expect(checkPicture(doc, c.resolved!, r).defects).toEqual([]);
    const tap = r.routes.buses![0]!.taps[1]!;
    tap.to = [tap.to[0], tap.to[1] - 10];
    const d = checkPicture(doc, c.resolved!, r).defects.filter(x => x.code === 'route-attachment');
    expect(d.map(x => x.ids)).toEqual([[r.routes.buses![0]!.id, tap.node]]);
    expect(d[0]!.message).toContain('not on the trunk');
  });
});
