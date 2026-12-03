import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { parse } from '../../src/parse/index.js';
import { layout } from '../../src/pipeline/index.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';
import { pathBends } from '../../src/layout/objective.js';
import { planRoute } from '../../src/route/plan.js';
import { refused } from '../../src/layout/course-measure.js';
import { hintRefusal } from '../../src/layout/side-hints.js';
import { comparable, firstDifference, reversed } from '../../scripts/r3-lib.mjs';
import { bars, centre, flanks, lanes, rebuildNodeGeometry, resolve, restoreLayoutModel, rows, serializeLayoutModel, withLayoutMutation } from '../../src/internal.js';
import { facePitchFault, wrapBarFault, wrapDropsOf, wrapFaceFault } from '../../src/layout/wrap-drops.js';
import { findPort } from '../../src/layout/row-paths.js';
import { stemOf } from '../../src/layout/read/lines.js';
import { portEndInsets } from '../../src/layout/port-insets.js';
import { belowClearance, segmentRectDistance, visibleClearance } from '../../src/geometry/planar.js';
import { barLink, slotsForNode } from '../../src/layout/bars.js';
import { sideFaces, courseEntries, spanEntries } from '../../src/layout/reservations.js';
import { portKey } from '../../src/layout/sides-one.js';
import { placeRowWraps, proveWrapBars, validateRowWraps } from '../../src/layout/placed-wrap.js';
import { farEndOwner } from '../../src/layout/far-end-order.js';
import { laneFaceOrder } from '../../src/layout/turn-order.js';
import { portId } from '../../src/layout/skeleton-graph.js';
import { provedRefusal } from '../../src/layout/wrap-refusal-proof.js';
import { WrapPlacementRefusal } from '../../src/layout/placement-refusal.js';
import type { Course, LayoutModel, WrapRefusalProof } from '../../src/model/layout.js';
import { score } from '../../src/score/index.js';

const fixture = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const lay = (yaml: string, extra: Parameters<typeof layout>[1] = {}) =>
  layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt, ...extra });
const twins = (name: string) => [fixture(name), fixture(name + '-reversed')];
const oneLine = (yaml: string) => yaml.replace(/lines: [234]/, 'lines: 1');
const wideFeeder = (yaml: string) => yaml.replace('group: cap, ports:', 'group: cap, size: {width: 300, height: 45}, ports:');
const comparableModel = (model: Parameters<typeof serializeLayoutModel>[0]) => comparable({ serializeLayoutModel }, model);

it.each([
  ['a-far-line-node-under-a-bar-drops-straight', 2, 4, 4, 1],
  ['a-far-line-node-over-a-bar-rises-straight', 2, 4, 4, 1],
  ['a-node-with-four-uplinks-keeps-its-ports-at-the-face-end', 2, 4, 8, 3],
  ['a-wide-node-in-an-echelon-clears-every-stem', 3, 5, 3, 0],
  ['a-long-side-pill-beside-a-stem', 2, 4, 2, 0],
  ['a-stub-on-a-far-line-has-its-stem', 4, 4, 3, 0],
] as const)('%s places its lines and publishes the full stem intervals', async (name, lines, faces, stems, crossings) => {
  for (const yaml of twins(name)) {
    const model = await lay(yaml);
    expect(model.wrapRequests?.[0], JSON.stringify(model.wrapRequests)).toMatchObject({ state: 'wrap' });
    expect(model.rowWraps?.[0]?.lines).toBe(lines);
    const wrap = model.rowWraps![0]!;
    expect(wrap.held).toHaveLength(faces);
    expect(wrap.stems).toHaveLength(stems);
    expect(Math.max(...model.barDrops.map(drop => drop.barCross.length))).toBe(crossings);
    for (const stamp of wrap.stems) {
      const link = model.links.find(item => item.id === stamp.link)!;
      const end = link.attachments!.from.node === stamp.node ? 'from' : 'to';
      const stem = stemOf(model, link, end)!;
      const run = link.path!.segments[0]!;
      expect(link.path?.fixed, link.id).toBe(true);
      expect(pathBends(link), link.id).toBe(0);
      expect(run.from.x).toBeCloseTo(stem.from.x);
      expect(run.to.x).toBeCloseTo(stem.from.x);
      expect(Math.min(run.from.y, run.to.y)).toBeLessThanOrEqual(Math.min(stem.from.y, stem.to.y));
      expect(Math.max(run.from.y, run.to.y)).toBeGreaterThanOrEqual(Math.max(stem.from.y, stem.to.y));
      expect(planRoute(model).links.find(item => item.link === link.id)?.connectors ?? []).toEqual([]);
    }
    const gates = score(model).snapshot.gates;
    expect(Object.entries(gates).filter(([, gate]) => !gate.passed), name).toEqual([]);
  }
});

