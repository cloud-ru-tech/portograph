// Regression tests for the findings of the issue 02 cross-review (.scratch/portograf-v1/reviews/02-review.md).
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, computeGeometry, linkIds, parseInput, stringifyLayout } from '../src/index.js';
import type { InputDocument, ResolvedLayout } from '../src/index.js';

const fixture = (name: string) => readFileSync(new URL(`./fixtures/layout/${name}`, import.meta.url), 'utf8');
const example = (name: string) => readFileSync(new URL(`../docs/examples/layout/${name}`, import.meta.url), 'utf8');
const resolved = (input: InputDocument, text: string): ResolvedLayout => {
  const r = checkLayoutText(input, text);
  expect(r.errors).toEqual([]);
  return r.resolved!;
};

describe('B1: large numbers do not hang the check', () => {
  const ONE = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {n: {group: g}, m: {group: g}}\nlinks: [[n, m]]\n');
  it('a track above the limit is a cell syntax error', () => {
    for (const cell of ['9007199254740992 1', '1 1001', '1-99999999999999999999 1', '1001 1']) {
      const r = checkLayoutText(ONE, `layout: 1\nnodes: {n: ${cell}, m: 1 2}\nlinks: {n~m: E W}\n`);
      expect(r.errors.map(e => [e.code, e.path]), cell).toEqual([['cell-syntax', '$.nodes.n']]);
      expect(r.errors[0]!.message).toContain('1000');
    }
  });
  it('channels and positions above the limit are syntax errors', () => {
    for (const value of ['E W v9007199254740992', 'E W h1001', 'E9007199254740992 W', 'E W1001']) {
      const r = checkLayoutText(ONE, `layout: 1\nnodes: {n: 1 1, m: 1 2}\nlinks: {n~m: ${value}}\n`);
      expect(r.errors.map(e => e.code), value).toEqual(['link-syntax']);
    }
  });
  it('the largest spans are fast (no loop over cells)', () => {
    const r = checkLayoutText(ONE, 'layout: 1\nnodes: {n: 1-1000 1-1000, m: 500 500}\nlinks: {n~m: E W}\n');
    expect(r.errors.map(e => e.code)).toContain('cell-overlap');
  });
  it('a subprocess with the review input ends in time', () => {
    const script = `
      import { checkLayoutText, parseInput } from './dist/index.js';
      const input = parseInput('portograf: 1\\ngroups: {g: {}}\\nnodes: {n: {group: g}}\\nlinks: []\\n');
      const r = checkLayoutText(input, 'layout: 1\\nnodes: {n: 9007199254740992 1}\\nlinks: {}\\n');
      console.log(r.errors.map(e => e.code).join(','));`;
    const root = new URL('..', import.meta.url).pathname;
    const p = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: root, encoding: 'utf8', timeout: 5000 });
    expect(p.signal).toBeNull();
    expect(p.status,p.stderr).toBe(0);
    expect(p.stdout.trim()).toBe('cell-syntax');
  });
});

describe('S1: the canonical writer keeps every valid id', () => {
  const input = parseInput(`portograf: 1
groups: {"null": {}, "1e3": {}}
nodes:
  "01": {group: "null"}
  "true": {group: "null"}
  x: {group: "1e3"}
links:
  - ["01", "true", {id: "false"}]
  - ["true", x]
`);
  it('round-trips ids such as 01, true, null, false and 1e3 in all three sections', () => {
    const text = `layout: 1
nodes: {"01": 1 1, "true": 1 2, x: 1 4}
groups: {"1e3": 1 4-5}
links: {"false": E W, "true~x": E W h0 v3}
`;
    const first = resolved(input, text);
    const out = stringifyLayout(first);
    expect(out).toContain('"01": 1 1');
    expect(out).toContain('"true": 1 2');
    expect(out).toContain('"1e3": 1 4-5');
    expect(out).toContain('"false": E W');
    expect(resolved(input, out)).toEqual(first);
  });
  it('the parser reads an unquoted key as its text, as the input parser does', () => {
    expect(checkLayoutText(input, 'layout: 1\nnodes: {01: 1 1, true: 1 2, x: 1 4}\nlinks: {false: E W, true~x: auto}\n').errors).toEqual([]);
  });
});

