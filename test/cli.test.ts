import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, linkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { parseInput } from '../src/index.js';

const dir = mkdtempSync(join(tmpdir(), 'portograf-cli-'));
afterAll(() => rmSync(dir, {recursive: true, force: true}));
const bin = new URL('../bin/portograph.mjs', import.meta.url).pathname;

describe('CLI', () => {
  it('writes a valid file and reports drops on stderr without field values', () => {
    const input = join(dir, 'input.yaml'), output = join(dir, 'output.yaml');
    writeFileSync(input, 'portograph: 2\ngroups: {core: {tier: 0}}\nnodes: {}\nmeta: {note: PRIVATE_VALUE}');
    const r = spawnSync(process.execPath, [bin, 'convert', input, '-o', output], {encoding: 'utf8'});
    expect(r.status).toBe(0);
    expect(parseInput(readFileSync(output, 'utf8')).portograf).toBe(1);
    expect(r.stderr).toContain('$.groups.core.tier');
    expect(readFileSync(output,'utf8')).toContain('PRIVATE_VALUE');
    expect(r.stderr).not.toContain('PRIVATE_VALUE');
    expect(r.stdout).toBe('');
  });
  it('keeps an existing output when input is invalid', () => {
    const input = join(dir, 'bad.yaml'), output = join(dir, 'keep.yaml');
    writeFileSync(input, 'portograph: 2\nnodes: {}');
    writeFileSync(output, 'keep');
    const r = spawnSync(process.execPath, [bin, 'convert', input, '-o', output], {encoding: 'utf8'});
    expect(r.status).toBe(1);
    expect(r.stderr).toContain('$.groups');
    expect(readFileSync(output, 'utf8')).toBe('keep');
  });
  it('shows usage and rejects missing or extra arguments', () => {
    expect(execFileSync(process.execPath, [bin, '--help'], {encoding: 'utf8'})).toContain('portograph convert');
    for (const args of [[], ['render'], ['convert', 'x'], ['convert', 'x', '-o', 'y', 'extra']]) {
      expect(spawnSync(process.execPath, [bin, ...args]).status).not.toBe(0);
    }
  });
});

it('N7 refuses the same file through identical paths, symlinks, or hard links', () => {
  const input = join(dir, 'same.yaml');
  const source = 'portograph: 2\ngroups: {}\nnodes: {}';
  writeFileSync(input, source);
  const symlink = join(dir, 'symlink.yaml'), hardlink = join(dir, 'hardlink.yaml');
  symlinkSync(input, symlink);
  linkSync(input, hardlink);
  for (const output of [input, join(dir, '.', 'same.yaml'), symlink, hardlink]) {
    const result = spawnSync(process.execPath, [bin, 'convert', input, '-o', output], {encoding: 'utf8'});
    expect(result.status).toBe(1);
    expect(result.stderr).toContain('Input and output must be different files');
    expect(readFileSync(input, 'utf8')).toBe(source);
  }
});
