import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import * as browser from '../src/browser.js';
import { autoLayout, parse, placementReport, restoreFinalLayout, saveAutoLayout, score } from '../src/index.js';
import type { InputDocument, PlacementOutcome } from '../src/index.js';
import { makeNetwork } from '../src/auto/index.js';
import { renderMain } from '../src/render/cli.js';
import { outcomeEvents, placementOutcomes } from '../src/placement/report.js';
import type { Body, Scene, Terminal } from '../src/auto/types.js';

/** The last step before the report may move a node, to show which drawing the report reads. */
const late = vi.hoisted(() => ({ lift: 0 }));
vi.mock('../src/auto/end-exit.js', async original => {
  const real = await original<typeof import('../src/auto/end-exit.js')>();
  return { ...real, correctEndExits: (...args: Parameters<typeof real.correctEndExits>) => {
    const result = real.correctEndExits(...args), { drawing } = result.candidate;
    if (!late.lift) return result;
    return { ...result, candidate: { ...result.candidate, drawing: { ...drawing, items: drawing.items.map(b => b.id === 'a' ? { ...b, y: b.y - late.lift } : b), pins: drawing.pins.map(p => p.owner === 'a' ? { ...p, y: p.y - late.lift } : p) } } };
  } };
});
afterEach(() => { late.lift = 0; });

const doc = parse(`groups: {g: {}, lone: {}}
nodes: {a: {}, b: {}, c: {}, e: {}, m: {group: g}, n: {group: g}, only: {group: lone}}
placement:
  - {above: [a, b]}
  - {sameRow: [c, b, e], strength: preferred}
  - {above: [m, g], strength: preferred}
  - {above: [only, lone]}
  - {above: [b, a], strength: preferred}
  - {above: [c, g], strength: preferred}
  - {sameRow: [m, n], strength: preferred}`);
const body = (id: string, y: number, h = 40) => ({ id, x: 0, y, w: 60, h }) as Body;
const scene: Scene = { items: [body('a', 0), body('b', 60), body('c', 18), body('e', 0), body('g', 100, 200), body('m', 110), body('n', 186), body('lone', 0, 90), body('only', 20)], pins: [] };
const outcomes = placementOutcomes(makeNetwork(doc).relations!, scene);
const plain = { held: true, strength: 'preferred' };

describe('the report of one drawing', () => {
  it('has one record for each statement in canonical order, with the measure and its limiting items', () => {
    expect(outcomes).toEqual([
      { path: '$.placement[0]', operator: 'above', ids: ['a', 'b'], strength: 'required', held: true, gap: 20, limiting: ['a', 'b'] },
      { path: '$.placement[4]', operator: 'above', ids: ['b', 'a'], strength: 'preferred', held: false, gap: -100, limiting: ['b', 'a'],
        conflict: { statements: [{ path: '$.placement[0]', operator: 'above', ids: ['a', 'b'] }], facts: [] } },
      { ...plain, path: '$.placement[5]', operator: 'above', ids: ['c', 'g'], gap: 42, limiting: ['c', 'g'] },
      { ...plain, path: '$.placement[2]', operator: 'above', ids: ['m', 'g'], gap: 36, limiting: ['m', 'n'] },
      { ...plain, path: '$.placement[3]', operator: 'above', ids: ['only', 'lone'], strength: 'required' },
      { ...plain, path: '$.placement[1]', operator: 'sameRow', ids: ['b', 'c', 'e'], held: false, range: 60, limiting: ['e', 'b'] },
      { ...plain, path: '$.placement[6]', operator: 'sameRow', ids: ['m', 'n'], held: false, range: 76, limiting: ['m', 'n'] },
    ]);
  });

  it('gives one event for each statement: a miss, a conflict or information', () => {
    expect(outcomeEvents(outcomes).map(e => [e.severity, e.code, e.path, e.message])).toEqual([
      ['info', 'PLACEMENT_HELD', '$.placement[0]', 'Required above [a, b] holds. Minimum gap 20 px.'],
      ['warning', 'PLACEMENT_CONFLICT', '$.placement[4]', 'Preferred above [b, a] contradicts required $.placement[0] above [a, b].'],
      ['info', 'PLACEMENT_HELD', '$.placement[5]', 'Preferred above [c, g] holds. Minimum gap 42 px.'],
      ['info', 'PLACEMENT_HELD', '$.placement[2]', 'Preferred above [m, g] holds. Minimum gap 36 px to n.'],
      ['info', 'PLACEMENT_HELD', '$.placement[3]', 'Required above [only, lone] holds. No other member to compare.'],
      ['warning', 'PLACEMENT_MISSED', '$.placement[1]', 'Preferred sameRow [b, c, e] missed. Centre range 60 px between e and b.'],
      ['warning', 'PLACEMENT_MISSED', '$.placement[6]', 'Preferred sameRow [m, n] missed. Centre range 76 px.'],
    ]);
    const below = { ...outcomes[3]!, held: false, gap: -3 } as PlacementOutcome;
    expect(outcomeEvents([below])[0]).toMatchObject({ code: 'PLACEMENT_MISSED', message: 'Preferred above [m, g] missed. Minimum gap −3 px to n.' });
    // Two required rows with a common node have one range, and it can lie outside a statement.
    const joined: PlacementOutcome = { path: '$.placement[0]', operator: 'sameRow', ids: ['a', 'b'], strength: 'required', held: true, range: 0.4, limiting: ['a', 'd'] };
    expect(outcomeEvents([joined])[0]!.message).toBe('Required sameRow [a, b] holds. Centre range 0.4 px between a and d.');
  });

  it('names a conflict in the same order for each authored order', () => {
    const wall = ['{above: [c, g]}', '{sameRow: [a, p, b]}', '{above: [b, c]}', '{above: [m, a], strength: preferred}'];
    const conflict = (list: string[]) => {
      const text = `groups: {g: {}, h: {parent: g}}\nnodes: {a: {}, b: {}, c: {}, p: {}, m: {group: h}}\nplacement: [${list.join(', ')}]`, compiled = makeNetwork(parse(text)).relations!;
      const { statements, facts } = placementOutcomes(compiled, { items: ['a', 'b', 'c', 'p', 'm', 'g', 'h'].map(id => body(id, 0)), pins: [] }).find(p => p.conflict)!.conflict!;
      return { statements: statements.map(({ operator, ids }) => [operator, ...ids].join(' ')), facts };
    };
    expect(conflict(wall)).toEqual({ statements: ['above b c', 'above c g', 'sameRow a b p'], facts: ['g contains m through h.', 'sameRow [a, b, p] joins a and b.'] });
    expect(conflict([...wall].reverse())).toEqual(conflict(wall));
  });

  it('measures the terminals too', () => {
    const lone = parse('nodes: {a: {ports: [p]}, b: {}}\nlinks: [[a.p, b]]\nplacement: [{above: [a, b], strength: preferred}]'), net = makeNetwork(lone);
    const pins = net.pins.map(p => ({ ...p, side: 'S', x: 0, y: p.owner === 'a' ? 45 : 60, w: 8, h: 10 }) as Terminal);
    expect(placementOutcomes(net.relations!, { items: [body('a', 0), body('b', 50)], pins })[0]).toMatchObject({ held: false, gap: -5 });
  });
});

