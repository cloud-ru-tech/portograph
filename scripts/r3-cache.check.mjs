import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { checkSheet } from './r3-lib.mjs';

const yaml = 'nodes: {a: {}, b: {}}\nlinks: [[a, b], [b, a]]\n';
const standing = { nodes: {}, links: [], groups: {} };
const fallen = { ...standing, moveBeforeGrowRun: { failure: { code: 'centring' } } };
const first = 'goldens/first.yaml';
const second = 'goldens/second.yaml';

/** Give each test a build stamp without building dist in the worktree. */
async function fixture(t) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'pg-r3-cache-')));
  t.after(() => rmSync(root, { force: true, recursive: true }));
  mkdirSync(join(root, 'scripts'));
  mkdirSync(join(root, 'dist'));
  writeFileSync(join(root, 'dist', '.build-stamp.json'), JSON.stringify({ digest: 'example' }));
  for (const file of ['r3-cache.mjs', 'ensure-build.mjs', 'gate-lib.mjs', 'power-lib.mjs', 'test-runner-lib.mjs']) {
    copyFileSync(new URL(file, import.meta.url), join(root, 'scripts', file));
  }
  const moduleUrl = pathToFileURL(join(root, 'scripts', 'r3-cache.mjs')).href;
  return { root, directory: join(root, 'cache'), moduleUrl, api: await import(moduleUrl) };
}

test('only the same sheet can reuse its successful written layout from the current corpus run', async (t) => {
  const { root, directory, api } = await fixture(t);
  const run = api.startWrittenCache(directory);
  const writer = api.openWrittenCache(directory, run);
  const reader = api.openWrittenCache(directory);
  writer.write(first, yaml, fallen);
  writer.write(second, yaml, standing);
  const options = { read: () => yaml, lay: async (text) => text === yaml ? fallen : standing, describe: String };
  assert.deepEqual(await checkSheet({ ...options, readWritten: () => reader.read(first, yaml) }), await checkSheet(options));
  assert.equal(reader.read(first, yaml), undefined);
  assert.deepEqual(reader.read(second, yaml), standing);
  assert.deepEqual(reader.read(join(root, 'goldens', 'sub', '..', 'second.yaml'), yaml), standing);

  const later = api.startWrittenCache(directory);
  const nextWriter = api.openWrittenCache(directory, later);
  nextWriter.write(first, yaml, standing);
  writer.write(second, yaml, standing); // An old worker cannot supply a missing row in the new run.
  nextWriter.write(second, yaml, { ...standing, deadlineHit: true });
  nextWriter.write(second, yaml, { error: 'ERROR example' });
  assert.equal(reader.read(second, yaml), undefined);
  const current = api.openWrittenCache(directory);
  assert.deepEqual(current.read(first, yaml), standing);
  assert.equal(current.read(second, yaml), undefined);
});

test('a reader in a different effective collation locale misses the written cache', async (t) => {
  const { directory, moduleUrl } = await fixture(t);
  const common = `
    import * as api from ${JSON.stringify(moduleUrl)};
    const [directory, file, source, value] = process.argv.slice(1);
  `;
  const run = (locale, script) => JSON.parse(execFileSync(process.execPath, [
    '--input-type=module', '-e', common + script, directory, second, yaml, JSON.stringify(standing),
  ], { env: { ...process.env, LC_ALL: locale }, encoding: 'utf8' }));
  const en = 'en_US.UTF-8';
  const da = 'da_DK.UTF-8';
  run(en, `
    const measurement = api.startWrittenCache(directory);
    const writer = api.openWrittenCache(directory, measurement);
    writer.write(file, source, JSON.parse(value));
    console.log(JSON.stringify({}));
  `);
  const read = (locale) => run(locale, `
    const reader = api.openWrittenCache(directory);
    const layout = reader.read(file, source);
    console.log(JSON.stringify({
      order: ['z', 'aa'].sort((a, b) => a.localeCompare(b)),
      hit: layout !== undefined,
    }));
  `);
  assert.deepEqual(read(en), { order: ['aa', 'z'], hit: true });
  assert.deepEqual(read(da), { order: ['z', 'aa'], hit: false });
});
