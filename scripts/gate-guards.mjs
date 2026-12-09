/**
 * Mechanical guards for `scripts/gate-branch.mjs`:
 * 1. Per-worktree `<git-dir>/gate.lock` PID file read by `.githooks/pre-merge-commit` to block
 *    concurrent merges into a worktree while its gate runs.
 * 2. Changelog check: when `src/` differs from `main`, `CHANGELOG.md` `## [Unreleased]` must change.
 */
import { existsSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { alive } from './test-runner-lib.mjs';

/**
 * Write `<gitDir>/gate.lock` with `pid` and return an idempotent `release()` that removes it if it
 * still holds `pid`. Refuses if another live PID already holds `<gitDir>/gate.lock`.
 */
export function acquireWorktreeGateLock(gitDir, pid = process.pid) {
  const lockPath = join(gitDir, 'gate.lock');
  if (existsSync(lockPath)) {
    const existingText = readFileSync(lockPath, 'utf8').split(/\r?\n/)[0].trim();
    const existingPid = /^\d+$/.test(existingText) ? Number(existingText) : undefined;
    if (existingPid !== undefined && existingPid !== pid && alive(existingPid)) {
      throw new Error(`another gate:branch (pid ${existingPid}) is already running in this worktree (${lockPath})`);
    }
  }
  writeFileSync(lockPath, `${pid}\n`);
  let released = false;
  const cleanup = () => {
    if (released) return;
    released = true;
    try {
      if (existsSync(lockPath) && readFileSync(lockPath, 'utf8').split(/\r?\n/)[0].trim() === String(pid)) {
        unlinkSync(lockPath);
      }
    } catch { /* already gone */ }
  };
  const onSignal = (signal) => {
    cleanup();
    process.off('exit', cleanup);
    process.kill(process.pid, signal);
  };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'];
  process.on('exit', cleanup);
  for (const signal of signals) process.once(signal, onSignal);
  return () => {
    process.off('exit', cleanup);
    for (const signal of signals) process.off(signal, onSignal);
    cleanup();
  };
}

/**
 * Normalized text of the `## [Unreleased]` section of a `CHANGELOG.md` file (trailing whitespace
 * and outer blank lines trimmed), or undefined when no `## [Unreleased]` heading exists.
 */
export function unreleasedSection(changelogText) {
  if (typeof changelogText !== 'string') return undefined;
  const lines = changelogText.replace(/\r\n/g, '\n').split('\n');
  const start = lines.findIndex((line) => /^## \[Unreleased\]\s*$/.test(line));
  if (start < 0) return undefined;
  const body = [];
  for (let index = start + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (/^## \[/.test(line) || /^\[[^\]]+\]:\s/.test(line)) break;
    body.push(line.trimEnd());
  }
  while (body.length > 0 && body[0] === '') body.shift();
  while (body.length > 0 && body[body.length - 1] === '') body.pop();
  return body.join('\n');
}

/**
 * Verify that a branch modifying `src/` also modifies `CHANGELOG.md`'s `## [Unreleased]` section.
 * Test-only, docs-only, or scripts-only branches (`srcChangedFiles.length === 0`) pass.
 */
export function checkChangelogRequirement({ srcChangedFiles, baseChangelog, headChangelog }) {
  if (srcChangedFiles.length === 0) return { ok: true, skipped: true };
  const baseSection = unreleasedSection(baseChangelog);
  const headSection = unreleasedSection(headChangelog);
  if (headSection === undefined) return { ok: false, reason: 'CHANGELOG.md has no ## [Unreleased] section' };
  if (baseSection === undefined) return { ok: false, reason: 'base CHANGELOG.md has no ## [Unreleased] section' };
  if (headSection === baseSection) {
    return { ok: false, reason: 'src/ changed without updating CHANGELOG.md ## [Unreleased]' };
  }
  return { ok: true, skipped: false };
}