it('one row can hold one, two and four uplinks on different members', async () => {
  for (const yaml of twins('a-row-with-one-two-and-four-uplinks')) {
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    const held = new Map(model.rowWraps![0]!.held.map(face => [face.node, face.ports.length]));
    expect([held.get('leaf0'), held.get('leaf1'), held.get('leaf2'), held.get('leaf3')]).toEqual([1, 2, 4, 4]);
    expect(Object.entries(score(model).snapshot.gates).filter(([, gate]) => !gate.passed)).toEqual([]);
  }
});

it.each([
  ['a-reversed-bar-order', 'bar-slot', 'refused'],
  ['an-idle-bar-port-pushes-a-slot', 'bar-slot', 'refused'],
  ['a-bar-port-shared-with-another-row', 'shared-port', 'declined'],
  ['two-ends-on-one-bar-port-keep-the-row-on-one-line', 'shared-port', 'declined'],
  ['an-authored-side-away-from-the-hub-keeps-one-line', 'end-face', 'declined'],
  ['a-routed-end-to-a-plain-hub-keeps-one-line', 'unbuilt-plain-hub', 'declined'],
] as const)('%s keeps one line with a named reason', async (name, reason, state) => {
  for (const yaml of twins(name)) {
    const model = await lay(yaml);
    expect(model.wrapRequests?.[0], JSON.stringify(model.wrapRequests)).toMatchObject({ state, [state === 'refused' ? 'refusal' : 'reason']: reason });
    expect(model.rowWraps).toBeUndefined();
    const note = model.diagnostics.find(item => item.code === (state === 'refused' ? 'ROW_WRAP_REFUSED' : 'ROW_WRAP_DECLINED'));
    expect(note?.message).toContain(reason);
    expect(note?.owners?.length).toBeGreaterThan(0);
    const faults = Object.entries(score(model).snapshot.gates).filter(([, gate]) => !gate.passed);
    expect(faults, name).toEqual([]);
  }
});

it('named routed pills add 12 px to the line gap', async () => {
  for (const [at, yaml] of twins('named-ports-widen-the-line-gap').entries()) {
    const named = await lay(yaml);
    const bare = await lay(twins('anonymous-ports-keep-the-line-gap-floor')[at]!);
    expect(named.rowWraps?.[0]?.lines).toBe(2);
    expect(bare.rowWraps?.[0]?.lines).toBe(2);
    expect(named.rowWraps![0]!.tops[1]! - bare.rowWraps![0]!.tops[1]!).toBe(12);
  }
});

it('a held run includes the idle slot but records only the routed cluster', async () => {
  for (const yaml of twins('a-mixed-face-with-an-unused-end-slot')) {
    const model = await placed(yaml), node = model.nodes.leaf0!;
    const cluster = model.rowWraps?.[0]?.held.find(face => face.node === node.id);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    expect(cluster?.ports).toHaveLength(1);
    const face = node.ports.filter(port => port.side === 'top').sort((a, b) => a.engineOrder! - b.engineOrder!);
    expect(face.map(port => port.ref.name)).toEqual(['feed0', 'tint', 'idle']);
    expect(node.bounds!.x + node.bounds!.width - face[2]!.anchor!.x).toBeCloseTo(portEndInsets(node, 'top').high);
    expect(face[2]!.anchor!.x - face[0]!.anchor!.x).toBeCloseTo(2 * node.sidePitch!.top!);
    const draw = await lay(yaml);
    expect(draw.rowWraps?.[0]?.lines).toBe(2);
    expect(draw.courses).toBeUndefined();
    expect(draw.diagnostics).toContainEqual(expect.objectContaining({ code: 'FACE_ORDER_DECLINED', message: expect.stringContaining('wrapped seat') }));
    expect(Object.values(score(draw).snapshot.gates).every(gate => gate.passed)).toBe(true);
  }
});

