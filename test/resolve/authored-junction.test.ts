import { describe, expect, it } from 'vitest';
import { parse, parseWithDiagnostics } from '../../src/parse/index.js';
import { resolve, ResolveError } from '../../src/resolve/index.js';

const sheet = (links: string, nearShape = 'row') => `portograph: 2
groups:
  head: { tier: 0 }
  near: { tier: 1, shape: ${nearShape} }
nodes:
  alder: { group: head, ports: [{ name: bond, junction: true }, { name: bond, junction: false }] }
  birch: { group: near, ports: [p, q, r] }
  cedar: { group: near, ports: [p, q] }
links: ${links}`;

describe('authored junctions', () => {
  it('carries a boolean opt-in on one named port and retains warnings for the other ordinal', () => {
    const parsed = parseWithDiagnostics(sheet('[[alder.bond#1, birch.p], [cedar.p, alder.bond#1], [alder.bond#2, birch.q], [alder.bond#2, cedar.q]]'));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.document.nodes.alder?.ports).toEqual([
      { name: 'bond', ordinal: 1, junction: true },
      { name: 'bond', ordinal: 2 },
    ]);
    expect(parsed.diagnostics.filter(d => d.code === 'SHARED_PORT')).toHaveLength(1);
    const model = resolve(parsed.document);
    expect(model.diagnostics.filter(d => d.code === 'SHARED_PORT').map(d => d.message)).toEqual([
      '2 links share port alder.bond#2',
    ]);
    expect(model.links.filter(link => link.junctionEnd !== undefined)
      .map(link => link.attachments?.[link.junctionEnd!]?.ordinal)).toEqual([1, 1]);
    expect(new Set(model.links.map(link => link.junctionEnd))).toEqual(new Set(['from', 'to', undefined]));
  });

  it('rejects a string in the junction field', () => {
    const parsed = parseWithDiagnostics(sheet('[]').replace('junction: true', 'junction: "true"'));
    expect(parsed.diagnostics).toContainEqual(expect.objectContaining({
      code: 'INVALID_TYPE', path: '$.nodes.alder.ports[0].junction',
    }));
  });

  it('resolves an expanded endpoint without warning about the opted-in port', () => {
    const model = resolve(parse(sheet('[[near, alder.bond#1]]')));
    expect(model.links.map(link => link.junctionEnd)).toEqual(['to', 'to']);
    expect(model.diagnostics.filter(d => d.code === 'SHARED_PORT')).toEqual([]);
  });

  it('keeps individual members that would otherwise form a bundle', () => {
    const model = resolve(parse(sheet('[[alder.bond#1, birch.p], [alder.bond#1, birch.q]]')));
    expect(model.bundles).toEqual([]);
    expect(model.links.map(link => link.junctionEnd)).toEqual(['from', 'from']);
  });

  it.each([
    ['{ class: flow }', 'row', 'JUNCTION_OVERLAY'],
    ['{ route: overlay }', 'row', 'JUNCTION_OVERLAY'],
    ['{}', 'bar', 'JUNCTION_BAR'],
    ['{ route: bundle }', 'row', 'JUNCTION_BUNDLE'],
    ['{ route: merge }', 'row', 'JUNCTION_BUNDLE'],
    ['{ route: orthogonal }', 'row', 'JUNCTION_ROUTE'],
    ['{ route: stub }', 'row', 'JUNCTION_ROUTE'],
  ])('refuses member options %s in %s with %s', (options, shape, code) => {
    const doc = parse(sheet(`[[alder.bond#1, birch.p, ${options}], [alder.bond#1, cedar.p]]`, shape));
    try {
      resolve(doc);
    } catch (error) {
      expect(error).toBeInstanceOf(ResolveError);
      if (!(error instanceof ResolveError)) throw error;
      expect(error.diagnostics).toContainEqual(expect.objectContaining({ code, severity: 'error' }));
      return;
    }
    throw new Error(`Expected ${code}`);
  });
});
