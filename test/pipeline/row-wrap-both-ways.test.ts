import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../../src/parse/index.js';
import { layout } from '../../src/pipeline/index.js';
import { bands, bars, bundles, centre, flanks, lanes, resolve, restoreLayoutModel, rows, serializeLayoutModel } from '../../src/internal.js';
import { score } from '../../src/score/index.js';
import { stemOf } from '../../src/layout/read/lines.js';
import { planRoute } from '../../src/route/plan.js';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { comparable, firstDifference, reversed } from '../../scripts/r3-lib.mjs';
import { provedRefusal } from '../../src/layout/wrap-refusal-proof.js';
import type { measureOverlayCourses } from '../../src/layout/course-measure.js';
import { farEndOwner } from '../../src/layout/far-end-order.js';
import { hintRefusal } from '../../src/layout/side-hints.js';
import { touchesPlacedWrap } from '../../src/layout/read/lines.js';
import { liftUnits } from '../../src/layout/lift.js';
import { portId } from '../../src/layout/skeleton-graph.js';
import type { LayoutModel, WrapRefusalProof } from '../../src/model/layout.js';

const sheet = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const fixture = (name: string) => readFileSync(new URL('../fixtures/row-wrap-both-ways/' + name + '.yaml', import.meta.url), 'utf8');
const twins = (name: string) => [sheet(name), sheet(name + '-reversed')];
const lay = (yaml: string, extra: Parameters<typeof layout>[1] = {}) =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra });
const flat = (yaml: string) => yaml.replace(/lines: [23]/, 'lines: 1');
const sortedSave = (model: LayoutModel) => JSON.stringify(JSON.parse(serializeLayoutModel(model)), (_key, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
const tally = (model: LayoutModel) => {
  const { metrics, counters, counts } = score(model).snapshot;
  return [counts.routed.turns, counts.overlay.turns, metrics.crossings.count, counts.overlay.crossings.pairs, counters.overlayTrackShares ?? 0];
};

it.each([
  ['a-row-between-two-bars-drops-straight-both-ways', [0, 39.5, 145, 184.5], [16, 28]],
  ['a-row-between-two-bars-with-unequal-pitches', [0, 59, 164.5, 223.5], [17.5, 47.5]],
] as const)('%s places both clusters and draws every drop straight', async (name, offsets, down) => {
  for (const yaml of twins(name)) {
    const model = await lay(yaml);
    expect(model.wrapRequests, JSON.stringify(model.wrapRequests)).toEqual([expect.objectContaining({ state: 'wrap' })]);
    const [wrap] = model.rowWraps!;
    expect(wrap).toMatchObject({ lines: 2, offsets, widths: [110, 110, 110, 110] });
    expect(wrap!.held).toHaveLength(8);
    for (const face of wrap!.held) expect(face.x).toEqual(face.side === 'top' ? [82, 94] : down);
    expect(wrap!.stems.filter(stem => stem.side === 'top')).toHaveLength(4);
    expect(wrap!.stems.filter(stem => stem.side === 'bottom')).toHaveLength(4);
    const plan = planRoute(model);
    for (const link of model.links) {
      expect(link.path?.fixed, link.id).toBe(true);
      expect(link.path?.segments, link.id).toHaveLength(1);
      const [run] = link.path!.segments;
      expect(run!.from.x).toBe(run!.to.x);
      const stem = stemOf(model, link, 'from') ?? stemOf(model, link, 'to');
      if (stem) {
        expect(run!.from.x).toBe(stem.from.x);
        expect(Math.min(run!.from.y, run!.to.y)).toBeLessThanOrEqual(Math.min(stem.from.y, stem.to.y));
        expect(Math.max(run!.from.y, run!.to.y)).toBeGreaterThanOrEqual(Math.max(stem.from.y, stem.to.y));
      }
      expect(plan.links.find(item => item.link === link.id)?.connectors ?? []).toEqual([]);
    }
    expect(Object.entries(score(model).snapshot.gates).filter(([, gate]) => !gate.passed)).toEqual([]);
    expect(tally(model)).toEqual([0, 0, 0, 0, 0]);
    expect(tally(await lay(flat(yaml)))).toEqual([0, 0, 0, 0, 0]);
  }
});

it('declines one member port shared by drops in both directions', async () => {
  for (const yaml of twins('a-port-with-links-both-ways-keeps-the-row-on-one-line')) {
    const model = await lay(yaml), control = await lay(flat(yaml));
    expect(model.wrapRequests).toEqual([expect.objectContaining({ state: 'declined', reason: 'shared-port',
      owners: [expect.objectContaining({ kind: 'port' }), expect.objectContaining({ kind: 'link' }), expect.objectContaining({ kind: 'link' })] })]);
    expect(model.rowWraps).toBeUndefined();
    expect(model.links.map(link => link.path)).toEqual(control.links.map(link => link.path));
    expect(tally(model)).toEqual(tally(control));
    expect(Object.values(score(model).snapshot.gates).every(gate => gate.passed)).toBe(true);
  }
});

it('retries on one line when opposite stems of one unit cannot clear each other', async () => {
  for (const suffix of ['', '-reversed']) {
    // Both the retry and the one-line control fail G6 with these strokes. This is a staged fixture, not a golden.
    const yaml = readFileSync(new URL('../fixtures/row-wrap-both-ways/opposite-stems-of-one-unit-too-close' + suffix + '.yaml', import.meta.url), 'utf8');
    const model = await lay(yaml);
    expect(model.wrapRequests).toEqual([expect.objectContaining({ state: 'refused', refusal: 'stem-pair' })]);
    expect(model.rowWraps).toBeUndefined();
    expect(model.wrapInput?.refused?.[0]?.proof).toMatchObject({
      kind: 'stem-pair', node: 'member1', need: 46, distance: Math.hypot(18, 40),
    });
    const proof = model.wrapInput!.refused![0]!.proof!;
    if (proof.kind !== 'stem-pair') throw new Error('Missing stem-pair proof');
    expect(model.diagnostics.find(note => note.code === 'ROW_WRAP_REFUSED')?.owners).toEqual([
      { kind: 'group', id: 'shelf' }, { kind: 'node', id: proof.node },
      ...[proof.top, proof.bottom].sort().map(id => ({ kind: 'link', id })),
    ]);
    const control = await lay(flat(yaml));
    expect(tally(model)).toEqual(tally(control));
    expect(score(model).snapshot.gates.G6).toEqual(score(control).snapshot.gates.G6);
    for (const stage of [resolve(parse(yaml), { wraps: model.wrapInput! }), model]) {
      expect(restoreLayoutModel(sortedSave(stage)).wrapInput).toEqual(stage.wrapInput);
      const forged: WrapRefusalProof[] = [
        { ...proof, node: 'member0' },
        { ...proof, top: proof.bottom },
        { ...proof, top: proof.bottom, bottom: proof.top },
        { ...proof, bottom: 'no-such-link' },
        { ...proof, distance: 46 },
        { ...proof, distance: 39 },
        { ...proof, distance: 41 },
        { ...proof, distance: 41, geometry: { ...proof.geometry, width: 41 } },
        { ...proof, distance: 41, geometry: { ...proof.geometry, faces: { ...proof.geometry.faces,
          top: { ...proof.geometry.faces.top, pitch: 21 }, bottom: { ...proof.geometry.faces.bottom, pitch: 21 } } } },
        { ...proof, need: 47 },
      ];
      for (const wrong of forged) {
        const draft = structuredClone(stage), invalid = provedRefusal(wrong);
        for (const input of [draft.wrapInput, draft.freeze?.wrapInput]) Object.assign(input?.refused?.[0] ?? {}, invalid);
        for (const requests of [draft.wrapRequests, draft.freeze?.wrapRequests]) Object.assign(requests?.[0] ?? {}, { text: invalid.text });
        expect(() => restoreLayoutModel(sortedSave(draft)), JSON.stringify(wrong)).toThrow(/wrapInput.*stem-pair/i);
      }
    }
  }
});

function withStemRefusal(snapshot: LayoutModel, proof: Extract<WrapRefusalProof, { kind: 'stem-pair' }>): LayoutModel {
  const refusal = { source: 'shelf', ...provedRefusal(proof) };
  const wrapInput = { refused: [refusal] };
  const stage = structuredClone(snapshot);
  stage.document.groups.shelf!.lines = 2;
  stage.wrapInput = wrapInput;
  stage.wrapRequests = [{ source: 'shelf', requested: 2, cells: ['shelf'], state: 'refused',
    refusal: refusal.refusal, text: refusal.text }];
  if (stage.freeze) {
    stage.freeze.wrapInput = wrapInput;
    stage.freeze.wrapRequests = stage.wrapRequests;
  }
  return stage;
}

it.each(['resolve', 'link-labels'] as const)('rejects a stem-pair witness copied to a wider body at %s', async boundary => {
  const narrow = await lay(fixture('opposite-stems-of-one-unit-too-close'));
  const original = narrow.wrapInput!.refused![0]!.proof!;
  if (original.kind !== 'stem-pair') throw new Error('Missing stem-pair proof');
  const yaml = fixture('opposite-stems-clear');
  expect((await lay(yaml)).rowWraps?.[0]?.lines).toBe(2);
  const stage = boundary === 'resolve' ? resolve(parse(yaml)) : await lay(flat(yaml));
  const forged = withStemRefusal(stage, { ...original, distance: 41 });
  expect(() => restoreLayoutModel(sortedSave(forged)), stage.stage).toThrow(/wrapInput.*stem-pair/i);
});

it.each(['resolve', 'link-labels'] as const)('rejects a fabricated wider stage-5 seat at %s', async boundary => {
  const yaml = fixture('opposite-stems-clear').replaceAll('width: 160', 'width: 135')
    .replace('  - [member1, rail, {weight: 24, route: orthogonal}]', [
      '  - [beam, member1, {weight: 24, route: orthogonal}]',
      '  - [member1, rail, {weight: 24, route: orthogonal}]',
      '  - [member1, rail, {weight: 24, route: orthogonal}]',
    ].join('\n'));
  const stage = boundary === 'resolve' ? resolve(parse(yaml)) : await lay(flat(yaml));
  const top = stage.links.filter(link => link.attachments!.to.node === 'member1');
  const bottom = stage.links.filter(link => link.attachments!.from.node === 'member1');
  // At width 135 the closest pair is 23 px apart in x and 40 px in y, so it clears.
  // The forged width 158 lines up the two inner stems and makes the distance 40 px.
  const forged = withStemRefusal(stage, {
    kind: 'stem-pair', node: 'member1', top: top[0]!.id, bottom: bottom[1]!.id, distance: 40, need: 46,
    geometry: {
      width: 158, height: 40,
      faces: { top: { ports: top.map(link => portId(link.attachments!.to)), pitch: 46 },
        bottom: { ports: bottom.map(link => portId(link.attachments!.from)), pitch: 46 },
        left: { ports: [], pitch: 12 }, right: { ports: [], pitch: 12 } },
    },
  });
  expect(() => restoreLayoutModel(sortedSave(forged)), stage.stage).toThrow(/wrapInput.*stem-pair/i);
});

it('restores a genuine stem-pair refusal whose faces take the bundle pitch', async () => {
  const yaml = fixture('opposite-stems-clear').split('links:')[0]!.replaceAll('width: 160', 'width: 124') + `links:
  - [beam, member1, {weight: 24}]
  - [beam, member1, {weight: 24}]
  - [member1, rail, {weight: 24}]
  - [member1, rail, {weight: 24}]
`;
  const final = await lay(yaml);
  expect(final.wrapRequests).toEqual([expect.objectContaining({ state: 'refused', refusal: 'stem-pair' })]);
  expect(final.wrapInput!.refused![0]!.proof).toMatchObject({
    geometry: { width: 124, height: 40, faces: { top: { pitch: 52 }, bottom: { pitch: 52 } } },
    need: 46, distance: 40,
  });
  const early = resolve(parse(yaml), { wraps: final.wrapInput! });
  for (const stage of [early, final]) expect(restoreLayoutModel(sortedSave(stage)).wrapInput).toEqual(final.wrapInput);
});

const forgedStemSeats = [
  ['opposite-faces-with-different-bundle-pitches', 58, 174, 124, 138],
  ['opposite-stem-and-idle-port', 46, 49, 17.5, 32.5],
] as const;
it.each(forgedStemSeats.flatMap(([name, ...seats]) =>
  (['resolve', 'link-labels'] as const).map(boundary => [name, boundary, seats] as const)))(
  'rejects a fabricated seat on %s at %s', async (name, boundary, [need, genuineTop, genuineBottom, forgedSeat]) => {
    const yaml = fixture(name), wrapped = await lay(yaml);
    const node = wrapped.nodes.member1!;
    const wrap = wrapped.rowWraps![0]!;
    const upper = wrap.held.find(face => face.node === node.id && face.side === 'top')!;
    const lower = wrap.held.find(face => face.node === node.id && face.side === 'bottom')!;
    expect([upper.x[0], lower.x.at(-1)]).toEqual([genuineTop, genuineBottom]);
    const top = wrapped.links.find(link => portId(link.attachments!.to) === upper.ports[0])!;
    const bottom = wrapped.links.find(link => portId(link.attachments!.from) === lower.ports.at(-1))!;
    const faces = Object.fromEntries((['top', 'bottom', 'left', 'right'] as const).map(side => [side, {
      ports: node.ports.filter(port => port.side === side).sort((a, b) => a.engineOrder! - b.engineOrder!).map(port => portId(port.ref)),
      pitch: node.sidePitch![side]!,
    }])) as Extract<WrapRefusalProof, { kind: 'stem-pair' }>['geometry']['faces'];
    const copied = name === 'opposite-faces-with-different-bundle-pitches';
    if (copied) faces.top.pitch = faces.bottom.pitch;
    else faces.bottom.ports.reverse();
    const proof = { kind: 'stem-pair', node: node.id, top: top.id, bottom: bottom.id, need,
      distance: Math.hypot(copied ? forgedSeat - genuineBottom : genuineTop - forgedSeat, node.size!.height),
      geometry: { ...node.size!, faces } } as const;
    const stage = boundary === 'resolve' ? resolve(parse(yaml)) : await lay(flat(yaml));
    expect(() => restoreLayoutModel(sortedSave(withStemRefusal(stage, proof))), stage.stage).toThrow(/wrapInput.*stem-pair/i);
  },
);

it.each(['overlays-beside-feeding-bar', 'overlays-beside-feeding-bar-single-drops'])('%s keeps the one-line clearance', async name => {
  const yaml = fixture(name), result = await lay(yaml), control = await lay(flat(yaml));
  const { counters, gates } = score(result).snapshot, before = score(control).snapshot;
  expect(counters.linkOverForeignPill).toBe(before.counters.linkOverForeignPill);
  expect(counters.overlayTrackShares ?? 0).toBe(before.counters.overlayTrackShares ?? 0);
  expect(gates.G4).toEqual(before.gates.G4);
  expect(gates.G6).toEqual(before.gates.G6);
  expect(result.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'overlay-beyond-bar' });
  const diagnostic = result.diagnostics.find(note => note.code === 'ROW_WRAP_REFUSED')!;
  expect(diagnostic.owners).toEqual(expect.arrayContaining([{ kind: 'group', id: 'shelf' }, { kind: 'group', id: 'crown' }]));
  expect(diagnostic.owners?.some(owner => owner.kind === 'link')).toBe(true);
  expect(restoreLayoutModel(sortedSave(result)).wrapInput).toEqual(result.wrapInput);
});

it.each([
  ['', 'overlay-beyond-bar'],
  ['-reversed', 'bar-slot'],
] as const)('keeps beyond-bar overlay runs clear on the one-line retry%s by %s', async (suffix, refusal) => {
  const measure = (model: LayoutModel) => {
    const { counters } = score(model).snapshot;
    return [counters.linkOverForeignPill, counters.overlayTrackShares ?? 0];
  };
  const yaml = sheet('a-row-keeps-one-line-for-overlays-beyond-its-bar' + suffix);
  const control = await lay(yaml.replace('"lines":2', '"lines":1'));
  expect(measure(control)).toEqual([0, 0]);
  const model = await lay(yaml);
  expect(measure(model)).toEqual([0, 0]);
  expect(model.links.map(link => link.path)).toEqual(control.links.map(link => link.path));
  expect(model.wrapRequests).toEqual([expect.objectContaining({ state: 'refused', refusal })]);
  if (refusal === 'overlay-beyond-bar') {
    const owners = model.diagnostics.find(note => note.code === 'ROW_WRAP_REFUSED')?.owners;
    expect(owners?.filter(owner => owner.kind === 'group')).toEqual([{ kind: 'group', id: 'shelf' }, { kind: 'group', id: 'crown' }]);
    expect(owners?.filter(owner => owner.kind === 'link')).toHaveLength(4);
  }
  expect(restoreLayoutModel(sortedSave(model)).wrapInput).toEqual(model.wrapInput);
});

it('rejects an impossible saved seat for a free overlay port even after bands', async () => {
  const yaml = fixture('free-overlay-port');
  const stage7e = bundles(bars(centre(flanks(lanes(rows(await placed(yaml)))))));
  for (const stage of [stage7e, bands(stage7e), await lay(yaml)]) {
    expect(restoreLayoutModel(sortedSave(stage)).rowWraps).toEqual(stage.rowWraps);
    for (const x of [-999, 47.75]) {
      const copy = structuredClone(stage);
      for (const wrap of [copy.rowWraps![0]!, copy.freeze!.rowWraps![0]!]) {
        const face = wrap.held.find(item => item.node === 'member0' && item.side === 'bottom')!;
        face.slots.find(slot => slot.port.includes('"idle"'))!.x = x;
      }
      expect(() => restoreLayoutModel(sortedSave(copy)), stage.stage + ' x=' + x).toThrow(/held port.*member0/);
    }
  }
});

it('keeps sparse drops straight and leaves a plain hub to ticket 27', async () => {
  for (const yaml of twins('a-row-with-sparse-drops-both-ways')) {
    const wrapped = await lay(yaml);
    expect(wrapped.rowWraps?.[0]?.lines).toBe(2);
    expect(wrapped.rowWraps?.[0]?.held).toHaveLength(5);
    expect(tally(wrapped)).toEqual(tally(await lay(flat(yaml))));
    const hub = resolve(parse(yaml.replace('lower: {tier: 2, shape: bar}', 'lower: {tier: 2, shape: row}')));
    expect(hub.wrapRequests).toEqual([expect.objectContaining({ state: 'declined', reason: 'unbuilt-plain-hub',
      owners: [expect.objectContaining({ kind: 'link' })] })]);
  }
});

it('keeps the keyed group out of the stagger, column and lift', async () => {
  const yaml = sheet('a-row-between-two-bars-drops-straight-both-ways');
  const model = await lay(yaml);
  expect(model.rowWraps?.[0]?.group).toBe('shelf');
  expect(model.staggerRows?.some(row => row.group === 'shelf') ?? false).toBe(false);
  expect(model.groupArrangements?.shelf?.chosen).not.toBe('column');
  const lifts = liftUnits(resolve(parse(yaml)));
  expect(lifts.unitOf.get('shelf')).toBe('shelf');
  expect(lifts.units.get('shelf')?.scope).toBe('a keyed row');
});

it('loads every returned placement stage with both held faces after sorting keys', async () => {
  const yaml = sheet('a-row-between-two-bars-with-unequal-pitches');
  const stage5 = await placed(yaml), stage6 = rows(stage5), stage7a = lanes(stage6), stage7b = flanks(stage7a);
  const stage7c = centre(stage7b), stage7d = bars(stage7c), stage7e = bundles(stage7d), stage7f = bands(stage7e);
  for (const stage of [resolve(parse(yaml)), stage5, stage6, stage7a, stage7b, stage7c, stage7d, stage7e, stage7f, await lay(yaml)]) {
    const copy = structuredClone(stage);
    for (const wrap of [copy.rowWraps?.[0], copy.freeze?.rowWraps?.[0]]) {
      if (!wrap) continue;
      expect(wrap.held).toHaveLength(8);
      wrap.held.reverse();
      wrap.stems.reverse();
      for (const face of wrap.held) face.slots.reverse();
    }
    const restored = restoreLayoutModel(sortedSave(copy));
    expect(restored.stage).toBe(stage.stage);
    expect(restored.wrapRequests).toEqual(stage.wrapRequests);
    expect(restored.rowWraps).toEqual(stage.rowWraps);
    expect(restored.links).toEqual(stage.links);
  }
  for (const side of ['top', 'bottom'] as const) {
    expect(farEndOwner(stage7f, 'member0', side)).toBe('wrap');
  }
});

it('restore matches bottom seats and stems by their port ids', async () => {
  const yaml = sheet('a-row-between-two-bars-with-unequal-pitches');
  for (const stage of [await placed(yaml), await lay(yaml)]) {
    expect(restoreLayoutModel(sortedSave(stage)).rowWraps).toEqual(stage.rowWraps);
    for (const fault of ['missing', 'duplicate', 'unexpected', 'exchange'] as const) {
      const copy = structuredClone(stage);
      for (const wrap of [copy.rowWraps![0]!, copy.freeze!.rowWraps![0]!]) {
        const face = wrap.held.find(item => item.node === 'member0' && item.side === 'bottom')!;
        const idle = face.slots.find(slot => slot.port.includes('"idle"'))!;
        if (fault === 'missing') face.slots = face.slots.filter(slot => slot !== idle);
        else if (fault === 'duplicate') face.slots.push(structuredClone(idle));
        else if (fault === 'unexpected') idle.port = 'no-such-port';
        else {
          const next = face.slots.find(slot => slot.port.includes('"downB"'))!;
          [idle.x, next.x] = [next.x, idle.x];
        }
      }
      expect(() => restoreLayoutModel(sortedSave(copy)), fault).toThrow(/held (face|port).*member0/);
    }
  }
});

it('keeps incidental link and node order out of the result', async () => {
  // The sparse fixture uses explicit top ports and one drop on the bottom bar.
  const yaml = sheet('a-row-with-sparse-drops-both-ways');
  const original = await lay(yaml);
  expect(original.rowWraps?.[0]?.lines).toBe(2);
  // Stage 4 keeps the authored order on a tie. Reverse the tier blocks without changing the order within either row.
  const rail = yaml.match(/^ {2}rail:.*\n/m)![0], beam = yaml.match(/^ {2}beam0:.*\n/m)![0];
  const reverseTiers = yaml.replace(rail, beam).replace(beam, rail);
  const compare = (model: LayoutModel) => comparable({ serializeLayoutModel }, model);
  for (const input of [reverseTiers, reversed(yaml, 'links')]) {
    expect(input).not.toBe(yaml);
    expect(firstDifference(compare(original), compare(await lay(input)))).toBeUndefined();
  }
});

it('holds both faces through the overlay course round without sharing an overlay track', async () => {
  for (const yaml of twins('a-row-between-two-bars-keeps-overlay-tracks')) {
    let measured = false;
    const wrapped = await lay(yaml, { testSideTrace(event) {
      if (event.ev !== 'overlay-courses') return;
      measured = true;
      expect((event.routedBase as LayoutModel).rowWraps?.[0]?.lines).toBe(2);
      expect((event.offer as ReturnType<typeof measureOverlayCourses>).courses).toEqual([]);
    } });
    expect(measured).toBe(true);
    expect(wrapped.rowWraps?.[0]?.lines).toBe(2);
    expect(wrapped.courses).toBeUndefined();
    for (const link of wrapped.links.filter(link => link.layer === 'overlay')) {
      expect(touchesPlacedWrap(wrapped, link)).toBe(true);
      for (const port of Object.values(link.attachments!)) expect(hintRefusal(wrapped, port)).toMatch(/wrap/);
    }
    const control = await lay(flat(yaml));
    expect(tally(wrapped), 'routed turns, overlay turns, routed crossings, overlay crossings, track shares')
      .toEqual([0, 4, 0, 0, 0]);
    expect(tally(control)).toEqual([0, 0, 0, 0, 0]);
  }
});

it('the face-order round declines a crossing candidate on a wrapped seat', async () => {
  const yaml = sheet('a-mixed-face-with-an-unused-end-slot')
    .replace('nodes:\n', '  lower: {tier: 2, shape: bar}\nnodes:\n  rail: {group: lower, label: ""}\n')
    + '\n  - [leaf3, rail, {route: orthogonal}]\n';
  const model = await lay(yaml);
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  expect(model.rowWraps?.[0]?.held.some(face => face.node === 'leaf3' && face.side === 'bottom')).toBe(true);
  expect(model.diagnostics).toContainEqual(expect.objectContaining({
    code: 'FACE_ORDER_DECLINED', message: expect.stringContaining('wrapped seat'),
  }));
  expect(model.reservations?.some(entry => entry.producer === 'faceOrder')).not.toBe(true);
});

it('keeps both held bundle faces when ticket 45 moves a group for overlay chord room', async () => {
  for (const [at, yaml] of twins('a-room-choice-keeps-a-both-way-bundle-wrap').entries()) {
    const model = await lay(yaml), without = await lay(yaml, { testRoomOff: true });
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    expect(model.rowWraps?.[0]?.held).toEqual(without.rowWraps?.[0]?.held);
    expect(model.rowWraps?.[0]?.stems).toHaveLength(4);
    expect(model.bundles).toHaveLength(4);
    expect(model.bundles.map(bundle => bundle.lead).sort()).toEqual(['leaf0', 'leaf0', 'leaf1', 'leaf1']);
    if (at === 0) expect(model.chordRoom?.choice?.groups).toContain('access');
    expect(Object.entries(score(model).snapshot.gates).filter(([, gate]) => !gate.passed)).toEqual([]);
    expect(tally(model)).toEqual(tally(await lay(flat(yaml))));
    expect(tally(model)[0]).toBe(0);
  }
});