const sheet = `nodes: {a: {}, b: {}, c: {}, d: {}}
links: [[a, b], [b, c], [c, d]]
placement: [{above: [a, b]}, {above: [b, c], strength: preferred}, {sameRow: [b, c], strength: preferred}, {above: [b, a], strength: preferred}]
`;

describe('the report of a search', () => {
  it('reads the final recommended drawing, after the last step that can change it', () => {
    const before = autoLayout(parse(sheet), { fast: true }).placement![0]!;
    late.lift = 7;
    const { recommended, placement } = autoLayout(parse(sheet), { fast: true });
    expect(placement![0]).toEqual({ ...before, gap: before.gap! + 7 });
    expect(placement).toEqual(placementReport(parse(sheet), recommended.drawing));
  });

  it('is the same on score, on replay and in the browser build', () => {
    const input = parse(sheet), result = autoLayout(input), { drawing } = result.recommended, report = result.placement!;
    expect(report.map(p => p.held).filter(Boolean)).toHaveLength(2);
    expect(score({ document: input, drawing }).placement).toEqual(report);
    expect(score(restoreFinalLayout(saveAutoLayout(input, drawing))).placement).toEqual(report);
    expect(browser.placementReport(input, drawing)).toEqual(report);
    expect(browser.autoLayout(input).placement).toEqual(report);
    // The drawing and its saved file hold no part of it.
    expect(JSON.stringify(drawing)).not.toContain('placement');
  });

  it('leaves no trace in the result of a sheet without relations', () => {
    const { placement: _placement, ...bare } = parse(sheet), names = new Set<string>();
    const walk = (value: unknown) => { if (value && typeof value === 'object') for (const [key, inner] of Object.entries(value)) { names.add(key); walk(inner); } };
    for (const fast of [true, false]) walk(autoLayout(bare as InputDocument, { fast }));
    // The placement trial is an older pass; it has no part in the relations.
    expect([...names].filter(name => /prefer|placement/i.test(name)).sort()).toEqual(['placementTrial', 'placements']);
  });

  it('is absent without relations', () => {
    const { placement: _placement, ...bare } = parse(sheet), result = autoLayout(bare as InputDocument, { fast: true });
    expect(Object.hasOwn(result, 'placement')).toBe(false);
    expect(Object.hasOwn(score({ document: bare, drawing: result.recommended.drawing }), 'placement')).toBe(false);
    expect(placementReport(bare, result.recommended.drawing)).toEqual([]);
  });
});

const dirs: string[] = [];
function scratch() { const dir = mkdtempSync(join(tmpdir(), 'pg-report-')); dirs.push(dir); return dir; }
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function cli(input: string, ...args: string[]) {
  const p = spawnSync(process.execPath, ['bin/portograph.mjs', ...args], { input, encoding: 'utf8', timeout: 25000 });
  expect(p.status, p.stderr).toBe(0);
  return p.stderr.trim().split('\n').filter(Boolean);
}
const json = (lines: string[]) => lines.map(l => JSON.parse(l));

