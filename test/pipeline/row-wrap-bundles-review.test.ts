import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { layout, parse, serializeLayoutModel } from '../../src/index.js';
import { resolve, restoreLayoutModel } from '../../src/internal.js';
import * as sideAssignment from '../../src/layout/sides-one.js';
import { score } from '../../src/score/index.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { comparable, firstDifference } from '../../scripts/r3-lib.mjs';

const review = (name: string) => readFileSync(new URL('../fixtures/row-wrap-bundles-review/' + name + '.yaml', import.meta.url), 'utf8');
const fixture = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const lay = (yaml: string) => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const flat = (yaml: string) => yaml.replace(/lines: 2/, 'lines: 1');
const compare = (model: Parameters<typeof serializeLayoutModel>[0]) => comparable({ serializeLayoutModel }, model);

it.each(['g6-2', 'jog-2'])('%s keeps other bar drops straight or refuses the whole wrap', async name => {
  const yaml = review(name);
  const wrapped = await lay(yaml), control = await lay(flat(yaml));
  const result = score(wrapped).snapshot, before = score(control).snapshot;
  expect(result.gates.G6.passed).toBe(true);
  expect(result.counts.routed.turns).toBe(before.counts.routed.turns);
  expect(wrapped.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'bundle-bent' });
  expect(wrapped.wrapInput?.refused?.[0]?.proof).toMatchObject({ kind: 'bundle-bent', why: name === 'jog-2' ? 'bar-neighbour' : 'bar-member' });
  expect(restoreLayoutModel(serializeLayoutModel(wrapped)).wrapRequests).toEqual(wrapped.wrapRequests);
});

it('a deferred side exposes an authored order conflict and retries without the wrap', async () => {
  const model = await lay(review('deferred'));
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'bundle-order' });
  expect(model.wrapInput?.refused?.[0]?.proof).toMatchObject({
    node: 'leaf1', side: 'top', phase: 'sides-two', exposing: expect.stringContaining('session'),
  });
  expect(restoreLayoutModel(serializeLayoutModel(model)).wrapRequests).toEqual(model.wrapRequests);
  // Stage 2 left the exposing port to a lateral vote, so a witness that names stage 2 is false.
  const forged = JSON.parse(serializeLayoutModel(model)) as { wrapInput?: { refused?: { proof: { phase?: string } }[] }; freeze?: { wrapInput?: { refused?: { proof: { phase?: string } }[] } } };
  const proofs = [forged.wrapInput, forged.freeze?.wrapInput].flatMap(input => input?.refused?.map(item => item.proof) ?? []);
  expect(proofs.length).toBeGreaterThan(0);
  for (const proof of proofs) proof.phase = 'sides-one';
  expect(() => restoreLayoutModel(JSON.stringify(forged))).toThrow(/bundle-order/);
});

it('vertical overlay tracks between wrapped members are separated before routing', async () => {
  const yaml = review('track-2'), wrapped = await lay(yaml), control = await lay(flat(yaml));
  expect(wrapped.rowWraps?.[0]?.lines).toBe(2);
  // leaf2 shares the period of leaf0 and keeps its place below it. leaf1 (next period) stands right of leaf2 by the room of the
  // overlay run from leaf2's right face to leaf1's left face.
  expect(wrapped.rowWraps?.[0]?.offsets).toEqual([0, 49.5, 204.5]);
  expect(score(wrapped).snapshot.counters.overlayTrackShares ?? 0).toBe(score(control).snapshot.counters.overlayTrackShares ?? 0);
});

it.each(['a-bundled-wrap-reserves-room-for-crossing-overlay-tracks', 'a-bundled-wrap-reserves-room-for-crossing-overlay-tracks-reversed'])(
  '%s reserves room for member overlay runs that are not line neighbours', async name => {
    const yaml = fixture(name), wrapped = await lay(yaml), control = await lay(flat(yaml));
    expect(wrapped.rowWraps?.[0]?.lines).toBe(2);
    expect(score(wrapped).snapshot.counters.overlayTrackShares ?? 0).toBe(score(control).snapshot.counters.overlayTrackShares ?? 0);
    expect(restoreLayoutModel(serializeLayoutModel(wrapped)).rowWraps).toEqual(wrapped.rowWraps);
  });

it.each(['a-bundle-over-a-bar-rises-no-jog', 'a-counted-merge-keeps-the-row-on-one-line'])(
  '%s ignores the position of a hub among declarations of another tier', async name => {
    const yaml = fixture(name), late = yaml.replace(/(^ {2}amber:[^\n]*\n)([\s\S]*?)(?=^links:)/m, '$2$1');
    expect(late).not.toBe(yaml);
    const a = await lay(yaml), b = await lay(late);
    expect(b.wrapRequests).toEqual(a.wrapRequests);
    expect(firstDifference(compare(a), compare(b))).toBeUndefined();
  });

it('restoring the resolve-stage refusal does not allocate sides again', async () => {
  const yaml = fixture('an-implicit-idle-port-splits-a-bundle'), m = await lay(yaml);
  const save = serializeLayoutModel(resolve(parse(yaml), { wraps: m.wrapInput! }));
  const probe = vi.spyOn(sideAssignment, 'assignInitialSides');
  try {
    expect(restoreLayoutModel(save).wrapRequests).toEqual(m.wrapRequests);
    expect(probe).not.toHaveBeenCalled();
  } finally { probe.mockRestore(); }
});

it('a saved order witness cannot invent an order key or an exposing port', async () => {
  const yaml = fixture('an-implicit-idle-port-splits-a-bundle'), m = await lay(yaml);
  const proof = m.wrapInput?.refused?.[0]?.proof;
  expect(proof).toMatchObject({ kind: 'bundle-order', phase: 'sides-one', side: 'top', exposing: expect.stringContaining('idle') });
  for (const field of ['rank', 'exposing'] as const) {
    const wraps = structuredClone(m.wrapInput!);
    const forged = wraps.refused?.[0]?.proof;
    if (forged?.kind !== 'bundle-order') throw new Error('Missing order proof');
    if (field === 'rank') forged.ranks[0]!.order += 1;
    else forged.exposing = 'a port not on the held face';
    expect(() => resolve(parse(yaml), { wraps })).toThrow(/bundle-order.*owners/);
  }
});
