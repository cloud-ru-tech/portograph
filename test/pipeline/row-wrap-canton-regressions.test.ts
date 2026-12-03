import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { bands, bars, bundles, centre, flanks, lanes, layout, parse, resolve, restoreFinalLayout, restoreLayoutModel,
  rows, score, serializeLayoutModel, sidesOne, sidesTwo, sizeNodes, skeleton } from '../../src/internal.js';
import type { LayoutModel, WrapRefusalProof } from '../../src/model/layout.js';
import { pathBends } from '../../src/layout/objective.js';
import { wrapRefusalText } from '../../src/layout/wrap-refusal-proof.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { layoutHash } from '../../scripts/gate-lib.mjs';
import { RectangleIndex } from '../../src/layout/rectangle-index.js';
import { straightBetween, type OverlayEnd, type OverlayShape } from '../../src/layout/overlay-paths.js';

const probe = (name: string): string => readFileSync(new URL(`../fixtures/row-wrap-cantons-review/${name}.yaml`, import.meta.url), 'utf8');
const fixture = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const control = (yaml: string): string => yaml.replace('lines: 2', 'lines: 1');
const lay = (yaml: string) => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const routedBends = (model: LayoutModel): number => model.links.filter(link => link.layer === 'routed')
  .reduce((sum, link) => sum + (pathBends(link) ?? 0), 0);

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([key, item]) => [key, sorted(item)]));
}

const saved = (model: LayoutModel): string => JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model))));

it.each(['routed-21-2', 'routed-33-2'])('keeps bends out of the displaced canton feeds in %s', async name => {
  for (const move of [undefined, true, false]) {
    const yaml = move === undefined ? probe(name) : probe(name).replace('portograph: 2', `portograph: 2\nlayout: { moveBeforeGrow: ${move} }`);
    const one = await lay(control(yaml)), two = await lay(yaml);
    expect(score(two).snapshot.passed).toBe(true);
    expect(two.rowWraps?.[0]).toMatchObject({ group: 'shelf#0', lines: 2, feedSpan: 373 });
    expect(routedBends(two)).toBeLessThanOrEqual(routedBends(one));
  }
});

const siblings = (model: LayoutModel): string[] => (model.frames ?? []).filter(frame => ['alpha', 'beta', 'gamma'].includes(frame.id))
  .sort((a, b) => a.box.x - b.box.x || a.id.localeCompare(b.id)).map(frame => frame.id);

it.each(['ordered-bar-2', 'reverse-endpoints-2'])('keeps the one-line canton frame order in %s', async name => {
  const yaml = probe(name);
  expect(siblings(await lay(control(yaml)))).toEqual(['alpha', 'gamma', 'beta']);
  expect(siblings(await lay(yaml))).toEqual(['alpha', 'gamma', 'beta']);
});

it.each([['ordered-bar-2', 'dbcf85654ced'], ['reverse-endpoints-2', 'a985935f6391']])('keeps the old unkeyed hash for %s', async (name, hash) => {
  const model = await lay(probe(name).replace(/^ *lines: 2\n/m, ''));
  expect(siblings(model)).toEqual(['alpha', 'gamma', 'beta']);
  expect(layoutHash({ serializeLayoutModel }, model)).toBe(hash);
});

it('keeps an overlay away from the painted corner of a foreign pill', async () => {
  const yaml = probe('pill');
  expect(score(await lay(control(yaml))).snapshot.counters.linkOverForeignPill).toBe(0);
  expect(score(await lay(yaml)).snapshot.counters.linkOverForeignPill).toBe(0);
});

it('does not trade the pill contact for an overlay crossing between two heads', async () => {
  const yaml = probe('pill');
  expect(score(await lay(control(yaml))).snapshot.counts.overlay.crossings.pairs).toBe(0);
  const model = await lay(yaml);
  expect(score(model).snapshot.counts.overlay.crossings.pairs).toBe(0);
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'overlay-crossed' });
});

