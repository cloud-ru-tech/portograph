import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { bands, bars, bundles, centre, findPort, flanks, lanes, layout, parse, rebuildNodeGeometry, resolve, restoreFinalLayout,
  restoreLayoutModel, route, rows, serializeLayoutModel, sidesOne, sidesTwo, sizeNodes, skeleton } from '../../src/internal.js';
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
    const restore = stage.stage === 'link-labels' ? restoreFinalLayout : restoreLayoutModel;
    expect(restore(saved(stage)).wrapInput, stage.stage).toEqual(stage.wrapInput);
    for (const [at, edit] of edits.entries()) {
      try { restore(saved(forged(stage, edit))); accepted.push(stage.stage + ' edit ' + at); }
      catch (error) { expect((error as Error).message, stage.stage).toMatch(/wrapInput.*cannot raise refusal/i); }
    }
  }
  expect(count).toBe(14);
  expect(accepted).toEqual([]);
}

it('binds the plan stem blocker to the checked member box', async () => {
  const doc = parse(sheet(stem).replace('portograph: 2', 'portograph: 2\nlayout: {moveBeforeGrow: true}'));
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
  await checkBoundaries(final, [
    { ...proof, blocker: { kind: 'node', id: near.find(id => id !== blocker)! } },
    { ...proof, blocker: { kind: 'port', id: portId(attempt.nodes[blocker]!.ports[0]!.ref) } },
  ]);
});

it.each([
  ['transit', prediction],
  ['prediction', prediction],
  ['bar-member', member],
  ['bar-neighbour', neighbour],
])('checks the %s refusal on every sorted boundary', async (kind, fixture) => {
  const yaml = kind === 'transit'
    ? sheet(fixture).replace('tier: 1, shape: row, lines: 4', 'tier: 2, shape: row, lines: 4')
      .replace('nodes:\n', '  middle: {tier: 1, shape: row}\nnodes:\n  mint: {group: middle}\n')
      .replace(/^ {2}- \[beam0\.p[23].*\n/gm, '')
    : sheet(fixture);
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
  await checkBoundaries(final, edits);
});
