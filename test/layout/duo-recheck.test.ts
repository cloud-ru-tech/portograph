import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, restoreFinalLayout, serializeLayoutModel } from '../../src/index.js';
import type { Course, DuoInput, DuoRefusal, LayoutModel } from '../../src/model/layout.js';
import { restoreLayoutModel, withLayoutMutation } from '../../src/layout/mutation.js';
import { sidesOne } from '../../src/layout/sides-one.js';
import { sidesTwo } from '../../src/layout/sides-two.js';
import { sizeNodes } from '../../src/layout/size.js';
import { skeleton } from '../../src/layout/skeleton.js';
import { rows } from '../../src/layout/rows.js';
import { lanes } from '../../src/layout/lanes.js';
import { flanks } from '../../src/layout/flanks.js';
import { centre } from '../../src/layout/centre.js';
import { bars } from '../../src/layout/bars.js';
import { bundles } from '../../src/layout/bundles.js';
import { bands } from '../../src/layout/bands.js';
import { linkLabels } from '../../src/layout/link-labels.js';
import { spanEntries } from '../../src/layout/reservations.js';
import { courseLaneIds } from '../../src/layout/lane-kind.js';
import { resolve } from '../../src/resolve/index.js';
import { route } from '../../src/route/index.js';
import { createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

// Targeted re-check of ticket 13 D4 (/tmp/field12/recheck-13-d4.md), findings 1 and 2.
const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const draw = (yaml: string, extra = {}) => layout(parse(yaml), { ...options, ...extra });
const saved = (model: LayoutModel): LayoutModel => JSON.parse(serializeLayoutModel(model)) as LayoutModel;
const sorted = (model: LayoutModel): string => JSON.stringify(model, (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
type Pass = Extract<DuoRefusal, { reason: 'pass' }>;

/** Every returned stage from `resolve` to `emit`, run with the duo input `duos`. */
async function stages(yaml: string, duos: DuoInput): Promise<LayoutModel[]> {
  const out: LayoutModel[] = [];
  const keep = (model: LayoutModel): LayoutModel => { out.push(saved(model)); return model; };
  let model = keep(resolve(parse(yaml), { duos }));
  model = keep(sidesOne(model));
  model = keep(sizeNodes(model));
  model = keep(await skeleton(saved(model), { createAttempt }));
  for (const stage of [sidesTwo, rows, lanes, flanks, centre, bars, bundles, bands]) model = keep(stage(model));
  model = keep(await route(model, { createAttempt: createAvoidAttempt }));
  model = keep(linkLabels(model));
  model = keep(withLayoutMutation(model, 'validate', () => {}));
  keep(withLayoutMutation(model, 'emit', () => {}));
  return out;
}

/** The restore readers of a saved stage: every stage resumes, and the three final stages also restore as final. */
const readers = (model: LayoutModel) => [restoreLayoutModel, ...(['link-labels', 'validate', 'emit'].includes(model.stage) ? [restoreFinalLayout] : [])];

function forge(model: LayoutModel, change: (entry: Pass) => void): string {
  const copy = structuredClone(model);
  for (const input of [copy.duoInput, copy.freeze?.duoInput]) if (input !== undefined) change(input.refused[0] as Pass);
  return sorted(copy);
}

describe('a pass refusal carries the stage-5 seat that proves the pass (re-check finding 1)', () => {
  it('stores the row order of the refused seat', async () => {
    const model = await draw(fixture('duo-pass-row'));
    expect(model.duoInput!.refused[0]).toMatchObject({ reason: 'pass', seat: { kind: 'row', order: ['west', 'lf1', 'lf2', 'east'] } });
  });

  it('refuses an outer link at resolve (outer.yaml)', () => {
    const outer = 'portograph: 2\ngroups: {row: {tier: 0, shape: row}}\nnodes: {west: {group: row}, a: {group: row}, b: {group: row}}\nduos: {d: {nodes: [a, b]}}\nlinks: [[west, a], [a, b]]\n';
    const text = 'link-1 leaves a duo node past its partner, and no reservation holds that run';
    for (const entry of [{ id: 'd', reason: 'pass', link: 'link-1', text }, { id: 'd', reason: 'pass', link: 'link-1', text, seat: { kind: 'row', order: ['west', 'a', 'b'] } }]) {
      expect(() => resolve(parse(outer), { duos: { refused: [entry as Pass] } })).toThrow(/Invalid duo input: d: .*pass/);
    }
  });

  it('restores the real refusal and refuses each forged one at all 16 stages and the three final stages', async () => {
    const real = (await draw(fixture('duo-pass-row'))).duoInput!;
    const models = await stages(fixture('duo-pass-row'), real);
    expect(models.map(model => model.stage)).toEqual(['resolve', 'sides-one', 'size', 'skeleton', 'sides-two', 'rows', 'lanes', 'flanks', 'centre', 'bars', 'bundles', 'bands', 'route', 'link-labels', 'validate', 'emit']);
    const outward = models[0]!.links.find(link => link.attachments!.from.node === 'west' && link.attachments!.to.node === 'lf1')!.id;
    const forgeries: [string, (entry: Pass) => void][] = [
      ['an outer link', entry => { entry.link = outward; }],
      ['no seat', entry => { delete (entry as Partial<Pass>).seat; }],
      ['a seat that splits the pair', entry => { entry.seat = { kind: 'row', order: ['lf1', 'west', 'lf2', 'east'] }; }],
      ['a seat that is no order of the row', entry => { entry.seat = { kind: 'row', order: ['lf1', 'lf2', 'east'] }; }],
      ['a seat of another kind', entry => { entry.seat = { kind: 'centre', own: 0, far: 100 }; }],
    ];
    for (const model of models) for (const restore of readers(model)) {
      expect(() => restore(sorted(model)), model.stage).not.toThrow();
      for (const [title, change] of forgeries) expect(() => restore(forge(model, change)), `${model.stage}: ${title}`).toThrow(/leaves: .*pass/);
    }
  });
});

const span = `portograph: 2
layout: {corridorRowOrder: false, feedOrder: false}
groups:
  town: {label: Town}
  sky: {tier: 0, shape: row}
  ridge: {tier: 1, shape: row, canton: town}
  spur: {tier: 1, shape: row}
  bank: {tier: 2, shape: row}
nodes:
  north: {group: sky, ports: [${Array.from({ length: 23 }, (_, i) => `{name: p${i}, side: bottom, order: ${i}}`).join(', ')}, {name: spine, side: bottom, order: 999}]}
  elm: {group: ridge, ports: [a, b]}
  yew: {group: ridge, ports: [a, b]}
  holly: {group: spur, size: {width: 180, height: 45}}
  south: {group: bank, ports: [${Array.from({ length: 23 }, (_, i) => `{name: p${i}, side: top, order: ${i}}`).join(', ')}, {name: spine, side: top, order: 999}]}
duos: {pair: {nodes: [elm, yew]}}
links:
  - [north.spine, south.spine, {id: trunk}]
  - [elm.a, yew.a, {label: ${'m'.repeat(35)}}]
  - [elm.b, yew.b, {label: Up}]
  - [holly, south.p0, {id: bystander}]
`;

describe('a strip refusal needs the ledger evidence and a lane id its writer can emit (re-check finding 2)', () => {
  const real = async () => {
    const model = await draw(span, { testSpanHints: ['link-1'] });
    const bystander = model.links.find(link => model.document.links[link.sourceIndex]?.id === 'bystander')!.id;
    return { input: model.duoInput!, bystander };
  };
  const witness = (input: DuoInput, id: string, owner: string): DuoInput => {
    const copy = structuredClone(input);
    Object.assign((copy.refused[0] as Extract<DuoRefusal, { reason: 'strip' }>).blocker, { id, owner: { kind: 'link', id: owner } });
    return copy;
  };

  it('restores the real span witness at stage 1 only with its ledger', async () => {
    const { input } = await real();
    const ledger = spanEntries(['link-1'], 'initial', 0);
    const early = resolve(parse(span), { duos: input, reservations: ledger });
    early.reservations = ledger;
    expect(() => restoreLayoutModel(sorted(saved(early)))).not.toThrow();
    const bare = saved(early);
    delete bare.reservations;
    expect(() => restoreLayoutModel(sorted(bare))).toThrow(/invalid span lane owner/);
    expect(() => resolve(parse(span), { duos: input })).toThrow(/invalid span lane owner/);
  });

  it.each([['gap-lane:<by>:0'], ['gap-lane:<by>:99'], ['perimeter:<by>']])('refuses %s of a link with no course at stage 1 (gap-resolve.json)', async id => {
    const { input, bystander } = await real();
    const forged = witness(input, id.replace('<by>', bystander), bystander);
    expect(() => resolve(parse(span), { duos: forged })).toThrow(/invalid course lane owner/);
    expect(() => resolve(parse(span), { duos: forged, reservations: [] })).toThrow(/invalid course lane owner/);
    // A saved stage-1 model with no ledger at all (the probe's `gap-resolve.json`).
    const ledger = spanEntries(['link-1'], 'initial', 0);
    const early = saved(resolve(parse(span), { duos: input, reservations: ledger }));
    for (const entry of [early.duoInput!]) Object.assign(entry, forged);
    delete early.reservations;
    expect(() => restoreLayoutModel(sorted(early))).toThrow(/invalid course lane owner/);
  });
});

describe('the lane ids a course can own (re-check finding 2)', () => {
  const course = (kind: string, runs: string[]) => ({ link: 'l', kind, runs, from: { face: 'left' }, to: { face: 'top' } }) as unknown as Course;
  it.each([
    ['a gap course', course('transit', ['gap', 'u']), ['gap-lane:l:0']],
    ['a bypass course', course('bypass', ['gap', 'padding', 'gap']), ['gap-lane:l:0', 'gap-lane:l:1']],
    ['a perimeter course', course('transit', ['padding', 'perimeter', 'padding']), ['perimeter:l']],
    ['a u-turn course', course('u-turn', ['u']), []],
    ['a shared-port course', course('shared-port', ['gap']), []],
    ['a skirt course', course('skirt', ['padding', 'perimeter']), ['perimeter:l']],
  ] as const)('%s', (_title, item, ids) => {
    expect(courseLaneIds(item)).toEqual(ids);
  });
});
