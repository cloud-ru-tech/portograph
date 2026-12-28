// The incremental layout through the real command: `bin/portograph.mjs`, its supervisor and the built package.
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const bin = new URL('../bin/portograph.mjs', import.meta.url).pathname;
const BEFORE = `portograph: 3
groups:
  fabric: {label: Fabric}
  access: {label: Access}
nodes:
  a: {group: fabric, ports: [p1, p2, p3]}
  b: {group: fabric, ports: [p1, p2, p3]}
  x: {group: access, ports: [left, right]}
  y: {group: access, ports: [left, right]}
placement:
  - {sameRow: [a, b]}
  - {above: [fabric, access]}
links:
  - [a.p1, x.left, {id: ax}]
  - [b.p1, x.right, {id: bx}]
  - [a.p2, y.left, {id: ay}]
  - [b.p2, y.right, {id: by}]
`;
// One new device with two uplinks: the example of the request.
const AFTER = BEFORE.replace('placement:', '  z: {group: access, ports: [left, right]}\nplacement:')
  + '  - [a.p3, z.left, {id: az}]\n  - [b.p3, z.right, {id: bz}]\n';
// The required order of the two groups is turned round. No local repair can keep the old places.
const TURNED = BEFORE.replace('{above: [fabric, access]}', '{above: [access, fabric]}');

let dir: string;
const path = (name: string) => join(dir, name);
const read = (name: string) => readFileSync(path(name), 'utf8');
function run(args: string[], input?: string) {
  const r = spawnSync(process.execPath, [bin, ...args], { cwd: dir, encoding: 'utf8', input });
  return { status: r.status, stdout: r.stdout, stderr: r.stderr };
}
/** A run that must succeed. */
function ok(args: string[], input?: string) {
  const r = run(args, input);
  expect(r.status, args.join(' ') + '\n' + r.stderr).toBe(0);
  return r;
}
const events = (stderr: string) => stderr.trim().split('\n').map(line => JSON.parse(line));
const edit = (input: string, ...extra: string[]) => ['render', input, '--previous', 'saved.json', '--incremental', ...extra];

beforeAll(() => {
  dir = mkdtempSync(join(tmpdir(), 'incremental-cli-'));
  writeFileSync(path('before.yaml'), BEFORE);
  writeFileSync(path('after.yaml'), AFTER);
  writeFileSync(path('turned.yaml'), TURNED);
  ok(['layout', 'before.yaml', '-o', 'saved.json']);
}, 120000);
afterAll(() => rmSync(dir, { recursive: true, force: true }));

