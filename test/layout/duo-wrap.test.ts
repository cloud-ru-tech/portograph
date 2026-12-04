// @isolated-test: the restore cases share this file's stage snapshots.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import type { LayoutModel, WrapInput, WrapRefusalProof } from '../../src/model/layout.js';
import type { NormalisedDocument } from '../../src/model/document.js';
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
import { portId } from '../../src/layout/skeleton-graph.js';
import { wrapRefusalText } from '../../src/layout/wrap-refusal-proof.js';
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

function overlayCosts(model: LayoutModel): number[] {
  const { counts, counters } = score(model).snapshot;
  return [counts.overlay.turns, counts.overlay.crossings.pairs, counters.overlayTrackShares ?? 0];
}

const readers = (model: LayoutModel) => [restoreLayoutModel, ...(['link-labels', 'validate', 'emit'].includes(model.stage) ? [restoreFinalLayout] : [])];

async function stages(source: string | NormalisedDocument, wraps?: WrapInput): Promise<LayoutModel[]> {
  const out: LayoutModel[] = [];
  const keep = (model: LayoutModel) => {
    out.push(restoreLayoutModel(sorted(model)));
    return model;
  };
  let model = keep(resolve(typeof source === 'string' ? parse(source) : source, wraps === undefined ? {} : { wraps }));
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

  it('counts frame-sized duos once in auto and rejects an invented frame width', async () => {
    const source = yaml.replace('portograph: 2', 'portograph: 2\nlayout: { maxWidth: 650 }').replace('lines: 2', 'lines: auto');
    const model = await draw(source), choice = model.wrapInput?.auto?.choices?.[0];
    expect(choice).toMatchObject({ source: 'leaves', lines: 2 });
    expect(choice?.members).toHaveLength(4);
    expect(choice?.probes).toHaveLength(4);
    expect(Object.keys(choice!.preflight)).toHaveLength(8);
    const boxes = new Map(duoFrames(model).map(({ duo, bounds }) => [duo.left, bounds]));
    for (const { node, width, height } of choice!.members) {
      expect(width).toBeCloseTo(boxes.get(node)!.width);
      expect(height).toBeCloseTo(boxes.get(node)!.height);
    }
    expect(model.rowWraps?.[0]?.units.map(unit => unit.length)).toEqual([2, 2, 2, 2]);
    expect(model.canvas!.width).toBeLessThanOrEqual(650);
    expect(score(model).snapshot.passed).toBe(true);
    for (const stage of [model, ...await stages(model.document, model.wrapInput)]) {
      const forged = structuredClone(stage);
      forged.wrapInput!.auto!.choices![0]!.members[0]!.width -= 10;
      if (forged.freeze !== undefined) forged.freeze.wrapInput = structuredClone(forged.wrapInput!);
      for (const restore of readers(stage)) {
        expect(restore(sorted(stage)).rowWraps).toEqual(stage.rowWraps);
        expect(() => restore(sorted(forged)), stage.stage).toThrow(/preflight unit size/);
      }
    }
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

it('keeps one line when moving six intact duos adds overlay cost', async () => {
  const source = readFileSync(new URL('../fixtures/duo-wrap/overlay-corner.yaml', import.meta.url), 'utf8');
  const model = await draw(source);
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'overlay-cost' });
  expect(model.removedLinks ?? []).toEqual([]);
  const one = await draw(source.replace('lines: 2', 'lines: 1'));
  expect(overlayCosts(model)).toEqual(overlayCosts(one));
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

const reviewSheet = (name: string): string => readFileSync(new URL('../fixtures/duo-wrap/' + name + '.yaml', import.meta.url), 'utf8');

it.each([
  ['abort-opp-wrap', 'stem-pair'],
  ['stroke-48-same-wrap', 'face-pitch'],
  ['stroke-24-opposite-wrap', 'stem-blocked'],
  ['clean-clear-wrap', 'stem-blocked'],
])('%s returns the one-line drawing and a measured %s refusal', async (name, reason) => {
  const source = reviewSheet(name);
  const model = await draw(source);
  const request = model.wrapRequests?.find(item => item.source === 'row');
  expect(request).toMatchObject({ state: 'refused', refusal: reason });
  expect(model.rowWraps ?? []).toEqual([]);
  const one = await draw(source.replace('lines: 2', 'lines: 1'));
  expect(scoreTriple(model)).toEqual(scoreTriple(one));
  expect(score(model).snapshot.gates).toEqual(score(one).snapshot.gates);
  if (name === 'abort-opp-wrap' || name === 'clean-clear-wrap') expect(score(model).snapshot.passed).toBe(true);
  for (const restore of readers(model)) expect(restore(sorted(model)).wrapRequests).toEqual(model.wrapRequests);
});

it.each([
  ['small-one', { kind: 'unit-apart', group: 'row', order: ['a', 'c', 'b'] }, 'Row row does not seat each wrap unit in one run.'],
  ['two-one', { kind: 'stem-blocked', link: 'link-1', blocker: { kind: 'duo', id: 'cd' } }, 'link-1 does not clear duo cd.'],
  ['two-one', { kind: 'stem-blocked', link: 'link-1', blocker: { kind: 'node', id: 'd' } }, 'link-1 does not clear node d.'],
] as const)('rejects a fabricated retry on %s at each boundary', async (name, proof, text) => {
  for (const model of await stages(reviewSheet(name))) for (const restore of readers(model)) {
    const forged = structuredClone(model);
    forged.document.groups.row!.lines = 2;
    const records = {
      wrapInput: { refused: [{ source: 'row', refusal: proof.kind, text, proof }] },
      wrapRequests: [{ source: 'row', requested: 2, cells: ['row'], state: 'refused', refusal: proof.kind, text }],
    };
    Object.assign(forged, records);
    if (forged.freeze !== undefined) Object.assign(forged.freeze, records);
    expect(() => restore(sorted(forged)), model.stage).toThrow(/refusal/i);
  }
});

it('does not buy two lines at the price of worse overlays', async () => {
  const [wrapped, one, control] = await Promise.all(['wrap', 'one', 'control'].map(name => draw(reviewSheet('idle-3-' + name))));
  expect(overlayCosts(one!)).toEqual([0, 0, 0]);
  expect(overlayCosts(control!)).toEqual(overlayCosts(one!));
  expect(control!.rowWraps?.[0]?.lines).toBe(2);
  expect(overlayCosts(wrapped!)).toEqual(overlayCosts(one!));
  expect(wrapped!.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'overlay-cost' });
  expect(restoreFinalLayout(sorted(wrapped!)).wrapRequests).toEqual(wrapped!.wrapRequests);
  for (const restore of readers(wrapped!)) {
    const forged = structuredClone(wrapped!);
    for (const record of [forged, forged.freeze!]) {
      const proof = record.wrapInput!.refused![0]!.proof!;
      if (proof.kind !== 'overlay-cost') throw new Error('Expected the overlay comparison');
      proof.cost.wrapped.bends += 2;
      record.wrapInput!.refused![0]!.text = wrapRefusalText(proof);
      Object.assign(record.wrapRequests![0]!, { text: wrapRefusalText(proof) });
    }
    expect(() => restore(sorted(forged))).toThrow(/refusal overlay-cost/);
  }
});

it('does not let a real stage-4 checkpoint certify a different unit order', async () => {
  const source = reviewSheet('small-one').replace('lines: 1', 'lines: 2');
  const stage4 = await skeleton(sizeNodes(sidesOne(resolve(parse(source)))), { createAttempt });
  expect(stage4.groups.row!.rowOrder).toEqual(['a', 'b', 'c']);
  const proof: WrapRefusalProof = { kind: 'unit-apart', group: 'row', order: ['a', 'c', 'b'], trial: { layout: stage4 } };
  expect(() => resolve(parse(source), { wraps: { refused: [{ source: 'row', refusal: proof.kind, text: wrapRefusalText(proof), proof }] } }))
    .toThrow(/refusal unit-apart/);
});

it('does not let a real stage-5 seat certify a blocker on the wrong line', async () => {
  const source = reviewSheet('two-one').replace('lines: 1', 'lines: 2');
  const stage5 = await placed(source);
  expect(stage5.rowWraps?.[0]?.units).toEqual([['a', 'b'], ['c', 'd']]);
  const ends = stage5.links.find(link => link.id === 'link-1')!.attachments!;
  const own = [ends.from, ends.to].find(ref => ref.node === 'a')!;
  const proof: WrapRefusalProof = {
    kind: 'stem-blocked', link: 'link-1', blocker: { kind: 'duo', id: 'cd' },
    preflight: { end: { node: 'a', port: portId(own), link: 'link-1', side: 'top' }, distance: 0, need: 11.5 },
    trial: { layout: stage5 },
  };
  expect(() => resolve(parse(source), { wraps: { refused: [{ source: 'row', refusal: proof.kind, text: wrapRefusalText(proof), proof }] } }))
    .toThrow(/refusal stem-blocked/);
});

it.each([['one', 0], ['wrap', 2]] as const)('installs and restores the pinned sync duo path on %s', async (name, lines) => {
  const source = readFileSync(new URL('../../goldens/synthetic/duo-sync-' + name + '.yaml', import.meta.url), 'utf8');
  const model = await draw(source);
  expect(model.rowWraps?.[0]?.lines ?? 0).toBe(lines);
  expect(model.links[0]).toMatchObject({ layer: 'overlay', path: { segments: [expect.any(Object)] } });
  expect(score(model).snapshot.passed).toBe(true);
  for (const stage of await stages(source)) for (const restore of readers(stage)) expect(restore(sorted(stage)).links).toEqual(stage.links);
});

it('names duos in the link-inside note when the sheet has not declared a duo', async () => {
  const model = await draw(reviewSheet('link-inside'));
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'declined', reason: 'link-inside' });
  expect(model.diagnostics.some(item => item.message.includes('duos:'))).toBe(true);
});