it('the reserved stroke pitch stays 13 px and a staged 12 px face names both links', async () => {
  for (const yaml of twins('two-weight-two-links-keep-the-reserved-face-pitch')) {
    const draw = await lay(yaml), flat = await lay(oneLine(yaml));
    expect(draw.rowWraps?.[0]?.lines).toBe(2);
    for (const id of ['leaf0', 'leaf1']) {
      expect(draw.nodes[id]!.sidePitch?.top).toBe(13);
      expect(draw.nodes[id]!.size).toEqual(flat.nodes[id]!.size);
    }
    expect(Object.values(score(draw).snapshot.gates).every(gate => gate.passed)).toBe(true);
    const staged = structuredClone(draw), drops = wrapDropsOf(staged, 'shelf');
    const [a, b] = drops.filter(drop => drop.own.node === 'leaf1');
    findPort(staged, b!.own)!.anchor!.x = findPort(staged, a!.own)!.anchor!.x + 12;
    const fault = facePitchFault(staged, drops);
    expect(fault?.refusal).toBe('face-pitch');
    const early = resolve(parse(yaml), { wraps: { refused: [{ source: 'shelf', ...fault! }] } });
    expect(restoreLayoutModel(sortedSave(early)).wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'face-pitch' });
    for (const text of ['leaf1.top', a!.link.id, b!.link.id, '12 px', '13 px']) expect(fault?.text).toContain(text);
    const draft = structuredClone(await placed(oneLine(yaml)));
    draft.wrapRequests = resolve(parse(yaml)).wrapRequests!;
    draft.nodes.leaf1!.sidePitch!.top = 12;
    expect(() => placeRowWraps(draft)).toThrow(/shelf.*face-pitch.*leaf1.top.*12 px.*13 px/);
  }
});

it('reserves the body clearance before routing', async () => {
  for (const yaml of twins('a-stem-between-two-bodies-at-the-least-distance')) {
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    const wrap = model.rowWraps![0]!;
    const first = wrap.stems[0]!;
    const link = model.links.find(item => item.id === first.link)!;
    const stem = stemOf(model, link, 'to')!;
    const nearLine = wrap.units.filter((_, at) => at % wrap.lines === 0).flat();
    const clearances = nearLine.map(id => visibleClearance(segmentRectDistance(stem, model.nodes[id]!.bounds!), 1.5));
    expect(Math.min(...clearances)).toBeCloseTo(10);
    expect(clearances.every(distance => !belowClearance(distance, 10))).toBe(true);
    expect(score(model).snapshot.gates.G6.passed).toBe(true);
  }
});

it('the real routed end on a placed wrap takes neither a course nor a side hint', async () => {
  const yaml = fixture('named-ports-widen-the-line-gap');
  const model = await lay(yaml);
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  const stem = model.rowWraps![0]!.stems[0]!;
  const link = model.links.find(item => item.id === stem.link)!;
  const leaf = link.attachments!.to;
  expect(refused(model, link)).toBe(true);
  expect(hintRefusal(model, leaf)).toMatch(/wrap/);
  expect(farEndOwner(model, leaf.node, 'top')).toBe('wrap');
  expect(laneFaceOrder(model, leaf.node, 'top')).toBeUndefined();
  expect(model.courses?.some(course => course.link === link.id) ?? false).toBe(false);
  expect(model.nodes[leaf.node]!.ports.some(port => port.sideHint || port.courseHint)).toBe(false);
  const control = await lay(yaml.replace(', lines: 2', ''));
  expect(hintRefusal(control, leaf)).toBeUndefined();
});


it('R3 keeps link order incidental and bar stack order authored', async () => {
  const name = 'a-far-line-node-under-a-bar-drops-straight';
  const [yaml, twin] = twins(name);
  const a = await lay(yaml!), b = await lay(twin!);
  expect(a.rowWraps?.[0]?.lines).toBe(2);
  expect(b.rowWraps?.[0]?.lines).toBe(2);
  expect(firstDifference(comparableModel(a), comparableModel(await lay(reversed(yaml!, 'links'))))).toBeUndefined();
  // Interleave tiers without changing the order inside either authored group.
  const interleaved = yaml!.replace(/^ {2}beam1:.*\n/m, '').replace(/(^ {2}leaf0:.*\n)/m, '$1' + yaml!.match(/^ {2}beam1:.*\n/m)![0]);
  expect(firstDifference(comparableModel(a), comparableModel(await lay(interleaved)))).toBeUndefined();
  expect(b.groups.beams!.nodes).toEqual([...a.groups.beams!.nodes].reverse());
  expect(firstDifference(comparableModel(a), comparableModel(b))).toMatch(/groups\.beams\.nodes/);
});

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => [k, sorted(v)]));
}

