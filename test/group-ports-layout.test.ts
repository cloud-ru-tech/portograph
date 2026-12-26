import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkLayout, checkLayoutText, checkPicture, computeGeometry, parseInput, parseLayout, placeLabels, routeLayout, stringifyLayout } from '../src/index.js';

const fixture = (suffix: string) => readFileSync(new URL(`./fixtures/group-ports/layout-port-slots.${suffix}.yaml`, import.meta.url), 'utf8');
const input = parseInput(fixture('input'));
const canonical = fixture('layout');
const check = (text: string) => checkLayoutText(input, text);

describe('named group ports in a layout file', () => {
  it('resolves occurrences, ranges, idle ports and gaps, then writes the canonical text', () => {
    const text = canonical.replace('E east01..east03 W feed#1..3 - spare', 'W feed feed#2 feed#3 - spare E east01 east02 east03');
    const { errors, resolved } = check(text);
    expect(errors).toEqual([]);
    const frame = { group: 'hall' };
    expect(resolved!.ports).toEqual(expect.arrayContaining([
      { node: 'lamp', side: 'W', order: 1, point: 'lamp.line#1', port: { name: 'line', ordinal: 1 } },
      { ...frame, side: 'E', order: 2, point: 'hall.east02#1', port: { name: 'east02', ordinal: 1 } },
      { ...frame, side: 'W', order: 4, point: 'hall:gap:W:4' },
      { ...frame, side: 'W', order: 5, point: 'hall.spare#1', port: { name: 'spare', ordinal: 1 } },
    ]));
    expect(resolved!.ports).toHaveLength(10);
    const feed = { owner: { kind: 'group', id: 'hall' }, point: 'hall.feed#2', side: 'W', order: 2, placed: true };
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

  it('writes both group port lists in declared group order, independent of layout key order', () => {
    const text = canonical.replace(/( {2}hall: [^\n]+\n)( {2}"1": E idle\n)/, '$2$1');
    expect(text).not.toBe(canonical);
    const { errors, resolved } = check(text);
    expect(errors).toEqual([]);
    expect(resolved!.ports!.map(slot => slot.point)).toEqual([
      'lamp.line#1', 'hall.east01#1', 'hall.east02#1', 'hall.east03#1',
      'hall.feed#1', 'hall.feed#2', 'hall.feed#3', 'hall:gap:W:4', 'hall.spare#1', '1.idle#1',
    ]);
    expect(stringifyLayout(resolved!)).toBe(canonical);
  });

  it('rejects a missing port list on a P link even when the parsed keys still name the list', () => {
    const parsed = parseLayout(canonical.replace('bare: E W6', 'bare: E W'));
    parsed.file!.ports!.delete('hall');
    const result = checkLayout(input, parsed);
    expect(result.errors).toEqual([expect.objectContaining({ code: 'port-unplaced', path: '$.ports.hall' })]);
    expect(result.resolved).toBeUndefined();
  });

  it('refuses to resolve a P link whose route was deleted from the parsed map', () => {
    const parsed = parseLayout(canonical);
    parsed.file!.links.delete('supply');
    const result = checkLayout(input, parsed);
    expect(result.errors).toEqual([expect.objectContaining({ code: 'link-missing', path: '$.links.supply' })]);
    expect(result.resolved).toBeUndefined();
  });

  it('rejects an unknown owner added to the parsed ports map', () => {
    const parsed = parseLayout(canonical);
    parsed.file!.ports!.set('absent', parsed.file!.ports!.get('hall')!);
    const result = checkLayout(input, parsed);
    expect(result.errors).toEqual([expect.objectContaining({ code: 'port-unknown', path: '$.ports.absent' })]);
    expect(result.resolved).toBeUndefined();
  });

  it('reports the port-list syntax error without a second missing-list error', () => {
    const result = check(canonical.replace('E east01..east03 W feed#1..3 - spare', 'east01 W feed').replace('bare: E W6', 'bare: E W'));
    expect(result.errors).toEqual([expect.objectContaining({ code: 'port-syntax', path: '$.ports.hall' })]);
    expect(result.resolved).toBeUndefined();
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

  it('refuses stale group slots in geometry, routing, picture checks and label placement', async () => {
    const doc = parseInput('portograph: 3\ngroups: {alcove: {ports: [spare]}}\nnodes: {}\nlinks: []');
    const text = 'layout: 1\nnodes: {}\ngroups: {alcove: 1 1}\nlinks: {}\n';
    const layout = checkLayoutText(doc, text + 'ports: {alcove: E spare}\n').resolved!;
    delete doc.groups.alcove!.ports;
    const portless = checkLayoutText(doc, text).resolved!;
    const routed = await routeLayout(doc, portless);
    const guarded = expect.objectContaining({ code: 'layout-topology', path: '$.ports.alcove' });
    expect(() => computeGeometry(doc, layout)).toThrow(guarded);
    await expect(routeLayout(doc, layout)).rejects.toMatchObject(guarded);
    expect(() => checkPicture(doc, layout, routed)).toThrow(guarded);
    const options = { partial: true, layout };
    expect(() => placeLabels(doc, routed.geometry, routed.routes, options)).toThrow(guarded);
  });

  it('renders an explicit hand layout and keeps the separate fallback error', () => {
    const stem = 'test/fixtures/group-ports/layout-port-slots';
    const dir = mkdtempSync(join(tmpdir(), 'pg-group-port-cli-'));
    const output = join(dir, 'picture.svg');
    try {
      for (const command of ['geometry', 'route', 'render']) {
        const extra = command === 'render' ? ['--output', output] : [];
        const source = command === 'render' ? 'test/fixtures/group-ports/frame-port-label-room' : stem;
        const run = spawnSync(process.execPath, ['bin/portograph.mjs', command, source + (command === 'render' ? '.yaml' : '.input.yaml'), '--layout', source + '.layout.yaml', ...extra], { encoding: 'utf8' });
        if (command === 'geometry') {
          expect(run.status).toBe(0);
          expect(JSON.parse(run.stdout).ports).toContainEqual(expect.objectContaining({ group: 'hall' }));
          continue;
        }
        if (command === 'render') {
          expect(run.status, run.stderr).toBe(0);
          expect(run.stderr).toBe('');
          expect(existsSync(output)).toBe(true);
          continue;
        }
        expect(run.status, command).toBe(1);
        expect(run.stdout, command).toBe('');
        expect(run.stderr, command).toContain('auto does not support group port hall.east02');
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('places idle and auto slots but refuses fallback to a group port', async () => {
    const resolved = check(canonical).resolved!;
    const result = await routeLayout(input, resolved);
    expect(result.routes.ports).toContainEqual(expect.objectContaining({ id: 'hall.east02#1', group: 'hall' }));
    expect(result.errors).toContainEqual(expect.objectContaining({ code: 'fallback-end', link: 'reserve' }));
  });
});
