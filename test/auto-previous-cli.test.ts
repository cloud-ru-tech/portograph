import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { existsSync, linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// Keep the real search. The wrapper only records the options that the CLI gives to it.
vi.mock('../src/auto/index.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/auto/index.js')>();
  return { ...actual, autoLayout: vi.fn(actual.autoLayout) };
});

import { autoLayout } from '../src/auto/index.js';
import { autoMain, autoUsage } from '../src/auto/cli.js';
import { renderMain } from '../src/render/cli.js';

const before = `title: Test network
nodes:
  edge: [p1, p2, spare]
  storage: [nic, nic]
links:
  - [edge.p1, storage.nic]
  - [edge.p2, storage.nic#2]
`;
// The edit adds one host on the idle port. The other objects keep their identity.
const after = before.replace('links:', '  backup: [eth0]\nlinks:') + '  - [edge.spare, backup.eth0]\n';

const search = vi.mocked(autoLayout);
let dir: string, stderr: string;
const path = (name: string) => join(dir, name);
const read = (name: string) => readFileSync(path(name), 'utf8');
const options = () => search.mock.calls.at(-1)![1] as { engine?: string; previous?: string } | undefined;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'auto-previous-'));
  stderr = '';
  vi.spyOn(process.stderr, 'write').mockImplementation(text => { stderr += text; return true; });
  writeFileSync(path('before.yaml'), before);
  writeFileSync(path('after.yaml'), after);
  expect(await autoMain(['layout', path('before.yaml'), '-o', path('saved.json')]), stderr).toBe(0);
  search.mockClear();
  stderr = '';
});
afterEach(() => {
  vi.restoreAllMocks();
  rmSync(dir, { recursive: true, force: true });
});

