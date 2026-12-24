import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  autoLayout, autoLayoutParallel, checkLayoutText, checkSheet, evaluate, importDrawio, makeNetwork, NoValidLayout, parse, parseInput, parseTopology,
  parseWithDiagnostics, renderDrawio, restoreFinalLayout, routeLayout, saveAutoLayout,
} from '../src/index.js';
import type { Drawing, InputDocument } from '../src/index.js';
import { digest } from '../src/auto/digest.js';
import { topologyDigest } from '../src/auto/topology.js';
import { engineWarning } from '../src/placement/engine.js';
import { canonicalStatements } from '../src/placement/statements.js';

const sheet = (name: string) => readFileSync(`goldens/synthetic/${name}.yaml`, 'utf8');
const rules = {
  member: sheet('a-member-above-its-group-stands-over-every-other-member'),
  row: sheet('two-nodes-of-different-groups-stand-on-one-row'),
  groups: sheet('a-group-stands-above-another-against-the-link-direction'),
  wish: sheet('a-preference-against-a-requirement-is-only-a-warning'),
};
/** Six nodes in a ring whose required order no ordinary placement draws. The proof finds no contradiction. */
const exhausted = `nodes: {a: {}, b: {}, c: {}, d: {}, e: {}, f: {}}
links: [[a, b], [b, c], [c, d], [d, e], [e, f], [f, a]]
placement: [{above: [a, d]}, {above: [d, b]}, {above: [b, e]}, {above: [e, c]}, {above: [c, f]}]
`;

/** The heights of an item with its terminals, read from the drawing without the measurement of the engine. */
function extent(d: Drawing, id: string) {
  const boxes = [d.items.find(b => b.id === id)!, ...d.pins.filter(p => p.owner === id)];
  return { top: Math.min(...boxes.map(b => b.y)), bottom: Math.max(...boxes.map(b => b.y + b.h)) };
}
const clears = (d: Drawing, upper: string, lower: string) => extent(d, lower).top - extent(d, upper).bottom >= -1e-5;
const middle = (d: Drawing, id: string) => { const b = d.items.find(x => x.id === id)!; return b.y + b.h / 2; };
const holds: Record<keyof typeof rules, (d: Drawing) => boolean> = {
  member: d => clears(d, 'gate', 'rack') && clears(d, 'gate', 'sink') && clears(d, 'rack', 'sink'),
  row: d => Math.abs(middle(d, 'a') - middle(d, 'b')) <= 0.5 && clears(d, 'a', 'c') && clears(d, 'b', 'd'),
  groups: d => clears(d, 'served', 'serving'),
  wish: d => clears(d, 'a', 'b'),
};

