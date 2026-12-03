import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { bands, bars, bundles, centre, flanks, lanes, rebuildNodeGeometry, resolve, restoreFinalLayout, restoreLayoutModel, rows, serializeLayoutModel } from '../../src/internal.js';
import type { LayoutModel, WrapRefusalProof } from '../../src/model/layout.js';
import { parse } from '../../src/parse/index.js';
import { layout } from '../../src/pipeline/index.js';
import { score } from '../../src/score/index.js';
import { portId } from '../../src/layout/skeleton-graph.js';
import { findPort } from '../../src/layout/row-paths.js';
import { wrapRefusalText } from '../../src/layout/wrap-refusal-proof.js';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL('../fixtures/row-wrap-plain-review/' + name + '.yaml', import.meta.url), 'utf8');
const golden = (name: string) => readFileSync(new URL('../../goldens/synthetic/' + name + '.yaml', import.meta.url), 'utf8');
const lay = (yaml: string) => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const flat = (yaml: string) => yaml.replace(/lines: [23]/, 'lines: 1');
const stepped = 'a-far-line-node-under-a-plain-hub-takes-a-stepped-part';
const external = 'a-wrap-with-an-external-bundle';
const save = (model: LayoutModel) => JSON.stringify(model, (_key, value: unknown) =>
  value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))) : value);
const checkGates = (model: LayoutModel) =>
  expect(Object.values(score(model).snapshot.gates).every(gate => gate.passed)).toBe(true);

it('retries a blocked far-line bundle and draws all six links', async () => {
  const yaml = fixture('blocked'), control = await lay(flat(yaml));
  const result = await lay(yaml);
  expect(result.wrapRequests?.[0]).toMatchObject({ state: 'refused', refusal: 'bundle-bent' });
  expect(result.wrapInput?.refused?.[0]?.proof).toMatchObject({ bundle: 'bundle-1' });
  expect(result.links.map(link => link.path)).toEqual(control.links.map(link => link.path));
  expect(result.links.filter(link => link.path)).toHaveLength(6);
  checkGates(result);
  expect(restoreFinalLayout(save(result)).wrapRequests).toEqual(result.wrapRequests);
});

it.each(['sides-two', 'link-labels'] as const)('rejects moving an owned hub port in a %s save', async stage => {
  const yaml = golden(stepped);
  const model = structuredClone(stage === 'sides-two' ? await placed(yaml) : await lay(yaml));
  const face = model.nodes.hub!.ports.filter(port => port.side === 'bottom').sort((a, b) => a.engineOrder! - b.engineOrder!);
  const [a, b] = [face[0]!, face[1]!], order = face.map(port => port.ref);
  [order[0], order[1]] = [order[1]!, order[0]!];
  [a.engineOrder, b.engineOrder] = [b.engineOrder!, a.engineOrder!];
  [a.anchor!.x, b.anchor!.x] = [b.anchor!.x, a.anchor!.x];
  rebuildNodeGeometry(model, ['hub'], 'current');
  const payload = { node: 'hub', side: 'bottom' as const, ports: order };
  model.reservations = [...model.reservations ?? [], { id: 'farEndOrder:node:hub:bottom', kind: 'farEndOrder',
    owner: { kind: 'node', id: 'hub' }, producer: 'farEnd', revision: 1, activeFrom: 'sides-two', payload }];
  model.farEndOrder = [payload];
  model.freeze!.farEndOrder = [payload];
  if (stage === 'link-labels') {
    // Keep later geometry unchanged. The frozen order itself must fail before path checks.
    expect(() => restoreFinalLayout(save(model))).toThrow(/far-end order.*slot|plain-hub.*slot/i);
  } else expect(() => restoreLayoutModel(save(model))).toThrow(/far-end order.*slot|plain-hub.*slot/i);
});

