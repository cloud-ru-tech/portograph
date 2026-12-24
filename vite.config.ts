import { readdirSync, readFileSync } from 'node:fs';
import { configDefaults, defineConfig } from 'vitest/config';
import ts from 'typescript';
import { heldLock } from './scripts/test-runner-lib.mjs';

// Tests run only through scripts/test-runner.mjs (host-wide lock, a worker cap, group kill). A raw
// `npx vitest`, `vitest` or startVitest call loads this config without the held lock and stops here.
if ((process.env.VITEST !== undefined || /node_modules[\\/]vitest[\\/]/.test(process.argv[1] ?? '')) && heldLock() === undefined) {
  throw new Error('vitest runs only through `npm test` (scripts/test-runner.mjs); see docs/gates.md');
}

// Module mocks, spies and global stubs must not see the module graph from another file.
const isolationMethods = new Set(['mock', 'doMock', 'unmock', 'doUnmock', 'resetModules', 'stubEnv', 'stubGlobal', 'hoisted', 'spyOn', 'useFakeTimers', 'setSystemTime']);
function needsIsolation(file: string, text: string): boolean {
  if (/@isolated-test\b/.test(text)) return true;
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest);
  function visit(node: ts.Node): boolean | undefined {
    if (ts.isCallExpression(node)) {
      const target = node.expression;
      const name = ts.isPropertyAccessExpression(target) ? target.name.text
        : ts.isElementAccessExpression(target) && ts.isStringLiteralLike(target.argumentExpression) ? target.argumentExpression.text : undefined;
      if (name !== undefined && isolationMethods.has(name)) return true;
    }
    return ts.forEachChild(node, visit);
  }
  return visit(source) === true;
}

const testRoot = new URL('./test/', import.meta.url);
const isolatedFiles = readdirSync(testRoot, { recursive: true, encoding: 'utf8' })
  .filter(file => file.endsWith('.test.ts') && needsIsolation(file, readFileSync(new URL(file, testRoot), 'utf8')))
  .map(file => 'test/' + file);

const reuse = {
  isolate: false,
  pool: 'forks' as const,
};
const slowFiles = ['test/auto-coordinator.test.ts'];
const heavyFiles = ['test/auto-integration.test.ts','test/drawio-import.test.ts','test/auto-direct-lines-sheets.test.ts','test/placement-core-map-hub.test.ts','test/placement-core-map-destination.test.ts'];
export default defineConfig({
  test: {
    environment: 'node',
    // Default 5 s is too close to the slowest untimed tests (1-2.6 s quiet) when agents share the machine.
    // `default` 30 s, `heavy` 180 s, `slow` 600 s per test. A per-test timeout overrides all three; in a `heavy` or
    // `slow` file, do not set one below the project's: the same commit ran 1.5x slower on one CI runner than on the next (PUB-06).
    // `npm run lint` fails on one (`scripts/check-test-limits.mjs`, which reads the projects below).
    testTimeout: 30000,
    projects: [
      { extends: true, test: { name: 'default', ...reuse, include: ['test/**/*.test.ts'], exclude: [...configDefaults.exclude, ...slowFiles, ...heavyFiles, ...isolatedFiles] } },
      { extends: true, test: { name: 'isolated', isolate: true, include: isolatedFiles, exclude: [...configDefaults.exclude, ...slowFiles, ...heavyFiles] } },
      // Use the worker pool, with 180 s per test unless the test sets a longer limit.
      { extends: true, test: { name: 'heavy', ...reuse, include: heavyFiles, exclude: [...configDefaults.exclude, ...isolatedFiles], fileParallelism: true, testTimeout: 180000 } },
      { extends: true, test: { name: 'heavy-isolated', isolate: true, include: heavyFiles.filter(file => isolatedFiles.includes(file)), fileParallelism: true, testTimeout: 180000 } },
      // Files that take minutes alone: run one at a time after the default project, so a loaded run cannot starve them.
      { extends: true, test: { name: 'slow', ...reuse, include: slowFiles, exclude: [...configDefaults.exclude, ...isolatedFiles], fileParallelism: false, sequence: { groupOrder: 1 }, testTimeout: 600000 } },
      { extends: true, test: { name: 'slow-isolated', isolate: true, include: slowFiles.filter(file => isolatedFiles.includes(file)), fileParallelism: false, sequence: { groupOrder: 1 }, testTimeout: 600000 } },
    ],
  },
});