describe('search with relations', () => {
  it.each(Object.keys(rules) as (keyof typeof rules)[])('holds the requirements of %s in every candidate, in both modes and after replay', name => {
    const doc = parse(rules[name]);
    for (const fast of [false, true]) {
      const { recommended, alternatives, refused } = autoLayout(doc, { fast });
      for (const { drawing } of [recommended, ...alternatives]) expect(holds[name](drawing)).toBe(true);
      expect(refused.every(r => r.revision !== undefined || r.stage !== undefined)).toBe(true);
      const saved = saveAutoLayout(doc, recommended.drawing);
      expect(saveAutoLayout(doc, restoreFinalLayout(saved).drawing)).toBe(saved);
      // The ends keep the authored direction: a relation never exchanges them.
      expect(recommended.drawing.links.map(l => [l.from, l.to].map(p => recommended.drawing.pins.find(x => x.id === p)!.owner)).sort())
        .toEqual(doc.links.map(l => [l.from, l.to].map(e => 'node' in e ? e.node : e.group)).sort());
    }
  });

  it('does not depend on the order of the statements or of the row members', () => {
    for (const text of Object.values(rules)) {
      const doc = parse(text), first = autoLayout(doc).recommended.drawing;
      const placement = doc.placement!.map(r => 'sameRow' in r ? { ...r, sameRow: [...r.sameRow].reverse() } : r).reverse();
      expect(autoLayout({ ...doc, placement }).recommended.drawing).toEqual(first);
    }
  });

  it('names the relation, the stage and the measure on a refusal, and adds nothing to a sheet without relations', () => {
    const doc = parse(rules.groups), { refused } = autoLayout(doc);
    const missed = refused.find(r => r.errors.some(e => e.includes('PLACEMENT_VIOLATION')))!;
    expect(missed.stage).toBe('place');
    expect(missed.errors.join()).toMatch(/PLACEMENT_VIOLATION: \$\.placement\[0\] above \[served, serving\] failed\. Gap −\d+(\.\d+)? px/);
    const { placement: _placement, ...plain } = doc;
    const result = autoLayout(plain), empty = autoLayout({ ...plain, placement: [] });
    expect(JSON.stringify([result, makeNetwork(plain)])).not.toMatch(/"stage"|"relations"|"placement":|PLACEMENT/);
    expect(empty).toEqual(result);
  });

  it('takes a previous drawing of another topology as a reference only', () => {
    const doc = parse(rules.row), { placement: _placement, ...before } = doc;
    const previous = saveAutoLayout(before, autoLayout(before).recommended.drawing);
    const { recommended } = autoLayout(doc, { previous });
    expect(holds.row(recommended.drawing)).toBe(true);
  });

  it('lays out again after an edit that adds a member', () => {
    const doc = parse(rules.member), rack = doc.nodes.r1!;
    const edited: InputDocument = { ...doc, nodes: { ...doc.nodes, r3: rack }, links: [...doc.links, { from: { node: 'r3' }, to: { node: 'sink' } }] };
    const { drawing } = autoLayout(edited).recommended;
    expect(clears(drawing, 'gate', 'r3') && clears(drawing, 'r3', 'sink')).toBe(true);
    expect(evaluate(makeNetwork(edited), drawing).errors).toEqual([]);
  });
});

describe('engine option', () => {
  const required = parse(rules.groups);
  it('refuses a search without grid for a requirement, before any proposal', async () => {
    for (const engine of ['free', 'general'] as const) {
      const expected = expect.objectContaining({
        name: 'InputError', code: 'PLACEMENT_ENGINE', path: '$.placement',
        message: `$.placement: Required placement needs grid. Remove --engine ${engine} or use --engine grid.`,
      });
      expect(() => autoLayout(required, { engine })).toThrow(expected);
      await expect(autoLayoutParallel(required, { engine })).rejects.toThrow(expected);
    }
  });
  it('keeps the filter for preferences alone', () => {
    const wish: InputDocument = { ...required, placement: [{ above: ['served', 'serving'], strength: 'preferred' }] };
    expect(autoLayout(wish, { engine: 'free' }).recommended.engine).toBe('free');
    const warns = (doc: InputDocument, engine?: 'free' | 'grid') => engineWarning(canonicalStatements(doc), engine)?.code;
    expect([warns(wish, 'free'), warns(wish, 'grid'), warns(wish)]).toEqual(['PLACEMENT_FILTERED', undefined, undefined]);
    // A requirement gives the error alone, also beside a preference.
    expect(warns({ ...wish, placement: [...wish.placement!, { sameRow: ['a', 'b'] }] }, 'free')).toBeUndefined();
  });
});

