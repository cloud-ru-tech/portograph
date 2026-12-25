import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const scripts = resolve(__dirname, '../../scripts');
let dir: string;
// The script compares its own real path with the started one, and the macOS temporary directory is a link.
beforeEach(() => { dir = realpathSync(mkdtempSync(join(tmpdir(), 'pg-gate-package-'))); });
afterEach(() => rmSync(dir, { recursive: true, force: true }));

/** Run the gate in a small repository whose npm scripts are stubs. Its `npm test` fails, so the gate stops before it measures. */
function gate(stubs: { build?: string; smoke?: string }, ...args: string[]) {
  const env = { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_SYSTEM: '/dev/null',
    GIT_AUTHOR_NAME: 'Test', GIT_AUTHOR_EMAIL: 'test@example.invalid', GIT_COMMITTER_NAME: 'Test', GIT_COMMITTER_EMAIL: 'test@example.invalid' };
  const git = (...a: string[]) => { const r = spawnSync('git', a, { cwd: dir, env, encoding: 'utf8' }); if (r.status !== 0) throw new Error(r.stderr); };
  const script = (name: string, text: string) => writeFileSync(join(dir, name), text);
  cpSync(scripts, join(dir, 'scripts'), { recursive: true });
  mkdirSync(join(dir, 'src'));
  script('.gitignore', 'dist/\n');
  script('build.mjs', stubs.build ?? `import { mkdirSync, writeFileSync } from 'node:fs'; mkdirSync('dist', { recursive: true }); for (const f of ['index.js', 'index.cjs', 'index.d.ts']) writeFileSync('dist/' + f, '');`);
  // The suite needs the build.
  script('smoke.mjs', stubs.smoke ?? `import { existsSync } from 'node:fs'; process.exitCode = existsSync('dist/index.js') ? 0 : 1;`);
  script('test.mjs', 'process.exitCode = 1;');
  script('package.json', JSON.stringify({ name: 'stub', type: 'module', scripts: { typecheck: 'node --version', lint: 'node --version', build: 'node build.mjs', 'test:package': 'node smoke.mjs', test: 'node test.mjs' } }));
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'base');
  git('switch', '-q', '-c', 'work');
  const { status, stdout } = spawnSync(process.execPath, [join(dir, 'scripts', 'gate-branch.mjs'), ...args], { cwd: dir, env, encoding: 'utf8', timeout: 20_000 });
  return { status, lines: stdout.trimEnd().split('\n') };
}

it('gate:branch builds the package and runs its smoke suite before the tests', () => {
  const { status, lines } = gate({});
  expect(status).toBe(1);
  expect(lines).toContain('gate:branch: package smoke suite ok');
  expect(lines.at(-1)).toBe('GATE FAIL: tests failed');
});

it.each([
  ['package smoke suite failed', { smoke: 'process.exitCode = 1;' }],
  ['build failed', { build: 'process.exitCode = 1;' }],
])('gate:branch stops with `%s`, also when the tests are skipped', (reason, stubs) => {
  const { status, lines } = gate(stubs, '--skip-tests');
  expect(status).toBe(1);
  expect(lines.at(-1)).toBe(`GATE FAIL: ${reason}`);
});
