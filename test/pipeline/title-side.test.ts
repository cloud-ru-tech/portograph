import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import type { LayoutModel, Rect } from '../../src/index.js';
import { drawio, layout, parse, render, score } from '../../src/index.js';
import { restoreFinalLayout } from '../../src/internal.js';
import * as titleEdge from '../../src/layout/read/title-edge.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { flatCells } from '../render/drawio-cells.js';
import { createAvoidAttempt } from '../route/fixture.js';

const sheet = (name: string): string => readFileSync(new URL(`../../goldens/synthetic/${name}.yaml`, import.meta.url), 'utf8');
const run = (source: string) => layout(parse(source), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const automatic = (source: string): string => source.replaceAll('titleSide: bottom, ', '');
const bandOf = (model: LayoutModel, id: string) => model.labelBands.find(band => band.group === id);
const bottom = (box: Rect): number => box.y + box.height;

// The numeric group ID makes the parser retain explicit semantic group order.
const orderedTitles = `portograph: 2
groups:
  z: { tier: 0, titleSide: bottom }
  a: { tier: 1, titleSide: top }
  '3': { tier: 2, label: '' }
nodes:
  i: { group: z }
  j: { group: a }
  k: { group: '3' }
links: []
`;

const sortKeys = (_key: string, value: unknown): unknown =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : value;

function expectBottomTitle(model: LayoutModel, id: string, svg: string, xml: string): void {
  const band = bandOf(model, id)!;
  expect(band.side, id).toBe('bottom');
  const owner = band.host ?? id;
  const title = model.labels.find(label => label.role === 'group' && label.owner.kind === 'group' && label.owner.id === owner)!;
  expect(title.bounds!.y, id).toBeGreaterThanOrEqual(band.bounds.y);
  expect(bottom(title.bounds!), id).toBeLessThanOrEqual(bottom(band.bounds));

  const text = svg.match(new RegExp(`<text class="group-label[^"]*" data-owner="${id}"[^>]*><tspan [^>]* y="([^"]*)"[^>]*>${title.text}</tspan>`));
  expect(text, id).not.toBeNull();
  expect(Number(text![1]), id).toBeGreaterThan(band.bounds.y);
  expect(Number(text![1]), id).toBeLessThan(bottom(band.bounds));

  const box = model.frames?.find(frame => frame.id === id)?.box ?? model.groups[id]!.bounds!;
  const groupCell = xml.match(new RegExp(`<mxCell id="pg-group~${id}"[^>]* style="([^"]*)"`));
  expect(groupCell, id).not.toBeNull();
  if (groupCell![1]!.split(';').includes('swimlane')) {
    expect(groupCell![1], id).toContain('flipV=1');
    expect(bottom(band.bounds), id).toBeCloseTo(bottom(box));
  } else {
    const textCell = xml.match(new RegExp(`<mxCell id="pg-groupTitle~${id}"[^>]*>[\\s\\S]*?<mxGeometry x="[^"]*" y="([^"]*)"`));
    expect(textCell, id).not.toBeNull();
    expect(Number(textCell![1]), id).toBeCloseTo(title.bounds!.y - box.y);
  }
}

describe('authored group title sides', () => {
  it.each([
    ['a-fed-group-authors-a-bottom-title', ['cedar']],
    ['a-canton-authors-a-bottom-title', ['grove']],
    ['a-member-and-child-author-bottom-titles', ['branch', 'twig']],
    ['a-flank-authors-a-bottom-title', ['vale']],
  ] as const)('%s keeps its band, SVG and draw.io title on the bottom after restore', async (name, ids) => {
    const source = sheet(name);
    const before = await run(automatic(source));
    const model = await run(source);
    const restored = restoreFinalLayout(JSON.stringify(model));
    const svg = render(restored), xml = flatCells(drawio(restored));
    expect(restored.labelBands).toEqual(model.labelBands);
    expect(render(model)).toBe(svg);
    expect(flatCells(drawio(model))).toBe(xml);
    expect(model.removedLinks ?? []).toEqual([]);
    for (const [id, gate] of Object.entries(score(model).snapshot.gates)) if (gate.severity !== 'warning') expect(gate.passed, id).toBe(true);
    for (const id of ids) {
      expect(bandOf(before, id)?.side, id).toBe('top');
      expectBottomTitle(restored, id, svg, xml);
    }
    if (name === 'a-fed-group-authors-a-bottom-title') {
      expect(model.nodes.relay!.ports.map(port => port.side)).toEqual(expect.arrayContaining(['top', 'bottom']));
    }
  });

  it('uses the top on request when the automatic side is below the feed', async () => {
    const source = sheet('a-fed-group-authors-a-bottom-title').replace('  - [relay, sink]\n', '');
    expect(bandOf(await run(automatic(source)), 'cedar')?.side).toBe('bottom');
    const model = await run(source.replace('titleSide: bottom', 'titleSide: top'));
    expect(bandOf(model, 'cedar')?.side).toBe('top');
  });

  it('keeps the automatic band and stores one warning when only a child holds the requested edge', async () => {
    const source = sheet('a-child-occupies-the-requested-title-edge');
    const before = await run(automatic(source));
    const model = await run(source);
    const restored = restoreFinalLayout(JSON.stringify(model));
    expect(model.groups['isle#1']!.tier).toBeGreaterThan(model.groups['bend#0']!.tier!);
    expect(bandOf(restored, 'bend')).toMatchObject({ side: 'top', host: 'bend#0' });
    expect(restored.labelBands).toEqual(before.labelBands);
    expect(render(restored)).toBe(render(before));
    expect(restored.diagnostics.filter(item => item.code === 'GROUP_TITLE_SIDE_UNHOSTED')).toEqual([
      expect.objectContaining({
        stage: 'placement', severity: 'warning', owners: [{ kind: 'group', id: 'bend' }],
        message: expect.stringMatching(/bend.*bottom.*no own cell/),
      }),
    ]);
  });

  it('restores a refused request without running its automatic selector again', async () => {
    const model = await run(sheet('a-child-occupies-the-requested-title-edge'));
    const select = vi.spyOn(titleEdge, 'automaticFrameTitleEdge');
    try {
      const restored = restoreFinalLayout(JSON.stringify(model));
      expect(select.mock.calls.map(([, id]) => id)).not.toContain('bend');
      expect(restored.freeze?.titleSides).toContainEqual({ group: 'bend', side: 'top', host: 'bend#0', refused: true });
    } finally {
      select.mockRestore();
    }
  });

  it('restores an earlier final layout using its stored band when it lacks the side record', async () => {
    const model = structuredClone(await run(sheet('a-child-occupies-the-requested-title-edge')));
    delete model.freeze!.titleSides;
    const select = vi.spyOn(titleEdge, 'automaticFrameTitleEdge');
    try {
      const restored = restoreFinalLayout(JSON.stringify(model));
      expect(select.mock.calls.map(([, id]) => id)).not.toContain('bend');
      expect(restored.freeze?.titleSides).toContainEqual({ group: 'bend', side: 'top', host: 'bend#0', refused: true });
      expect(restored.labelBands).toEqual(model.labelBands);
    } finally {
      select.mockRestore();
    }
  });

  it.each([
    { group: 'bend', side: 'bottom', host: 'isle#1' },
    { group: 'bend', side: 'top', host: 'isle#1', refused: true },
    { group: 'bend', side: null, refused: true },
  ])('refuses a frozen title decision with side $side and host $host when it cannot hold', async (decision) => {
    const model = structuredClone(await run(sheet('a-child-occupies-the-requested-title-edge')));
    const restoredInput = { ...model, freeze: { ...model.freeze!, titleSides: [decision] } };
    expect(() => restoreFinalLayout(JSON.stringify(restoredInput))).toThrow(/title side.*bend/i);
  });

  it('rejects a stored band moved to the opposite edge even if the placement copy agrees', async () => {
    const model = structuredClone(await run(sheet('a-flank-authors-a-bottom-title')));
    for (const bands of [model.labelBands, model.freeze!.placement!.labelBands]) {
      bands.find(band => band.group === 'vale')!.side = 'top';
    }
    expect(() => restoreFinalLayout(JSON.stringify(model))).toThrow('Group label bands contradict final group geometry');
  });

  it('restores a snapshot with sorted object keys or a reordered title decision array', async () => {
    const model = structuredClone(await run(orderedTitles));
    expect(model.document.groupOrder).toEqual(['z', 'a', '3']);
    expect(model.freeze?.titleSides?.map(record => record.group)).toEqual(['z', 'a']);
    const svg = render(model);
    const sorted = restoreFinalLayout(JSON.stringify(model, sortKeys));
    expect(render(sorted)).toBe(svg);
    expect(score(sorted).snapshot).toEqual(score(model).snapshot);
    model.freeze!.titleSides!.reverse();
    expect(render(restoreFinalLayout(JSON.stringify(model)))).toBe(svg);
  });

  it('refuses a missing frozen title decision', async () => {
    const model = structuredClone(await run(orderedTitles));
    model.freeze!.titleSides!.pop();
    expect(() => restoreFinalLayout(JSON.stringify(model))).toThrow('Missing frozen title side of a');
  });

  it('refuses a duplicate frozen title decision', async () => {
    const model = structuredClone(await run(orderedTitles));
    const records = model.freeze!.titleSides!;
    records[1] = { ...records[0]! };
    expect(() => restoreFinalLayout(JSON.stringify(model))).toThrow('Duplicate frozen title side of z');
  });

  it('refuses an unexpected frozen title decision', async () => {
    const model = structuredClone(await run(orderedTitles));
    model.freeze!.titleSides![1]!.group = '3';
    expect(() => restoreFinalLayout(JSON.stringify(model))).toThrow('Unexpected frozen title side of 3');
  });
});
