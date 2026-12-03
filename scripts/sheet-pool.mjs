/** Assign longer sheets first. Keep each result at its input position, not its completion position. */
import { fork } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { relative, resolve } from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';
import { openPipeline, withGateLock } from './gate-lib.mjs';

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

/** Run exactly one task per sheet. Each child process owns a warm pipeline. */
export async function sheetPool(url, files, { directory, timingsPath, count, env = process.env }) {
  const jobs = sheetOrder(files, directory, timingsPath);
  const results = new Array(files.length);
  const children = [];
  let next = 0;
  let received = 0;
  try {
    await Promise.all(Array.from({ length: Math.min(count, jobs.length) }, async () => {
      // The ELK web-worker shim needs a process main thread to start solver workers.
      const child = fork(fileURLToPath(url), [WORKER_ARG], { env, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
      const exited = new Promise((done) => {
        child.once('exit', done);
        child.once('error', () => { if (child.pid === undefined) done(); });
      });
      children.push({ child, exited });
      await new Promise((done, reject) => {
        child.on('message', ({ index, result }) => {
          if (index !== undefined) {
            results[index] = result;
            received++;
          }
          if (next === jobs.length) child.disconnect();
          else {
            const rank = next++;
            child.send({ ...jobs[rank], rank, count: jobs.length }, (error) => { if (error) reject(error); });
          }
        });
        child.once('error', reject);
        child.once('exit', (code, signal) => {
          if (code === 0) done();
          else reject(new Error('sheet worker exited: ' + (signal ?? code)));
        });
      });
    }));
    if (received !== jobs.length) throw new Error('sheet pool did not return every result');
    return results;
  } catch (error) {
    for (const { child } of children) child.kill();
    await Promise.all(children.map(({ exited }) => exited));
    throw error;
  }
}

/** Use the worker entry point only with the private argument and an IPC channel. */
export const isSheetWorker = process.send !== undefined && process.argv[2] === WORKER_ARG;

/** Reply once per task. The parent closes the channel when the queue is empty. */
export async function runSheetWorker(run) {
  await withGateLock(async () => {
    const pipeline = await openPipeline();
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
      pipeline.close();
      if (process.connected) process.disconnect();
    }
  });
}