it('rejects off-canvas crossing pieces substituted for the named overlay feeds', async () => {
  const final = await lay(probe('pill'));
  // The saved run's document contains the effective move-before-grow setting of its checkpoint.
  const early = resolve(final.document, { wraps: final.wrapInput! });
  const offCanvas = [
    { from: { x: -100, y: -100 }, to: { x: -98, y: -98 } },
    { from: { x: -100, y: -98 }, to: { x: -98, y: -100 } },
  ];
  for (const [model, restore] of [[early, restoreLayoutModel], [final, restoreFinalLayout]] as const) {
    expect(restore(saved(model)).wrapRequests?.[0]?.state).toBe('refused');
    const forged = structuredClone(model), proof = forged.wrapInput?.refused?.[0]?.proof;
    if (proof?.kind !== 'overlay-crossed') throw new Error('Expected the crossing proof');
    for (const [index, path] of proof.trial.paths.entries()) {
      Object.assign(path.path.segments[proof.pieces[index]!]!, offCanvas[index]);
    }
    if (forged.freeze !== undefined) forged.freeze.wrapInput = structuredClone(forged.wrapInput!);
    expect(() => restore(saved(forged))).toThrow(/overlay-crossed/);
  }
});

it('checks the refused checkpoint with the same measured pill check as a saved layout', async () => {
  const model = structuredClone(await lay(probe('pill'))), proof = model.wrapInput?.refused?.[0]?.proof;
  if (proof?.kind !== 'overlay-crossed') throw new Error('Expected the crossing proof');
  const { layout } = proof.trial;
  layout.nodes.wold!.ports[0]!.pill!.bounds.x += 3;
  layout.freeze!.placement!.nodes.wold!.ports[0]!.pill!.bounds.x += 3;
  model.freeze!.wrapInput = structuredClone(model.wrapInput!);
  expect(() => restoreFinalLayout(saved(model))).toThrow(/Pills must match measured geometry/);
});

it('queries for painted pills outside the centreline query box', () => {
  const end = (x: number, y: number, direction: number): OverlayEnd => {
    const face = { x, y };
    return { face, clear: face, anchor: face, box: { ...face, width: 1, height: 1 }, pill: undefined, out: { x: direction, y: 0 }, step: 0, stroke: 1.5 };
  };
  const one = end(0, 0, 1), two = end(10, 10, -1), bounds = { x: 10.85, y: 9.75, width: 1, height: 1 };
  const shapes = new RectangleIndex<OverlayShape>([{ bounds, value: { ...bounds, pill: true } }]);
  expect(straightBetween(one, two, shapes)).toEqual([]);
  expect(straightBetween(one, two, shapes, 'refused', true)).toBeUndefined();
});

it('preserves the fan order without adding overlay crossings', async () => {
  const yaml = probe('overlay-3'), one = await lay(control(yaml)), two = await lay(yaml);
  expect(score(one).snapshot.counts.overlay.crossings.pairs).toBe(0);
  expect(score(two).snapshot.counts.overlay.crossings.pairs).toBe(0);
  expect(two.rowWraps?.[0]?.units.flat()).toEqual(['tarn', 'vale', 'wold', 'yarn']);
});

it('names both links if the authored remote order leaves the fan crossed', async () => {
  const portOf = new Map([['tarn', 'a'], ['vale', 'b'], ['wold', 'c'], ['yarn', 'd']]);
  const yaml = probe('overlay-3').replace('  tarn:', '    ports: [{name: d, order: 0}, {name: c, order: 1}, {name: b, order: 2}, {name: a, order: 3}]\n  tarn:')
    .replace(/from: mast\n {4}to: (tarn|vale|wold|yarn)/g, (_, node: string) => `from: mast.${portOf.get(node)!}\n    to: ${node}`);
  const model = await lay(yaml);
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'overlay-crossed' });
  expect(model.diagnostics.find(note => note.code === 'ROW_WRAP_REFUSED')?.owners?.filter(owner => owner.kind === 'link')).toHaveLength(2);
  expect(restoreFinalLayout(saved(model)).wrapRequests?.[0]?.state).toBe('refused');
  const forged = structuredClone(model), proof = forged.wrapInput?.refused?.[0]?.proof;
  if (proof?.kind !== 'overlay-crossed') throw new Error('Expected the crossing proof');
  proof.pieces[1] = Number.MAX_SAFE_INTEGER;
  forged.freeze!.wrapInput = structuredClone(forged.wrapInput!);
  expect(() => restoreFinalLayout(saved(forged))).toThrow(/cannot raise refusal overlay-crossed/);
});