describe('automatic layout with explicit previous geometry', () => {
  it('renders an edited topology with the saved layout and keeps the saved file', async () => {
    const saved = read('saved.json');
    const code = await renderMain(['render', path('after.yaml'), '--previous', path('saved.json'), '--save-layout', path('next.json'),
      '--alternatives', path('choices'), '--theme', 'print', '-o', path('after.svg')]);
    expect(code, stderr).toBe(0);
    expect(search).toHaveBeenCalledTimes(1);
    expect(options()).toEqual({ engine: undefined, previous: saved });
    expect(read('saved.json')).toBe(saved);
    expect(read('after.svg')).toContain('backup');
    expect(read('choices/01.svg')).toBe(read('after.svg'));
    expect(read('choices/01.json')).toBe(read('next.json'));
    expect(JSON.parse(read('choices/ranking.json')).ranking.length).toBeGreaterThan(0);
    // The new snapshot replays exactly without a search.
    search.mockClear();
    expect(await renderMain(['render', path('after.yaml'), '--layout', path('next.json'), '--theme', 'print', '-o', path('replay.svg')]), stderr).toBe(0);
    expect(search).not.toHaveBeenCalled();
    expect(read('replay.svg')).toBe(read('after.svg'));
  }, 60000);

  it('saves the layout of an edited topology and keeps the other options', async () => {
    const saved = read('saved.json');
    const code = await autoMain(['layout', path('after.yaml'), '--engine', 'grid', '--previous', path('saved.json'), '-o', path('next.json')]);
    expect(code, stderr).toBe(0);
    expect(options()).toEqual({ engine: 'grid', previous: saved });
    expect(JSON.parse(read('next.json')).portografLayout).toBe(1);
    expect(read('saved.json')).toBe(saved);
  }, 60000);

  it('makes a fresh search with alternatives when no previous layout is given', async () => {
    // A saved layout next to the input is not consulted.
    const code = await autoMain(['render', path('after.yaml'), '--alternatives', path('choices'), '-o', path('after.svg')]);
    expect(code, stderr).toBe(0);
    expect(options()).toEqual({ engine: undefined });
    expect(options()).not.toHaveProperty('previous');
    expect(read('choices/01.svg')).toBe(read('after.svg'));
    expect(existsSync(path('choices/01.json'))).toBe(true);
  }, 60000);

  it('rejects a previous layout that is also an input or an output', async () => {
    const saved = read('saved.json'), input = path('after.yaml'), prior = path('saved.json');
    linkSync(prior, path('hard.json'));
    symlinkSync(prior, path('soft.json'));
    // A render output with the name of the saved layout already fails on its extension.
    expect(await renderMain(['render', input, '--previous', prior, '-o', prior])).toBe(2);
    expect(stderr).toContain('Output extension must be');
    const cases = [
      ['layout', input, '--previous', prior, '-o', prior],
      ['layout', input, '--previous', prior, '-o', path('hard.json')],
      ['layout', input, '--previous', path('soft.json'), '-o', prior],
      ['render', input, '--previous', prior, '--save-layout', prior, '-o', path('out.svg')],
      ['render', prior, '--previous', prior, '-o', path('out.svg')],
    ];
    for (const args of cases) {
      stderr = '';
      expect(await renderOrLayout(args), args.join(' ')).toBe(2);
      expect(stderr).toContain('must differ');
    }
    stderr = '';
    expect(await autoMain(['render', input, '--previous', prior, '--alternatives', prior, '-o', path('out.svg')])).toBe(2);
    expect(stderr).toContain('separate directory');
    expect(search).not.toHaveBeenCalled();
    expect(read('saved.json')).toBe(saved);
    expect(read('after.yaml')).toBe(after);
    expect(existsSync(path('out.svg'))).toBe(false);
  });

  it('rejects --previous together with --layout and does not write', async () => {
    const saved = read('saved.json');
    for (const args of [
      ['render', path('after.yaml'), '--layout', path('saved.json'), '--previous', path('saved.json'), '-o', path('out.svg')],
      ['render', path('before.yaml'), '--previous', path('saved.json'), '--layout', path('saved.json'), '-o', path('out.svg')],
    ]) {
      stderr = '';
      expect(await renderMain(args)).toBe(1);
      expect(stderr).toContain('do not use it together with --layout');
    }
    // The layout command has no --layout option.
    stderr = '';
    expect(await autoMain(['layout', path('after.yaml'), '--layout', path('saved.json'), '--previous', path('saved.json'), '-o', path('next.json')])).toBe(2);
    expect(stderr).toContain('Unexpected argument --layout');
    expect(search).not.toHaveBeenCalled();
    expect(existsSync(path('out.svg'))).toBe(false);
    expect(existsSync(path('next.json'))).toBe(false);
    expect(read('saved.json')).toBe(saved);
  });

  it('rejects a missing, repeated or wrong previous layout before the search', async () => {
    const input = path('after.yaml'), out = path('out.svg');
    writeFileSync(path('broken.json'), '{"portografLayout": 1');
    writeFileSync(path('other.json'), '{"portografLayout": 2, "drawing": {}}');
    const cases: [string[], string][] = [
      [['--previous'], 'Expected one value for --previous'],
      [['--previous', '--engine', 'grid'], 'Expected one value for --previous'],
      [['--previous', path('saved.json'), '--previous', path('saved.json')], 'Expected one value for --previous'],
      [['--previous', path('absent.json')], 'File not found: ' + path('absent.json')],
      [['--previous', path('before.yaml')], '--previous expects a saved Portograf layout'],
      [['--previous', path('broken.json')], '--previous expects a saved Portograf layout'],
      [['--previous', path('other.json')], '--previous expects a saved Portograf layout'],
      [['--previous', dir], 'Expected file: ' + dir],
    ];
    for (const [extra, message] of cases) {
      stderr = '';
      expect(await autoMain(['render', input, '-o', out, ...extra]), extra.join(' ')).toBe(2);
      expect(stderr).toContain(message);
    }
    expect(search).not.toHaveBeenCalled();
    expect(existsSync(out)).toBe(false);
  });

  it('accepts --engine general, alone and with a previous layout', async () => {
    expect(await autoMain(['render', path('after.yaml'), '--engine', 'general', '-o', path('a.svg')]), stderr).toBe(0);
    expect(options()).toEqual({ engine: 'general' });
    expect(await autoMain(['layout', path('after.yaml'), '--engine', 'general', '--previous', path('saved.json'), '-o', path('a.json')]), stderr).toBe(0);
    expect(options()).toEqual({ engine: 'general', previous: read('saved.json') });
    search.mockClear();
    for (const engine of ['fast', 'General', 'free,grid']) {
      stderr = '';
      expect(await autoMain(['render', path('after.yaml'), '--engine', engine, '-o', path('b.svg')])).toBe(2);
      expect(stderr).toContain('Expected --engine free, grid or general');
    }
    expect(search).not.toHaveBeenCalled();
    expect(existsSync(path('b.svg'))).toBe(false);
  }, 60000);

  it('draws an edited topology with the general engine', async () => {
    const code = await autoMain(['render', path('after.yaml'), '--engine', 'general', '--previous', path('saved.json'),
      '--alternatives', path('choices'), '-o', path('general.svg')]);
    expect(code, stderr).toBe(0);
    expect(stderr).toContain('Selected general');
    expect(read('general.svg')).toContain('backup');
    for (const item of JSON.parse(read('choices/ranking.json')).ranking) expect(item.engine).toBe('general');
  }, 60000);

  it('describes both options in the help text', () => {
    expect(autoUsage).toContain('--engine free|grid|general');
    expect(autoUsage).toContain('--previous saved.json');
  });
});

function renderOrLayout(args: string[]) {
  return args[0] === 'render' ? renderMain(args) : autoMain(args);
}
