import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { drawio, layout, parse, restoreFinalLayout, score, serializeLayoutModel } from '../../src/index.js';
import { reversed } from '../../scripts/r3-lib.mjs';
import { targetTap } from '../../src/layout/alignment-targets.js';
import type { LayoutModel } from '../../src/model/layout.js';
import { createAttempt } from '../layout/phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const input = (name: string): string => readFileSync(new URL(`../fixtures/authored-junction-review/${name}.yaml`, import.meta.url), 'utf8');
const run = (source: string) => layout(parse(source), { createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt });
const sortKeys = (value: unknown): unknown => {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b))
    .map(([key, item]) => [key, sortKeys(item)]));
};
const owned = { code: 'junction', message: expect.stringMatching(/JUNCTION_NO_ROOM at hub\.bond#1 for /),
  owners: expect.arrayContaining([expect.objectContaining({ kind: 'shared-stem' }), expect.objectContaining({ kind: 'link' })]) };

async function validOrOwned(source: string): Promise<void> {
  const result = await run(source).then(model => ({ model }), (error: unknown) => ({ error }));
  if ('error' in result) expect(result.error).toMatchObject(owned);
  else expect(score(result.model).snapshot.passed).toBe(true);
}

describe('authored junction review regressions', () => {
  it.each(['move4', 'minimal-lane'] as const)('preserves ordinary reservations or refuses by owner in %s', async name => {
    await validOrOwned(input(name));
  });

  it('keeps the ordinary neighbour and the fan drawable after choosing a far seat', async () => {
    const model = await run(input('move0'));
    expect(score(model).snapshot.passed).toBe(true);
    const ordinary = model.links.find(link => model.document.links[link.sourceIndex]?.id === 'other');
    expect(ordinary?.path?.segments).toHaveLength(1);
  });

  it('reserves two independent stems on one face and restores records by id', async () => {
    const model = await run(input('bare-two-on-hub'));
    expect(score(model).snapshot.passed).toBe(true);
    const copy = JSON.parse(serializeLayoutModel(model)) as typeof model;
    expect(copy.junctions.filter(item => item.authored)).toHaveLength(2);
    copy.junctions.reverse();
    const sorted = JSON.stringify({ ...copy, junctions: sortKeys(copy.junctions),
      links: copy.links.map(link => ({ ...link, path: sortKeys(link.path) })) });
    expect(restoreFinalLayout(sorted).junctions).toEqual(copy.junctions);
    copy.junctions.push(copy.junctions[0]!);
    expect(() => restoreFinalLayout(JSON.stringify(copy))).toThrow(/Duplicate authored junction/);
  });

  it('restores a recorded joint set farther beyond the same source frame', async () => {
    const model = await run(input('bare-two-on-hub'));
    const copy = JSON.parse(serializeLayoutModel(model)) as typeof model;
    const { id, point, stem } = copy.junctions.find(item => item.authored)!;
    const further = { x: point!.x, y: point!.y + 5 };
    const joint = copy.junctions.find(item => item.id === id)!;
    joint.point = further;
    stem!.to = further;
    for (const link of copy.links.filter(item => joint.links.includes(item.id))) {
      link.path!.segments[0]!.to = further;
      link.path!.segments[1]!.from = further;
    }
    expect(restoreFinalLayout(JSON.stringify(copy)).junctions.find(item => item.id === id)?.point).toEqual(further);
  });

  it.each(['written', 'reversed'] as const)('reserves all three long labels in %s node order', async order => {
    const source = input('long3');
    const model = await run(order === 'written' ? source : reversed(source, 'nodes'));
    expect(score(model).snapshot.passed).toBe(true);
    const labels = model.labels.filter(item => item.role === 'link' && !item.omitted);
    expect(labels).toHaveLength(3);
    expect(labels.every(label => (label.text ?? '').includes('customer traffic service'))).toBe(true);
  });

  it('grows the peer gap enough to keep all eight branches clear', async () => {
    const model = await run(input('fan8'));
    expect(model.links).toHaveLength(8);
    expect(score(model).snapshot.passed).toBe(true);
  });

  it('reserves the tier gap for all five full junction labels', async () => {
    const model = await run(input('long5'));
    const labels = model.labels.filter(item => item.role === 'link');
    expect(labels.every(label => !label.omitted && label.tooltip === undefined)).toBe(true);
    expect(labels.map(label => label.text).sort()).toEqual([1, 2, 3, 4, 5]
      .map(index => `Production interconnect path ${index} customer traffic service`));
    expect(score(model).snapshot.passed).toBe(true);
  });

  it('opens the peer gap for heavy strokes whose endpoint separation allows clearance', async () => {
    const model = await run(input('weight-16.75'));
    expect(model.links).toHaveLength(2);
    expect(model.links.every(item => item.path?.fixed && item.path.segments.length === 2)).toBe(true);
    expect(score(model).snapshot.passed).toBe(true);
  });

  it('keeps the authored lateral side and moves the far tier into its outward half-plane', async () => {
    const model = await run(input('lateral'));
    expect(score(model).snapshot.passed).toBe(true);
    expect(model.nodes.hub!.ports[0]!.side).toBe('right');
    expect(model.links.every(item => item.path?.fixed && item.path.segments.length === 2)).toBe(true);
  });

  it('refuses heavy branches that remain crowded at their far pills', async () => {
    await expect(run(input('close-chords'))).rejects.toMatchObject(owned);
  });

  it('refuses an unreserved shared arrival by owner', async () => {
    await expect(run(input('shared-far'))).rejects.toMatchObject(owned);
  });

  it('keeps each expanded connector id and target bound when peer slots reverse', async () => {
    const source = input('expanded-alone');
    const before = drawio(await run(source));
    const after = drawio(await run(reversed(source, 'nodes')));
    const members = (xml: string): string[][] => [...xml.matchAll(/<object id="([^"]*)"[^>]*>\s*<mxCell\b[^>]*\btarget="(pg-node~p[12])"/g)]
      .filter(match => match[1]!.startsWith('pg-link~peers~member~'))
      .map(match => [match[1]!, match[2]!]).sort((a, b) => a[0]!.localeCompare(b[0]!));
    expect(members(before)).toHaveLength(2);
    expect(members(after)).toEqual(members(before));
  });

  it('keeps the joint past the crossed source frame by the ordinary bend clearance', async () => {
    const model = await run(readFileSync('goldens/synthetic/authored-junction-three.yaml', 'utf8'));
    const box = model.groups.head!.bounds!, joint = model.junctions.find(item => item.authored)!;
    expect(joint.point!.y - box.y - box.height).toBeGreaterThanOrEqual(10);
  });

  it.each([['three', 53.7864], ['blocked', 39.1998]] as const)('clears the near frame without overmoving Larch in the %s fixture', async (name, distance) => {
    const source = readFileSync(`goldens/synthetic/authored-junction-${name}.yaml`, 'utf8');
    let before: number | undefined;
    const sink = targetTap.sink;
    targetTap.sink = (tap, value) => {
      if (tap === 'beforeEndTrim') before = (JSON.parse(value) as LayoutModel).groups.far!.bounds!.x;
    };
    try {
      const model = await run(source);
      expect(before).toBeDefined();
      // Round 1's shorter stem put the joint inside the source frame. Its 36.274 px shift
      // would put the chord in the middle frame's clearance with the joint outside the source.
      expect(model.groups.far!.bounds!.x - before!).toBeCloseTo(distance, 3);
      expect(score(model).snapshot.passed).toBe(true);
    } finally { if (sink === undefined) delete targetTap.sink; else targetTap.sink = sink; }
  });
});