function excludesMembers(model: LayoutModel): LayoutModel {
  const forged = structuredClone(model);
  forged.frames!.find(frame => frame.id === 'shelf')!.box.height = 7;
  return forged;
}

it('rejects a forged member frame at every stage that has frames', async () => {
  const model = sizeNodes(sidesOne(resolve(parse(fixture('a-canton-holds-a-taller-member')))));
  await skeleton(model, { createAttempt });
  let state = model;
  for (const step of [undefined, sidesTwo, rows, lanes, flanks, centre, bars, bundles, bands]) {
    if (step) state = step(state);
    expect(restoreLayoutModel(saved(state)).stage).toBe(state.stage);
    expect(() => restoreLayoutModel(saved(excludesMembers(state))), state.stage).toThrow(/frames contradict/i);
  }
});

it('rejects a forged member frame in a final save', async () => {
  const model = await lay(fixture('a-canton-holds-a-taller-member'));
  expect(restoreFinalLayout(saved(model)).rowWraps).toHaveLength(1);
  expect(() => restoreFinalLayout(saved(excludesMembers(model)))).toThrow(/frames contradict/i);
});

const ownFrame = (id: string): WrapRefusalProof => ({ kind: 'stem-blocked', link: 'link-2', blocker: { kind: 'group', id } });
const unchangedSlot: WrapRefusalProof = { kind: 'bar-slot', link: 'link-2', port: 'port:["beam0",false,"p1",1]', wanted: 100, given: 100, why: 'installed' };

it.each([ownFrame('shelf'), ownFrame('zone'), unchangedSlot])('rejects a false $kind proof for $link at resolve and final', async proof => {
  const document = parse(fixture('a-wrapped-member-of-a-canton'));
  const controlProof: WrapRefusalProof = proof.kind === 'bar-slot' ? { ...proof, given: 101 }
    : { kind: 'stem-blocked', link: 'link-2', blocker: { kind: 'node', id: 'leaf0' } };
  const wraps = { refused: [{ source: 'shelf', refusal: controlProof.kind, proof: controlProof, text: wrapRefusalText(controlProof) }] };
  const early = resolve(document, { wraps }), final = await layout(document, {
    fixedWraps: wraps, createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt,
  });
  for (const [model, restore] of [[early, restoreLayoutModel], [final, restoreFinalLayout]] as const) {
    expect(restore(saved(model)).wrapRequests?.[0]?.state).toBe('refused');
    const forged = structuredClone(model), text = wrapRefusalText(proof);
    const request = forged.wrapRequests![0]!;
    if (request.state !== 'refused') throw new Error('Expected a refusal to edit');
    request.text = text;
    forged.wrapInput!.refused![0] = { source: 'shelf', refusal: proof.kind, proof, text };
    const note = forged.diagnostics.find(item => item.code === 'ROW_WRAP_REFUSED')!;
    note.message = note.message.replace(wrapRefusalText(controlProof), text);
    if (forged.freeze !== undefined) {
      forged.freeze.wrapInput = structuredClone(forged.wrapInput!);
      forged.freeze.wrapRequests = structuredClone(forged.wrapRequests!);
    }
    expect(() => restore(saved(forged))).toThrow(`cannot raise refusal ${proof.kind} with those owners`);
  }
});
