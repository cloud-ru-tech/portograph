import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import type { LayoutModel } from '../../src/index.js';
import { layout, parse, score } from '../../src/index.js';
import { expectedFramePath, isRoutedChord, orthogonalLeg } from '../../src/layout/frame-paths.js';
import { findPort } from '../../src/layout/row-paths.js';
import { checkFrameChordSheet, checkFrameChordTotals, endLegs, frameChordSheets, KNOWN_LONG_LEGS } from '../../scripts/frame-chord-sweep.js';
import { layoutGolden } from '../layout/golden-cache.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { withMoveBeforeGrow } from '../layout/move-before-grow.js';

/**
 * Ranked-groups ticket 91: the chord check read the 15 px stem of an orthogonal neighbour, not the vertical leg that runs on from it
 * to its gap row. A fan at 12 px pitch with a chord slanting 1.74 px toward a long leg passed the stem and stood at 8.8 px along the leg.
 */
const yaml = readFileSync(new URL('../../goldens/synthetic/a-chord-holds-clearance-along-a-neighbours-whole-leg.yaml', import.meta.url), 'utf8');
const api = { findPort, isRoutedChord, orthogonalLeg };

describe('a frame chord holds its clearance along a neighbour\'s whole leg', () => {
  let baseline!: LayoutModel;
  beforeAll(async () => {
    baseline = await layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
  }, 60000);

  /** The published model, with the core's bottom ports at 12 px pitch: chord port, then the transit's port beside it, and the chord's far port slanted. */
  function crowded(slant: number): { model: LayoutModel; chord: string } {
    const model = structuredClone(baseline);
    delete model.frozenChords;
    const core = model.nodes['core']!;
    const chord = model.links.find(link => link.attachments!.from.node === 'core' && link.attachments!.to.node === 'edge')!;
    const transit = model.links.find(link => link.attachments!.from.node === 'core' && link.attachments!.to.node === 'deep')!;
    const at = (ref: { node: string; ordinal?: number; name?: string }) => model.nodes[ref.node]!.ports.find(port => port.ref.ordinal === ref.ordinal && port.ref.name === ref.name)!;
    const near = at(chord.attachments!.from), leg = at(transit.attachments!.from), far = at(chord.attachments!.to);
    near.anchor!.x = 40; leg.anchor!.x = 52; far.anchor!.x = 40 + slant;
    // The other ports of the face stand well apart, and the other link is no held chord, so the pair under test is alone.
    core.ports.filter(port => port.side === 'bottom' && port !== near && port !== leg).forEach((port, i) => { port.anchor!.x = 300 + 60 * i; });
    for (const link of model.links) if (link !== chord && link.technique === 'straight') { delete link.technique; delete link.path; }
    return { model, chord: chord.id };
  }

  it("reads a lane link's leg to its lane mouth, not the 15 px stem", () => {
    const { model } = crowded(0);
    const transit = model.links.find(link => link.attachments!.to.node === 'deep' && link.attachments!.from.node === 'core')!;
    const leg = orthogonalLeg(model, transit, 'from')!;
    // The transit leaves by a lane, so its part ends at the lane mouth, a stem short of the lane top (332 - 10.75 - 15; 330 with Arial).
    // Verdana metrics (snack-theme ticket 157): 304.25 with Arial.
    expect(leg.to.y).toBeCloseTo(306.25, 6);
    expect(leg.to.x).toBe(leg.from.x);
  });

  it('admits an exactly vertical chord beside the leg', () => {
    const { model, chord } = crowded(0);
    expect(expectedFramePath(model, model.links.find(link => link.id === chord)!)).toBeDefined();
  });

  it('refuses a chord that slants 1.74 px toward the leg: it passes the stem and fails the leg', () => {
    const { model, chord } = crowded(1.74);
    expect(expectedFramePath(model, model.links.find(link => link.id === chord)!)).toBeUndefined();
  });

  it('publishes the fixture with no G6 violation', () => {
    expect(score(baseline).snapshot.gates.G6.violations).toEqual([]);
    expect(baseline.removedLinks ?? []).toEqual([]);
  });

  // Review of ticket 91, finding 1: the bound must be an upper bound on every leg the plan seats. Each published first or last vertical run of a
  // routed link that is not a chord is compared with `orthogonalLeg` on the same published model.
  // Ticket 95: a frame chord never leaves its tier gap. `standaloneChord` refuses a link that spans a tier band it does not end in, so no chord meets
  // a lane run or a drop in a band: the runs the leg bound clips at the band edge cannot come near a chord. Measured over every synthetic input.
  // One layout of each synthetic input took 497 s on the release CI of 0.3.0 (Node 24): the limit is 3 times that, above the 600 s of the slow project.
  it.skipIf(process.env.PORTOGRAPH_TEST_FRAME_CHORDS_IN_CORPUS === '1')('bounds every published end leg and keeps every published frame chord out of non-endpoint tier bands across the synthetic inputs', async () => {
    const names = frameChordSheets(new URL('../../goldens/synthetic/', import.meta.url));
    const checked: ReturnType<typeof checkFrameChordSheet>[] = [];
    const caught: { file: string; error: string }[] = [];
    for (const name of names) {
      let model: LayoutModel;
      try {
        model = await layoutGolden(`goldens/synthetic/${name}`);
      } catch (error) {
        caught.push({ file: name, error: error instanceof Error ? error.message : String(error) });
        continue;
      }
      checked.push(checkFrameChordSheet(api, model, name));
    }
    expect(caught).toEqual([]);
    checkFrameChordTotals(names, checked);
  }, 1500000);

  // Expected fail since the default flip (dense-16x9 ticket 45): a known defect of 0.3.0 with the option on (`KNOWN_LONG_LEGS`, dense-16x9 ticket 58).
  it.fails('bounds the end legs the option-on run leaves past their bound (KNOWN_LONG_LEGS)', async () => {
    for (const key of KNOWN_LONG_LEGS) {
      const name = key.split(' ')[0]!;
      const model = await layout(withMoveBeforeGrow(parse(readFileSync(new URL(`../../goldens/synthetic/${name}`, import.meta.url), 'utf8'))), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
      const leg = endLegs(api, model, name).find(item => item.key === key)!;
      expect(leg.published, key).toBeLessThanOrEqual(leg.bound + 1e-6);
    }
  });
  // Under the default, the growth choice (dense-16x9 ticket 60) keeps the option-off run of these sheets, and their end legs stand in their bound.
  it('bounds the end legs of the KNOWN_LONG_LEGS sheets under the default, by the growth choice', async () => {
    for (const key of KNOWN_LONG_LEGS) {
      const name = key.split(' ')[0]!;
      const model = await layoutGolden('goldens/synthetic/' + name);
      const leg = endLegs(api, model, name).find(item => item.key === key)!;
      expect(leg.published, key).toBeLessThanOrEqual(leg.bound + 1e-6);
    }
  });
});
