import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, expect, it } from 'vitest';
import { checkSheet } from '../../scripts/r3-lib.mjs';

type Cache = { read(file: string, source: string): { saved: string } | undefined; write(file: string, source: string, entry: unknown): void };
type CacheModule = { startWrittenCache(directory: string): string; openWrittenCache(directory: string, run?: string): Cache };

const yaml = 'nodes: {a: {}, b: {}}\nlinks: [[a, b], [b, a]]\n';
const entry = { saved: '{"layout":1}' };
const first = 'goldens/first.yaml';
const second = 'goldens/second.yaml';
const roots: string[] = [];
afterEach(() => { for (const root of roots.splice(0)) rmSync(root, { force: true, recursive: true }); });

/** A copy of the cache module in a scratch checkout with a build stamp, so no test builds dist in the worktree. */
async function fixture() {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pg-r3-cache-')));
  roots.push(root);
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist', '.build-stamp.json'), JSON.stringify({ digest: 'example' }));
  for (const file of ['r3-cache.mjs', 'ensure-build.mjs', 'gate-lib.mjs', 'power-lib.mjs', 'test-runner-lib.mjs']) {
    copyFileSync(resolve(__dirname, '../../scripts', file), join(root, 'scripts', file));
  }
  const moduleUrl = pathToFileURL(join(root, 'scripts', 'r3-cache.mjs')).href;
  return { root, directory: join(root, 'cache'), moduleUrl, api: await import(moduleUrl) as CacheModule };
}

it('gives a saved layout only to the same sheet and text of the current corpus run', async () => {
  const { root, directory, api } = await fixture();
  const run = api.startWrittenCache(directory);
  const writer = api.openWrittenCache(directory, run);
  const reader = api.openWrittenCache(directory);
  writer.write(first, yaml, entry);
  expect(reader.read(first, yaml)).toEqual(entry);
  expect(reader.read(join(root, 'goldens', 'sub', '..', 'first.yaml'), yaml)).toEqual(entry);
  expect(reader.read(first, `${yaml}# edited\n`)).toBeUndefined();
  expect(reader.read(second, yaml)).toBeUndefined();
  writer.write(second, yaml, { saved: '' });
  writer.write(second, yaml, { drawing: {} });
  expect(reader.read(second, yaml)).toBeUndefined();

  const later = api.startWrittenCache(directory);
  const nextWriter = api.openWrittenCache(directory, later);
  writer.write(second, yaml, entry); // An old worker cannot supply a row of the new run.
  expect(api.openWrittenCache(directory).read(second, yaml)).toBeUndefined();
  expect(api.openWrittenCache(directory).read(first, yaml)).toBeUndefined();
  nextWriter.write(first, yaml, entry);
  expect(api.openWrittenCache(directory).read(first, yaml)).toEqual(entry);
  expect(reader.read(first, yaml)).toBeUndefined();
});

it('lets a hit stand in for the first run of repeat only: R3 still lays the sheet out and runs every reversal', async () => {
  const { directory, api } = await fixture();
  const writer = api.openWrittenCache(directory, api.startWrittenCache(directory));
  writer.write(first, yaml, { saved: '{"x":1}' });
  const reader = api.openWrittenCache(directory);
  const laid: string[] = [];
  const result = await checkSheet({
    read: () => yaml,
    readWritten: (text) => reader.read(first, text),
    lay: (text) => { laid.push(text); return { saved: '{"x":2}', drawing: {} }; },
    describe: String,
  });
  expect(result.lines[0]).toEqual(['repeat', '$.x: 1 != 2']);
  // The written order once (the hit replaces the second run), then the reversed links and nodes; the sheet has no groups.
  expect(laid.length).toBe(3);
});

it('misses in a different effective collation locale', async () => {
  const { directory, moduleUrl } = await fixture();
  const common = `import * as api from ${JSON.stringify(moduleUrl)};\nconst [directory, file, source, value] = process.argv.slice(1);\n`;
  const run = (locale: string, script: string) => JSON.parse(execFileSync(process.execPath, [
    '--input-type=module', '-e', common + script, directory, second, yaml, JSON.stringify(entry),
  ], { env: { ...process.env, LC_ALL: locale }, encoding: 'utf8' })) as unknown;
  run('en_US.UTF-8', 'api.openWrittenCache(directory, api.startWrittenCache(directory)).write(file, source, JSON.parse(value)); console.log("{}");');
  const read = (locale: string) => run(locale, `const hit = api.openWrittenCache(directory).read(file, source) !== undefined;
    console.log(JSON.stringify({ order: ['z', 'aa'].sort((a, b) => a.localeCompare(b)), hit }));`);
  expect(read('en_US.UTF-8')).toEqual({ order: ['aa', 'z'], hit: true });
  expect(read('da_DK.UTF-8')).toEqual({ order: ['z', 'aa'], hit: false });
});
