import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';

const network = 'nodes: {a: {ports: [p]}, b: {ports: [p]}}\nlinks: [[a.p, b.p, {id: ab, meta: {site: east}}]]\n';
const dirs: string[] = [];
function scratch() {
  const dir = mkdtempSync(join(tmpdir(), 'pg-cli-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, {recursive:true,force:true});
});

function run(input: string, ...args: string[]) {
  const p = spawnSync(process.execPath, ['bin/portograph.mjs', ...args, '--diagnostics', 'json'],
    { input, encoding: 'utf8', timeout: 15000 });
  expect(p.error).toBeUndefined();
  expect(p.signal).toBeNull();
  const events = p.stderr.split('\n').filter(Boolean).map(line => JSON.parse(line));
  return { code: p.status, events, out: p.stdout };
}

it('replays a self-contained sidecar without the YAML and retains the link binding', () => {
  const stem = join(scratch(), 'site');
  const rendered = run(network,'render','-','--output',stem+'.drawio','--progress');
  expect(rendered.code, JSON.stringify(rendered.events)).toBe(0);
  expect(rendered.out).toBe('');
  expect(rendered.events.some(e => e.kind === 'progress')).toBe(true);
  const bytes = readFileSync(stem+'.drawio','utf8');
  expect(bytes).toContain('pg-schema="1"');
  expect(bytes).toContain('site="east"');
  const saved = readFileSync(stem+'.layout.json','utf8');
  expect(run(saved,'score','-').out).toBe(readFileSync(stem+'.score.json','utf8'));
  expect(run(saved,'render','-','--format','drawio').out).toBe(bytes);
  expect(run('', 'render', stem+'.layout.json', '-o', stem+'.drawio').code).toBe(0);
  expect(readFileSync(stem+'.layout.json','utf8')).toBe(saved);
  expect(run(network,'layout','-','--parallel').out).toBe(saved);
});

it('migrates v2 and diagram YAML and renders v2 directly', () => {
  for (const path of ['test/fixtures/migration/example-v2.yaml','test/fixtures/migration/legacy.yaml']) {
    const input = readFileSync(path,'utf8');
    const migrated = run(input,'migrate','-');
    expect(migrated.code, JSON.stringify(migrated.events)).toBe(0);
    expect(migrated.out).toMatch(/^portograph: 3/m);
    expect(migrated.events.some(e => e.severity === 'warning')).toBe(true);
    const fresh = run(migrated.out, 'render','-');
    expect(fresh.out).toContain('<svg');
    if (input.includes('portograph: 2')) expect(run(input,'render','-').out).toBe(fresh.out);
  }
});

it('keeps existing output intact on a deadline, an obsolete option and a bad map', () => {
  const path = join(scratch(),'site.svg');
  writeFileSync(path,'intact');
  const attempt = (input:string, ...flags:string[]) => run(input,'render','-', '-o',path,...flags);
  const expired=attempt(network,'--deadline','0.001');
  expect(expired.code).toBe(3);
  expect(expired.events[0].code).toBe('COMMAND_DEADLINE');
  expect(attempt(network,'--allow-gate-failures').code).toBe(2);
  const invalid=attempt('nodes: []\nlinks: []\n');
  expect(invalid.code).toBe(2);
  expect(invalid.events[0].line).toBe(1);
  expect(readFileSync(path,'utf8')).toBe('intact');
});

it('rejects retired geometry with the regeneration command', () => {
  for(const verb of ['render','score']) {
    const bad=run('{"document":{},"stage":"final"}',verb,'-');
    expect(bad.code).toBe(2);
    expect(bad.events[0].message).toContain('portograph layout');
  }
});
