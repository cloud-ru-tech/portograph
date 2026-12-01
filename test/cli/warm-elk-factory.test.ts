import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const run = promisify(execFile);
const root = fileURLToPath(new URL('../../', import.meta.url));
const require = createRequire(import.meta.url);
const sheets = ['goldens/m1-sip-edge.yaml', 'goldens/synthetic/a-bundle-of-three-ports-agrees-at-both-ends.yaml'];

describe('portograph/node: the warm ELK factory for a batch', () => {
  it('lays out two documents with one worker, and gives the layout JSON of two CLI runs', async () => {
    await run('npm', ['run', 'build'], { cwd: root, timeout: 60000 });
    const api = require(join(root, 'dist/index.cjs')) as typeof import('../../src/index.js');
    const node = require(join(root, 'dist/node.cjs')) as typeof import('../../runtime/node.cjs');
    const elk = node.createNodeWarmElkFactory();
    const batch: string[] = [];
    try {
      for (const sheet of sheets) {
        const parsed = api.parseWithDiagnostics(readFileSync(join(root, sheet), 'utf8'));
        if (!parsed.ok) throw new Error(`${sheet} does not parse`);
        const model = await api.layout(parsed.document, { diagnostics: parsed.diagnostics, createElkAttempt: elk, createRouteAttempt: node.createNodeRouteFactory() });
        // The CLI publishes the layout without timings.
        batch.push(`${api.serializeLayoutModel({ ...model, runtime: { stages: [] } })}\n`);
      }
    } finally {
      elk.close();
    }
    for (const [index, sheet] of sheets.entries()) {
      const cli = await run(process.execPath, [join(root, 'bin/portograph.mjs'), 'layout', sheet], { cwd: root, maxBuffer: 64 * 1024 * 1024, timeout: 60000 });
      expect(batch[index], sheet).toBe(cli.stdout);
    }
  }, 180000);

  it('ends the worker on close, and a closed factory refuses an attempt', () => {
    const node = require(join(root, 'dist/node.cjs')) as typeof import('../../runtime/node.cjs');
    const elk = node.createNodeWarmElkFactory();
    elk.close();
    elk.close();
    expect(() => elk()).toThrow('closed');
  });
});
