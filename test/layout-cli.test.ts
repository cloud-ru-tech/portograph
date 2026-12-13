import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';

const bin = new URL('../bin/portograph.mjs', import.meta.url).pathname;
const path = (p: string) => new URL(p, import.meta.url).pathname;
const run = (...args: string[]) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });
const dir = mkdtempSync(join(tmpdir(), 'portograf-layout-cli-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const INPUT = path('./fixtures/layout/hybrid-platform.yaml');
const LAYOUT = path('../docs/examples/layout/hybrid-platform.layout.yaml');

describe('layout CLI', () => {
  it('check-layout: a valid file gives exit code 0', () => {
    const r = run('check-layout', INPUT, '--layout', LAYOUT);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('0 errors, 0 warnings\n');
  });
  it('check-layout: each error is one line with its code and path', () => {
    const bad = join(dir, 'bad.layout.yaml');
    writeFileSync(bad, 'layout: 1\nnodes: {users: 1 1}\nlinks: {dns~users: E W}\n');
    const r = run('check-layout', INPUT, '--layout', bad);
    expect(r.status).toBe(1);
    expect(r.stdout).toContain('error node-missing $.nodes.dns: ');
    expect(r.stdout).toContain('error link-unknown $.links.dns~users: ');
    expect(r.stdout).toContain('use the key users~dns');
  });
  it('geometry prints JSON', () => {
    const r = run('geometry', INPUT, '--layout', LAYOUT);
    expect(r.status).toBe(0);
    const geo = JSON.parse(r.stdout);
    expect(geo.version).toBe(1);
    expect(geo.nodes).toHaveLength(20);
  });
  it('geometry refuses a file with errors', () => {
    const r = run('geometry', INPUT, '--layout', path('../docs/examples/layout/policy-f-orf.layout.yaml'));
    expect(r.status).toBe(1);
    expect(r.stdout).toBe('');
    expect(r.stderr).toContain('node-missing');
  });
  it('usage on bad arguments', () => {
    expect(run('check-layout', INPUT).status).toBe(1);
    expect(run('geometry', INPUT, '-o', LAYOUT).stderr).toContain('--layout');
  });
});
