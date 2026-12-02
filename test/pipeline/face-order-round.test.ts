import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { layout, parse, restoreFinalLayout, score, serializeLayoutModel, type LayoutModel } from '../../src/index.js';
import { layoutBeforeFaceOrderForTest } from '../../src/pipeline/index.js';
import { strictCrossing } from '../../src/layout/read/crossings.js';
import { pathBends } from '../../src/layout/objective.js';
import { createColdAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';
import { reversed } from '../../scripts/r3-lib.mjs';

it('exchanges the two existing overlay slots without bending either link', async () => {
  const file = 'a-settled-overlay-face-exchanges-two-slots', node = 'juniper', a = 'patch', b = 'keeper';
  const text = readFileSync(new URL(`../../goldens/synthetic/${file}.yaml`, import.meta.url), 'utf8');
  const options = { createElkAttempt: createColdAttempt, createRouteAttempt: createAvoidAttempt };
  const model = await layout(parse(text), options);
  const ends = (peer: string) => {
    const link = model.links.find(item => {
      const pair = item.attachments;
      return pair !== undefined && ((pair.from.node === node && pair.to.node === peer) || (pair.to.node === node && pair.from.node === peer));
    })!;
    expect(pathBends(link)).toBe(0);
    return { from: link.path!.segments[0]!.from, to: link.path!.segments.at(-1)!.to };
  };
  expect(strictCrossing(ends(a), ends(b))).toBe(false);
  expect(score(model).snapshot.gates.G5.violations).toHaveLength(0);
  expect(model.diagnostics.some(item => item.code === 'FACE_ORDER_TAKEN' && item.owners?.some(owner => owner.kind === 'node' && owner.id === node))).toBe(true);
  const rerun = await layout(parse(reversed(text, 'links') as string), options);
  expect(serializeLayoutModel({ ...rerun, runtime: { stages: [] } })).toBe(serializeLayoutModel({ ...model, runtime: { stages: [] } }));

  const original = serializeLayoutModel(model);
  const draft = (): LayoutModel => JSON.parse(original) as LayoutModel;
  const sorted = JSON.stringify(draft(), (_key, value: unknown) => {
    if (value === null || typeof value !== 'object' || Array.isArray(value)) return value;
    return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
  });
  const held = (layout: LayoutModel) => layout.reservations!.find(item => item.producer === 'faceOrder')!;
  const recordId = held(model).id;
  expect(held(restoreFinalLayout(sorted)).id).toBe(recordId);
  const missing = draft();
  missing.reservations = missing.reservations!.filter(item => item.id !== recordId);
  expect(() => restoreFinalLayout(JSON.stringify(missing))).toThrow(/juniper/);
  const duplicate = draft();
  duplicate.reservations = [...duplicate.reservations!, held(duplicate)];
  expect(() => restoreFinalLayout(JSON.stringify(duplicate))).toThrow(/juniper/);
  const unexpected = draft();
  unexpected.reservations = unexpected.reservations!.map(item => item.id === recordId ? { ...item, id: recordId + ':unexpected' } : item);
  expect(() => restoreFinalLayout(JSON.stringify(unexpected))).toThrow(/juniper/);
});

it('exchanges mixed slots without losing the settled overlay courses', async () => {
  const text = readFileSync(new URL('../../goldens/synthetic/a-settled-mixed-face-exchanges-two-slots.yaml', import.meta.url), 'utf8');
  const options = { createElkAttempt: createColdAttempt, createRouteAttempt: createAvoidAttempt };
  const doc = parse(text);
  const base = await layoutBeforeFaceOrderForTest(doc, options), model = await layout(doc, options);
  expect(model.nodes['fir-c']!.bounds!.width).toBe(base.nodes['fir-c']!.bounds!.width);
  expect(model.nodes.patch!.bounds!.width).toBe(base.nodes.patch!.bounds!.width);
  expect(model.courses).toEqual(base.courses);
  expect(model.diagnostics).toContainEqual(expect.objectContaining({
    code: 'FACE_ORDER_TAKEN', message: expect.stringMatching(/fir-c top/),
  }));
});
