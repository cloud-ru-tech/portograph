import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

const helper = resolve(__dirname, '../../scripts/gate-base.mjs');
const header = 'file\tQ\tX\tXf\tW\tgates\twarn\trouted\tfb\tedge\tob\tbends\tside\tremoved\tlabelBorder\ttrack\tfallback\tchoice\thash\n';
const firstRow = 'goldens/a.yaml\tERROR test sheet\n';
const secondRow = 'goldens/b.yaml\tERROR test sheet\n';
const sweepRow = 'a\tremoved=-\n';
let dir: string;
let corpus: string;
let sweep: string;
let releaseMeasure: string;

beforeEach(() => {
  dir = mkdtempSync('/tmp/pg-gate-base-');
  corpus = join(dir, 'corpus.tsv');
  sweep = join(dir, 'sweep.txt');
  releaseMeasure = join(dir, 'release');
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

function build(lane: string, hold = false) {
  const stub = `
    import { appendFileSync, existsSync, readFileSync, writeFileSync } from 'node:fs';
    import { setTimeout } from 'node:timers/promises';
    import { ensureBase } from ${JSON.stringify(helper)};
    const [tsv, sweep, release] = process.argv.slice(1);
    const contents = (path) => existsSync(path) ? readFileSync(path, 'utf8') : undefined;
    const reused = await ensureBase({
      tsv, sweep, expectedSheets: ['goldens/a.yaml', 'goldens/b.yaml'],
      prepare: () => { console.log('prepare'); return process.cwd(); },
      write: (_cwd, script, target) => {
        if (script === 'sweep') {
          const previous = contents(sweep);
          writeFileSync(target, ${JSON.stringify(sweepRow)});
          if (contents(sweep) !== previous) throw new Error('partial sweep published');
          return;
        }
        const previousCorpus = contents(tsv);
        const previousTimings = contents(tsv + '.timings.tsv');
        writeFileSync(target, ${JSON.stringify(header)});
        writeFileSync(target + '.timings.tsv', 'file\\ttotalMs\\n');
        if (contents(tsv) !== previousCorpus || contents(tsv + '.timings.tsv') !== previousTimings) throw new Error('partial corpus published');
        console.log('corpus started');
        return (async () => {
          for (let attempt = 0; ${hold} && attempt < 500 && !existsSync(release); attempt++) await setTimeout(10);
          appendFileSync(target, ${JSON.stringify(firstRow + secondRow)});
          appendFileSync(target + '.timings.tsv', 'goldens/a.yaml\\t1\\n');
        })();
      },
    });
    console.log(reused ? 'reused' : 'built');
  `;
  const launcher = `
    import { startBaseBuild } from ${JSON.stringify(helper)};
    const [lockPath, ...args] = process.argv.slice(1);
    const child = startBaseBuild(args, lockPath);
    child.on('exit', (code) => { process.exitCode = code ?? 1; });
  `;
  const child = spawn(process.execPath, [
    '--input-type=module', '-e', launcher, join(dir, 'base.lock'),
    '--input-type=module', '-e', stub, corpus, sweep, releaseMeasure,
  ], {
    env: { ...process.env, PORTOGRAPH_TEST_LOCK: join(dir, `lane-${lane}.lock`), PORTOGRAPH_MIN_FREE_PCT: '0', PORTOGRAPH_MAX_LOAD: '10000' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return watch(child);
}

function watch(child: ChildProcess) {
  let output = '';
  const done = new Promise<number | null>((resolve, reject) => {
    child.on('close', resolve);
    child.on('error', reject);
  });
  const listeners: (() => void)[] = [];
  for (const stream of [child.stdout, child.stderr]) {
    stream?.on('data', (chunk: Buffer) => {
      output += chunk.toString();
      for (const listener of listeners) listener();
    });
  }
  return {
    async until(pattern: RegExp) {
      await Promise.race([
        done,
        new Promise<void>((resolve) => {
          const check = () => { if (pattern.test(output)) resolve(); };
          listeners.push(check);
          check();
        }),
      ]);
      expect(output).toMatch(pattern);
    },
    async result() { return { code: await done, output }; },
  };
}

it('builds a complete base once when two lanes request it', async () => {
  const first = build('one', true);
  let second: ReturnType<typeof build> | undefined;
  try {
    await first.until(/corpus started/);
    second = build('two');
    await second.until(/waiting for the test lock|corpus started/);
    expect(() => readFileSync(corpus)).toThrow(/ENOENT/);
    expect(() => readFileSync(sweep)).toThrow(/ENOENT/);
  } finally {
    writeFileSync(releaseMeasure, '');
    await Promise.all([first.result(), second?.result()]);
  }
  expect(await first.result()).toEqual({ code: 0, output: expect.stringContaining('built') });
  expect(await second.result()).toEqual({ code: 0, output: expect.stringContaining('reused') });
  expect((await second.result()).output).not.toContain('prepare');
  expect(readFileSync(corpus, 'utf8')).toBe(header + firstRow + secondRow);
  expect(readFileSync(corpus + '.timings.tsv', 'utf8')).toBe('file\ttotalMs\ngoldens/a.yaml\t1\n');
  expect(readFileSync(sweep, 'utf8')).toBe(sweepRow);
});

it.each([
  ['missing header', firstRow + secondRow],
  ['missing row', header + firstRow],
])('rebuilds a cached corpus with a %s', async (_label, cachedCorpus) => {
  writeFileSync(corpus, cachedCorpus);
  writeFileSync(sweep, sweepRow);
  const job = await build('one').result();
  expect(job).toEqual({ code: 0, output: expect.stringContaining('built') });
  expect(readFileSync(corpus, 'utf8')).toBe(header + firstRow + secondRow);
  expect(readFileSync(sweep, 'utf8')).toBe(sweepRow);
});