describe('portograph with --incremental', { timeout: 120000 }, () => {
  it('draws the edit on the previous drawing and names that result', () => {
    const saved = read('saved.json');
    const r = ok(edit('after.yaml', '--save-layout', 'next.json', '-o', 'next.svg'));
    expect(r.stderr).toMatch(/LAYOUT_SELECTED at after\.yaml: Selected the incremental drawing \(\d+ valid, \d+ rejected\)/);
    expect(r.stderr).not.toMatch(/Selected (free|grid|general)/);
    expect(r.stderr).toMatch(/INCREMENTAL_LAYOUT at after\.yaml: Moved nodes: 0, rerouted links: \d+, new links: 2, crossings: \d+ before, \d+ after\n/);
    expect(r.stderr).not.toContain('INCREMENTAL_FALLBACK');
    expect(read('saved.json')).toBe(saved);
    const [before, after] = [saved, read('next.json')].map(text => JSON.parse(text).drawing);
    for (const id of ['a', 'b', 'x', 'y']) {
      const centre = (d: typeof before) => { const n = d.items.find((i: { id: string }) => i.id === id); return [n.x + n.w / 2, n.y + n.h / 2]; };
      expect(centre(after), id).toEqual(centre(before));
    }
  });

  it('warns when the crossings rise much', () => {
    // A full mesh is one bus. Without one of its links it is many single links.
    const ids = ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'm7'], links = ids.flatMap((a, i) => ids.slice(i + 1).map(b => `  - [${a}, ${b}, {class: sync}]`));
    const sheet = (list: string[]) => 'portograph: 3\nnodes:\n' + ids.map(id => `  ${id}: {}\n`).join('') + 'placement:\n  - {sameRow: [' + ids.join(', ') + ']}\nlinks:\n' + list.join('\n') + '\n';
    writeFileSync(path('mesh.yaml'), sheet(links));
    writeFileSync(path('open.yaml'), sheet(links.slice(1)));
    ok(['layout', 'mesh.yaml', '-o', 'mesh.json']);
    const lines = events(ok(['render', 'open.yaml', '--previous', 'mesh.json', '--incremental', '--diagnostics', 'json', '-o', 'open.svg']).stderr);
    const warning = lines.find(line => line.code === 'INCREMENTAL_CROSSINGS'), report = lines.find(line => line.kind === 'incremental');
    expect(warning).toMatchObject({ severity: 'warning', message: expect.stringContaining(`from ${report.crossings.before} to ${report.crossings.after}`) });
    expect(report.warning).toBeDefined();
  });

  it('writes one report line with --diagnostics json', () => {
    const lines = events(ok(edit('after.yaml', '--diagnostics', 'json', '-o', 'json.svg')).stderr);
    const reports = lines.filter(line => line.kind === 'incremental');
    expect(reports).toHaveLength(1);
    expect(reports[0]).toMatchObject({ source: 'after.yaml', level: 1, movedNodes: [], added: { nodes: ['z'], links: ['az', 'bz'] },
      removed: { nodes: [], links: [] }, crossings: { before: expect.any(Number), after: expect.any(Number) }, work: { proposals: expect.any(Number) } });
    expect(reports[0].fallback).toBeUndefined();
    expect(lines.filter(line => line.code === 'LAYOUT_SELECTED')).toHaveLength(1);
    expect(lines.some(line => line.code === 'INCREMENTAL_LAYOUT')).toBe(false);
  });

  it.each(['svg', 'png', 'drawio'])('replays its saved layout to the same %s', extension => {
    const image = (name: string) => readFileSync(path(name + '.' + extension));
    ok(edit('after.yaml', '--save-layout', extension + '.json', '-o', 'drawn.' + extension));
    ok(['render', 'after.yaml', '--layout', extension + '.json', '-o', 'replay.' + extension]);
    expect(image('replay').equals(image('drawn'))).toBe(true);
    ok(['score', extension + '.json']);
  });

  it('takes its own saved layout as the previous one of the next edit', () => {
    ok(edit('after.yaml', '--save-layout', 'chain.json', '-o', 'chain.svg'));
    const again = ok(['layout', 'after.yaml', '--previous', 'chain.json', '--incremental', '-o', 'chain2.json']);
    expect(again.stderr).toContain('Selected the previous drawing (no geometric edit)');
    expect(read('chain2.json')).toBe(read('chain.json'));
    const back = ok(['layout', 'before.yaml', '--previous', 'chain.json', '--incremental', '-o', 'chain3.json']);
    expect(back.stderr).toContain('new links: 0');
  });

  it('gives the previous layout again when the topology has no edit', () => {
    const r = ok(['layout', 'before.yaml', '--previous', 'saved.json', '--incremental', '-o', 'same.json']);
    expect(r.stderr).toContain('Selected the previous drawing (no geometric edit)');
    expect(r.stderr).toContain('Moved nodes: 0, rerouted links: 0, new links: 0');
    expect(read('same.json')).toBe(read('saved.json'));
  });

  it('reads stdin and writes stdout', () => {
    ok(edit('after.yaml', '--save-layout', 'file.json', '-o', 'file.svg'));
    const svg = ok(edit('-', '--save-layout', 'piped.json'), AFTER);
    expect(svg.stdout).toBe(read('file.svg'));
    expect(read('piped.json')).toBe(read('file.json'));
    const layout = ok(['layout', '-', '--previous', 'saved.json', '--incremental'], AFTER);
    expect(layout.stdout).toBe(read('file.json'));
  });

  it('accepts --fast, --parallel and --engine --allow-full, which change nothing while the edit succeeds', () => {
    ok(edit('after.yaml', '-o', 'plain.svg'));
    for (const extra of [['--fast'], ['--parallel'], ['--allow-full', '--engine', 'grid']]) {
      const r = ok(edit('after.yaml', ...extra, '-o', 'extra.svg'));
      expect(r.stderr, extra.join(' ')).toContain('Selected the incremental drawing');
      expect(read('extra.svg')).toBe(read('plain.svg'));
    }
  });

  it('ends with status 3 and writes nothing when no drawing keeps the other objects', () => {
    for (const [name, content] of [['kept.svg', 'old image'], ['kept.layout.json', 'old layout'], ['kept.score.json', 'old score']]) writeFileSync(path(name!), content!);
    const files = readdirSync(dir).sort();
    const r = run(edit('turned.yaml', '--alternatives', 'choices', '-o', 'kept.svg'));
    expect(r.status).toBe(3);
    expect(r.stderr).toMatch(/error: INCREMENTAL_FAILED at turned\.yaml: No valid drawing keeps the other objects in place\..*above \[access, fabric\].*--allow-full/);
    expect(r.stderr).not.toContain('LAYOUT_SELECTED');
    expect(r.stdout).toBe('');
    expect(readdirSync(dir).sort()).toEqual(files);
    expect(['kept.svg', 'kept.layout.json', 'kept.score.json'].map(read)).toEqual(['old image', 'old layout', 'old score']);

    const json = run(edit('turned.yaml', '--diagnostics', 'json'));
    expect(json.status).toBe(3);
    expect(json.stdout).toBe('');
    expect(events(json.stderr)).toEqual([expect.objectContaining({ kind: 'diagnostic', severity: 'error', code: 'INCREMENTAL_FAILED', source: 'turned.yaml' })]);
  });

  it('makes a full layout with a warning when --allow-full permits it', () => {
    const r = ok(edit('turned.yaml', '--allow-full', '--save-layout', 'full.json', '-o', 'full.svg'));
    expect(r.stderr).toMatch(/warning: INCREMENTAL_FALLBACK at turned\.yaml: .*full layout: .*above \[access, fabric\]/);
    expect(r.stderr).toMatch(/LAYOUT_SELECTED at turned\.yaml: Selected (free|grid|general) \(\d+ valid, \d+ rejected\)/);
    expect(r.stderr).toContain('INCREMENTAL_LAYOUT at turned.yaml: Moved nodes: ');
    // The full layout is the ordinary one with the same previous drawing.
    ok(['render', 'turned.yaml', '--previous', 'saved.json', '-o', 'ordinary.svg']);
    expect(read('full.svg')).toBe(read('ordinary.svg'));

    const lines = events(ok(edit('turned.yaml', '--allow-full', '--parallel', '--diagnostics', 'json', '-o', 'full2.svg')).stderr);
    expect(lines.find(line => line.kind === 'incremental')).toMatchObject({ level: 'full', fallback: [expect.stringContaining('above [access, fabric]')] });
    expect(lines.find(line => line.code === 'INCREMENTAL_FALLBACK')).toMatchObject({ severity: 'warning' });
    expect(read('full2.svg')).toBe(read('full.svg'));
  });

  it('rejects wrong combinations with status 2 and writes nothing', () => {
    writeFileSync(path('hand.yaml'), 'layout: 1\nnodes: {}\n');
    writeFileSync(path('copy.json'), read('saved.json'));
    const previous = ['--previous', 'saved.json'];
    const cases: [string[], string][] = [
      [['render', 'after.yaml', '--incremental'], '--incremental needs --previous'],
      [['layout', 'after.yaml', '--incremental'], '--incremental needs --previous'],
      [['render', 'after.yaml', ...previous, '--allow-full'], '--allow-full needs --incremental'],
      [['render', 'after.yaml', '--allow-full'], '--allow-full needs --incremental'],
      [['render', 'after.yaml', ...previous, '--incremental', '--engine', 'grid'], '--engine applies to a full layout'],
      [['render', 'copy.json', ...previous, '--incremental'], 'Search options cannot be used with saved geometry'],
      [['render', 'after.yaml', ...previous, '--incremental', '--layout', 'saved.json'], 'do not use it together with --layout'],
      [['render', 'after.yaml', ...previous, '--incremental', '--layout', 'hand.yaml'], 'do not use it together with --layout'],
      [['render', 'after.yaml', '--layout', 'hand.yaml', '--allow-full'], '--allow-full needs --incremental'],
      [['score', 'saved.json', '--incremental'], 'Unexpected argument --incremental for score'],
      [['migrate', 'after.yaml', '--incremental'], 'Unexpected argument --incremental for migrate'],
    ];
    const files = readdirSync(dir).sort();
    for (const [args, message] of cases) {
      const r = run([...args, '-o', args[0] === 'render' ? 'no.svg' : 'no.json']);
      expect(r.status, args.join(' ')).toBe(2);
      expect(r.stderr, args.join(' ')).toContain(message);
    }
    expect(readdirSync(dir).sort()).toEqual(files);
    expect(existsSync(path('no.svg'))).toBe(false);
  });

  it('describes both options in the help text', () => {
    const help = ok(['--help']).stdout;
    expect(help).toContain('--incremental');
    expect(help).toContain('--allow-full');
  });
});