it('anchors both external-bundle declarations with two straight members and no hub movement', async () => {
  for (const suffix of ['-reversed', '']) {
    const yaml = golden(external + suffix);
    const model = await lay(yaml);
    expect(model.rowWraps?.[0]?.lines).toBe(2);
    expect(model.groups.row!.rowOrder).toEqual(suffix ? ['b', 'a'] : ['a', 'b']);
    const stage = await placed(yaml);
    // A common origin shift is harmless. The near-line port pairs must already align in stage 5.
    if (suffix) for (const link of stage.links) {
      expect(findPort(stage, link.attachments!.from)?.anchor?.x).toBe(findPort(stage, link.attachments!.to)?.anchor?.x);
    }
    expect(stage.nodes.z!.bounds!.width).toBe(55);
    expect(model.nodes.z!.bounds!.width).toBe(55);
    expect(score(model).snapshot.counts.routed).toEqual(score(await lay(flat(yaml))).snapshot.counts.routed);
    expect(model.links.every(link => link.path?.segments.every(run => run.from.x === run.to.x))).toBe(true);
    checkGates(model);
  }
});

function rejected(yaml: string, source: string, proof: WrapRefusalProof): void {
  expect(() => restoreLayoutModel(serializeLayoutModel(resolve(parse(yaml), {
    wraps: { refused: [{ source, refusal: proof.kind, text: wrapRefusalText(proof), proof }] },
  })))).toThrow(/refusal.*(?:owners|witness|proof)/i);
}

it.each(['missing', 'foreign-lane', 'node-label'] as const)('rejects a forged %s refusal on a real stepped part', async kind => {
  const yaml = kind === 'missing' ? golden(stepped) : fixture('remote-owners');
  const result = await lay(yaml);
  const link = result.links.find(link => link.attachments?.to.node === 'flax')!;
  expect(result.freeze?.wrapGapPaths?.some(record => record.link === link.id && record.shape === 'stepped')).toBe(true);
  if (kind === 'node-label') {
    rejected(yaml, 'rack', { kind: 'stem-blocked', link: link.id, blocker: { kind, id: 'last', role: 'node', distance: 0 } });
  } else {
    rejected(yaml, 'rack', { kind: 'stem-shape', link: link.id, own: portId(link.attachments!.to), far: portId(link.attachments!.from),
      rowOrder: result.rowWraps![0]!.units.flat(),
      witness: kind === 'missing' ? { shape: 'missing' } : { shape: 'foreign-lane', link: 'link-5', tier: 3, wall: [50, 60], span: [40, 55] } });
  }
});

it('rejects a plain bundle refusal that names a near-line member', async () => {
  const yaml = golden(external + '-reversed'), result = await lay(yaml);
  const link = result.links[0]!;
  expect(result.rowWraps?.[0]?.stems).toEqual([]);
  rejected(yaml, 'row', { kind: 'bundle-bent', why: 'plain-path', bundle: link.bundle!, link: link.id,
    port: portId(link.attachments!.to), wanted: -100, given: -101 });
});

it('rejects a forged turn one pixel from the hub at bands rather than at route', async () => {
  const model = structuredClone(bands(bundles(bars(centre(flanks(lanes(rows(await placed(golden(stepped))))))))));
  const rec = model.freeze!.wrapGapPaths!.find(record => record.link === 'link-2')!;
  expect(rec.shape).toBe('stepped');
  rec.points[1]!.y = rec.points[2]!.y = rec.points[0]!.y + 1;
  expect(() => restoreLayoutModel(save(model))).toThrow(/plain-hub path/i);
});

it('names each owner once in a genuine plain-bundle warning', async () => {
  const model = await lay(golden('a-bundle-to-a-plain-hub-keeps-one-line'));
  const d = model.diagnostics.find(diagnostic => diagnostic.owners?.some(owner => owner.kind === 'bundle' && owner.id === 'bundle-2'));
  expect(d?.owners).toBeDefined();
  const ids = d!.owners!.map(owner => owner.kind + ':' + ('id' in owner ? owner.id : owner.node + '|' + owner.link));
  expect(ids).toHaveLength(new Set(ids).size);
});

it('documents the straight two-line external bundle in both headers and the index', () => {
  for (const suffix of ['', '-reversed']) expect(golden(external + suffix).split('\n')[0]).toMatch(/two lines.*straight/i);
  const index = readFileSync(new URL('../../goldens/README.md', import.meta.url), 'utf8');
  expect(index.split('\n').find(line => line.includes('[' + external + ']'))).toMatch(/two lines.*straight/i);
});
