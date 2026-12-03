import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { bands, bars, bundles, centre, FINAL_STAGES, findPort, flanks, lanes, layout, parse, rebuildNodeGeometry, render, resolve, restoreFinalLayout,
  restoreLayoutModel, route, rows, serializeLayoutModel, sidesOne, sidesTwo, sizeNodes, skeleton, withLayoutMutation } from '../../src/internal.js';
import type { LayoutModel, WrapRefusalProof } from '../../src/model/layout.js';
import { EPS, segmentRectDistance } from '../../src/geometry/planar.js';
import { WrapPlacementRefusal } from '../../src/layout/placement-refusal.js';
import { validateRowWraps } from '../../src/layout/placed-wrap.js';
import { stemOf } from '../../src/layout/read/lines.js';
import { moveGroup } from '../../src/layout/skeleton-geometry.js';
import { portId } from '../../src/layout/skeleton-graph.js';
import { provedRefusal, wrapDropsOf } from '../../src/layout/wrap-refusal-proof.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const prediction = '../../goldens/synthetic/an-idle-bar-port-pushes-a-slot.yaml';
const member = '../fixtures/row-wrap-bundles-review/g6-2.yaml';
const neighbour = '../fixtures/row-wrap-bundles-review/jog-2.yaml';
const stem = '../../goldens/synthetic/a-stem-between-two-bodies-at-the-least-distance.yaml';
const sheet = (file: string): string => readFileSync(new URL(file, import.meta.url), 'utf8');
const reviewSheet = (name: string): string => sheet('../fixtures/row-wrap-refusal-review/' + name + '.yaml');
const solver = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };

it.each(['plan', 'prediction', 'transit', 'path', 'bar-member', 'bar-neighbour'] as const)(
  'rejects an unbound %s claim on resolve', kind => {
    const yaml = sheet(kind === 'bar-member' ? member : kind === 'bar-neighbour' ? neighbour : prediction);
    const doc = parse(yaml), model = resolve(doc), drops = wrapDropsOf(model, 'shelf');
    const drop = drops[0]!, link = drop.link.id, port = portId(drop.far);
    let proof: WrapRefusalProof;
    if (kind === 'plan') proof = { kind: 'stem-blocked', link, blocker: { kind: 'node', id: drops.find(d => d.own.node !== drop.own.node)!.own.node } };
    else if (kind === 'bar-member') proof = { kind: 'bundle-bent', why: kind, link, port, bundle: drop.link.bundle!, wanted: 11, given: 12 };
    else if (kind === 'bar-neighbour') {
      const peer = model.links.find(item => item.attachments?.from.node === 'amber' && item.attachments.to.node === 't')!;
      proof = { kind: 'bundle-bent', why: kind, link, port, bundle: drop.link.bundle!,
        displaced: { link: peer.id, port: portId(peer.attachments!.from), wanted: 11, given: 12 } };
    } else proof = { kind: 'bar-slot', why: kind, link, port, wanted: 11, given: 12 };
    expect(() => resolve(doc, { wraps: { refused: [{ source: 'shelf', ...provedRefusal(proof) }] } })).toThrow(/cannot raise refusal/);
  },
);

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item)]));
}

const saved = (model: LayoutModel): string => JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model))));

async function* boundaries(final: LayoutModel): AsyncGenerator<LayoutModel> {
  const early = resolve(final.document, { wraps: final.wrapInput! });
  yield early;
  yield sidesOne(early);
  yield sizeNodes(early);
  await skeleton(early, { createAttempt });
  yield early;
  let state = early;
  for (const step of [sidesTwo, rows, lanes, flanks, centre, bars, bundles, bands]) {
    state = step(state);
    yield state;
  }
  yield await route(state, { createAttempt: createAvoidAttempt });
  yield final;
  const validated = withLayoutMutation(final, 'validate', () => {});
  yield validated;
  yield withLayoutMutation(validated, 'emit', () => {});
}

function forged(model: LayoutModel, proof: WrapRefusalProof): LayoutModel {
  const draft = structuredClone(model), { refusal, text } = provedRefusal(proof);
  const source = draft.wrapInput!.refused![0]!.source;
  const old = draft.wrapInput!.refused![0]!.text;
  for (const input of [draft.wrapInput, draft.freeze?.wrapInput]) {
    Object.assign(input?.refused?.find(entry => entry.source === source) ?? {}, { refusal, proof, text });
  }
  for (const requests of [draft.wrapRequests, draft.freeze?.wrapRequests]) {
    Object.assign(requests?.find(item => item.source === source) ?? {}, { refusal, text });
  }
  for (const note of draft.diagnostics.filter(item => item.code === 'ROW_WRAP_REFUSED')) {
    note.message = note.message.replace(old, text);
  }
  return draft;
}

