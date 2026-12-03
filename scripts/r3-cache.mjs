/** Exchange written R3 layouts within one measurement. No cache hit skips either reversal. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import process from 'node:process';
import { readBuildStamp } from './ensure-build.mjs';
import { deadlineMs, ROOT } from './gate-lib.mjs';

const CACHE_FORMAT = 1;

/** A cache is opt-in. The gate always gives it a new private directory. */
export function openWrittenCache(directory = process.env.PORTOGRAPH_R3_CACHE_DIR) {
  if (directory === undefined) return undefined;
  const build = readBuildStamp(ROOT);
  if (build === undefined) return undefined;
  const namespace = JSON.stringify([CACHE_FORMAT, ROOT, build.digest, deadlineMs(), process.env.PORTOGRAPH_CHECK_CACHES]);
  const keyOf = (source) => createHash('sha256').update(namespace).update('\0').update(source).digest('hex');
  return {
    read(source) {
      try {
        const path = join(directory, keyOf(source) + '.json');
        const layout = JSON.parse(readFileSync(path, 'utf8'));
        return layout?.nodes && layout?.links && layout?.groups ? layout : undefined;
      } catch {
        // A missing or unreadable cache entry leaves the original written check in place.
        return undefined;
      }
    },
    write(source, layout) {
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const path = join(directory, keyOf(source) + '.json');
      const partial = path + '.' + randomUUID() + '.partial';
      try {
        writeFileSync(partial, JSON.stringify(layout));
        renameSync(partial, path);
      } finally {
        rmSync(partial, { force: true });
      }
    },
  };
}