it('restores a routed wrap after sorting object keys', async () => {
  const yaml = fixture('a-far-line-node-under-a-bar-drops-straight');
  const early = resolve(parse(yaml)), final = await lay(yaml);
  expect(final.rowWraps?.[0]?.stems).toHaveLength(4);
  for (const model of [early, final]) {
    const restored = restoreLayoutModel(JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model)))));
    expect(restored.rowWraps).toEqual(model.rowWraps);
    expect(restored.links).toEqual(model.links);
    expect(restored.nodes).toEqual(model.nodes);
  }
});

it('a body 0.5 px too close names the stem owner and blocker', async () => {
  const model = structuredClone(await lay(fixture('a-stem-between-two-bodies-at-the-least-distance')));
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  const wrap = model.rowWraps![0]!, first = wrap.stems[0]!;
  const link = model.links.find(item => item.id === first.link)!, seam = stemOf(model, link, 'to')!;
  const nearLine = wrap.units.filter((_, at) => at % wrap.lines === 0).flat();
  const blocker = nearLine.find(id => Math.abs(visibleClearance(segmentRectDistance(seam, model.nodes[id]!.bounds!), 1.5) - 10) < 1 / 4)!;
  const box = model.nodes[blocker]!.bounds!;
  box.x += seam.from.x > box.x ? 0.5 : -0.5;
  const fault = wrapBarFault(model, wrap, wrapDropsOf(model, 'shelf'), 'predict');
  expect(fault?.refusal).toBe('stem-blocked');
  expect(fault?.text).toContain(first.link);
  expect(fault?.text).toContain(blocker);
  // Stage 5 leaves a blocked stem to the check at the sides-two publication, where the refusal keeps its checkpoint (R5).
  expect(() => proveWrapBars(model)).not.toThrow();
});

it('restore rejects a routed wrap course, hint or span in its early and frozen saves', async () => {
  const yaml = fixture('named-ports-widen-the-line-gap');
  const final = await lay(yaml);
  expect(final.rowWraps?.[0]?.lines).toBe(2);
  const id = final.rowWraps![0]!.stems[0]!.link, link = final.links.find(item => item.id === id)!;
  const key = portKey(link.attachments!.to);
  const course: Course = { link: id, kind: 'transit', side: 'left', from: { face: 'bottom' }, to: { face: 'left' }, runs: ['perimeter'] };
  for (const model of [resolve(parse(yaml)), final]) {
    const saved = () => JSON.parse(serializeLayoutModel(model)) as typeof model;
    const raw = saved();
    raw.courses = [course];
    if (raw.freeze !== undefined) raw.freeze.courses = [course];
    expect(() => restoreLayoutModel(JSON.stringify(sorted(raw)))).toThrow(/course.*selected wrap/i);
    const ledger = saved();
    ledger.reservations = [...ledger.reservations ?? [], ...courseEntries([course], undefined, 'initial', 0)];
    expect(() => restoreLayoutModel(JSON.stringify(sorted(ledger)))).toThrow(/course/i);
    const hint = saved();
    hint.reservations = [...hint.reservations ?? [], ...sideFaces(new Map([[key, 'left']]), new Map(), 'initial', 0)];
    expect(() => restoreLayoutModel(JSON.stringify(sorted(hint)))).toThrow(/side (hint|face)/i);
    const span = saved();
    span.reservations = [...span.reservations ?? [], ...spanEntries([id], 'initial', 0)];
    expect(() => restoreLayoutModel(JSON.stringify(sorted(span)))).toThrow(/span/i);
  }
  await expect(lay(yaml, { testCourses: [course] })).rejects.toThrow(/course.*selected wrap/i);
});

it('restore matches held faces and stems by their identity, then returns stage-5 order', async () => {
  const model = await lay(fixture('named-ports-widen-the-line-gap'));
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  const stored = JSON.parse(serializeLayoutModel(model)) as typeof model;
  stored.rowWraps![0]!.held.reverse();
  stored.freeze!.rowWraps![0]!.stems.reverse();
  const restored = restoreLayoutModel(JSON.stringify(sorted(stored)));
  expect(restored.rowWraps).toEqual(model.rowWraps);
  expect(restored.freeze!.rowWraps).toEqual(model.freeze!.rowWraps);
  const stem = stored.rowWraps![0]!.stems[0]!;
  stored.rowWraps![0]!.stems[1] = { ...stem };
  expect(() => restoreLayoutModel(JSON.stringify(sorted(stored)))).toThrow(/duplicate stem/);
  stored.rowWraps![0]!.stems[1] = { ...stem, port: 'unexpected' };
  expect(() => restoreLayoutModel(JSON.stringify(sorted(stored)))).toThrow(/unexpected stem/);
});

