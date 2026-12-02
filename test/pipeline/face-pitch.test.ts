import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, restoreFinalLayout, score, serializeLayoutModel, type LayoutModel } from '../../src/index.js';
import { createAttempt, placed } from '../layout/phase-two-fixture.js';

const sheet = readFileSync(new URL('../../goldens/synthetic/two-weighted-routed-ends-keep-clearance.yaml', import.meta.url), 'utf8');

describe('stroke-aware face pitch', () => {
  it('reserves 13 px for two 3 px strokes before routing and passes G6', async () => {
    const model = await layout(parse(sheet), { createElkAttempt: createAttempt });
    expect(score(model).snapshot.gates.G6.violations).toEqual([]);

    const draft = await placed(sheet);
    for (const [id, side] of [['alder', 'bottom'], ['birch', 'top']] as const) {
      const node = draft.nodes[id]!;
      expect(node.sidePitch![side]).toBe(13);
      const [a, b] = node.ports;
      expect(Math.abs(a!.anchor!.x - b!.anchor!.x)).toBe(13);
    }
  });

  it('uses the two actual strokes and keeps a wider pill pitch', async () => {
    const mixed = sheet.replace('  alder: { group: upper }',
      '  alder: { group: upper, ports: [{ name: east, side: bottom }, { name: west, side: bottom }] }')
      .replace('[alder, birch, { id: alder-feed', '[alder.east, birch, { id: alder-feed')
      .replace('[alder, birch, { id: birch-feed, route: orthogonal, weight: 2 }]',
        '[alder.west, birch, { id: birch-feed, route: orthogonal, weight: 1 }]');
    const draft = await placed(mixed);
    expect(draft.nodes.alder!.sidePitch!.bottom).toBe(15);
    expect(draft.nodes.birch!.sidePitch!.top).toBe(12.25);
  });

  it('does not count an overlay end as a second routed port', async () => {
    const overlay = sheet.replace('id: birch-feed, route: orthogonal', 'id: birch-feed, route: overlay');
    const draft = await placed(overlay);
    expect(draft.nodes.alder!.sidePitch!.bottom).toBe(12);
    expect(draft.nodes.birch!.sidePitch!.top).toBe(12);
  });

  it('counts a shared port once and reserves body width on a face with two distinct ends', async () => {
    const shared = sheet.replace('  alder: { group: upper }',
      '  alder: { group: upper, ports: [{ name: main, side: bottom }] }')
      .replaceAll('[alder, birch,', '[alder.main, birch,')
      .replaceAll('weight: 2', 'weight: 12');
    const draft = await placed(shared);
    expect(draft.nodes.alder!.sidePitch!.bottom).toBe(15);
    expect(draft.nodes.birch!.sidePitch!.top).toBe(28);
    expect(draft.nodes.birch!.bounds!.width).toBeGreaterThanOrEqual(76);
  });

  it('refuses a restored face pitch smaller than the stroke floor', async () => {
    const model = await layout(parse(sheet), { createElkAttempt: createAttempt });
    const saved = serializeLayoutModel(model);
    expect(restoreFinalLayout(saved).nodes.alder!.sidePitch!.bottom).toBe(13);

    const json = JSON.parse(saved) as LayoutModel;
    json.nodes.alder!.sidePitch!.bottom = 12;
    expect(() => restoreFinalLayout(JSON.stringify(json))).toThrow('Invalid measured pitch on alder.bottom');
  });
});
