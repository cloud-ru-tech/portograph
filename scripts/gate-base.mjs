import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, rmSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { COLUMNS, COLUMNS_BEFORE_CHOICE, COLUMNS_BEFORE_FALLBACK, COLUMNS_BEFORE_SCENE, CorpusTsvError, readCorpusTsv } from './gate-lib.mjs';

const BASE_LOCK = '/tmp/portograph-gate-base.lock';
export const CORPUS_HEADERS = [COLUMNS, COLUMNS_BEFORE_SCENE, COLUMNS_BEFORE_CHOICE, COLUMNS_BEFORE_FALLBACK].map((columns) => columns.join('\t'));

function completeCorpus(path, expectedSheets) {
  if (!existsSync(path)) return false;
  try {
    const { columns, rows } = readCorpusTsv(path);
    return CORPUS_HEADERS.includes(columns.join('\t')) && expectedSheets.every((file) => rows.has(file));
  } catch (error) {
    if (error instanceof CorpusTsvError) return false;
    throw error;
  }
}

/** Publish each complete measurement by rename. The corpus file is published after its timings. */
export async function measure(cwd, tsv, sweep, write, only) {
  for (const [script, target] of [['corpus', tsv], ['sweep', sweep]]) {
    if (only !== undefined && only !== script) continue;
    const partial = `${target}.${randomUUID()}.partial`;
    const timings = `${partial}.timings.tsv`;
    try {
      await write(cwd, script, partial, target);
      if (existsSync(timings)) renameSync(timings, `${target}.timings.tsv`);
      renameSync(partial, target);
    } finally {
      rmSync(partial, { force: true });
      rmSync(timings, { force: true });
    }
  }
}

/** Check the cache and prepare the worktree only after the caller takes the base lock. */
export async function ensureBase({ tsv, sweep, expectedSheets, prepare, write }) {
  const needTsv = !completeCorpus(tsv, expectedSheets);
  const needSweep = !existsSync(sweep);
  if (!needTsv && !needSweep) return true;
  await measure(prepare(), tsv, sweep, write, needTsv && needSweep ? undefined : needTsv ? 'corpus' : 'sweep');
  return false;
}

export function startBaseBuild(args, lockPath = BASE_LOCK) {
  // The branch gate takes its lane lock first, then the base lock. Base jobs use
  // the base lock for nested measurements and never wait for a lane lock.
  const env = { ...process.env, PORTOGRAPH_TEST_LOCK: lockPath };
  delete env.PORTOGRAPH_LOCK_HELD;
  const withLock = fileURLToPath(new URL('./with-lock.mjs', import.meta.url));
  return spawn(process.execPath, [withLock, 'gate:branch base', '--', process.execPath, ...args], { env, stdio: 'inherit' });
}
