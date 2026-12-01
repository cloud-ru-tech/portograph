import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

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

  it('starts one worker for many attempts, ends none before close, and ends the live one once on repeated close', async () => {
    const node = require(join(root, 'dist/node.cjs')) as typeof import('../../runtime/node.cjs');
    const internal = require(join(root, 'dist/portograph.umd.cjs')) as typeof import('../../src/internal.js');
    const Worker = require('web-worker') as { prototype: { postMessage(...args: unknown[]): void; terminate(): void } };
    // The factory builds its workers from this module: a worker is counted when it first receives a message, and when it is terminated.
    const started = new Set<unknown>();
    const post = Worker.prototype.postMessage;
    const postSpy = vi.spyOn(Worker.prototype, 'postMessage').mockImplementation(function (this: unknown, ...args: unknown[]) { started.add(this); return post.apply(this, args); });
    const terminateSpy = vi.spyOn(Worker.prototype, 'terminate');
    const elk = node.createNodeWarmElkFactory();
    try {
      const graph = { id: 'root', children: [{ id: 'n', width: 50, height: 35 }] };
      for (let run = 0; run < 3; run++) {
        const result = await internal.runElkAttempt(graph, elk, 5000);
        expect(result.children?.[0]?.width).toBe(50);
      }
      expect(started.size).toBe(1);
      expect(terminateSpy).not.toHaveBeenCalled();
      elk.close();
      elk.close();
      expect(terminateSpy).toHaveBeenCalledTimes(1);
      expect(started.size).toBe(1);
    } finally {
      elk.close();
      postSpy.mockRestore();
      terminateSpy.mockRestore();
    }
  });

  it('refuses an attempt after close', () => {
    const node = require(join(root, 'dist/node.cjs')) as typeof import('../../runtime/node.cjs');
    const elk = node.createNodeWarmElkFactory();
    elk.close();
    expect(() => elk()).toThrow('closed');
  });
});
