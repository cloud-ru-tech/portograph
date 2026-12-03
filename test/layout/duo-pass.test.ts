import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import type { DuoRefusal, LayoutModel } from '../../src/model/layout.js';
import { portEndInsets } from '../../src/layout/port-insets.js';
import { createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

// Review of ticket 13 D4: F1 (pass), F2 (strip owners) and F3 (end insets).
const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const options = { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt };
const draw = (yaml: string, extra = {}) => layout(parse(yaml), { ...options, ...extra });
const withoutDuos = (yaml: string) => yaml.replace(/^duos:\n(?: .*\n)*/m, '').replace(/^duos: .*\n/m, '');
const saved = (model: LayoutModel): LayoutModel => JSON.parse(serializeLayoutModel(model)) as LayoutModel;
const sorted = (model: LayoutModel): string => JSON.stringify(saved(model), (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
const findings = (model: LayoutModel, gate: string): number => score(model).snapshot.gates[gate as 'G1']?.violations.length ?? 0;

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

const multiline = `portograph: 2
groups:
  mid: {tier: 0, shape: row}
nodes:
  a: {group: mid, ports: [p1, p2]}
  b: {group: mid, ports: [p1, p2]}
duos:
  d: {nodes: [a, b]}
links:
  - [a.p1, b.p1, {label: "first line\\nsecond line"}]
  - [a.p2, b.p2, {label: "other\\nlabel\\nthree"}]
`;

describe('duo pass refusal (F1)', () => {
  it.each(['duo-pass-row', 'duo-pass-row-reversed', 'duo-pass-ranked', 'duo-pass-ranked-reversed'])('%s refuses the duo by name and keeps every link', async name => {
    const text = fixture(name);
    const model = await draw(text), control = await draw(withoutDuos(text));
    const refused = model.duoInput?.refused ?? [];
    expect(refused).toHaveLength(1);
    expect(refused[0]).toMatchObject({ reason: 'pass' });
    expect(model.diagnostics.some(item => item.code === 'DUO_REFUSED' && /\(pass\)/.test(item.message))).toBe(true);
    expect(model.freeze!.placedDuos).toBeUndefined();
    expect(model.links.filter(link => link.removed === true)).toEqual([]);
    expect(render(model)).toBe(render(control));
    for (const gate of ['G1', 'G2', 'G3', 'G4', 'G5', 'G6', 'G7', 'G8', 'G9']) expect([gate, findings(model, gate), findings(control, gate)]).toEqual([gate, 0, 0]);
    expect(() => restoreFinalLayout(sorted(model))).not.toThrow();
  });

  it.each([
    ['a link that does not exist', () => 'ghost'],
    ['the duo link itself', (m: LayoutModel) => m.links.find(link => link.attachments!.from.node === 'lf1' && link.attachments!.to.node === 'lf2')!.id],
    ['a link with no end on the duo', (m: LayoutModel) => m.links.find(link => ![link.attachments!.from.node, link.attachments!.to.node].some(id => id === 'lf1' || id === 'lf2'))?.id ?? 'none'],
  ] as const)('restore refuses a pass refusal that names %s', async (_title, pick) => {
    const text = fixture('duo-pass-row').replace('  - [lf1, east]\n', '  - [lf1, east]\n  - [west, east]\n');
    const model = saved(await draw(text));
    const forged = pick(model);
    for (const input of [model.duoInput!, model.freeze!.duoInput!]) (input.refused[0] as Extract<DuoRefusal, { reason: 'pass' }>).link = forged;
    expect(() => restoreFinalLayout(sorted(model))).toThrow(/leaves.*invalid pass link/);
  });
});

describe('strip refusal owners (F2)', () => {
  const forge = async (owner: { kind: string; id: string } | undefined, id: string | undefined) => {
    const model = saved(await draw(span, { testSpanHints: ['link-1'] }));
    const bystander = model.links.find(link => model.document.links[link.sourceIndex]?.id === 'bystander')!;
    for (const input of [model.duoInput!, model.freeze!.duoInput!]) {
      const entry = input.refused[0] as Extract<DuoRefusal, { reason: 'strip' }>;
      if (owner !== undefined) entry.blocker.owner = (owner.id === 'bystander' ? { kind: 'link', id: bystander.id } : owner) as typeof entry.blocker.owner;
      if (id !== undefined) entry.blocker.id = id.replace('<by>', bystander.id);
    }
    return () => restoreFinalLayout(sorted(model));
  };

  it('keeps the real span refusal', async () => {
    expect(await forge(undefined, undefined)).not.toThrow();
  });

  it.each([
    ['a gap lane of a link with no course', { kind: 'link', id: 'bystander' }, 'gap-lane:<by>:0', /invalid course lane owner/],
    ['a perimeter lane of a link with no course', { kind: 'link', id: 'bystander' }, 'perimeter:<by>', /invalid course lane owner/],
    ['a side lane of a link with no lane hint', { kind: 'link', id: 'bystander' }, 'side-lane:<by>', /invalid side lane owner/],
    ['a transit lane of a link that does not transit the tier', { kind: 'link', id: 'bystander' }, 'lane:"<by>":1', /invalid transit lane owner/],
    ['a lane id of an unknown kind', { kind: 'link', id: 'bystander' }, 'anything', /unknown lane anything/],
    ['a lane id that names another link', { kind: 'link', id: 'bystander' }, 'span:link-1:1', /invalid span lane owner/],
    ['a riser of a mesh bus that does not exist', { kind: 'mesh-bus', id: 'ghost' }, 'riser:ghost:1', /invalid riser lane owner/],
    ['a trunk of a mesh bus that does not exist', { kind: 'mesh-bus', id: 'ghost' }, 'trunk:ghost', /invalid trunk lane owner/],
    ['a duo link of the duo', { kind: 'link', id: 'link-2' }, 'gap-lane:link-2:0', /duo link link-2 cannot obstruct/],
  ] as const)('restore refuses %s', async (_title, owner, id, fault) => {
    expect(await forge(owner, id)).toThrow(fault);
  });
});

describe('duo stack end insets (F3)', () => {
  it.each([['on the line', {}], ['above the line', { testDuoStripGuards: ['d'] }]] as const)('keeps the stage-3 end insets with multi-line labels %s', async (_title, extra) => {
    const model = await draw(multiline, extra);
    for (const [id, side] of [['a', 'right'], ['b', 'left']] as const) {
      const node = model.nodes[id]!, box = node.bounds!, inset = portEndInsets(node, side);
      for (const port of node.ports.filter(item => item.side === side)) {
        expect(port.anchor!.y - box.y).toBeGreaterThanOrEqual(inset.low - 1e-6);
        expect(box.y + box.height - port.anchor!.y).toBeGreaterThanOrEqual(inset.high - 1e-6);
      }
    }
    expect(() => restoreFinalLayout(sorted(model))).not.toThrow();
  });
});
