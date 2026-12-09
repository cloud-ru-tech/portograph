/**
 * Host power and sleep monitor for heavy jobs (`scripts/test-runner-lib.mjs`): warns at the start of
 * a job when macOS is on Battery Power, and reports Sleep/Wake/DarkWake events between job start and
 * end so sleep stalls are not mistaken for code faults.
 *
 * Uses `pmset -g stats` (~9 ms) at start and end as a fast filter, calling `pmset -g log` only when
 * sleep/wake counts changed (or `pmset -g stats` is unavailable). Env: `PORTOGRAPH_PMSET` replaces
 * `/usr/bin/pmset` (set to empty string to disable in unit fixtures).
 */
import { spawnSync } from 'node:child_process';
import process from 'node:process';

const EVENT_RE = /^(\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{4}) (Sleep|Wake|DarkWake)\s*$/;
const STAMP_RE = /^(\d{4}-\d{2}-\d{2}) (\d{2}:\d{2}:\d{2}) ([+-])(\d{2})(\d{2})$/;

function pmsetPath() {
  if (process.env.PORTOGRAPH_PMSET !== undefined) return process.env.PORTOGRAPH_PMSET === '' ? undefined : process.env.PORTOGRAPH_PMSET;
  return process.platform === 'darwin' ? '/usr/bin/pmset' : undefined;
}

function runPmset(args, { timeout = 5000, maxBuffer = 1 << 20 } = {}) {
  const binary = pmsetPath();
  if (binary === undefined) return undefined;
  const result = spawnSync(binary, args, {
    encoding: 'utf8',
    timeout,
    maxBuffer,
    env: { PATH: process.env.PATH ?? '/bin:/usr/bin:/usr/sbin:/sbin', LC_ALL: 'C' },
  });
  return result.error || result.status !== 0 ? undefined : result.stdout;
}

/** True when `pmset -g batt` reports that the host is running on Battery Power. */
export function isOnBattery(battOutput) {
  return typeof battOutput === 'string' && /Battery Power/.test(battOutput);
}

/** Parse `pmset -g stats` into `{ sleep, darkWake, userWake }`, or undefined if unreadable. */
export function parsePmsetStats(statsOutput) {
  if (typeof statsOutput !== 'string') return undefined;
  const read = (label) => {
    const match = new RegExp(`^${label}:\\s*(\\d+)\\s*$`, 'm').exec(statsOutput);
    return match ? Number(match[1]) : undefined;
  };
  const sleep = read('Sleep Count');
  const darkWake = read('Dark Wake Count');
  const userWake = read('User Wake Count');
  return sleep !== undefined && darkWake !== undefined && userWake !== undefined ? { sleep, darkWake, userWake } : undefined;
}

/** Parse a `pmset -g log` timestamp (`YYYY-MM-DD HH:MM:SS ±HHMM`) to epoch ms, or NaN. */
export function parsePmsetTimestamp(text) {
  const match = STAMP_RE.exec(text);
  if (!match) return Number.NaN;
  return Date.parse(`${match[1]}T${match[2]}${match[3]}${match[4]}:${match[5]}`);
}

/**
 * Extract `Sleep`, `Wake`, and `DarkWake` entries from `pmset -g log` whose timestamp falls within
 * `[floor(startMs), ceil(endMs)]` at 1-second resolution.
 */
export function parsePmsetLogEvents(logOutput, startMs, endMs) {
  if (typeof logOutput !== 'string' || logOutput === '') return [];
  const startFloor = Math.floor(startMs / 1000) * 1000;
  const endCeil = Math.ceil(endMs / 1000) * 1000;
  const events = [];
  for (const line of logOutput.split(/\r?\n/)) {
    const tab = line.indexOf('\t');
    if (tab < 0) continue;
    const match = EVENT_RE.exec(line.slice(0, tab));
    if (!match) continue;
    const ms = parsePmsetTimestamp(match[1]);
    if (Number.isNaN(ms) || ms < startFloor || ms > endCeil) continue;
    events.push({ stamp: match[1], ms, kind: match[2], detail: line.slice(tab + 1).trim() });
  }
  return events;
}

/** Format a human-readable warning for sleep/wake activity during a job, or undefined when none occurred. */
export function formatSleepReport({ events = [], statsDelta, logFailed = false }) {
  const sleepsFromLog = events.filter((event) => event.kind === 'Sleep').length;
  const wakesFromLog = events.filter((event) => event.kind === 'Wake' || event.kind === 'DarkWake').length;
  const sleepCount = sleepsFromLog > 0 ? sleepsFromLog : (statsDelta?.sleep ?? 0);
  const wakeCount = wakesFromLog > 0 ? wakesFromLog : ((statsDelta?.darkWake ?? 0) + (statsDelta?.userWake ?? 0));
  if (events.length === 0 && sleepCount === 0 && wakeCount === 0) return undefined;
  const headline = sleepCount > 0
    ? `host slept ${sleepCount} ${sleepCount === 1 ? 'time' : 'times'} during this run; failures may be stalls`
    : `host woke ${wakeCount} ${wakeCount === 1 ? 'time' : 'times'} during this run; failures may be stalls`;
  const lines = [headline];
  for (const event of events) lines.push(`  ${event.stamp} ${event.kind}  ${event.detail}`);
  if (events.length === 0 && logFailed && statsDelta !== undefined) {
    lines.push(`  pmset -g log could not be read (pmset -g stats delta: sleep=+${statsDelta.sleep}, darkWake=+${statsDelta.darkWake}, userWake=+${statsDelta.userWake})`);
  }
  return lines.join('\n');
}

/**
 * Start monitoring host power for one heavy job. Warns immediately if on Battery Power, and returns
 * `{ finish() }` which checks for sleep/wake events between start and end and warns when any occurred.
 */
export function beginPowerMonitor({ onWarn = () => {}, now = () => Date.now() } = {}) {
  if (pmsetPath() === undefined) return { finish() { return undefined; } };
  if (isOnBattery(runPmset(['-g', 'batt']))) {
    onWarn('host is on Battery Power; macOS sleep can stall workers and cause false timeouts');
  }
  const startMs = now();
  const startStats = parsePmsetStats(runPmset(['-g', 'stats']));
  return {
    finish() {
      const endMs = now();
      const endStats = parsePmsetStats(runPmset(['-g', 'stats']));
      const statsDelta = startStats !== undefined && endStats !== undefined
        ? {
          sleep: Math.max(0, endStats.sleep - startStats.sleep),
          darkWake: Math.max(0, endStats.darkWake - startStats.darkWake),
          userWake: Math.max(0, endStats.userWake - startStats.userWake),
        }
        : undefined;
      if (statsDelta !== undefined && statsDelta.sleep === 0 && statsDelta.darkWake === 0 && statsDelta.userWake === 0) {
        return undefined;
      }
      const log = runPmset(['-g', 'log'], { timeout: 20_000, maxBuffer: 128 << 20 });
      const events = log === undefined ? [] : parsePmsetLogEvents(log, startMs, endMs);
      const report = formatSleepReport({ events, statsDelta, logFailed: log === undefined });
      if (report !== undefined) onWarn(report);
      return report;
    },
  };
}