async function checkBoundaries(final: LayoutModel, edits: WrapRefusalProof[]): Promise<void> {
  const accepted: string[] = [];
  let count = 0;
  for await (const stage of boundaries(final)) {
    count++;
    const snapshot = saved(stage);
    expect(restoreLayoutModel(snapshot).wrapInput, stage.stage).toEqual(stage.wrapInput);
    if (FINAL_STAGES.includes(stage.stage)) expect(restoreFinalLayout(snapshot).wrapInput, stage.stage).toEqual(stage.wrapInput);
    else expect(() => restoreFinalLayout(snapshot), stage.stage).toThrow(/Layout is at stage/);
    for (const [at, edit] of edits.entries()) for (const restore of [restoreLayoutModel, restoreFinalLayout]) {
      try { restore(saved(forged(stage, edit))); accepted.push(stage.stage + ' edit ' + at + ' ' + restore.name); }
      catch (error) {
        expect((error as Error).message, stage.stage + ' ' + restore.name).toMatch(/wrapInput.*cannot raise refusal/i);
      }
    }
  }
  expect(count).toBe(16);
  expect(accepted).toEqual([]);
}

it.each(['bar', 'plain'])('binds the plan stem blocker to the checked %s member box', async hub => {
  const yaml = sheet(stem).replace('portograph: 2', 'portograph: 2\nlayout: {moveBeforeGrow: true}');
  const doc = parse(hub === 'plain' ? yaml.replace('shape: bar', 'shape: row') : yaml);
  const draft = sizeNodes(sidesOne(resolve(doc)));
  await skeleton(draft, { createAttempt });
  const attempt = structuredClone(sidesTwo(draft)), wrap = attempt.rowWraps![0]!;
  const drop = wrapDropsOf(attempt, wrap.group).find(item => item.link.id === wrap.stems[0]!.link)!;
  const run = stemOf(attempt, drop.link, drop.end)!;
  const near = wrap.units.filter((_, at) => at % wrap.lines === 0).flat();
  const blocker = near.find(id => Math.abs(segmentRectDistance(run, attempt.nodes[id]!.bounds!) - 11.5) < 0.1)!;
  // At this origin the slot gap meets the room tolerance, but the painted distance rounds below it.
  const group = attempt.groups[wrap.group]!, left = 230 / 13;
  const dx = left - attempt.nodes[blocker]!.bounds!.x;
  moveGroup(attempt, group, dx, 0);
  attempt.tierBands.find(band => band.tier === group.tier)!.bounds!.x += dx;
  const node = attempt.nodes[drop.own.node]!, box = node.bounds!, old = box.x;
  box.x = left + 27.5 - EPS;
  for (const port of node.ports) if (port.anchor) port.anchor.x = box.x + (port.anchor.x - old);
  rebuildNodeGeometry(attempt, group.nodes, 'current');
  const x = Math.min(...wrap.units.map(([id]) => attempt.nodes[id!]!.bounds!.x));
  wrap.offsets = wrap.units.map(([id]) => attempt.nodes[id!]!.bounds!.x - x);
  attempt.freeze!.rowWraps = structuredClone(attempt.rowWraps!);
  let refused: WrapPlacementRefusal['refused'] | undefined;
  try { validateRowWraps(attempt, 'refuse'); }
  catch (error) {
    if (!(error instanceof WrapPlacementRefusal)) throw error;
    refused = error.refused;
  }
  expect(refused).toBeDefined();
  const proof = refused![0]!.proof!;
  if (proof.kind !== 'stem-blocked') throw new Error('Expected the plan stem refusal');
  expect(proof).toMatchObject({ link: drop.link.id, blocker: { kind: 'node', id: blocker }, trial: { layout: { stage: 'sides-two' } } });
  const final = await layout(doc, { fixedWraps: { refused: refused! }, createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
  const edits: WrapRefusalProof[] = [
    { ...proof, blocker: { kind: 'node', id: near.find(id => id !== blocker)! } },
    { ...proof, blocker: { kind: 'port', id: portId(attempt.nodes[blocker]!.ports[0]!.ref) } },
  ];
  if (hub === 'plain') {
    edits.push({ kind: 'stem-blocked', link: 'link-1', blocker: { kind: 'link', id: 'link-2' } });
  }
  await checkBoundaries(final, edits);
});

it.each([
  ['transit', prediction],
  ['prediction', prediction],
  ['bar-member', member],
  ['bar-neighbour', neighbour],
])('checks the %s refusal on every sorted boundary', async (kind, fixture) => {
  const yaml = kind === 'transit' ? reviewSheet('transit') : kind === 'prediction' ? reviewSheet('pred') : sheet(fixture);
  const final = await layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
  const proof = final.wrapInput!.refused![0]!.proof!;
  const drops = wrapDropsOf(final, 'shelf');
  const own = drops.find(drop => 'link' in proof && drop.link.id === proof.link)!;
  const other = drops.find(drop => drop.own.node !== own.own.node && drop.link.bundle !== own.link.bundle)
    ?? drops.find(drop => drop.own.node !== own.own.node)!;
  let edits: WrapRefusalProof[];
  if (proof.kind === 'bar-slot') {
    expect(proof.why).toBe(kind === 'transit' ? 'transit' : 'prediction');
    edits = [{ ...proof, why: proof.why === 'transit' ? 'prediction' : 'path' },
      { ...proof, wanted: proof.wanted + 1 }, { ...proof, link: other.link.id, port: portId(other.far) }];
  } else if (proof.kind === 'bundle-bent' && proof.why === 'bar-member') {
    edits = [{ ...proof, given: proof.given + 1 },
      { ...proof, link: other.link.id, port: portId(other.far), bundle: other.link.bundle! }];
  } else if (proof.kind === 'bundle-bent' && proof.why === 'bar-neighbour') {
    const adjacent = final.links.find(link => link.id !== proof.displaced.link
      && link.attachments?.from.node === 'amber' && link.attachments.to.node === 't')!;
    const trial = proof.trial!, wanted = findPort(trial.layout, own.own)!.anchor!.x, given = findPort(trial.layout, own.far)!.anchor!.x;
    edits = [{ ...proof, displaced: { ...proof.displaced, given: proof.displaced.given + 1 } },
      { ...proof, displaced: { ...proof.displaced, link: adjacent.id, port: portId(adjacent.attachments!.from) } },
      { kind: 'bar-slot', why: 'path', trial, link: proof.link, port: proof.port, wanted, given }];
  } else throw new Error('Expected the bar refusal for ' + kind);
  if (kind !== 'bar-neighbour') {
    if (!('trial' in proof) || proof.trial?.layout.stage !== 'sides-two') throw new Error('Expected the freeze to refuse this sheet');
    const later = { ...proof.trial.layout, stage: 'rows' as const };
    edits.push({ ...proof, trial: { layout: later } }, { ...proof, trial: { layout: later, before: proof.trial.layout } });
  }
  await checkBoundaries(final, edits);
});

it('keeps both genuine refusals from the same boundary', async () => {
  const model = await layout(parse(reviewSheet('two-rows')), solver);
  expect(model.wrapInput?.refused?.map(entry => [entry.source, entry.refusal])).toEqual([
    ['lower', 'bar-slot'], ['upper', 'overlay-beyond-bar'],
  ]);
  expect(model.rowWraps).toBeUndefined();
  expect(render(model)).toContain('<svg');
  await checkBoundaries(model, []);
});

it('does not let a facing plain-hub drop claim a stem', async () => {
  const document = parse(reviewSheet('plain')), wrapped = await layout(document, solver);
  expect(wrapped.rowWraps?.[0]?.stems.map(item => item.link)).toEqual(['link-2', 'link-4']);
  const oneLine = await layout(document, { ...solver,
    fixedWraps: { refused: [{ source: 'shelf', refusal: 'bands', text: 'The tier bands do not fit.' }] },
  });
  const port = wrapped.nodes.leaf2!.ports[0]!.ref;
  const draft = sizeNodes(sidesOne(resolve(document)));
  await skeleton(draft, { createAttempt });
  const ready = bundles(bars(centre(flanks(lanes(rows(sidesTwo(draft)))))));
  const trial = { before: JSON.parse(serializeLayoutModel(ready)), layout: JSON.parse(serializeLayoutModel(bands(ready))) };
  const falseStem: WrapRefusalProof = { kind: 'stem-blocked', link: 'link-1', blocker: { kind: 'port', id: portId(port) } };
  await checkBoundaries(oneLine, [falseStem, { ...falseStem, trial }, { ...falseStem, trial, link: 'link-2' }]);
});

it('rejects a path checkpoint past the counted-merge stop', async () => {
  const document = parse(reviewSheet('count2')), draft = sizeNodes(sidesOne(resolve(document)));
  await skeleton(draft, { createAttempt });
  const placed = bars(centre(flanks(lanes(rows(sidesTwo(draft))))));
  expect(() => bundles(placed)).toThrow(expect.objectContaining({
    refused: [expect.objectContaining({ proof: expect.objectContaining({ why: 'counted-merge' }) })],
  }));
  let fault: WrapRefusalProof | undefined;
  try { withLayoutMutation(placed, 'bundles', () => {}); }
  catch (error) {
    if (!(error instanceof WrapPlacementRefusal)) throw error;
    fault = error.refused[0]?.proof;
  }
  expect(fault).toMatchObject({ kind: 'bar-slot', why: 'path', trial: { layout: { stage: 'bundles' }, before: { stage: 'bars' } } });
  const model = await layout(document, solver);
  await checkBoundaries(model, [fault!]);
});