describe('S3: default port order', () => {
  it('is a total order: parallel links use input order on both ends', () => {
    const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: [[a, b], [a, b]]\n');
    const r = resolved(input, 'layout: 1\nnodes: {a: 1 1, b: 1 2}\nlinks: {a~b: E W, a~b@2: E W}\n');
    expect(r.links.map(l => [l.route!.from.order, l.route!.to.order])).toEqual([[1, 1], [2, 2]]);
  });
  it('orders a fan-out by where each link goes, and keeps the numbers from the file', () => {
    const input = parseInput(`portograf: 1
groups: {g: {}}
nodes: {s: {group: g}, l1: {group: g}, l2: {group: g}, l3: {group: g}}
links: [[s, l3], [s, l1], [s, l2]]
`);
    const free = resolved(input, 'layout: 1\nnodes: {s: 1 1-3, l1: 2 1, l2: 2 2, l3: 2 3}\nlinks: {s~l3: S N, s~l1: S N, s~l2: S N}\n');
    expect(free.links.map(l => l.route!.from.order)).toEqual([3, 1, 2]);
    const fixed = resolved(input, 'layout: 1\nnodes: {s: 1 1-3, l1: 2 1, l2: 2 2, l3: 2 3}\nlinks: {s~l3: S1 N, s~l1: S N, s~l2: S N}\n');
    expect(fixed.links.map(l => l.route!.from.order)).toEqual([1, 2, 3]);
  });
  it('the next channel comes before the other end', () => {
    const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: g}}\nlinks: [[a, b], [a, c]]\n');
    // a~b leaves E to v1 and goes down to b; a~c leaves E, goes up to h0, then right. a~c is above a~b.
    const r = resolved(input, 'layout: 1\nnodes: {a: 2 1, b: 3 2, c: 1 3}\nlinks: {a~b: E N, a~c: E W h0 v2}\n');
    expect(r.links.map(l => l.route!.from.order)).toEqual([2, 1]);
  });
});

describe('S4: declaration order does not change the geometry', () => {
  const permute = (doc: InputDocument): InputDocument => ({
    ...doc,
    nodes: Object.fromEntries(Object.entries(doc.nodes).reverse()),
    groups: Object.fromEntries(Object.entries(doc.groups).reverse()),
  });
  const boxes = (input: InputDocument, text: string) => {
    const geo = computeGeometry(input, resolved(input, text));
    return {
      nodes: Object.fromEntries(geo.nodes.map(n => [n.id, n.box])),
      groups: Object.fromEntries(geo.groups.map(g => [g.id, g.box])),
      cols: geo.cols, rows: geo.rows, width: geo.width, height: geo.height,
    };
  };
  it('the review case: two equal spans', () => {
    const input = parseInput(`portograf: 1
groups: {g: {}}
nodes:
  a: {group: g, label: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX}
  b: {group: g, label: XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX}
links: []
`);
    const text = 'layout: 1\nnodes: {a: 1 1-2, b: 2 2-3}\nlinks: {}\n';
    expect(boxes(permute(input), text)).toEqual(boxes(input, text));
  });
  it('ntp with reversed node and group declarations', () => {
    const input = parseInput(fixture('ntp.yaml'));
    let text = example('ntp.partial.layout.yaml');
    const given = new Set([...text.matchAll(/^ {2}(\S+):/gm)].map(m => m[1]));
    for (const id of linkIds(input)) if (!given.has(id)) text += `  ${id}: auto\n`;
    expect(boxes(permute(input), text)).toEqual(boxes(input, text));
  });
});

describe('S5: auto does not hide an endpoint that is not drawn', () => {
  it('auto to a group without members and without a rectangle is an error', () => {
    const input = parseInput('portograf: 1\ngroups: {g: {}, e: {}}\nnodes: {a: {group: g}}\nlinks: [[a, e]]\n');
    const r = checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1}\nlinks: {a~e: auto}\n');
    expect(r.errors.map(e => [e.code, e.path])).toEqual([['group-empty', '$.links.a~e']]);
    expect(r.errors[0]!.message).not.toContain('auto');
    expect(checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1}\ngroups: {e: 1 3}\nlinks: {a~e: auto}\n').errors).toEqual([]);
  });
});

describe('N1: one canonical spelling', () => {
  const input = parseInput(`portograf: 1
groups: {g: {}}
nodes: {a: {group: g, ports: [p]}, b: {group: g}, c: {group: g}}
links: [[a.p, b], [a.p, c]]
`);
  const nodes = 'layout: 1\nnodes: {a: 1 1-2, b: 2 1, c: 2 2}\n';
  it('an end on a declared port is written P; the port list holds its side and order', () => {
    const texts = ['{a.p~b: P N, a.p~c: P N}', '{a.p~b: P N1, a.p~c: P N}']
      .map(links => stringifyLayout(resolved(input, `${nodes}ports: {a: S p}\nlinks: ${links}\n`)));
    expect(new Set(texts).size).toBe(1);
    expect(texts[0]).toContain('ports:\n  a: S p\n');
    expect(texts[0]).toContain('a.p~b: P N\n');
  });
  it('the order of the slots is written in the port list', () => {
    const two = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g, ports: [p, q]}, b: {group: g}}\nlinks: [[a.p, b], [a.q, b]]\n');
    const out = stringifyLayout(resolved(two, 'layout: 1\nnodes: {a: 1 1, b: 1 2}\nports: {a: E q p}\nlinks: {a.p~b: P N, a.q~b: P W}\n'));
    expect(out).toContain('ports:\n  a: E q p\n');
    expect(out).toContain('a.q~b: P W');
  });
  it('an explicit rectangle equal to the default frame is not written', () => {
    const out = stringifyLayout(resolved(input, `${nodes}groups: {g: 1-2 1-2}\nports: {a: S p}\nlinks: {a.p~b: P N, a.p~c: P N}\n`));
    expect(out).not.toContain('groups:');
  });
});
