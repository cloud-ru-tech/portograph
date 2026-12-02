import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { drawio, layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import { reversed } from '../../scripts/r3-lib.mjs';
import { createAttempt } from '../layout/phase-two-fixture.js';

const fixture = (count: 'two' | 'three' | 'blocked') => readFileSync(`goldens/synthetic/authored-junction-${count}.yaml`, 'utf8');

describe('authored junction placement', () => {
  it.each(['two', 'three'] as const)('fixes the shared stem and each chord before routing for %s peers', async count => {
    const model = await layout(parse(fixture(count)), { createElkAttempt: createAttempt });
    const junction = model.junctions.find(item => item.authored);
    expect(junction?.links).toHaveLength(count === 'two' ? 2 : 3);
    expect(junction?.strokeWidth).toBeCloseTo(count === 'two' ? 2.4 : 3.75);
    for (const link of model.links) {
      expect(link.path?.fixed).toBe(true);
      expect(link.path?.segments).toHaveLength(2);
      const start = link.junctionEnd === 'from';
      expect(link.path?.segments[start ? 0 : 1]?.owner).toEqual(junction?.owner);
      const chord = link.path?.segments[start ? 1 : 0];
      expect(start ? chord?.from : chord?.to).toEqual(junction?.point);
      expect(chord?.straight).toBe(true);
      const text = model.labels.find(label => label.role === 'link' && label.owner.kind === 'link' && label.owner.id === link.id);
      expect(text?.support).toMatchObject({ kind: 'link-segment', segment: start ? 1 : 0 });
      expect(text?.omitted).not.toBe(true);
      expect(text?.onLine).not.toBe(true);
    }
    expect(score(model).snapshot.passed).toBe(true);
    expect(score(model).snapshot.metrics.bends.total).toBe(model.links.length);
    const restored = restoreFinalLayout(serializeLayoutModel(model));
    expect(restored.junctions).toEqual(model.junctions);
  });

  it('moves a far group along its tier to clear a foreign group box', async () => {
    const model = await layout(parse(fixture('blocked')), { createElkAttempt: createAttempt });
    expect(model.diagnostics).toContainEqual(expect.objectContaining({
      code: 'JUNCTION_GROUP_MOVED', owners: [{ kind: 'group', id: 'far' }, { kind: 'link', id: 'link-3' }],
    }));
    expect(score(model).snapshot.gates.G2.passed).toBe(true);
    expect(model.links[2]?.path?.segments).toHaveLength(2);
  });

  it.each(['three', 'blocked'] as const)('keeps straight chords for reversed node order in the %s fixture', async name => {
    const model = await layout(parse(reversed(fixture(name), 'nodes')), { createElkAttempt: createAttempt });
    expect(score(model).snapshot.passed).toBe(true);
    expect(model.links.every(link => link.path?.fixed && link.path.segments.length === 2)).toBe(true);
  });

  it('refuses a restored member with an altered chord', async () => {
    const model = await layout(parse(fixture('two')), { createElkAttempt: createAttempt });
    const altered = JSON.parse(serializeLayoutModel(model)) as typeof model;
    const member = altered.links.find(link => link.junctionEnd === 'from')!;
    member.path!.segments[1]!.to.x += 3;
    expect(() => restoreFinalLayout(JSON.stringify(altered))).toThrow(/junction|chord/i);
  });

  it('names the port and member when the only straight chord would enter the back of a port', async () => {
    const reversed = fixture('two').replace('name: port1, side: top', 'name: port1, side: bottom');
    await expect(layout(parse(reversed), { createElkAttempt: createAttempt })).rejects.toThrow(/JUNCTION_NO_ROOM.*alder\.bond0.*birch-feed/);
  });

  it('emits one SVG stem and binds every draw.io junction connector at both ends', async () => {
    const model = await layout(parse(fixture('two')), { createElkAttempt: createAttempt });
    const svg = render(model);
    expect(svg.match(/class="authored-junction"/g)).toHaveLength(1);
    const exported = drawio(model);
    expect(exported).toContain('id="pg-junction~alder~bond0~1"');
    const branches = exported.match(/<mxCell\b[^>]*\b(?:source|target)="pg-junction~alder~bond0~1"[^>]*>/g);
    expect(branches).toHaveLength(3);
    for (const cell of branches ?? []) {
      expect(cell).toMatch(/\bsource="[^"]+"/);
      expect(cell).toMatch(/\btarget="[^"]+"/);
    }
    expect(exported).toContain('pg-from="cedar:port1"');
    expect(exported).toContain('pg-to="alder:bond0"');
  });

  it('gives expanded group members unique cells and binds anonymous ends to nodes', async () => {
    const source = fixture('two').split('\nlinks:')[0]!.replaceAll('    ports: [{ name: port1, side: top }]\n', '');
    const model = await layout(parse(`${source}\nlinks: [[alder.bond0, near, { id: peers, label: 10G }]]`), { createElkAttempt: createAttempt });
    const exported = drawio(model);
    expect(exported.match(/pg-id="peers"/g)).toHaveLength(2);
    expect(exported).toContain('id="pg-link~peers~member~alder:bond0~birch"');
    expect(exported).toContain('id="pg-link~peers~member~alder:bond0~cedar"');
    expect(exported).toMatch(/source="pg-junction~alder~bond0~1"[^>]*target="pg-node~birch"/);
    expect(exported).toMatch(/source="pg-junction~alder~bond0~1"[^>]*target="pg-node~cedar"/);
  });
});