describe('exhausted search', () => {
  it('names what it tried, the first failure and each requirement', () => {
    for (const fast of [false, true]) {
      let error: unknown;
      try { autoLayout(parse(exhausted), { fast }); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(NoValidLayout);
      const { message, code, refused } = error as NoValidLayout;
      expect(code).toBe('PLACEMENT_EXHAUSTED');
      expect(refused.length).toBeGreaterThan(0);
      const lines = message.split('\n'), [, tried, early, routed] = /^No valid drawing found\. Tried (\d+) proposals\. Refused before routing: (\d+)\. Routed, or placed with routes: (\d+)\./.exec(lines[0]!)!;
      // On this sheet every proposal fails once, so the refusals count the proposals too.
      expect(Number(tried)).toBe(refused.length);
      expect(lines[0]!.includes('the fast search and the full search')).toBe(fast);
      const placed = Number(early) + Number(routed);
      expect(Number(early)).toBeGreaterThan(0);
      expect(Number(tried)).toBeGreaterThanOrEqual(placed);
      expect(lines.filter(l => l.startsWith('Placement failed on ')).length).toBe(1);
      const required = lines.filter(l => l.startsWith('Required '));
      expect(required.map(l => /^Required (.*) held in/.exec(l)![1])).toEqual(['above [a, d]', 'above [b, e]', 'above [c, f]', 'above [d, b]', 'above [e, c]']);
      for (const line of required) {
        const [, held, of] = /held in (\d+) of (\d+) placements\.$/.exec(line)!;
        expect(Number(of)).toBe(placed);
        expect(Number(held)).toBeLessThanOrEqual(Number(of));
      }
    }
  });
  it('keeps the ordinary failure without a requirement', () => {
    expect(new NoValidLayout([{ engine: 'grid', variant: 1, errors: ['x'] }])).toMatchObject({ message: 'No valid local layout. grid/1: x', code: undefined });
  });
});

const dirs: string[] = [];
function scratch() { const dir = mkdtempSync(join(tmpdir(), 'pg-placement-')); dirs.push(dir); return dir; }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function cli(input: string, ...args: string[]) {
  const p = spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { input, encoding: 'utf8', timeout: 25000 });
  return { status: p.status, err: p.stderr, out: p.stdout };
}

describe('command line', () => {
  it('exits 2 for an input fault and 3 for an exhausted search, and writes nothing', () => {
    const out = join(scratch(), 'map.svg');
    const run = (text: string, ...flags: string[]) => {
      const r = cli(text, 'render', '-', '-o', out, '--diagnostics', 'json', ...flags);
      expect(existsSync(out)).toBe(false);
      return { status: r.status, error: r.err.trim().split('\n').map(l => JSON.parse(l)).find(e => e.severity === 'error') };
    };
    expect(run(rules.groups, '--engine', 'general')).toMatchObject({ status: 2, error: { code: 'PLACEMENT_ENGINE', path: '$.placement', message: 'Required placement needs grid. Remove --engine general or use --engine grid.' } });
    expect(run(rules.groups + '  - {above: [serving, served]}\n')).toMatchObject({ status: 2, error: { code: 'PLACEMENT_CONTRADICTION', line: 17 } });
    expect(run(exhausted)).toMatchObject({ status: 3, error: { code: 'PLACEMENT_EXHAUSTED' } });
  });

  it('maps a replay to its status, and gives the same layout in parallel', () => {
    const dir = scratch(), map = join(dir, 'map.yaml'), layout = join(dir, 'map.layout.json');
    writeFileSync(map, rules.groups);
    const saved = cli('', 'layout', map, '-o', layout);
    expect(saved.status, saved.err).toBe(0);
    expect(cli('', 'layout', map, '--parallel').out).toBe(readFileSync(layout, 'utf8'));
    expect(cli('', 'render', map, '--layout', layout, '-o', join(dir, 'map.svg')).status).toBe(0);
    // The lower frame moves up by itself: both digests are right, and the requirement fails.
    const file = JSON.parse(readFileSync(layout, 'utf8')), lone = parse('nodes: {a: {}, b: {}}\nplacement: [{above: [a, b]}]');
    const drawing = autoLayout(lone).recommended.drawing, broken = join(dir, 'broken.layout.json');
    for (const b of drawing.items) if (b.id === 'b') { const y = drawing.items.find(x => x.id === 'a')!.y; b.titleBox.y += y - b.y; b.y = y; b.x += 200; b.titleBox.x += 200; }
    drawing.canvas.w += 400;
    writeFileSync(broken, JSON.stringify({ ...file, document: lone, topology: topologyDigest(lone), drawing, geometry: digest(drawing) }));
    const refused = cli('', 'render', broken, '-o', join(dir, 'broken.svg'));
    expect(refused.err).toContain('PLACEMENT_VIOLATION at ' + broken + ': Invalid saved geometry: PLACEMENT_VIOLATION: $.placement[0] above [a, b] failed.');
    expect(refused.status).toBe(3);
    writeFileSync(map, rules.groups.replace('{above: [served, serving]}', '{above: [served, serving], strength: preferred}'));
    const changed = cli('', 'render', map, '--layout', layout, '-o', join(dir, 'other.svg'));
    expect(changed.status).toBe(2);
    expect(changed.err).toContain('PLACEMENT_MISMATCH at ' + map + ': Saved layout belongs to a different topology: $.placement[0].strength is required in the saved layout and preferred in the input. Run portograph layout again.');
  });

  it('warns once for a conflict, and names a filter that excludes grid', () => {
    const warnings = (text: string, ...flags: string[]) => {
      const r = cli(text, 'layout', '-', '--diagnostics', 'json', ...flags);
      expect(r.status, r.err).toBe(0);
      return r.err.trim().split('\n').map(l => JSON.parse(l)).filter(e => e.severity === 'warning').map(e => e.code);
    };
    expect(warnings(rules.wish)).toEqual(['PLACEMENT_CONFLICT']);
    const wish = rules.groups.replace('serving]}', 'serving], strength: preferred}');
    expect(warnings(wish, '--engine', 'general')).toEqual(['PLACEMENT_FILTERED']);
    expect(warnings(wish, '--engine', 'grid')).toEqual([]);
  });
});

