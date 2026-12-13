import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { parseInput, stringifyInput } from '../src/index.js';

describe('document round trip', () => {
  it('parses the documented example and preserves it through YAML output', () => {
    const schema = readFileSync(new URL('../docs/schema-input.md', import.meta.url), 'utf8');
    const example = /```yaml\n([\s\S]*?)\n```/.exec(schema)?.[1];
    expect(example).toBeDefined();
    const doc = parseInput(example!);
    expect(parseInput(stringifyInput(doc))).toEqual(doc);
  });
  it('preserves duplicate port identity, labels, classes, and group endpoints', () => {
    const doc = parseInput(`portograf: 1
title: Sample
groups: {g: {label: Group, class: site, role: core}}
nodes:
  a: {group: g, label: Router, role: core, icon: router, description: Text, ports: [p, {name: p, label: WAN, class: uplink}]}
links: [[a.p#2, g, {id: wire, label: WAN, class: physical}], [a, a.p]]
`);
    const text = stringifyInput(doc);
    expect(text).toMatch(/^portograph: 3/);
    expect(stringifyInput(doc,{header:'portograf'})).toMatch(/^portograf: 1/);
    expect(text).toContain('a.p#2');
    expect(parseInput(text)).toEqual(doc);
  });
});