it('a kept duo declines the keyed row until D6', () => {
  const yaml = fixture('named-ports-widen-the-line-gap').replace('links:', 'duos: {twain: {nodes: [leaf0, leaf1]}}\nlinks:');
  const model = resolve(parse(yaml));
  expect(model.duos?.byId.twain?.state).toBe('kept');
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'declined', reason: 'duo', owners: [{ kind: 'group', id: 'shelf' }] });
});

it('an exact tie between the faces gives the unwrapped slot priority', async () => {
  for (const yaml of twins('two-bar-faces-want-one-x')) {
    const model = structuredClone(await placed(wideFeeder(yaml)));
    const wrap = model.rowWraps?.[0];
    expect(wrap?.lines).toBe(2);
    const slot = model.nodes.beam0!.ports.find(port => port.ref.name === 'above')!;
    const candidates = model.links.flatMap(link => {
      const item = barLink(model, link);
      return item === undefined ? [] : [item];
    });
    const external = candidates.find(item => item.port === slot)!;
    const far = candidates.find(item => item.link.id === wrap!.stems[0]!.link)!;
    // Stage exact equality without depending on the ELK origin. The existing fixed drop
    // stays where it stood, so only the slot producer sees the tie.
    external.external.anchor!.x = far.external.anchor!.x;
    const before = [...model.diagnostics];
    const planned = slotsForNode(model, model.nodes.beam0!, candidates);
    const swapped = slotsForNode(model, model.nodes.beam0!, [...candidates].reverse());
    expect(planned.map(item => [item.port.ref.name, item.slot])).toEqual(swapped.map(item => [item.port.ref.name, item.slot]));
    expect(planned.find(item => item.port === slot)!.slot).toBe(far.external.anchor!.x);
    expect(planned.find(item => item.port === far.port)!.slot).toBe(far.external.anchor!.x + 12);
    expect(model.diagnostics).toEqual(before);
    expect(() => proveWrapBars(model)).toThrow(/shelf.*bar-slot.*wants x=.*got x=/);
  }
});

it('two routed ends sharing the same bar port decline before legacy routing', () => {
  for (const name of ['two-ends-on-one-bar-port-keep-the-row-on-one-line', 'a-bar-port-shared-with-another-row']) {
    for (const yaml of twins(name)) {
      const model = resolve(parse(yaml.replace(', {route: overlay}', '')));
      expect(model.wrapRequests?.[0]).toMatchObject({ state: 'declined', reason: 'shared-port',
        owners: [expect.objectContaining({ kind: 'port' }), expect.objectContaining({ kind: 'link' }), expect.objectContaining({ kind: 'link' })] });
    }
  }
});

it('a wrong installed far face names the link and port', async () => {
  const model = structuredClone(await lay(fixture('named-ports-widen-the-line-gap')));
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  const drops = wrapDropsOf(model, 'shelf'), drop = drops[0]!;
  findPort(model, drop.far)!.side = 'top';
  const fault = wrapFaceFault(model, drops);
  expect(fault?.refusal).toBe('far-face');
  expect(fault?.text).toContain(drop.link.id);
  expect(fault?.text).toContain(drop.far.node);
  const early = resolve(model.document, { wraps: { refused: [{ source: 'shelf', ...fault! }] } });
  expect(restoreLayoutModel(sortedSave(early)).wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'far-face' });
});

it('both room modes keep the body and held face of each wrapped member', async () => {
  const yaml = fixture('a-wide-node-in-an-echelon-clears-every-stem');
  const normal = await lay(yaml), old = await lay(yaml.replace('portograph: 2', 'portograph: 2\nlayout: {moveBeforeGrow: false}'));
  expect(normal.rowWraps?.[0]?.lines).toBe(3);
  expect(old.rowWraps?.[0]).toEqual(normal.rowWraps?.[0]);
  for (const id of normal.rowWraps![0]!.units.flat()) expect(old.nodes[id]!.size).toEqual(normal.nodes[id]!.size);
});

