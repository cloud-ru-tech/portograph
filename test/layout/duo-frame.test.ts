import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { layout, parse, render, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { duoFrames } from '../../src/layout/duo-frame.js';
import { restoreLayoutModel } from '../../src/layout/mutation.js';
import { placed, createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const fixture = (name: string) => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const draw = (yaml: string) => layout(parse(yaml), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const sorted = (model: LayoutModel): string => JSON.stringify(JSON.parse(serializeLayoutModel(model)), (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : value);
const frame = (model: LayoutModel) => model.freeze?.placedDuos?.[0]?.frame;
const title = (model: LayoutModel) => model.labels.find(label => label.owner.kind === 'duo' && label.role === 'group');

describe('duo frame', () => {
  it('reserves an untitled frame in stage 5 and emits it', async () => {
    const yaml = fixture('fw-duo').replace(', label: Edge Firewalls', '');
    const model = await placed(yaml);
    expect(frame(model)).toMatchObject({ box: { padding: 10 } });
    expect(frame(model)?.title).toBeUndefined();
    const box = duoFrames(model)[0]!.bounds;
    const a = model.nodes.alder!.bounds!, b = model.nodes.birch!.bounds!;
    expect(a.x - box.x).toBeCloseTo(10);
    expect(a.y - box.y).toBeCloseTo(10);
    expect(box.x + box.width - (b.x + b.width)).toBeCloseTo(10);
    expect(box.y + box.height - Math.max(a.y + a.height, b.y + b.height)).toBeCloseTo(10);
    const final = await draw(yaml);
    expect(render(final)).toMatch(/<g class="duo[^"]*" data-id="edge-firewalls"/);
    expect(title(final)).toBeUndefined();
  });

  it.each(['bottom', 'top'] as const)('reserves and draws the leaf title on the %s edge', async side => {
    const base = fixture('row4-duo');
    const yaml = side === 'top' ? base.replace('label: Pair 01', 'label: Pair 01, titleSide: top') : base;
    expect(frame(await placed(yaml))?.title).toMatchObject({ side, height: expect.any(Number) });
    const final = await draw(yaml);
    expect(title(final)?.text).toBe('Pair 01');
    const box = final.nodes['lf-1a']!.bounds!;
    const label = title(final)!.bounds!;
    if (side === 'top') expect(label.y + label.height).toBeLessThan(box.y);
    else expect(label.y).toBeGreaterThan(box.y + box.height);
    expect(render(restoreFinalLayout(sorted(final)))).toBe(render(final));
    const { gates, counts, counters } = score(final).snapshot;
    expect(gates.G3.violations).toEqual([]);
    expect(counts.routed.turns).toBe(0);
    expect(counters.overlayTrackShares ?? 0).toBe(0);
  });

  it('seats a long title inside the parent without widening the strip', async () => {
    const base = fixture('fw-duo').replace('  birch:', '  cedar: {group: edge}\n  birch:');
    const text = 'Matched Edge Firewalls under a Shared Service Contract '.repeat(2).trim();
    const input = base.replace('Edge Firewalls', text);
    const short = await placed(base), long = await placed(input);
    expect(long.freeze?.placedDuos?.[0]?.strip).toEqual(short.freeze?.placedDuos?.[0]?.strip);
    expect(long.groups.edge!.bounds!.width).toBeGreaterThan(short.groups.edge!.bounds!.width);
    expect(frame(long)?.box.minWidth).toBeGreaterThan(frame(short)!.box.minWidth);
    const final = await draw(input);
    expect(title(final)?.text).toBe(text);
    expect(score(final).snapshot.gates.G3.violations).toEqual([]);
  });

  it('matches two frame records by duo id when the keys and record order change', async () => {
    const yaml = fixture('fw-duo')
      .replace('  birch:', '  larch: {group: edge}\n  cedar: {group: edge}\n  birch:')
      .replace('duos:', 'duos:\n  west: {nodes: [larch, cedar], label: West, titleSide: bottom}');
    const final = await draw(yaml);
    expect(final.labels.filter(label => label.owner.kind === 'duo').map(label => label.text).sort()).toEqual(['Edge Firewalls', 'West']);
    const saved = JSON.parse(sorted(final)) as LayoutModel;
    saved.freeze!.placedDuos!.reverse();
    expect(render(restoreFinalLayout(sorted(saved)))).toBe(render(final));
  });

  it.each([
    ['frame box', (item: NonNullable<ReturnType<typeof frame>>) => { item.box.padding += 2; }],
    ['title side', (item: NonNullable<ReturnType<typeof frame>>) => { item.title!.side = 'bottom'; }],
    ['title band', (item: NonNullable<ReturnType<typeof frame>>) => { item.title!.height += 2; }],
  ] as const)('rejects a forged %s at the stage-5 and final restore boundaries', async (part, forge) => {
    const yaml = fixture('fw-duo');
    for (const [model, restore] of [[await placed(yaml), restoreLayoutModel], [await draw(yaml), restoreFinalLayout]] as const) {
      const forged = JSON.parse(sorted(model)) as LayoutModel;
      expect(frame(forged)).toBeDefined();
      forge(frame(forged)!);
      expect(() => restore(sorted(forged))).toThrow(new RegExp(`edge-firewalls.*${part}`));
    }
  });
});