it('requires the failed seat when a partner-body refusal is rewritten to name a lower-line node', async () => {
  const sheet = reviewSheet('partner-gap-wrap'), authentic = await draw(sheet);
  const proof = authentic.wrapInput?.refused?.[0]?.proof;
  expect(proof).toMatchObject({ kind: 'stem-blocked', blocker: { id: 'b' },
    preflight: { distance: 37.5, need: 43.75 }, trial: { layout: { stage: 'sides-two' } } });
  if (proof?.kind !== 'stem-blocked') throw new Error('Expected the partner-body refusal');
  const short = { kind: proof.kind, link: proof.link, blocker: { kind: 'node' as const, id: 'c' } };
  const text = wrapRefusalText(short);
  for (const model of await stages(authentic.document, authentic.wrapInput)) for (const restore of readers(model)) {
    expect(restore(sorted(model)).wrapInput).toEqual(model.wrapInput);
    const forged = structuredClone(model);
    for (const record of [forged, forged.freeze].filter(item => item !== undefined)) {
      Object.assign(record.wrapInput!.refused![0]!, { proof: short, text });
      Object.assign(record.wrapRequests![0]!, { text });
    }
    expect(() => restore(sorted(forged)), model.stage).toThrow(/refusal stem-blocked/);
  }
});