it('a fixed drop does not cross the name on an intervening bar', async () => {
  for (const [at, yaml] of twins('a-drop-cannot-cross-a-named-bar-name').entries()) {
    const model = await lay(yaml), flat = await lay(oneLine(yaml));
    const crossed = at === 0 ? 'beam1' : 'beam0';
    expect(model.labels.some(label => label.role === 'node' && label.owner.kind === 'node' && label.owner.id === crossed && label.text.length > 0)).toBe(true);
    expect(score(flat).snapshot.gates.G3.passed).toBe(true);
    expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'stem-blocked', text: expect.stringContaining('name on bar ' + crossed) });
    expect(score(model).snapshot.gates.G3.passed).toBe(true);
    expect(() => restoreLayoutModel(sortedSave(model))).not.toThrow();
    // The saved document holds the run's effective growth setting; a stem refusal's checkpoint is checked against it.
    const early = resolve(model.document, { wraps: model.wrapInput! });
    expect(() => restoreLayoutModel(sortedSave(early))).not.toThrow();
  }
  for (const clear of twins('a-far-line-node-under-a-bar-drops-straight')) {
    const accepted = await lay(clear);
    expect(accepted.rowWraps?.[0]?.lines).toBe(2);
    expect(accepted.barDrops.some(drop => drop.barCross.length > 0)).toBe(true);
    expect(score(accepted).snapshot.gates.G3.passed).toBe(true);
  }
});

it('a near-line displaced slot refuses and keeps the one-line bend count', async () => {
  const yaml = fixture('two-bar-faces-want-one-x');
  const flat = await lay(oneLine(yaml)), model = await lay(yaml);
  const bends = (draw: LayoutModel) => draw.links.reduce((sum, link) => sum + (pathBends(link) ?? 0), 0);
  expect(bends(flat)).toBe(0);
  expect(bends(model)).toBe(bends(flat));
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'bar-slot' });
});

const sortedSave = (model: LayoutModel) => JSON.stringify(sorted(JSON.parse(serializeLayoutModel(model))));
function moveIdle(model: LayoutModel): void {
  model.nodes.leaf0!.ports.find(port => port.ref.name === 'idle')!.anchor!.x += 3;
  rebuildNodeGeometry(model, ['leaf0'], 'current');
}

it('the rows writer cannot move an idle port of a held face', async () => {
  const model = await placed(fixture('a-mixed-face-with-an-unused-end-slot'));
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  expect(() => withLayoutMutation(model, 'rows', moveIdle)).toThrow(/held.*idle/i);
});

it.each(['early','final'] as const)('a sorted %s save cannot move an idle port of a held face', async stage => {
  const yaml = fixture('a-mixed-face-with-an-unused-end-slot');
  const model = stage === 'early' ? await placed(yaml) : await lay(yaml);
  const draft = structuredClone(model);
  expect(draft.rowWraps?.[0]?.lines).toBe(2);
  moveIdle(draft);
  if (draft.freeze?.placement !== undefined) {
    draft.freeze.placement.nodes.leaf0!.ports = structuredClone(draft.nodes.leaf0!.ports);
    draft.freeze.placement.labels = draft.labels.filter(label => ['node', 'description', 'pill', 'group'].includes(label.role ?? ''));
  }
  expect(() => restoreLayoutModel(sortedSave(draft))).toThrow(/held.*idle/i);
});

it('restore rechecks a bar-slot conflict at every pre-bar boundary', async () => {
  const yaml = wideFeeder(fixture('two-bar-faces-want-one-x'))
    .replaceAll('width: 120', 'width: 150');
  const a = await placed(yaml), b = rows(a), c = lanes(b), d = flanks(c), e = centre(d);
  for (const stage of [a, b, c, d, e]) {
    expect(stage.rowWraps?.[0]?.lines).toBe(2);
    expect(() => restoreLayoutModel(sortedSave(stage)), stage.stage).not.toThrow();
  }
  const rejected = [a, b, c, d, e].map(stage => {
    const draft = structuredClone(stage), stem = draft.rowWraps![0]!.stems[0]!;
    draft.nodes.feeder!.ports[0]!.anchor!.x = draft.nodes[stem.node]!.ports.find(port => port.ref.name === 'p')!.anchor!.x;
    rebuildNodeGeometry(draft, ['feeder'], 'current');
    try { restoreLayoutModel(sortedSave(draft)); return stage.stage + ': accepted'; }
    catch (error) { return stage.stage + ': ' + (error as Error).message; }
  });
  expect(rejected).toEqual([a,b,c,d,e].map(stage => expect.stringMatching(new RegExp(stage.stage + ': lost-lines: shelf rule 7'))));
});

