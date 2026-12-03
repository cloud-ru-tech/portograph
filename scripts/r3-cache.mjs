/** Exchange written R3 layouts within one measurement. No cache hit skips either reversal. */
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import process from 'node:process';
import { readBuildStamp } from './ensure-build.mjs';
import { deadlineMs, ROOT } from './gate-lib.mjs';

const CACHE_FORMAT = 2;
const RUN_FILE = 'measurement';

function publish(path, text) {
  const partial = path + '.' + randomUUID() + '.partial';
  try {
    writeFileSync(partial, text);
    renameSync(partial, path);
  } finally {
    rmSync(partial, { force: true });
  }
}

/** Give each corpus run a new namespace, even if it uses an existing cache directory. */
export function startWrittenCache(directory = process.env.PORTOGRAPH_R3_CACHE_DIR) {
  if (directory === undefined) return undefined;
  const run = randomUUID();
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  publish(join(directory, RUN_FILE), run);
  return run;
}

function currentRun(directory) {
  try {
    return readFileSync(join(directory, RUN_FILE), 'utf8');
  } catch {
    // Without a measurement, R3 runs the written check.
    return undefined;
  }
}

const usable = (layout) => layout?.nodes && layout?.links && layout?.groups
  && layout.moveBeforeGrowRun?.failure === undefined && layout.deadlineHit !== true;

/** A cache is opt-in. The gate always gives it a new private directory. */
export function openWrittenCache(directory = process.env.PORTOGRAPH_R3_CACHE_DIR, run) {
  if (directory === undefined) return undefined;
  const measurement = run ?? currentRun(directory);
  if (measurement === undefined) return undefined;
  const build = readBuildStamp(ROOT);
  if (build === undefined) return undefined;
  const { locale, collation } = Intl.Collator().resolvedOptions();
  const namespace = [CACHE_FORMAT, measurement, ROOT, build.digest, deadlineMs(), process.env.PORTOGRAPH_CHECK_CACHES, locale, collation];
  const keyOf = (file, source) => createHash('sha256').update(JSON.stringify([...namespace, resolve(ROOT, file), source])).digest('hex');
  return {
    read(file, source) {
      if (currentRun(directory) !== measurement) return undefined;
      try {
        const path = join(directory, keyOf(file, source) + '.json');
        const layout = JSON.parse(readFileSync(path, 'utf8'));
        return usable(layout) ? layout : undefined;
      } catch {
        // A missing or unreadable cache entry leaves the original written check in place.
        return undefined;
      }
    },
    write(file, source, layout) {
      if (run === undefined || !usable(layout)) return;
      publish(join(directory, keyOf(file, source) + '.json'), JSON.stringify(layout));
    },
  };
}