it('refuses only the overlay row that adds bends and crossings', async () => {
  const sheet = reviewSheet('two-rows-22');
  const model = await draw(sheet), control = await draw(sheet.replace('lines: 2', 'lines: 1'));
  expect(model.wrapRequests?.find(item => item.source === 'row')).toMatchObject({ state: 'refused', refusal: 'overlay-cost' });
  expect(model.wrapRequests?.find(item => item.source === 'light')).toMatchObject({ state: 'wrap', lines: 2 });
  expect(model.wrapInput?.refused).toEqual([expect.objectContaining({ source: 'row', proof: expect.objectContaining({
    group: 'row', cost: { wrapped: { bends: 4, pairs: 2, points: 2, shares: 0 }, oneLine: { bends: 0, pairs: 0, points: 0, shares: 0 } },
    trial: expect.objectContaining({ control: expect.objectContaining({
      rowWraps: [expect.objectContaining({ group: 'light', lines: 2 })],
    }) }),
  }) })]);
  expect(model.rowWraps?.map(item => item.group)).toEqual(['light']);
  expect(model.groups.light!.bounds!.width).toBeCloseTo(181.5, 1);
  expect(overlayCosts(model)).toEqual([0, 0, 0]);
  expect(score(model).snapshot.passed).toBe(true);
  expect(render(model)).toBe(render(control));
  for (const stage of await stages(sheet, model.wrapInput)) for (const restore of readers(stage)) {
    expect(restore(sorted(stage)).wrapRequests).toEqual(stage.wrapRequests);
  }
});

it('does not let the clean row borrow another row’s overlay refusal at any boundary', async () => {
  const model = await draw(reviewSheet('two-rows-22'));
  const paid = model.wrapInput?.refused?.find(item => item.source === 'row')?.proof;
  if (paid?.kind !== 'overlay-cost') throw new Error('Expected the overlay comparison');
  const sheet = reviewSheet('two-rows-22');
  const lightRequest = '  light:\n    tier: 2\n    shape: row\n    lines: ';
  const stagesWithLightOnOneLine = await stages(sheet.replace(lightRequest + '2', lightRequest + '1'));
  const lightControl = stagesWithLightOnOneLine.find(stage => stage.stage === 'bands')!;
  // Try the donor's comparison and a genuine one-line control of the wrong recipient.
  for (const stage of stagesWithLightOnOneLine) for (const restore of readers(stage)) for (const control of [paid.trial.control, lightControl]) {
    const proof = { ...paid, group: 'light', trial: { layout: paid.trial.layout, control } }, text = wrapRefusalText(proof);
    const forged = structuredClone(stage);
    forged.document.groups.light!.lines = 2;
    for (const record of [forged, forged.freeze].filter(item => item !== undefined)) {
      record.wrapInput = { refused: [{ source: 'light', refusal: proof.kind, text, proof }] };
      Object.assign(record.wrapRequests!.find(item => item.source === 'light')!, {
        requested: 2, state: 'refused', refusal: proof.kind, text,
      });
      const entry = record.wrapRequests!.find(item => item.source === 'light')!;
      if ('why' in entry) delete (entry as { why?: string }).why;
    }
    expect(() => restore(sorted(forged)), stage.stage).toThrow(/refusal overlay-cost/);
  }
});
