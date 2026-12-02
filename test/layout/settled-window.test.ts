import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse } from '../../src/index.js';
import { EPS } from '../../src/geometry/planar.js';
import { attemptTimings, resetAttemptTimings } from '../../src/layout/attempt-timings.js';
import { type AdoptedCopy, stepOverChords } from '../../src/layout/chord-clear.js';
import { verdictTap } from '../../src/layout/objective.js';
import { chordEnds } from '../../src/layout/overlay-paths.js';
import { createOverlayWindowReader, windowTarget, type OverlayWindowReader, type WindowInput } from '../../src/layout/overlay-window.js';
import { replayRegions, settleRound, trialSettle, type SettleReading } from '../../src/layout/placement-attempt.js';
import type { Side } from '../../src/model/geometry.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { resolve } from '../../src/resolve/index.js';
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

async function trialBase(name: string): Promise<LayoutModel> {
  let base: LayoutModel | undefined;
  resetAttemptTimings();
  attemptTimings.on = true;
  attemptTimings.hooks.base = draft => { base ??= structuredClone(draft); };
  try { await run(name); } finally {
    attemptTimings.on = false;
    resetAttemptTimings();
  }
  if (base === undefined) throw new Error(`The fixture ${name} made no placement attempt`);
  return base;
}

/** Two links feed the moving group and a third crosses its span. The foreign blocker has no links. */
function crossingWindow(mean: number) {
  const model = resolve(parse(`portograph: 2
groups:
  moving-row: { tier: 2 }
  west-row: { tier: 0 }
  east-row: { tier: 0 }
  block-row: { tier: 1 }
  bottom-row: { tier: 3 }
nodes:
  moving: { group: moving-row, ports: [p] }
  west: { group: west-row, ports: [p] }
  east: { group: east-row, ports: [p, r] }
  block: { group: block-row, ports: [p] }
  bottom: { group: bottom-row, ports: [p] }
links:
  - [west.p, moving.p, { class: sync }]
  - [east.p, moving.p, { class: sync }]
  - [east.p, bottom.p, { class: sync }]
`));
  const place = (id: string, x: number, y: number, side: Side): void => {
    const node = model.nodes[id]!, bounds = { x: x - 5, y, width: 10, height: 8 };
    node.bounds = bounds;
    model.groups[model.document.nodes[id]!.group]!.bounds = { ...bounds };
    const port = node.ports.find(item => item.ref.name === 'p')!;
    port.side = side;
    port.anchor = { x, y: side === 'bottom' ? y + bounds.height : y };
  };
  place('moving', 0, 95, 'top');
  place('west', -55, 0, 'bottom');
  place('east', 55, 0, 'bottom');
  place('block', -22, 50, 'top');
  place('bottom', -28, 150, 'top');
  const crossingPort = model.nodes.east!.ports.find(item => item.ref.name === 'r')!;
  crossingPort.side = 'right';
  crossingPort.anchor = { x: 60, y: 4 };
  const group = model.groups['moving-row']!;
  const input: WindowInput = { mean, range: { low: -65, high: 65 }, settled: new Set(Object.keys(model.groups).filter(id => id !== group.id)),
    overlays: model.links };
  return { model, group, input, crossingPort };
}

function expectInvalidation(window: ReturnType<typeof crossingWindow>, change: () => void): void {
  const { model, group, input } = window;
  const read = createOverlayWindowReader();
  const before = windowTarget(model, group, input);
  expect(read(model, group, input)).toStrictEqual(before);
  change();
  const after = windowTarget(model, group, input);
  expect(after).not.toStrictEqual(before);
  expect(read(model, group, input)).toStrictEqual(after);
}

describe('window reads in settled chord trials', () => {
  it('invalidates when the mean changes', () => {
    const window = crossingWindow(0);
    expectInvalidation(window, () => { window.input.mean = 11; });
  });

  it('invalidates when the permitted range narrows to the mean', () => {
    const window = crossingWindow(11);
    expectInvalidation(window, () => { window.input.range = { low: 11, high: 11 }; });
    expect(windowTarget(window.model, window.group, window.input).target).toBe(11);
  });

  it('invalidates when only a port anchor moves', () => {
    const window = crossingWindow(11);
    expectInvalidation(window, () => { window.model.nodes.moving!.ports[0]!.anchor!.x = 12; });
  });

  it('invalidates when only a foreign pill moves', () => {
    const window = crossingWindow(11);
    window.model.nodes.moving!.ports[0]!.anchor!.x = 12;
    const blocker = window.model.nodes.block!.ports[0]!;
    const bounds = { x: 90, y: 48, width: 70, height: 6 };
    blocker.pill = { owner: blocker.owner, layer: blocker.layer, bounds, size: { width: bounds.width, height: bounds.height }, textRotation: 0, radius: 3 };
    expectInvalidation(window, () => { bounds.x = -40; });
  });

  it('invalidates when a crossing partner uses another port on the same node', () => {
    const window = crossingWindow(11);
    window.model.nodes.moving!.ports[0]!.anchor!.x = 12;
    const crossing = window.model.links.find(link => link.attachments?.to.node === 'bottom')!;
    expectInvalidation(window, () => { crossing.attachments!.from = window.crossingPort.ref; });
  });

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
    const base = await trialBase('a-lower-rank-steps-off-the-chords-of-rank-0');
    const step = (settle: (probe: LayoutModel) => SettleReading) => {
      const model = structuredClone(base);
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

  it('replays the complete ordered verdict stream on full-trial window hits', async () => {
    const base = await trialBase('a-free-client-group-stands-where-its-overlay-links-cross-least');
    const cached = createOverlayWindowReader();
    const seen = new WeakSet<ReturnType<OverlayWindowReader>>();
    let hits = 0;
    const read: OverlayWindowReader = (model, group, input) => {
      const result = cached(model, group, input);
      if (seen.has(result)) hits++;
      seen.add(result);
      return result;
    };
    const replay = (settle: (probe: LayoutModel) => SettleReading) => {
      const probe = structuredClone(base);
      const verdicts: [string, string][] = [];
      verdictTap.sink = (name, value) => { verdicts.push([name, value]); };
      try {
        return { reading: settle(probe), placement: JSON.stringify(probe), verdicts };
      } finally { delete verdictTap.sink; }
    };
    const reference = replay(fullTrial);
    expect(reference.verdicts.filter(([name]) => name === 'pickTarget')).toHaveLength(2);
    expect(replay(probe => trialSettle(probe, true, read))).toStrictEqual(reference);
    expect(hits).toBe(0);
    const warm = replay(probe => trialSettle(probe, true, read));
    expect(hits).toBe(2);
    expect(warm).toStrictEqual(reference);
  });
});
