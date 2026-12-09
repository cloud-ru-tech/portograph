export type ChangelogVerdict = { ok: true; skipped: boolean } | { ok: false; reason: string };
export function acquireWorktreeGateLock(gitDir: string, pid?: number): () => void;
export function unreleasedSection(changelogText: string | undefined): string | undefined;
export function checkChangelogRequirement(input: { srcChangedFiles: readonly string[]; baseChangelog: string; headChangelog: string }): ChangelogVerdict;
