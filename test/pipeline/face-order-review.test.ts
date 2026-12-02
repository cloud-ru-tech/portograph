import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, restoreFinalLayout, serializeLayoutModel, type LayoutModel } from '../../src/index.js';
import { layoutBeforeFaceOrderForTest } from '../../src/pipeline/index.js';
import { decideFaceOrder } from '../../src/pipeline/face-order-round.js';
import { PlacementRefusal } from '../../src/layout/placement-refusal.js';
import { strictCrossing } from '../../src/layout/read/crossings.js';
import { linkVisible, meshBusRuns } from '../../src/score/model.js';
import { readFaceOrderTrial, judgeFaceOrder } from '../../src/layout/settled-face-judge.js';
import { createColdAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const options = { createElkAttempt: createColdAttempt, createRouteAttempt: createAvoidAttempt };
const root = new URL('../fixtures/face-order-review/', import.meta.url);
const fixture = (name: string) => parse(readFileSync(new URL(name + '.yaml', root), 'utf8'));
const golden = (name: string) => parse(readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8'));
const relativePin = (model: LayoutModel) => {
  const patch = model.nodes.patch!;
  return patch.ports.find(port => port.ref.name === 'pin')!.anchor!.x - patch.bounds!.x;
};
const visibleMixed = (model: LayoutModel) => {
  const links = model.links.filter(link => link.technique !== 'stub' && !link.removed && link.path && !link.meshBus && linkVisible(model, link));
  const overlays = links.filter(link => link.layer === 'overlay').map(link => link.path!.segments);
  for (const bus of model.meshBuses ?? []) if (bus.members.some(id => model.links.some(link => link.id === id && linkVisible(model, link)))) overlays.push(meshBusRuns(bus));
  return links.filter(link => link.layer === 'routed').reduce((n, link) => n + overlays.filter(segments =>
    link.path!.segments.some(a => segments.some(b => strictCrossing(a, b)))).length, 0);
};

it('does not buy a visible mixed crossing with hidden crossings', async () => {
  const document = fixture('visible-regression');
  const base = await layoutBeforeFaceOrderForTest(document, options), result = await layout(document, options);
  expect(visibleMixed(base)).toBe(1);
  expect(visibleMixed(result)).toBe(1);
});

it('counts routed links crossing the drawing of a mesh bus', async () => {
  const base = structuredClone(await layoutBeforeFaceOrderForTest(golden('a-cross-link-with-another-label-keeps-two-buses'), options));
  const trial = structuredClone(base);
  trial.meshBuses![0]!.bar!.from.x -= 50;
  expect(visibleMixed(trial)).toBeGreaterThan(visibleMixed(base));
  const verdict = judgeFaceOrder(base, trial, readFaceOrderTrial(base), readFaceOrderTrial(trial), [], undefined);
  expect(verdict.reasons).toContainEqual(expect.stringMatching(/visible.*mixed.*crossing/i));
});

it('keeps the remote body and the authored slot of the review layout', async () => {
  const document = fixture('outlying-authored');
  const base = await layoutBeforeFaceOrderForTest(document, options), result = await layout(document, options);
  expect(result.nodes.patch!.bounds!.width).toBeCloseTo(base.nodes.patch!.bounds!.width, 8);
  expect(relativePin(result)).toBeCloseTo(relativePin(base), 8);
  expect(result.diagnostics).toContainEqual(expect.objectContaining({
    code: 'FACE_ORDER_DECLINED', message: expect.stringMatching(/resizes patch.*moves protected port patch\.pin/),
  }));
});

it('validates the face identity even when a different producer is serialized', async () => {
  const model = JSON.parse(serializeLayoutModel(await layout(golden('a-settled-overlay-face-exchanges-two-slots'), options))) as LayoutModel;
  const entry = model.reservations!.find(item => item.kind === 'farEndOrder' && item.producer === 'faceOrder')!;
  Object.assign(entry, { producer: 'farEnd', id: 'farEndOrder:node:keeper:bottom', owner: { kind: 'node', id: 'keeper' } });
  const sort = (_key: string, value: unknown) => value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value;
  expect(() => restoreFinalLayout(JSON.stringify(model, sort))).toThrow(/keeper|juniper/);
});

it('drops only the exact refused face when trying again', async () => {
  const base = await layoutBeforeFaceOrderForTest(fixture('opposed'), options), calls: string[][] = [];
  const result = await decideFaceOrder(base.document, base, async faces => {
    calls.push(faces.map(face => face.node + '/' + face.side));
    throw new PlacementRefusal('ledger', 'the top face of fir-c no longer holds the reserved ports',
      { stage: 'sides-two', reservationIds: ['farEndOrder:node:fir-c:top'], owners: [{ kind: 'node', id: 'fir-c' }] });
  });
  expect(calls).toEqual([['fir-b/top', 'fir-c/bottom', 'fir-c/top'], ['fir-b/top', 'fir-c/bottom']]);
  expect(result.notes.some(note => note.code === 'FACE_ORDER_CAPPED')).toBe(false);
  expect(result.notes).toContainEqual(expect.objectContaining({
    message: expect.stringMatching(/retry.*fir-c top.*reserved ports/i),
    owners: expect.arrayContaining([expect.objectContaining({ kind: 'link' })]),
  }));
});

it('names the protected matched face even when another face has an offer', async () => {
  const model = await layout(golden('a-cross-link-with-another-label-keeps-two-buses'), options);
  expect(model.diagnostics).toContainEqual(expect.objectContaining({
    code: 'FACE_ORDER_DECLINED', message: expect.stringMatching(/a2 bottom.*protected/i),
    owners: expect.arrayContaining([{ kind: 'node', id: 'a2' }, expect.objectContaining({ kind: 'link' })]),
  }));
});

it('makes no trial without a straight visible match', async () => {
  const base = await layoutBeforeFaceOrderForTest(fixture('hidden-flow'), options);
  let attempts = 0;
  await decideFaceOrder(base.document, base, async () => { attempts++; return base; });
  expect(attempts).toBe(0);
});

it('publishes neither interacting trial when both fail the same baseline', async () => {
  const doc = fixture('interacting');
  const base = await layoutBeforeFaceOrderForTest(doc, options), result = await layout(doc, options);
  expect(result.nodes).toEqual(base.nodes);
  expect(result.links).toEqual(base.links);
  expect(result.diagnostics.some(note => note.code === 'FACE_ORDER_DECLINED')).toBe(true);
});

it('counts one mixed crossing at the one rendered stem of an authored junction', async () => {
  const model = structuredClone(await layoutBeforeFaceOrderForTest(golden('authored-junction-two'), options));
  const stem = model.junctions.find(item => item.authored === true)!.stem!;
  const at = { x: (stem.from.x + stem.to.x) / 2, y: (stem.from.y + stem.to.y) / 2 };
  const id = 'link-crossing';
  const owner = { kind: 'link' as const, id };
  const original = { ...model.links[0]! };
  delete original.junctionEnd;
  model.links.push({ ...original, id, owner,
    family: 'overlay', layer: 'overlay', technique: 'overlay',
    path: { layer: 'overlay', fixed: false, owner, segments: [{ from: { x: at.x - 1, y: at.y }, to: { x: at.x + 1, y: at.y }, owner }] },
  });
  const result = readFaceOrderTrial(model);
  expect(result.visible.layers.mixed).toBe(1);
  expect(result.visible.points.mixed).toBe(1);
});
