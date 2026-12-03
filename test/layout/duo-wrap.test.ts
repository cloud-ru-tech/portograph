// @isolated-test: the restore cases share this file's stage snapshots.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { duoFrames } from '../../src/layout/duo-frame.js';
import { restoreLayoutModel, withLayoutMutation } from '../../src/layout/mutation.js';
import { resolve } from '../../src/resolve/index.js';
import { sidesOne } from '../../src/layout/sides-one.js';
import { sizeNodes } from '../../src/layout/size.js';
import { skeleton } from '../../src/layout/skeleton.js';
import { sidesTwo } from '../../src/layout/sides-two.js';
import { rows } from '../../src/layout/rows.js';
import { lanes } from '../../src/layout/lanes.js';
import { flanks } from '../../src/layout/flanks.js';
import { centre } from '../../src/layout/centre.js';
import { bars } from '../../src/layout/bars.js';
import { bundles } from '../../src/layout/bundles.js';
import { bands } from '../../src/layout/bands.js';
import { route } from '../../src/route/index.js';
import { linkLabels } from '../../src/layout/link-labels.js';
import { placed, createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const yaml = readFileSync(new URL('../../goldens/synthetic/wrap-duo.yaml', import.meta.url), 'utf8');
const sorted = (model: LayoutModel): string => JSON.stringify(JSON.parse(serializeLayoutModel(model)), (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
const draw = (sheet: string) => layout(parse(sheet), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const frame = (model: LayoutModel) => model.freeze?.placedDuos?.find(duo => duo.id === 'pair-1')?.frame;

function scoreTriple(model: LayoutModel): number[] {
  const { counts, metrics, counters } = score(model).snapshot;
  return [counts.routed.turns + counts.overlay.turns, metrics.crossings.count, counters.overlayTrackShares ?? 0];
}

const readers = (model: LayoutModel) => [restoreLayoutModel, ...(['link-labels', 'validate', 'emit'].includes(model.stage) ? [restoreFinalLayout] : [])];

async function stages(source: string): Promise<LayoutModel[]> {
  const out: LayoutModel[] = [];
  const keep = (model: LayoutModel) => {
    out.push(restoreLayoutModel(sorted(model)));
    return model;
  };
  let model = keep(resolve(parse(source)));
  model = keep(sidesOne(model));
  model = keep(sizeNodes(model));
  model = keep(await skeleton(model, { createAttempt }));
  for (const stage of [sidesTwo, rows, lanes, flanks, centre, bars, bundles, bands]) model = keep(stage(model));
  model = keep(await route(model, { createAttempt: createAvoidAttempt }));
  model = keep(linkLabels(model));
  model = keep(withLayoutMutation(model, 'validate', () => {}));
  keep(withLayoutMutation(model, 'emit', () => {}));
  return out;
}

let snapshots: Promise<LayoutModel[]> | undefined;
const allStages = () => snapshots ??= stages(yaml);

describe('a duo in a wrapped row', () => {
  it('reserves one frame-sized slot per duo at stage 5', async () => {
    const model = await placed(yaml);
    const wrap = model.rowWraps?.[0];
    expect(wrap).toMatchObject({ group: 'leaves', lines: 2,
      units: [['lf-1a', 'lf-1b'], ['lf-2a', 'lf-2b'], ['lf-3a', 'lf-3b'], ['lf-4a', 'lf-4b']] });
    const byLeft = new Map(duoFrames(model).map(item => [item.duo.left, item.bounds]));
    for (const [at, [left]] of wrap!.units.entries()) {
      expect(wrap!.widths[at]).toBeCloseTo(byLeft.get(left!)!.width);
      expect(wrap!.heights[at]).toBeCloseTo(byLeft.get(left!)!.height);
    }
    expect(wrap!.stems).toHaveLength(4);
    expect(restoreLayoutModel(sorted(model)).rowWraps).toEqual(model.rowWraps);
  });

  it('keeps eight straight bar drops and four straight duo links through emit', async () => {
    const model = await draw(yaml);
    expect(model.rowWraps?.[0]?.units).toHaveLength(4);
    expect(model.links).toHaveLength(12);
    expect(model.links.every(item => !item.removed && item.path?.segments.length === 1)).toBe(true);
    const { gates, counts, counters } = score(model).snapshot;
    expect(Object.values(gates).flatMap(gate => gate.violations)).toEqual([]);
    expect(counts.routed.turns).toBe(0);
    expect(counters.overlayTrackShares ?? 0).toBe(0);
    expect(render(restoreFinalLayout(sorted(model)))).toBe(render(model));
  });

  it('restores every returned stage from sorted JSON and matches frames by duo id', async () => {
    for (const model of await allStages()) for (const restore of readers(model)) {
      const reordered = structuredClone(model);
      reordered.freeze?.placedDuos?.reverse();
      const saved = restore(sorted(reordered));
      expect(saved.rowWraps, model.stage).toEqual(model.rowWraps);
      expect(duoFrames(saved), model.stage).toEqual(duoFrames(model));
    }
  });

  it.each([
    ['frame box', (item: NonNullable<ReturnType<typeof frame>>) => { item.box.padding += 2; }],
    ['title side', (item: NonNullable<ReturnType<typeof frame>>) => { item.title!.side = 'top'; }],
    ['title band', (item: NonNullable<ReturnType<typeof frame>>) => { item.title!.height += 2; }],
  ] as const)('rejects a forged %s on a wrapped unit at every frozen boundary', async (part, forge) => {
    for (const model of await allStages()) for (const restore of readers(model)) {
      const forged = structuredClone(model);
      if (frame(forged) === undefined) {
        Object.assign(forged, { freeze: { placedDuos: [] } });
        expect(() => restore(sorted(forged)), model.stage).toThrow(/requires stage 5/i);
        continue;
      }
      expect(model.rowWraps?.[0]?.lines).toBe(2);
      forge(frame(forged)!);
      expect(() => restore(sorted(forged)), model.stage).toThrow(new RegExp(`pair-1.*${part}`));
    }
  });

  it('rejects split members and a forged hull width in either wrap record', async () => {
    const model = await draw(yaml);
    for (const restore of readers(model)) for (const which of ['model', 'frozen']) {
      const forged = structuredClone(model), copy = which === 'model' ? forged.rowWraps! : forged.freeze!.rowWraps!;
      copy[0]!.units[0] = ['lf-1a', 'lf-2b'];
      copy[0]!.units[1] = ['lf-2a', 'lf-1b'];
      expect(() => restore(sorted(forged)), which).toThrow(/leaves rule 2/);
      copy[0]!.units = structuredClone(model.rowWraps![0]!.units);
      copy[0]!.widths[0]! -= 20;
      expect(() => restore(sorted(forged)), which).toThrow(/leaves rule 3.*widths/);
    }
  });

  it.each([
    { name: 'authored titles', edit: (source: string) => source.replace('label: Pair 01', 'label: Pair 01, titleSide: top'), control: [0, 0, 0] },
    { name: 'downward drops', edit: (source: string) => source.replace('tier: 0', 'tier: 2'), control: [12, 2, 0] },
    { name: 'labelled strip', edit: (source: string) => source.replace('[lf-1a, lf-1b]\n  -', '[lf-1a, lf-1b, {label: Heartbeat}]\n  -'), control: [0, 0, 0] },
    { name: 'mixed units', edit: (source: string) => source
      .replace('  lf-4a:', '  ash: { group: leaves, label: Ash, class: switch }\n  lf-4a:')
      .replace('  - [sp, lf-4a]', '  - [sp, ash]\n  - [sp, lf-4a]'), control: [4, 1, 0] },
    { name: 'three lines', edit: (source: string) => source.replace('lines: 2', 'lines: 3'), control: [0, 0, 0] },
    { name: 'untitled frames', edit: (source: string) => source.replace(/, label: Pair 0[1-4]/g, ''), control: [0, 0, 0] },
  ])('pins the bends, crossings and track shares for $name', async ({ edit, control }) => {
    const source = edit(yaml), model = await draw(source);
    expect(model.rowWraps?.[0]?.units.filter(unit => unit.length === 2)).toHaveLength(4);
    expect(score(model).snapshot.passed).toBe(true);
    expect(scoreTriple(model)).toEqual([0, 0, 0]);
    expect(scoreTriple(await draw(source.replace(/duos:\n[\s\S]*?links:\n/, 'links:\n')))).toEqual(control);
  });

  it('refuses a routed link between a duo and a different unit', async () => {
    const model = await draw(yaml + '  - [lf-1b, lf-2a]\n');
    expect(model.wrapRequests?.[0]).toMatchObject({ state: 'declined', reason: 'link-inside' });
  });
});

it('assigns a free overlay wrap one slot per duo and restores that assignment by id', async () => {
  const source = readFileSync(new URL('../fixtures/duo-wrap/overlay-corner.yaml', import.meta.url), 'utf8');
  const draft = sizeNodes(sidesOne(resolve(parse(source))));
  await skeleton(draft, { createAttempt });
  const model = sidesTwo(draft, undefined, undefined, undefined, new Set(['row']));
  const wrap = model.rowWraps?.[0];
  expect(wrap?.slotOrder?.seats).toHaveLength(6);
  expect(wrap!.units.every(([left, right]) => Number(right!.slice(1)) === Number(left!.slice(1)) + 1)).toBe(true);
  for (const seat of wrap!.slotOrder!.seats) expect(wrap!.units[seat.slot]?.[0]).toBe(seat.node);
  const saved = structuredClone(model);
  saved.rowWraps![0]!.slotOrder!.seats.reverse();
  saved.freeze!.rowWraps![0]!.slotOrder!.seats.reverse();
  expect(restoreLayoutModel(sorted(saved)).rowWraps).toEqual(model.rowWraps);
  const unit = wrap!.units[0]!, wrong = saved.rowWraps![0]!.slotOrder!.seats.find(seat => seat.node === unit[0])!;
  wrong.node = unit[1]!;
  expect(() => restoreLayoutModel(sorted(saved))).toThrow(/unexpected.*seat/);
});

it('keeps an overlay away from a strip corner without losing the wrapped row', async () => {
  const source = readFileSync(new URL('../fixtures/duo-wrap/overlay-corner.yaml', import.meta.url), 'utf8');
  const model = await draw(source);
  expect(model.rowWraps?.[0]?.units).toHaveLength(6);
  expect(model.removedLinks ?? []).toEqual([]);
  expect(scoreTriple(model)).toEqual([12, 0, 0]);
  expect(restoreFinalLayout(sorted(model)).rowWraps).toEqual(model.rowWraps);
});

it('reserves the one-line span of a canton feed past a wrapped duo', async () => {
  const base = readFileSync(new URL('../../goldens/synthetic/a-canton-holds-a-taller-member.yaml', import.meta.url), 'utf8');
  const model = await placed(base + 'duos: {shelf-duo: {nodes: [s0, s1], label: Canopy}}\n'
    + 'links: [[s0, s1], [crag, dune]]\n');
  expect(model.rowWraps?.[0]).toMatchObject({ group: 'shelf#0', lines: 3, feedSpan: 847.5 });
  expect(model.rowWraps![0]!.units).toContainEqual(['s0', 's1']);
  expect(restoreLayoutModel(sorted(model)).rowWraps).toEqual(model.rowWraps);
});
