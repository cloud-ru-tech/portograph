import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { generateScaleYaml } from '../../scripts/scale-input.mjs';

describe('generateScaleYaml', () => {
  it('gives the same YAML for the same options, and counts what it writes', () => {
    const first = generateScaleYaml({ nodes: 100 });
    expect(generateScaleYaml({ nodes: 100 }).yaml).toBe(first.yaml);
    const map = parse(first.yaml) as { groups: object; nodes: Record<string, { group: string }>; links: string[][] };
    expect(Object.keys(map.nodes)).toHaveLength(100);
    expect(map.links).toHaveLength(first.links);
    expect(Object.keys(map.groups)).toHaveLength(first.groups);
    expect(map).not.toHaveProperty('portograph');
    const ids = new Set(Object.keys(map.nodes));
    expect(map.links.flat().every((end) => ids.has(end))).toBe(true);
  });

  it('writes no tier and no layout field: a topology only', () => {
    const { yaml } = generateScaleYaml({ nodes: 40, shape: 'chain' });
    expect(yaml).not.toMatch(/tier|layout|profile/);
  });

  it('refuses a size it cannot build', () => {
    expect(() => generateScaleYaml({ nodes: 5 })).toThrow(/at least 12 nodes/);
    expect(() => generateScaleYaml({ nodes: 40, shape: 'ring' as 'hub' })).toThrow(/Unknown scale shape/);
  });
});
