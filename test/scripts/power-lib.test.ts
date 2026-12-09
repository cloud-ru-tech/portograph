import { describe, expect, it } from 'vitest';
import {
  formatSleepReport,
  isOnBattery,
  parsePmsetLogEvents,
  parsePmsetStats,
  parsePmsetTimestamp,
} from '../../scripts/power-lib.mjs';

describe('power-lib', () => {
  it('detects Battery Power vs AC Power from pmset -g batt', () => {
    expect(isOnBattery("Now drawing from 'Battery Power'\n -InternalBattery-0\t80%; discharging\n")).toBe(true);
    expect(isOnBattery("Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged\n")).toBe(false);
    expect(isOnBattery(undefined)).toBe(false);
  });

  it('parses pmset -g stats counters', () => {
    expect(parsePmsetStats('Sleep Count:2648\nDark Wake Count:2556\nUser Wake Count:276\n')).toEqual({
      sleep: 2648,
      darkWake: 2556,
      userWake: 276,
    });
    expect(parsePmsetStats('malformed')).toBeUndefined();
  });

  it('filters Sleep, Wake, and DarkWake entries inside the job window and ignores non-sleep domains', () => {
    const log = [
      "2026-12-09 05:20:00 +0500 Sleep               \tEntering Sleep state before window",
      "2026-12-09 05:26:46 +0500 Sleep               \tEntering Sleep state due to 'Maintenance Sleep' 272 secs",
      "2026-12-09 05:26:48 +0500 Wake Requests       \t[*process=dasd request=SleepService]",
      "2026-12-09 05:26:48 +0500 PM Client Acks      \tDelays to Sleep notifications",
      "2026-12-09 05:31:18 +0500 DarkWake            \tDarkWake from Deep Idle [CDNP]",
      "2026-12-09 05:31:18 +0500 Kernel Client Acks  \tDelays to Wake notifications",
      "2026-12-09 05:35:00 +0500 Wake                \tWake from Deep Idle [CDNVA]",
      "2026-12-09 05:40:00 +0500 Sleep               \tEntering Sleep state after window",
    ].join('\n');
    const startMs = parsePmsetTimestamp('2026-12-09 05:25:00 +0500');
    const endMs = parsePmsetTimestamp('2026-12-09 05:36:00 +0500');
    const events = parsePmsetLogEvents(log, startMs, endMs);
    expect(events.map(event => [event.kind, event.stamp])).toEqual([
      ['Sleep', '2026-12-09 05:26:46 +0500'],
      ['DarkWake', '2026-12-09 05:31:18 +0500'],
      ['Wake', '2026-12-09 05:35:00 +0500'],
    ]);
  });

  it('formats singular and plural sleep counts, wake-only events, and stats fallback when log fails', () => {
    expect(formatSleepReport({ events: [], statsDelta: { sleep: 0, darkWake: 0, userWake: 0 } })).toBeUndefined();
    const oneSleep = formatSleepReport({
      events: [{ stamp: '2026-12-09 05:26:46 +0500', ms: 0, kind: 'Sleep', detail: 'Idle Sleep' }],
    });
    expect(oneSleep).toContain('host slept 1 time during this run; failures may be stalls');
    expect(oneSleep).toContain('2026-12-09 05:26:46 +0500 Sleep  Idle Sleep');

    const wakeOnly = formatSleepReport({
      events: [{ stamp: '2026-12-09 05:31:18 +0500', ms: 0, kind: 'DarkWake', detail: 'DarkWake from Deep Idle' }],
    });
    expect(wakeOnly).toContain('host woke 1 time during this run; failures may be stalls');

    const fallback = formatSleepReport({
      events: [],
      statsDelta: { sleep: 6, darkWake: 5, userWake: 1 },
      logFailed: true,
    });
    expect(fallback).toContain('host slept 6 times during this run; failures may be stalls');
    expect(fallback).toContain('pmset -g log could not be read');
  });
});
