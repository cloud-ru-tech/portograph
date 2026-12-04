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

it.each([['r', 's2'], ['s1', 'f']])('keeps the feed span when the only link on the member is the overlay %s -> %s', async (from, to) => {
  for (const move of [undefined, true, false]) {
    const base = probe('routed-overlay-shelf-2').replace('  - from: r\n    to: s2', `  - from: ${from}\n    to: ${to}`);
    const yaml = move === undefined ? base : base.replace('overlayOverBodies: true', `overlayOverBodies: true\n  moveBeforeGrow: ${move}`);
    const one = await lay(control(yaml)), two = await lay(yaml);
    expect(score(two).snapshot.passed).toBe(true);
    expect(two.rowWraps?.[0]).toMatchObject({ group: 'shelf#0', lines: 2, feedSpan: 373 });
    expect(routedBends(two), String(move)).toBeLessThanOrEqual(routedBends(one));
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

it('a wrapped fan adds no foreign-name contact to its one-line control', async () => {
  const yaml = probe('overlay-18'), one = await lay(control(yaml)), two = await lay(yaml);
  expect(two.rowWraps?.[0]?.lines).toBe(2);
  expect(score(two).snapshot.counters.linkOverForeignName).toBeLessThanOrEqual(score(one).snapshot.counters.linkOverForeignName);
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

const frameBlocker = (id: string, link = 'link-2'): WrapRefusalProof => ({ kind: 'stem-blocked', link, blocker: { kind: 'group', id } });
const slot = (wanted: number, given: number): WrapRefusalProof =>
  ({ kind: 'bar-slot', link: 'link-2', port: 'port:["beam0",false,"p1",1]', wanted, given, why: 'installed' });

/** Put `proof` in place of the stored refusal in every copy that restore reads. */
function withProof(model: LayoutModel, proof: WrapRefusalProof): LayoutModel {
  const forged = structuredClone(model), text = wrapRefusalText(proof), was = forged.wrapInput!.refused![0]!.text;
  const request = forged.wrapRequests![0]!;
  if (request.state !== 'refused') throw new Error('Expected a refusal to edit');
  request.text = text;
  forged.wrapInput!.refused![0] = { source: forged.wrapInput!.refused![0]!.source, refusal: proof.kind, proof, text };
  const note = forged.diagnostics.find(item => item.code === 'ROW_WRAP_REFUSED');
  if (note !== undefined) note.message = note.message.replace(was, text);
  if (forged.freeze !== undefined) {
    forged.freeze.wrapInput = structuredClone(forged.wrapInput!);
    forged.freeze.wrapRequests = structuredClone(forged.wrapRequests!);
  }
  return forged;
}

/** Keep the one-line geometry but claim it was a retry. The checked request would have wrapped. */
function forgedShelfRefusal(model: LayoutModel, proof: WrapRefusalProof): LayoutModel {
  const draft = structuredClone(model), text = wrapRefusalText(proof);
  const shelf = draft.document.groups.shelf ?? draft.document.frames!.shelf!;
  shelf.lines = 2;
  for (const record of [draft, draft.freeze].filter(item => item !== undefined)) {
    record.wrapInput = { refused: [{ source: 'shelf', refusal: proof.kind, text, proof }] };
    record.wrapRequests = record.wrapRequests!.map(request => request.source === 'shelf'
      ? { source: 'shelf', requested: 2, cells: request.cells, state: 'refused', refusal: proof.kind, text } : request);
  }
  return draft;
}

it.each([frameBlocker('shelf'), frameBlocker('zone'), frameBlocker('foot'), frameBlocker('foot', 'link-1'), slot(100, 100), slot(-518, -517),
  { kind: 'stem-blocked', link: 'link-2', blocker: { kind: 'node', id: 'leaf0' } } satisfies WrapRefusalProof])(
  'rejects a false $kind proof for $link at resolve and final', async proof => {
    const yaml = control(fixture('a-wrapped-member-of-a-canton'));
    const early = resolve(parse(yaml)), final = await lay(yaml);
    for (const [model, restore] of [[early, restoreLayoutModel], [final, restoreFinalLayout]] as const) {
      expect(restore(saved(model)).wrapRequests?.[0]?.state).toBe('one-line');
      expect(() => restore(saved(forgedShelfRefusal(model, proof)))).toThrow(`cannot raise refusal ${proof.kind} with those owners`);
    }
  });

it('rejects a stem or slot claim on a checkpoint where the wrap holds', async () => {
  const document = parse(fixture('a-wrapped-member-of-a-canton'));
  const sized = sizeNodes(sidesOne(resolve(document)));
  await skeleton(sized, { createAttempt });
  const wrapped = bundles(bars(centre(flanks(lanes(rows(sidesTwo(sized)))))));
  expect(wrapped.rowWraps?.[0]?.lines).toBe(2);
  const layout = JSON.parse(serializeLayoutModel(wrapped)) as LayoutModel;
  const early = resolve(parse(control(fixture('a-wrapped-member-of-a-canton'))));
  // Leaf1 and beam0.p1#1 stand at one x in this checkpoint, and no corridor is blocked.
  const x = wrapped.nodes.leaf1!.ports[0]!.anchor!.x;
  for (const proof of [{ ...frameBlocker('foot'), trial: { layout } }, { ...slot(x, x + 1), trial: { layout } }] as WrapRefusalProof[]) {
    expect(() => restoreLayoutModel(saved(forgedShelfRefusal(early, proof)))).toThrow(`cannot raise refusal ${proof.kind} with those owners`);
  }
});

it.each(['early', 'final'] as const)('binds a %s bar-name stem refusal to its checkpoint', async stage => {
  const yaml = fixture('a-drop-cannot-cross-a-named-bar-name'), final = await lay(yaml);
  const model = stage === 'early' ? resolve(final.document, { wraps: final.wrapInput! }) : final;
  const restore = stage === 'early' ? restoreLayoutModel : restoreFinalLayout;
  const proof = model.wrapInput!.refused![0]!.proof!;
  if (proof.kind !== 'stem-blocked' || proof.trial === undefined) throw new Error('Expected a stem refusal with its checkpoint');
  expect(restore(saved(model)).wrapRequests?.[0]?.state).toBe('refused');
  const other = Object.keys(model.document.nodes).find(id => id !== proof.blocker.id && model.document.nodes[id]!.group === model.document.nodes[proof.blocker.id]?.group)!;
  const forgeries: WrapRefusalProof[] = [
    { ...proof, blocker: { kind: 'bar-name', id: other } },
    { ...proof, blocker: { kind: 'group', id: model.document.nodes[proof.blocker.id]!.group } },
    { kind: 'stem-blocked', link: proof.link, blocker: proof.blocker },
  ];
  for (const forged of forgeries) expect(() => restore(saved(withProof(model, forged)))).toThrow(/cannot raise refusal stem-blocked/);
  // A run given the saved refusals of the authored sheet accepts the kept checkpoint.
  const again = await layout(parse(yaml), { fixedWraps: final.wrapInput!, createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
  expect(again.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'stem-blocked' });
});
