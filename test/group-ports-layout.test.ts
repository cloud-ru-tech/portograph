import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, computeGeometry, parseInput, routeLayout, stringifyLayout } from '../src/index.js';

const fixture = (suffix: string) => readFileSync(new URL(`./fixtures/group-ports/layout-port-slots.${suffix}.yaml`, import.meta.url), 'utf8');
const input = parseInput(fixture('input'));
const canonical = fixture('layout');
const check = (text: string) => checkLayoutText(input, text);

describe('named group ports in a layout file', () => {
  it('resolves occurrences, ranges, idle ports and gaps, then writes the canonical text', () => {
    const text = canonical.replace('E east01..east03 W feed#1..3 - spare', 'W feed feed#2 feed#3 - spare E east01 east02 east03');
    const { errors, resolved } = check(text);
    expect(errors).toEqual([]);
    const frame = { kind: 'group', id: 'hall' };
    expect(resolved!.ports).toEqual(expect.arrayContaining([
      { owner: { kind: 'node', id: 'lamp' }, side: 'W', order: 1, point: 'lamp.line#1', port: { name: 'line', ordinal: 1 } },
      { owner: frame, side: 'E', order: 2, point: 'hall.east02#1', port: { name: 'east02', ordinal: 1 } },
      { owner: frame, side: 'W', order: 4, point: 'hall:gap:W:4' },
      { owner: frame, side: 'W', order: 5, point: 'hall.spare#1', port: { name: 'spare', ordinal: 1 } },
    ]));
    expect(resolved!.ports).toHaveLength(9);
    const feed = { owner: frame, point: 'hall.feed#2', side: 'W', order: 2, placed: true };
    expect(resolved!.links[0]!.route!.to).toMatchObject(feed);
    expect(resolved!.links[1]!.route!.from).toMatchObject(feed);
    expect(resolved!.links[2]!.route).toBeUndefined();
    expect(resolved!.links[3]!.route!.to.order).toBe(6);
    expect(stringifyLayout(resolved!)).toBe(canonical);
    const back = check(canonical);
    expect(back.errors).toEqual([]);
    expect(stringifyLayout(back.resolved!)).toBe(canonical);
    expect(back.resolved!.links).toEqual(resolved!.links);
    expect(back.resolved!.ports).toEqual(expect.arrayContaining(resolved!.ports!));
  });

  it.each([
    ['  hall:', '  absent: N p\n  hall:', 'port-unknown', '$.ports.absent'],
    ['  hall:', '  absent: [N, p]\n  hall:', 'port-unknown', '$.ports.absent'],
    ['  hall: E east01..east03 W feed#1..3 - spare\n', '', 'port-unplaced', '$.ports.hall'],
    ['  hall:', '  yard: N p\n  hall:', 'port-unknown', '$.ports.yard'],
    ['east01..east03', 'east01 east02', 'port-unplaced', '$.ports.hall'],
    ['east01..east03', 'east01 east01 east02 east03', 'port-repeat', '$.ports.hall'],
    ['feed#1..3', 'feed#1..4', 'port-unknown', '$.ports.hall'],
    ['supply: E P', 'supply: E W', 'port-side', '$.links.supply'],
    ['bare: E W6', 'bare: E P', 'port-side', '$.links.bare'],
    ['bare: E W6', 'bare: E W2', 'port-position', '$.links.bare'],
    ['supply: E P', 'supply: E P inline', 'link-inline', '$.links.supply'],
    ['E east01..east03', 'E align east01..east03', 'group-port-align-unsupported', '$.ports.hall'],
  ])('reports %s → %s', (before, after, code, path) => {
    const result = check(canonical.replace(before, after));
    expect(result.errors).toContainEqual(expect.objectContaining({ code, path }));
    expect(result.resolved).toBeUndefined();
    expect(result.preview).toBeUndefined();
  });

  it('requires an explicit rectangle for an empty group with an idle port', () => {
    const doc = parseInput('portograph: 3\ngroups: {alcove: {ports: [spare]}}\nnodes: {}\nlinks: []');
    const text = 'layout: 1\nnodes: {}\nports:\n  alcove: E spare\nlinks: {}\n';
    for (const groups of ['', 'groups: {alcove: bottom right}\n']) {
      const result = checkLayoutText(doc, text.replace('ports:', groups + 'ports:'));
      expect(result.errors).toContainEqual(expect.objectContaining({
        code: 'group-empty', path: '$.groups.alcove', message: expect.stringContaining('rectangle'),
      }));
    }
    const explicit = text.replace('ports:', 'groups:\n  alcove: 1 1\nports:');
    const result = checkLayoutText(doc, explicit);
    expect(result.errors).toEqual([]);
    expect(stringifyLayout(result.resolved!)).toBe(explicit);
  });

  it('refuses group-port links as bus members', () => {
    const text = canonical.replace('links:\n  supply: E P\n  branch: P P', 'buses: {loom: h0 N links supply branch}\nlinks:');
    const result = check(text);
    expect(result.errors).toEqual([expect.objectContaining({
      code: 'bus-member', path: '$.buses.loom', message: expect.stringMatching(/group.*tap|tap.*group/),
    })]);
  });

  it('rejects an undeclared group port on an auto link in a programmatic input', () => {
    const doc = structuredClone(input);
    doc.links[2]!.from = { group: 'hall', port: 'east02', ordinal: 2 };
    const result = checkLayoutText(doc, canonical);
    expect(result.errors).toEqual([expect.objectContaining({ code: 'port-unknown', path: '$.links[2].from' })]);
    expect(result.resolved).toBeUndefined();
  });

  it('leaves the geometry and routing guard in place after resolution', async () => {
    const resolved = check(canonical).resolved!;
    expect(resolved).toBeDefined();
    const error = expect.objectContaining({ code: 'group-ports-unsupported', path: '$.groups.hall.ports' });
    expect(() => computeGeometry(input, resolved)).toThrow(error);
    await expect(routeLayout(input, resolved)).rejects.toMatchObject(error);
  });
});
