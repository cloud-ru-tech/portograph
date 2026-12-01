import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { LayoutModel } from '../../src/index.js';
import { layout, parse, score } from '../../src/index.js';
import { restoreFinalLayout } from '../../src/internal.js';
import { drawio } from '../../src/render/drawio.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

// Field-2026-12 ticket 19: an empty or white-space group label is no label.
const synthetic = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const fixture = synthetic('an-empty-group-label-reserves-no-band');
const run = (text: string) => layout(parse(text), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const bandOf = (model: LayoutModel, id: string) => model.labelBands.find(band => band.group === id || band.host === id);
const titleOf = (model: LayoutModel, id: string) => model.labels.find(label => label.role === 'group' && label.owner.kind === 'group' && label.owner.id === id);
/** The layout JSON without the wall-clock record. */
const serialized = (model: LayoutModel): unknown => {
  const { runtime: _runtime, ...rest } = JSON.parse(JSON.stringify(model)) as LayoutModel;
  void _runtime;
  return rest;
};

describe('an empty group label reserves no band (field-2026-12 ticket 19)', () => {
  it('the parser drops an empty and a white-space label, and keeps the id without the key', () => {
    const document = parse(fixture);
    expect(document.groups.blank!.label).toBeUndefined();
    expect(document.groups.spaces!.label).toBeUndefined();
    expect(document.groups.zone!.label).toBeUndefined();
    expect(document.groups.named!.label).toBe('named');
    expect(document.groups.upper!.label).toBe('Upper');
  });

  it('a group and a canton with no label draw no title and hold no band', async () => {
    const model = await run(fixture);
    for (const id of ['blank', 'spaces', 'zone']) {
      expect(bandOf(model, id), id).toBeUndefined();
      expect(titleOf(model, id), id).toBeUndefined();
    }
    for (const id of ['upper', 'named', 'east', 'west']) expect(bandOf(model, id), id).toBeDefined();
    expect(model.frames?.find(frame => frame.id === 'zone')?.label).toBeUndefined();
    const codes = model.diagnostics.map(item => item.code);
    expect(codes).not.toContain('GROUP_LABEL_GAP_INFEASIBLE');
    expect(codes).not.toContain('FRAME_TITLE_UNHOSTED');
    expect(model.diagnostics.filter(item => item.severity === 'error')).toEqual([]);
    for (const [id, gate] of Object.entries(score(model).snapshot.gates)) if (gate.severity !== 'warning') expect(gate.passed, id).toBe(true);
  });

  it('an empty label and a white-space label give the same layout, with no band and no title on the group', async () => {
    const sheet = (label: string): string => fixture.replace("blank: { tier: 1, label: '' }", `blank: { tier: 1, label: ${label} }`);
    const [empty, spaces] = await Promise.all([run(sheet("''")), run(sheet("'   '"))]);
    for (const model of [empty, spaces]) {
      expect(bandOf(model, 'blank')).toBeUndefined();
      expect(titleOf(model, 'blank')).toBeUndefined();
    }
    expect(serialized(spaces)).toEqual(serialized(empty));
  });

  it('draw.io writes a group with no label as a plain container, not a swimlane', async () => {
    const xml = drawio(await run(fixture));
    for (const id of ['blank', 'spaces', 'zone']) {
      // A bound group is an `<object>` around its `<mxCell>`: the first style after the id is the group cell's.
      const cell = new RegExp(`id="pg-group~${id}"[^>]*>(?:\\s*<mxCell)?[^>]*style="([^"]*)"`).exec(xml);
      expect(cell, id).not.toBeNull();
      expect(cell![1], id).not.toContain('swimlane');
    }
  });
});

describe('a mesh bus counts only the titles that are drawn (field-2026-12 ticket 19, review 1)', () => {
  // Three nodes, three pairwise `sync` links, no routed link: the leg counts tie and the title edge decides (mesh-bus.md, section 4).
  const mesh = [
    '  - { from: a, to: b, class: sync }',
    '  - { from: b, to: c, class: sync }',
    '  - { from: a, to: c, class: sync }',
  ];
  const nodes = (group: string): string[] => [
    'nodes:',
    `  a: { group: ${group}, class: router, label: Alpha }`,
    `  b: { group: ${group}, class: router, label: Beta }`,
    `  c: { group: ${group}, class: router, label: Gamma }`,
  ];
  const busOf = (model: LayoutModel) => {
    expect(model.meshBuses?.length).toBe(1);
    return model.meshBuses![0]!;
  };

  it('across three untitled groups the bus stands at the bottom', async () => {
    const model = await run(synthetic('a-bus-of-untitled-groups-stands-at-the-bottom'));
    expect(model.labelBands).toEqual([]);
    const bus = busOf(model);
    expect(bus.placement).toBe('across-frames');
    expect(bus.side).toBe('bottom');
  });

  it('in one untitled group the bus stands at the bottom', async () => {
    const model = await run(['portograph: 2', 'groups:', "  row: { tier: 0, label: '' }", ...nodes('row'), 'links:', ...mesh, ''].join('\n'));
    expect(model.labelBands).toEqual([]);
    expect(busOf(model).side).toBe('bottom');
  });

  it('in an untitled member frame of a titled canton the bus stands at the bottom', async () => {
    const model = await run(['portograph: 2', 'groups:', '  zone: { label: Zone }', "  member: { tier: 0, canton: zone, label: '' }",
      '  other: { tier: 1, canton: zone, label: Other }', ...nodes('member'), '  d: { group: other, class: server, label: Delta }',
      'links:', ...mesh, ''].join('\n'));
    expect(model.document.frames?.member).toBeDefined();
    expect(bandOf(model, 'member')).toBeUndefined();
    expect(bandOf(model, 'zone')).toBeDefined();
    expect(busOf(model).side).toBe('bottom');
  });
});

describe('a 0.4.0 layout with an empty group label restores unchanged (field-2026-12 ticket 19)', () => {
  // Written by 0.4.0 (main 4dc6d6e2) from a sheet with `label: ''` on a plain group and on a canton: the document stores the empty
  // string, and the 8 px band with its empty title is part of the saved geometry. The restore keeps both.
  for (const [name, group] of [['group-0.4.0', 'lower'], ['canton-0.4.0', 'west']] as const) {
    it(`${name}: the saved band and title stay`, () => {
      const json = readFileSync(new URL(`../fixtures/empty-label/${name}.layout.json`, import.meta.url), 'utf8');
      const restored = restoreFinalLayout(json);
      expect(bandOf(restored, group)!.bounds.height).toBe(8);
      expect(titleOf(restored, group)?.text).toBe('');
      expect(JSON.parse(JSON.stringify(restored))).toEqual(JSON.parse(json));
    });
  }
});