it.each(['early', 'final'] as const)('a sorted %s save rejects unattainable refusal owners', async stage => {
  const yaml = fixture('an-idle-bar-port-pushes-a-slot');
  const final = await lay(yaml);
  const model = stage === 'early' ? resolve(parse(yaml), { wraps: final.wrapInput! }) : final;
  expect(model.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'bar-slot' });
  expect(() => restoreLayoutModel(sortedSave(model))).not.toThrow();
  const [first, second] = wrapDropsOf(model, 'shelf');
  expect(first!.own.node).not.toBe(second!.own.node);
  const proofs: WrapRefusalProof[] = [
    { kind: 'face-pitch', node: first!.own.node, side: first!.side, links: [first!.link.id, second!.link.id], pitch: 12, need: 13 },
    { kind: 'bar-slot', link: first!.link.id, port: portId(second!.far), wanted: 12, given: 24, why: 'prediction' },
    { kind: 'far-face', link: first!.link.id, own: portId(first!.own), far: portId(second!.far) },
    { kind: 'stem-blocked', link: first!.link.id, blocker: { kind: 'node', id: first!.far.node } },
  ];
  for (const proof of proofs) {
    const draft = structuredClone(model), { refusal, text } = provedRefusal(proof);
    for (const input of [draft.wrapInput, draft.freeze?.wrapInput]) Object.assign(input?.refused?.[0] ?? {}, { refusal, text, proof });
    for (const requests of [draft.wrapRequests, draft.freeze?.wrapRequests]) Object.assign(requests?.[0] ?? {}, { refusal, text });
    expect(() => restoreLayoutModel(sortedSave(draft)), proof.kind).toThrow(new RegExp('wrapInput.*' + proof.kind, 'i'));
  }
});

it.each([false, true])('a live pre-bar prefix can be saved and loaded (wide feeder: %s)', async wide => {
  const sheet = fixture('two-bar-faces-want-one-x'), yaml = wide ? wideFeeder(sheet) : sheet;
  const a = await placed(yaml), b = rows(a), c = lanes(b), d = flanks(c);
  for (const stage of [a, b, c, d]) {
    expect(stage.rowWraps?.[0]?.lines).toBe(2);
    expect(restoreLayoutModel(serializeLayoutModel(stage)).stage).toBe(stage.stage);
    expect(restoreLayoutModel(sortedSave(stage)).stage).toBe(stage.stage);
  }
  expect(() => centre(d)).toThrow(WrapPlacementRefusal);
  expect(() => centre(d)).toThrow(expect.objectContaining({ stage: 'centre',
    refused: [expect.objectContaining({ source: 'shelf', refusal: 'bar-slot' })] }));
  expect(restoreLayoutModel(sortedSave(d)).stage).toBe('flanks');
  expect((await lay(yaml)).wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'bar-slot' });
});

it('a clear opposing-face wrap also round-trips the centre and bars stages', async () => {
  const yaml = wideFeeder(fixture('two-bar-faces-want-one-x')).replaceAll('width: 120', 'width: 150');
  const a = centre(flanks(lanes(rows(await placed(yaml))))), b = bars(a);
  for (const stage of [a, b]) {
    expect(stage.rowWraps?.[0]?.lines).toBe(2);
    expect(restoreLayoutModel(serializeLayoutModel(stage)).stage).toBe(stage.stage);
    expect(restoreLayoutModel(sortedSave(stage)).stage).toBe(stage.stage);
  }
});