describe('hand layout', () => {
  const input = `portograph: 3
groups: {g: {}}
nodes: {a: {group: g}, b: {group: g}}
links: [[a, b, {id: wire}]]
`;
  const related = input + 'placement: [{above: [b, a]}, {above: [a, b]}]\n';
  const layout = 'layout: 1\nnodes: {a: 1 1, b: 2 1}\nlinks: {wire: S N}\n';
  const line = 'warning placement-not-applied $.placement: Hand layout uses the supplied cells. Automatic placement was not applied.';

  it('keeps the supplied cells and reports the relations as not applied', async () => {
    const doc = parseInput(related), plain = parseInput(input);
    const check = checkLayoutText(doc, layout);
    expect(check.errors).toEqual([]);
    expect(check.warnings).toEqual([expect.objectContaining({ severity: 'warning', code: 'placement-not-applied', path: '$.placement' })]);
    expect(check.resolved).toEqual(checkLayoutText(plain, layout).resolved);
    const sheetCheck = await checkSheet(doc, layout), bare = await checkSheet(plain, layout);
    expect(sheetCheck.warnings).toHaveLength(1);
    expect({ ...sheetCheck, warnings: undefined }).toEqual({ ...bare, warnings: undefined });
    expect(Object.hasOwn(bare, 'warnings')).toBe(false);
    const routed = await routeLayout(doc, check.resolved!);
    const imported = await importDrawio(doc, renderDrawio(doc, routed.geometry, routed.routes, { layout }));
    expect(imported).toMatchObject({ reports: [], errors: [], warnings: [line] });
  });

  it('forwards one warning through every hand command and keeps its status', () => {
    const dir = scratch(), map = join(dir, 'map.yaml'), hand = join(dir, 'hand.yaml'), drawio = join(dir, 'map.drawio');
    writeFileSync(map, related); writeFileSync(hand, layout);
    const count = (r: { err: string; out: string }) => (r.err + r.out).split('\n').filter(l => l === line).length;
    for (const args of [
      ['check-layout', map, '--layout', hand], ['geometry', map, '--layout', hand], ['route', map, '--layout', hand],
      ['check', map, '--layout', hand], ['check', map, '--layout', hand, '--json'],
      ['render', map, '--layout', hand, '-o', drawio], ['render', map, '--layout', hand, '-o', join(dir, 'p.svg'), '--preview'],
      ['import-drawio', map, drawio, '-o', join(dir, 'back.yaml')],
    ]) {
      const r = cli('', ...args);
      expect(r.status, args.join(' ') + r.err).toBe(0);
      expect(count(r), args.join(' ')).toBe(1);
    }
  });
});

it('reads the relations of a saved sheet with the strict parser of the topology', () => {
  expect(parseTopology(rules.row).placement).toEqual(parseInput(rules.row).placement);
  expect(parseWithDiagnostics(rules.row).diagnostics).toEqual([]);
});
