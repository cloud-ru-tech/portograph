/**
 * The base measurement of `gate:branch`: build the corpus and sweep files of `main` once under the base lock, publish each by rename, and
 * reuse a complete one.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { existsSync, renameSync, rmSync } from 'node:fs';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { COLUMNS, CorpusTsvError, readCorpusTsv } from './gate-lib.mjs';

const BASE_LOCK = '/tmp/portograph-gate-base.lock';
/** The one corpus header the gate reuses: only like metrics compare. */
export const CORPUS_HEADERS = [COLUMNS.join('\t')];

function completeCorpus(path, expectedSheets) {
  if (!existsSync(path)) return false;
  try {
    const { columns, rows, incomparable } = readCorpusTsv(path);
    // A base that builds another engine is complete as it is: no measurement of it can compare.
    if (incomparable !== undefined) return true;
    return CORPUS_HEADERS.includes(columns.join('\t')) && expectedSheets.every((file) => rows.has(file));
  } catch (error) {
    if (error instanceof CorpusTsvError) return false;
    throw error;
  }
}

/** Publish each complete measurement by rename. Publish the report after its sidecars. */
export async function measure(cwd, tsv, sweep, write, only) {
  for (const [script, target] of [['corpus', tsv], ['sweep', sweep]]) {
    if (only !== undefined && only !== script) continue;
    const partial = `${target}.${randomUUID()}.partial`;
    const sidecars = ['.timings.tsv', '.diagnostics.tsv'];
    try {
      await write(cwd, script, partial, target);
      for (const suffix of sidecars) {
        if (existsSync(partial + suffix)) renameSync(partial + suffix, target + suffix);
      }
      renameSync(partial, target);
    } finally {
      rmSync(partial, { force: true });
      for (const suffix of sidecars) rmSync(partial + suffix, { force: true });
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
