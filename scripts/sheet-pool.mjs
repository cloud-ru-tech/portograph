/**
 * Run one task per sheet in a pool of child processes. Assign longer sheets first. Keep each result at its input position, not its
 * completion position. A task that runs past the per-sheet deadline is killed with its process; the sheet gets the result of
 * `onTimeout`, and a new process takes the rest of the queue. The layout is synchronous, so only a process can stop it.
 */
import { fork } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { deadlineMs, openPipeline, withGateLock } from './gate-lib.mjs';

const DEFAULT_WORKERS = 2;
const MAX_WORKERS = 4;

/** The number of sheet workers in one lane. No worker takes a separate lane lock. */
export function sheetWorkers(name) {
  const count = Number(process.env[name] ?? DEFAULT_WORKERS);
  if (!Number.isInteger(count) || count < 1 || count > MAX_WORKERS) {
    throw new Error(name + ' must be an integer from 1 to ' + MAX_WORKERS);
  }
  return count;
}

/** Read earlier successful times. A missing or unreadable file gives no estimates. */
function readTimings(path) {
  const times = new Map();
  if (path === undefined) return times;
  try {
    const [header, ...rows] = readFileSync(path, 'utf8').trimEnd().split('\n');
    const columns = header.split('\t');
    const fileIndex = columns.indexOf('file');
    const timeIndex = columns.indexOf('totalMs');
    const statusIndex = columns.indexOf('status');
    if (fileIndex < 0 || timeIndex < 0 || statusIndex < 0) return times;
    for (const row of rows) {
      const fields = row.split('\t');
      const ms = Number(fields[timeIndex]);
      if (fields[statusIndex] === 'ok' && Number.isFinite(ms) && ms > 0) times.set(fields[fileIndex], ms);
    }
  } catch {
    // The timings only affect dispatch. A failure to read them must not skip any sheet.
  }
  return times;
}

function size(file) {
  try {
    return statSync(file).size;
  } catch {
    // The consumer reports a file it cannot read.
    return 0;
  }
}

/** Dispatch by known times first. Use file size for sheets without a time. Input position breaks a tie. */
export function sheetOrder(files, directory, timingsPath) {
  const times = readTimings(timingsPath);
  return files.map((file, index) => {
    const path = resolve(directory, file);
    const ms = times.get(file) ?? times.get(relative(directory, path));
    return { file, index, ms: ms ?? 0, bytes: ms === undefined ? size(path) : 0 };
  }).sort((a, b) => b.ms - a.ms || b.bytes - a.bytes || a.index - b.index);
}

const WORKER_ARG = '--sheet-worker';

/**
 * Run exactly one task per sheet. Each child process opens the pipeline once. `onTimeout(file, ms)` gives the result of a sheet whose task
 * passed `deadline` ms (default `deadlineMs()`); `onCrash(file, reason)` the result of a sheet whose process died during the task.
 */
export async function sheetPool(url, files, { directory, timingsPath, count, env = process.env, deadline = deadlineMs(), onTimeout, onCrash }) {
  const jobs = sheetOrder(files, directory, timingsPath);
  const results = new Array(files.length);
  const live = new Set();
  let next = 0;
  let received = 0;

  /** One child: it takes jobs until the queue is empty. A killed child resolves after the result of its sheet is set. */
  const lane = () => new Promise((done, reject) => {
    const child = fork(fileURLToPath(url), [WORKER_ARG], { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    live.add(child);
    let current;
    let timer;
    let ended = false;
    const finishJob = (result) => {
      clearTimeout(timer);
      results[current.index] = result;
      received++;
      current = undefined;
    };
    const send = () => {
      if (next === jobs.length) { child.disconnect(); return; }
      const rank = next++;
      current = jobs[rank];
      timer = setTimeout(() => {
        const job = current;
        finishJob(onTimeout === undefined ? { timeout: true } : onTimeout(job.file, deadline));
        ended = true;
        child.kill('SIGKILL');
        // The rest of the queue goes to a new child.
        lane().then(done, reject);
      }, deadline);
      child.send({ ...current, rank, count: jobs.length }, (error) => { if (error && !ended) reject(error); });
    };
    child.on('message', ({ index, result, ready }) => {
      if (ended) return;
      if (ready !== true && index !== undefined && current?.index === index) finishJob(result);
      send();
    });
    child.once('error', (error) => { if (!ended) { ended = true; reject(error); } });
    child.once('exit', (code, signal) => {
      live.delete(child);
      if (ended) return;
      ended = true;
      clearTimeout(timer);
      if (current !== undefined) {
        const reason = 'sheet worker exited: ' + (signal ?? code);
        if (onCrash === undefined) { reject(new Error(reason + ' during ' + current.file)); return; }
        finishJob(onCrash(current.file, reason));
        lane().then(done, reject);
        return;
      }
      if (code === 0) done();
      else reject(new Error('sheet worker exited: ' + (signal ?? code)));
    });
  });

  try {
    await Promise.all(Array.from({ length: Math.min(count, jobs.length) }, lane));
    if (received !== jobs.length) throw new Error('sheet pool did not return every result');
    return results;
  } catch (error) {
    for (const child of live) child.kill('SIGKILL');
    throw error;
  }
}

/** Use the worker entry point only with the private argument and an IPC channel. */
export const isSheetWorker = process.send !== undefined && process.argv[2] === WORKER_ARG;

/**
 * Reply once per task. The parent closes the channel when the queue is empty. `open()` gives the pipeline (default `openPipeline`), and
 * `run(pipeline, file, rank, count)` the result of one sheet; a result must be structured-clone data.
 */
export async function runSheetWorker(run, open = openPipeline) {
  await withGateLock(async () => {
    const pipeline = await open();
    try {
      await new Promise((done, reject) => {
        const send = (message) => process.send(message, (error) => { if (error) reject(error); });
        process.once('disconnect', done);
        process.on('message', async ({ file, index, rank, count }) => {
          try {
            send({ index, result: await run(pipeline, file, rank, count) });
          } catch (error) {
            reject(error);
          }
        });
        send({ ready: true });
      });
    } finally {
      pipeline.close?.();
      if (process.connected) process.disconnect();
    }
  });
}
