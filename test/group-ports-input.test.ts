import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, autoLayoutParallel, checkLayoutText, convertV2, linkIds, parseInput, parseWithDiagnostics, stringifyInput } from '../src/index.js';
import { topologyDigest, topologyMismatch } from '../src/auto/topology.js';

const source = readFileSync(new URL('./fixtures/group-ports/named-frame-ends.yaml', import.meta.url), 'utf8');
const header = `portograph: 3
groups: {core: {ports: [uplink]}}
nodes: {leaf: {group: core}, twig: {group: core}}
duos: {pair: {nodes: [leaf, twig]}}
`;
const handLayout = 'layout: 1\nnodes: {leaf: "1 1", twig: "1 2"}\nlinks: {}\n';

describe('named group ports in the input', () => {
  it('round-trips both endpoint forms and the full port declaration without losing occurrences', () => {
    const doc = parseInput(source);
    expect(doc.groups.core?.ports).toEqual([
      { name: 'uplink' },
      { name: 'idle' },
      { name: 'uplink', label: 'Transit', class: 'boundary', meta: { channel: 2, spare: false, note: 'lab' } },
    ]);
    expect(doc.links[0]?.to).toEqual({ group: 'core', port: 'uplink', ordinal: 1 });
    expect(doc.links[1]?.from).toEqual({ group: 'core', port: 'uplink', ordinal: 2 });
    expect(doc.links[2]?.from).toEqual(doc.links[1]?.from);
    expect(doc.links[4]?.from).toEqual(doc.links[4]?.to);
    expect(doc.links[5]?.to).toEqual({ group: 'core' });
    expect(linkIds(doc)).toEqual([
      'outside', 'inside', 'core.uplink#2~leaf.lan', 'core.uplink#2~leaf.lan@2', 'core.uplink~core.uplink', 'leaf~core',
    ]);
    const yaml = stringifyInput(doc);
    expect(yaml).toContain('[core.uplink#2, leaf.lan]');
    expect(yaml).toContain('ports: [uplink, idle,');
    expect(parseInput(yaml)).toEqual(doc);
    expect(parseInput(stringifyInput(doc, { header: 'portograf' }))).toEqual(doc);
  });

  it('omits empty group ports in the parsed document and the writer', () => {
    const absent = parseInput(header.replace('{ports: [uplink]}', '{}'));
    const empty = parseInput(header.replace('[uplink]', '[]'));
    expect(empty).toStrictEqual(absent);
    expect(topologyDigest(empty)).toBe(topologyDigest(absent));
    const direct = { ...absent, groups: { core: { ports: [] } } };
    expect(stringifyInput(direct)).toBe(stringifyInput(absent));
    expect(topologyDigest(direct)).toBe(topologyDigest(absent));
  });

  it('reports the path of a changed group port without printing authored content', () => {
    const before = parseInput(source);
    const after = parseInput(source.replace('label: Transit', 'label: Transfer'));
    expect(topologyDigest(after)).not.toBe(topologyDigest(before));
    expect(topologyMismatch(before, after).message).toContain('$.groups.core.ports[2].label differs');
  });

  it.each([
    ['unknown port', 'core.missing', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['unknown ordinal', 'core.uplink#2', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['mixed owners', '{group: core, node: leaf, port: uplink}', 'BAD_ENDPOINT', '$.links[0].from'],
    ['wildcard', 'core.*', 'BAD_IDENTIFIER', '$.links[0].from.port'],
    ['duo as a bare end', 'pair', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['duo as a named end', 'pair.uplink', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['duo as a group', '{group: pair, port: uplink}', 'UNKNOWN_REFERENCE', '$.links[0].from.group'],
    ['ordinal without port', '{group: core, ordinal: 2}', 'BAD_ENDPOINT', '$.links[0].from.ordinal'],
  ])('reports the code and path for %s', (_name, from, code, path) => {
    expect(parseWithDiagnostics(header + `links: [[${from}, leaf]]\n`)).toMatchObject({
      ok: false, diagnostics: [{ code, path }],
    });
  });

  it('applies the same validation to group and node port maps', () => {
    expect(parseWithDiagnostics(header.replace('[uplink]', '[{name: uplink, side: N}]'))).toMatchObject({
      ok: false, diagnostics: [{ code: 'UNKNOWN_KEY', path: '$.groups.core.ports[0].side' }],
    });
  });

  it.each([
    ['core.uplink', 'UNKNOWN_REFERENCE', '$.links[0].from'],
    ['{group: core, port: uplink}', 'BAD_ENDPOINT', '$.links[0].from'],
  ])('keeps %s out of the v2 endpoint grammar', (from, code, path) => {
    const v2 = header.replace('portograph: 3', 'portograph: 2') + `links: [[${from}, leaf]]\n`;
    expect(() => convertV2(v2)).toThrow(expect.objectContaining({ code, path }));
  });

  it.each([
    ['an idle group port', header, '$.groups.core.ports'],
    ['an attached group port', source, '$.groups.core.ports'],
  ])('stops automatic and hand layout with %s', async (_name, text, path) => {
    const doc = parseInput(text);
    const message = 'Layout does not support group ports yet';
    const autoError = expect.objectContaining({ code: 'GROUP_PORTS_UNSUPPORTED', path, message: expect.stringContaining(message) });
    expect(() => autoLayout(doc)).toThrow(autoError);
    await expect(autoLayoutParallel(doc)).rejects.toMatchObject(autoError);
    const hand = checkLayoutText(doc, handLayout);
    expect(hand.errors).toEqual([{ code: 'group-ports-unsupported', path, message, severity: 'error' }]);
    expect(hand.resolved).toBeUndefined();
  });

  it('refuses a programmatic group port end even when its declaration is missing', () => {
    const doc = parseInput(source);
    delete doc.groups.core!.ports;
    expect(() => autoLayout(doc)).toThrow(expect.objectContaining({
      code: 'GROUP_PORTS_UNSUPPORTED', path: '$.links[0].to',
    }));
    expect(checkLayoutText(doc, handLayout).errors[0]).toMatchObject({
      code: 'group-ports-unsupported', path: '$.links[0].to',
    });
  });
});
