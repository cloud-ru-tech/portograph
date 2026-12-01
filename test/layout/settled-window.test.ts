import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse } from '../../src/index.js';
import { EPS } from '../../src/geometry/planar.js';
import { attemptTimings, resetAttemptTimings } from '../../src/layout/attempt-timings.js';
import { type AdoptedCopy, stepOverChords } from '../../src/layout/chord-clear.js';
import { verdictTap } from '../../src/layout/objective.js';
import { chordEnds } from '../../src/layout/overlay-paths.js';
import { createOverlayWindowReader, windowTarget } from '../../src/layout/overlay-window.js';
import { replayRegions, settleRound, trialSettle, type SettleReading } from '../../src/layout/placement-attempt.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const run = (name: string): Promise<LayoutModel> =>
  layout(parse(fixture(name)), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, testLiftOff: true });

/** The full trial before ticket 36. It uses the original window reader on every replay. */
function fullTrial(probe: LayoutModel): SettleReading {
  replayRegions(probe, true);
  const steps: SettleReading['steps'] = [];
  const shift = settleRound(probe, (step, changed) => { steps.push([step, changed]); }, true);
  return { shift, steps };
}

describe('window reads in settled chord trials', () => {
  it('matches the full reader for moved blockers, tolerance contacts and changed crossing partners', async () => {
    const source = await run('a-free-client-group-stands-where-its-overlay-links-cross-least');
    const mover = source.document.nodes['sh-1']!.group;
    const blocker = source.document.nodes['up-1']!.group;
    const read = createOverlayWindowReader();
    let seed = 36;
    const random = (): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    for (let i = 0; i < 48; i++) {
      const model = structuredClone(source);
      const group = model.groups[mover]!, body = model.nodes['up-1']!.bounds!;
      const overlays = model.links.filter(link => link.layer === 'overlay');
      const own = overlays.find(link => link.attachments?.to.node === 'sh-1')!;
      const crossing = overlays.find(link => link.attachments?.to.node === 'up-2')!;
      const y = chordEnds(model, own)!.head.face.y;
      body.x += (random() - 0.5) * 80;
      body.y = i < 3 ? y + [-2 * EPS, -EPS, 0][i]! : body.y + (random() - 0.5) * 60;
      const input = {
        mean: group.bounds!.x + group.bounds!.width / 2,
        range: { low: -Infinity, high: Infinity },
        settled: new Set(Object.keys(model.groups).filter(id => id !== mover)),
        overlays,
      };
      const first = read(model, group, input);
      expect(first).toStrictEqual(windowTarget(model, group, input));
      const copied = structuredClone(model);
      expect(read(copied, copied.groups[mover]!, { ...input, overlays: structuredClone(overlays) })).toBe(first);
      body.x += EPS;
      const moved = read(model, group, input);
      expect(moved).not.toBe(first);
      expect(moved).toStrictEqual(windowTarget(model, group, input));
      const inputWithoutBlocker = { ...input, settled: new Set([...input.settled].filter(id => id !== blocker)) };
      const hidden = read(model, group, inputWithoutBlocker);
      expect(hidden).toStrictEqual(windowTarget(model, group, inputWithoutBlocker));
      const stood = body.x;
      body.x += 20;
      expect(read(model, group, inputWithoutBlocker)).toBe(hidden);
      body.x = stood;
      expect(read(model, group, input)).toBe(moved);
      expect(crossing.path).toBeDefined();
      crossing.path!.strokeWidth = 3;
      const restyled = read(model, group, input);
      expect(restyled).not.toBe(moved);
      expect(restyled).toStrictEqual(windowTarget(model, group, input));
    }
  });

  it('matches every full trial layout and verdict in the chord step', async () => {
    let base: LayoutModel | undefined;
    resetAttemptTimings();
    attemptTimings.on = true;
    attemptTimings.hooks.base = draft => { base ??= structuredClone(draft); };
    try { await run('a-lower-rank-steps-off-the-chords-of-rank-0'); } finally {
      attemptTimings.on = false;
      resetAttemptTimings();
    }
    expect(base).toBeDefined();
    const step = (settle: (probe: LayoutModel) => SettleReading) => {
      const model = structuredClone(base!);
      const trials: { layout: string; reading: SettleReading }[] = [];
      const verdicts: string[] = [];
      const out: { adopted?: AdoptedCopy } = {};
      verdictTap.sink = (name, value) => { verdicts.push(`${name} ${value}`); };
      try {
        const kept = stepOverChords(model, probe => {
          const reading = settle(probe);
          trials.push({ layout: JSON.stringify(probe), reading });
          return reading;
        }, new Set(), out);
        return { kept, trials, verdicts, adopted: JSON.stringify(out.adopted?.copy), layout: JSON.stringify(model) };
      } finally { delete verdictTap.sink; }
    };
    const reference = step(fullTrial);
    expect(reference.trials.length).toBeGreaterThanOrEqual(2);
    expect(reference.verdicts.some(value => value.startsWith('holdsSettled '))).toBe(true);
    const read = createOverlayWindowReader();
    expect(step(probe => trialSettle(probe, true, read))).toStrictEqual(reference);
  });
});
