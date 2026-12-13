// Type checks of the packaged declarations from a CommonJS and an ESM consumer.
//   node --test tests/smoke/types.test.mjs      (PORTOGRAPH_DIST as in bundles.test.mjs)
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import process from 'node:process';

const root = resolve(import.meta.dirname, '../..');
const dist = resolve(root, process.env.PORTOGRAPH_DIST ?? 'dist');
const tsc = join(root, 'node_modules', 'typescript', 'bin', 'tsc');

function check(module, skipLibCheck) {
  const dir = mkdtempSync(join(tmpdir(), 'portograph-types-'));
  try {
    writeFileSync(join(dir, 'consumer.cts'), `import pg = require(${JSON.stringify(join(dist, 'index.cjs'))});
const doc: pg.InputDocument = pg.parseTopology('nodes: {a: [p]}');
const svg: string = pg.renderAutoSvg(pg.autoLayout(doc).recommended.drawing);
export = svg;
`);
    writeFileSync(join(dir, 'browser.mts'), `import { autoLayout, parseTopology, renderAutoSvg, type InputDocument } from ${JSON.stringify(join(dist, 'browser.js'))};
import { main } from ${JSON.stringify(join(dist, 'portograph.js'))};
const doc: InputDocument = parseTopology('nodes: {a: [p]}');
export const svg: string = renderAutoSvg(autoLayout(doc).recommended.drawing);
export const run: (args: string[]) => Promise<number> = main;
`);
    const args = [tsc, '--noEmit', '--strict', '--types', 'node', '--target', 'es2022', '--module', module, '--moduleResolution', module,
      ...(skipLibCheck ? ['--skipLibCheck'] : []), join(dir, 'consumer.cts'), join(dir, 'browser.mts')];
    return spawnSync(process.execPath, args, { cwd: root, encoding: 'utf8' });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('nodenext consumers type-check against the declarations, library files included', () => {
  const result = check('nodenext', false);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});

test('node16 consumers type-check with skipLibCheck', () => {
  // TypeScript's node16 mode refuses require() of ESM inside index.d.cts itself; nodenext allows it (Node 26).
  const result = check('node16', true);
  assert.equal(result.status, 0, result.stdout + result.stderr);
});