describe('the report on the command line', () => {
  it('names only misses and conflicts in text, once each, on a layout and on both replays', async () => {
    const dir = scratch(), map = join(dir, 'map.yaml'), svg = join(dir, 'map.svg'), saved = join(dir, 'map.layout.json');
    writeFileSync(map, sheet);
    const codes = (lines: string[]) => lines.flatMap(l => l.match(/PLACEMENT_\w+/) ?? []).sort();
    const first = cli('', 'render', map, '-o', svg);
    expect(codes(first)).toEqual(['PLACEMENT_CONFLICT', 'PLACEMENT_MISSED']);
    // Every line is a message for a person: the records belong to JSON.
    for (const line of first) expect(line).toMatch(/^portograph: /);
    expect(first.find(l => l.includes('MISSED'))).toMatch(/^portograph: warning: PLACEMENT_MISSED at \S+map\.yaml:3:30 \(\$\.placement\[1\]\): Preferred above \[b, c\] missed\. Minimum gap −\d+(\.\d+)? px\.$/);
    for (const args of [['render', map, '--layout', saved, '-o', join(dir, 'b.svg')], ['render', saved, '-o', join(dir, 'c.svg')], ['score', saved]])
      expect(codes(cli('', ...args)), args.join(' ')).toEqual(['PLACEMENT_CONFLICT', 'PLACEMENT_MISSED']);
    // A saved file has no line of the author.
    expect(cli('', 'score', saved).join('\n')).toMatch(/MISSED at \S+map\.layout\.json \(/);
    const write = vi.spyOn(process.stderr, 'write').mockReturnValue(true);
    try {
      expect(await renderMain(['render', map, '--layout', saved, '-o', join(dir, 'd.svg')])).toBe(0);
      const lines = write.mock.calls.map(([text]) => String(text));
      expect(lines).toHaveLength(2);
      expect(lines.filter(l => /^warning PLACEMENT_CONFLICT \$\.placement\[3\]: Preferred above \[b, a\] contradicts required /.test(l))).toHaveLength(1);
      expect(lines.filter(l => /^warning PLACEMENT_MISSED \$\.placement\[1\]: Preferred above \[b, c\] missed\. /.test(l))).toHaveLength(1);
    } finally { write.mockRestore(); }
  });

  it('gives the same records as JSON, in the score and for each alternative', () => {
    const dir = scratch(), map = join(dir, 'map.yaml'), svg = join(dir, 'map.svg'), alternatives = join(dir, 'all');
    writeFileSync(map, sheet);
    const events = json(cli('', 'render', map, '-o', svg, '--diagnostics', 'json', '--alternatives', alternatives));
    const report = JSON.parse(readFileSync(join(dir, 'map.score.json'), 'utf8')).placement as PlacementOutcome[];
    const records = (lines: { kind: string }[]) => lines.filter(e => e.kind === 'placement');
    expect(records(events)).toEqual([{ kind: 'placement', source: map, statements: report }]);
    expect(records(json(cli('', 'layout', map, '-o', join(dir, 'p.json'), '--parallel', '--diagnostics', 'json')))).toEqual(records(events));
    expect(events.map(e => e.code).filter(c => c?.startsWith('PLACEMENT_')).sort()).toEqual(['PLACEMENT_CONFLICT', 'PLACEMENT_HELD', 'PLACEMENT_HELD', 'PLACEMENT_MISSED']);
    const { ranking } = JSON.parse(readFileSync(join(alternatives, 'ranking.json'), 'utf8')) as { ranking: { name: string; placement: PlacementOutcome[] }[] };
    expect(ranking.length).toBeGreaterThan(1);
    expect(ranking[0]!.placement).toEqual(report);
    for (const { name, placement } of ranking) {
      const { document, drawing } = restoreFinalLayout(readFileSync(join(alternatives, name + '.json'), 'utf8'));
      expect(placement).toEqual(placementReport(document, drawing));
    }
    expect(new Set(ranking.map(r => JSON.stringify(r.placement))).size).toBeGreaterThan(1);
  });

  it('keeps the filter warning beside the misses, and is silent without relations', () => {
    const wish = 'nodes: {a: {}, b: {}}\nlinks: [[a, b]]\nplacement: [{above: [a, b], strength: preferred}]\n';
    const codes = json(cli(wish, 'layout', '-', '--engine', 'free', '--diagnostics', 'json')).map(e => e.code ?? e.kind);
    expect(codes[0]).toBe('PLACEMENT_FILTERED');
    expect(codes.filter(c => /^PLACEMENT_(HELD|MISSED)$/.test(c))).toHaveLength(1);
    expect(cli(wish.replace(/placement.*\n/, ''), 'layout', '-', '--diagnostics', 'json').join()).not.toMatch(/placement/i);
  });
});
