import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, describe, expect, it } from 'vitest';
import {
  acquireWorktreeGateLock,
  checkChangelogRequirement,
  unreleasedSection,
} from '../../scripts/gate-guards.mjs';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const hooksDir = join(repoRoot, '.githooks');
const tempRoot = mkdtempSync(join(tmpdir(), 'pg-gate-guards-'));
afterAll(() => rmSync(tempRoot, { recursive: true, force: true }));

function gitIn(cwd: string, args: string[]) {
  return spawnSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.invalid',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.invalid',
      GIT_CONFIG_GLOBAL: '/dev/null',
      GIT_CONFIG_SYSTEM: '/dev/null',
    },
  });
}

describe('gate-guards: changelog requirement', () => {
  const baseChangelog = [
    '# Changelog',
    '',
    '## [Unreleased]',
    '',
    '## [0.5.1] - 2026-12-09',
    '',
    '### Changed',
    '',
    '- Initial entry.',
    '',
    '[Unreleased]: https://example.invalid/compare/v0.5.1...HEAD',
  ].join('\n');

  it('extracts normalized ## [Unreleased] section and returns undefined when missing', () => {
    expect(unreleasedSection(baseChangelog)).toBe('');
    expect(unreleasedSection('# Changelog\n\n## [0.5.1] - 2026-12-09\n')).toBeUndefined();
    const withEntry = baseChangelog.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Fixed\n\n- A bug.   \n');
    expect(unreleasedSection(withEntry)).toBe('### Fixed\n\n- A bug.');
  });

  it('passes test-only or docs-only branches when src/ has no diff', () => {
    expect(checkChangelogRequirement({
      srcChangedFiles: [],
      baseChangelog,
      headChangelog: baseChangelog,
    })).toEqual({ ok: true, skipped: true });
  });

  it('fails when src/ differs from base and ## [Unreleased] did not change', () => {
    const unchanged = checkChangelogRequirement({
      srcChangedFiles: ['src/layout/bars.ts'],
      baseChangelog,
      headChangelog: baseChangelog,
    });
    expect(unchanged.ok).toBe(false);
    if (!unchanged.ok) expect(unchanged.reason).toMatch(/CHANGELOG\.md ## \[Unreleased\]/);

    // Editing an older version section or whitespace only must still fail.
    const editedOld = baseChangelog.replace('- Initial entry.', '- Edited old entry.');
    expect(checkChangelogRequirement({
      srcChangedFiles: ['src/layout/bars.ts'],
      baseChangelog,
      headChangelog: editedOld,
    }).ok).toBe(false);

    const whitespaceOnly = baseChangelog.replace('## [Unreleased]\n', '## [Unreleased]\n   \n');
    expect(checkChangelogRequirement({
      srcChangedFiles: ['src/layout/bars.ts'],
      baseChangelog,
      headChangelog: whitespaceOnly,
    }).ok).toBe(false);
  });

  it('passes when src/ differs from base and ## [Unreleased] changed', () => {
    const updated = baseChangelog.replace('## [Unreleased]\n', '## [Unreleased]\n\n### Fixed\n\n- Fixed bar alignment.\n');
    expect(checkChangelogRequirement({
      srcChangedFiles: ['src/layout/bars.ts'],
      baseChangelog,
      headChangelog: updated,
    })).toEqual({ ok: true, skipped: false });
  });
});

describe('gate-guards: worktree gate.lock and pre-merge-commit hook', () => {
  it('writes and removes gate.lock, and refuses a second live PID', () => {
    const dir = join(tempRoot, 'lock-unit');
    mkdirSync(dir, { recursive: true });
    const release = acquireWorktreeGateLock(dir, process.pid);
    const lockPath = join(dir, 'gate.lock');
    expect(existsSync(lockPath)).toBe(true);
    expect(readFileSync(lockPath, 'utf8').trim()).toBe(String(process.pid));

    // Another PID trying to take the lock while process.pid lives must fail.
    expect(() => acquireWorktreeGateLock(dir, process.pid + 1)).toThrow(/already running/);

    release();
    expect(existsSync(lockPath)).toBe(false);
    // Idempotent release does not throw.
    release();
  });

  it('pre-merge-commit blocks --no-ff merge in a locked worktree, allows another worktree, and allows stale PIDs', () => {
    const mainRepo = join(tempRoot, 'repo');
    const devWt = join(tempRoot, 'wt-dev');
    const otherWt = join(tempRoot, 'wt-other');
    mkdirSync(mainRepo, { recursive: true });
    expect(gitIn(mainRepo, ['init', '-b', 'main']).status).toBe(0);
    expect(gitIn(mainRepo, ['config', 'core.hooksPath', hooksDir]).status).toBe(0);
    writeFileSync(join(mainRepo, 'a.txt'), 'base\n');
    expect(gitIn(mainRepo, ['add', 'a.txt']).status).toBe(0);
    expect(gitIn(mainRepo, ['commit', '-m', 'init']).status).toBe(0);

    // Create a feature commit to merge.
    expect(gitIn(mainRepo, ['checkout', '-b', 'ticket-60']).status).toBe(0);
    writeFileSync(join(mainRepo, 'ticket.txt'), 'change\n');
    expect(gitIn(mainRepo, ['add', 'ticket.txt']).status).toBe(0);
    expect(gitIn(mainRepo, ['commit', '-m', 'ticket 60']).status).toBe(0);
    expect(gitIn(mainRepo, ['checkout', 'main']).status).toBe(0);

    // Add two linked worktrees.
    expect(gitIn(mainRepo, ['worktree', 'add', '-b', 'dev', devWt, 'main']).status).toBe(0);
    expect(gitIn(mainRepo, ['worktree', 'add', '-b', 'other', otherWt, 'main']).status).toBe(0);

    const devGitDir = resolve(devWt, gitIn(devWt, ['rev-parse', '--git-dir']).stdout.trim());
    const release = acquireWorktreeGateLock(devGitDir, process.pid);
    try {
      // Merging into the locked worktree must be refused by pre-merge-commit.
      const blocked = gitIn(devWt, ['merge', '--no-ff', '--no-edit', 'ticket-60']);
      expect(blocked.status).not.toBe(0);
      expect(blocked.stderr).toMatch(/pre-merge-commit: refusing merge: gate:branch/);
      expect(gitIn(devWt, ['merge', '--abort']).status).toBe(0);

      // Merging into another worktree succeeds while devWt is locked.
      const allowedOther = gitIn(otherWt, ['merge', '--no-ff', '--no-edit', 'ticket-60']);
      expect(allowedOther.status).toBe(0);
    } finally {
      release();
    }

    // A stale PID in gate.lock does not block the merge.
    const dead = spawnSync(process.execPath, ['-e', '']);
    writeFileSync(join(devGitDir, 'gate.lock'), `${dead.pid}\n`);
    const afterStale = gitIn(devWt, ['merge', '--no-ff', '--no-edit', 'ticket-60']);
    expect(afterStale.status).toBe(0);
  });
});