it.each(['early', 'final'] as const)('a sorted %s save cannot exchange two idle ports on a held face', async stage => {
  const yaml = fixture('a-mixed-face-with-an-unused-end-slot')
    .replace('{name: idle, side: top, order: 2}', '{name: idleA, side: top}, {name: idleB, side: top}');
  const model = stage === 'early' ? await placed(yaml) : await lay(yaml);
  expect(model.rowWraps?.[0]?.lines).toBe(2);
  expect(() => restoreLayoutModel(sortedSave(model))).not.toThrow();
  const reordered = structuredClone(model);
  const held = (wraps: LayoutModel['rowWraps']) => wraps![0]!.held.find(face => face.node === 'leaf0')!;
  held(reordered.rowWraps).slots.reverse();
  if (reordered.freeze) held(reordered.freeze.rowWraps).slots.push(...held(reordered.freeze.rowWraps).slots.splice(0, 1));
  const restored = restoreLayoutModel(sortedSave(reordered));
  expect(restored.rowWraps).toEqual(model.rowWraps);
  expect(restored.freeze?.rowWraps).toEqual(model.freeze?.rowWraps);
  const duplicate = structuredClone(model), seats = held(duplicate.rowWraps).slots;
  seats[1] = { ...seats[0]! };
  expect(() => restoreLayoutModel(sortedSave(duplicate))).toThrow(/duplicate slot on held face/);
  const draft = structuredClone(model), node = draft.nodes.leaf0!;
  const a = node.ports.find(port => port.ref.name === 'idleA')!, b = node.ports.find(port => port.ref.name === 'idleB')!;
  [a.anchor!.x, b.anchor!.x] = [b.anchor!.x, a.anchor!.x];
  [a.engineOrder, b.engineOrder] = [b.engineOrder!, a.engineOrder!];
  const labelOrder = model.labels.map(label => label.id);
  rebuildNodeGeometry(draft, ['leaf0'], 'current');
  draft.labels.sort((a, b) => labelOrder.indexOf(a.id) - labelOrder.indexOf(b.id));
  if (draft.freeze?.placement !== undefined) {
    draft.freeze.placement.nodes.leaf0!.ports = structuredClone(node.ports);
    draft.freeze.placement.labels = draft.labels.filter(label => ['node', 'description', 'pill', 'group'].includes(label.role ?? ''));
  }
  expect(() => restoreLayoutModel(sortedSave(draft))).toThrow(/held port leaf0\.idle[AB]#1/);
});

it.each(['early', 'final'] as const)('a sorted %s refusal rejects an anonymous blocker port without a pill or label', async stage => {
  const yaml = fixture('a-drop-cannot-cross-a-named-bar-name'), final = await lay(yaml);
  // The saved document holds the run's effective growth setting; a stem refusal's checkpoint is checked against it.
  const model = stage === 'early' ? resolve(final.document, { wraps: final.wrapInput! }) : final;
  const draft = structuredClone(model), port = draft.nodes.leaf0!.ports[0]!;
  const original = draft.wrapInput!.refused![0]!.proof;
  expect(original).toMatchObject({ kind: 'stem-blocked', blocker: { kind: 'bar-name' } });
  if (original?.kind !== 'stem-blocked') throw new Error('Expected the bar-name refusal');
  expect(port.ref.anonymous).toBe(true);
  expect(port.pill).toBeUndefined();
  const details = provedRefusal({ kind: 'stem-blocked', link: original.link, blocker: { kind: 'port', id: portId(port.ref) } });
  for (const input of [draft.wrapInput, draft.freeze?.wrapInput]) Object.assign(input?.refused?.[0] ?? {}, details);
  for (const requests of [draft.wrapRequests, draft.freeze?.wrapRequests]) Object.assign(requests?.[0] ?? {}, { text: details.text });
  expect(() => restoreLayoutModel(sortedSave(draft))).toThrow(/wrapInput.*stem-blocked.*owners/i);
});

it.each([true, false])('only 7f lets eligible overlay ports of equal size (%s) exchange held slots', async sameSize => {
  const second = sameSize ? 'tint' : 'tone', ordinal = sameSize ? 2 : 1;
  const yaml = fixture('a-mixed-face-with-an-unused-end-slot')
    .replace('{name: tint, side: top, order: 1}, {name: idle, side: top, order: 2}',
      '{name: tint, side: top}, {name: ' + second + ', side: top}')
    + '  - [leaf2, leaf0.' + second + '#' + ordinal + ', {route: overlay}]\n';
  const live = bars(centre(flanks(lanes(rows(await placed(yaml))))));
  expect(live.rowWraps?.[0]?.lines).toBe(2);
  const draft = structuredClone(live);
  const a = draft.nodes.leaf0!.ports.find(port => port.ref.name === 'tint' && port.ref.ordinal === 1)!;
  const b = draft.nodes.leaf0!.ports.find(port => port.ref.name === second && port.ref.ordinal === ordinal)!;
  [a.anchor!.x, b.anchor!.x] = [b.anchor!.x, a.anchor!.x];
  [a.engineOrder, b.engineOrder] = [b.engineOrder!, a.engineOrder!];
  rebuildNodeGeometry(draft, ['leaf0'], 'current');
  expect(() => validateRowWraps(draft)).toThrow(/held port leaf0\.(tint|tone)#[12]/);
  draft.stage = 'bands';
  if (sameSize) expect(() => validateRowWraps(draft)).not.toThrow();
  else expect(() => validateRowWraps(draft)).toThrow(/has no stage-5 seat/);
});
