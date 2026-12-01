import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { LayoutModel } from '../../src/index.js';
import { layout, parse, score } from '../../src/index.js';
import { drawio } from '../../src/render/drawio.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

// Field-2026-12 ticket 19: an empty or white-space group label is no label.
const fixture = readFileSync(new URL('../../goldens/synthetic/an-empty-group-label-reserves-no-band.yaml', import.meta.url), 'utf8');
const run = (text: string) => layout(parse(text), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const bandOf = (model: LayoutModel, id: string) => model.labelBands.find(band => band.group === id || band.host === id);
const titleOf = (model: LayoutModel, id: string) => model.labels.find(label => label.role === 'group' && label.owner.kind === 'group' && label.owner.id === id);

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

  it('an empty label and a white-space label give the same layout', async () => {
    const sheet = (label: string): string => fixture.replace("blank: { tier: 1, label: '' }", `blank: { tier: 1${label} }`);
    const [empty, spaces] = await Promise.all([run(sheet(", label: ''")), run(sheet(", label: '   '"))]);
    expect(spaces.groups.blank!.bounds).toEqual(empty.groups.blank!.bounds);
    expect(spaces.nodes.b!.bounds).toEqual(empty.nodes.b!.bounds);
  });

  it('draw.io writes a group with no label as a plain container, not a swimlane', async () => {
    const xml = drawio(await run(fixture));
    for (const id of ['blank', 'spaces', 'zone']) {
      const cell = new RegExp(`<mxCell id="pg-group~${id}"[^>]*style="([^"]*)"`).exec(xml);
      expect(cell, id).not.toBeNull();
      expect(cell![1], id).not.toContain('swimlane');
    }
  });
});
