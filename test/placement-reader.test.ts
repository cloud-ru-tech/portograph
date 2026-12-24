import { describe, expect, it } from 'vitest';
import { convertV2, makeNetwork, migrate, parse, parseInput, parseTopology, parseWithDiagnostics, stringifyInput } from '../src/index.js';
import type { InputDocument } from '../src/index.js';
import { digest } from '../src/auto/digest.js';
import { topologyDigest } from '../src/auto/topology.js';

const body = `groups: {west: {}, east: {}, rack: {parent: west}}
nodes: {a: {group: west, ports: [up]}, b: {group: east}, c: {group: rack}, d: {group: east}}
duos: {ha: {nodes: [a, b]}}
links: [[a.up, c, {id: west}], [b, d, {id: line}]]
`;
const with3 = (placement: string) => `portograph: 3\n${body}placement: ${placement}\n`;
/** A hand layout does not accept a link ID that is also a group ID. */
const hand = (placement: string) => with3(placement).replace('id: west', 'id: riser');
function refusal(placement: string, source = with3(placement)) {
  const result = parseWithDiagnostics(source);
  if (result.ok) throw new Error('Expected an error for ' + placement);
  return result.diagnostics.find(d => d.severity === 'error')!;
}

describe('placement reader', () => {
  const list = '[{sameRow: [b, a]}, {above: [a, west], strength: required}, {above: [b, east], strength: preferred}]';
  const authored = [
    { sameRow: ['b', 'a'] },
    { above: ['a', 'west'], strength: 'required' },
    { above: ['b', 'east'], strength: 'preferred' },
  ];

  it('keeps the authored order and strength in every native form and through serialization', () => {
    for (const header of ['portograph: 3\n', '', 'portograf: 1\n']) {
      const doc = parseTopology(`${header}${body}placement: ${list}\n`);
      expect(doc.placement).toEqual(authored);
      expect(parseTopology(stringifyInput(doc))).toEqual(doc);
      expect(stringifyInput(doc)).toContain('- {sameRow: [b, a]}');
      expect(parse(migrate(`${header}${body}placement: ${list}\n`)).placement).toEqual(authored);
    }
    expect(parseInput(hand(list)).placement).toEqual(authored);
  });

  it('reads an absent and an empty list alike and omits the field', () => {
    const plain = parseTopology('portograph: 3\n' + body), empty = parseTopology(with3('[]'));
    expect(empty).toEqual(plain);
    expect(Object.hasOwn(empty, 'placement')).toBe(false);
    expect(stringifyInput({ ...plain, placement: [] })).toBe(stringifyInput(plain));
    expect(Object.hasOwn(makeNetwork({ ...plain, placement: [] }), 'relations')).toBe(false);
    expect(topologyDigest({ ...plain, placement: [] })).toBe(digest(plain));
  });

  it.each([
    ['null', 'INVALID_TYPE', '$.placement'],
    ['{sameRow: [a, b]}', 'INVALID_TYPE', '$.placement'],
    ['[[a, b]]', 'INVALID_TYPE', '$.placement[0]'],
    ['[{}]', 'INVALID_TYPE', '$.placement[0]'],
    ['[{strength: required}]', 'INVALID_TYPE', '$.placement[0]'],
    ['[{sameRow: [a, b], above: [a, b]}]', 'INVALID_TYPE', '$.placement[0]'],
    ['[{sameRow: [a, b], portSide: S}]', 'UNKNOWN_KEY', '$.placement[0].portSide'],
    ['[{sameRow: [a, b], strength: strong}]', 'INVALID_TYPE', '$.placement[0].strength'],
    ['[{sameRow: [a, b], strength: null}]', 'INVALID_TYPE', '$.placement[0].strength'],
    ['[{sameRow: [a]}]', 'INVALID_TYPE', '$.placement[0].sameRow'],
    ['[{sameRow: a}]', 'INVALID_TYPE', '$.placement[0].sameRow'],
    ['[{above: [a]}]', 'INVALID_TYPE', '$.placement[0].above'],
    ['[{above: [a, b, c]}]', 'INVALID_TYPE', '$.placement[0].above'],
    ['[{above: [a, [b, c]]}]', 'INVALID_TYPE', '$.placement[0].above[1]'],
    ['[{above: [a.up, b]}]', 'BAD_IDENTIFIER', '$.placement[0].above[0]'],
    ['[{above: [a, zz]}]', 'UNKNOWN_REFERENCE', '$.placement[0].above[1]'],
    ['[{sameRow: [a, west]}]', 'UNKNOWN_REFERENCE', '$.placement[0].sameRow[1]'],
    ['[{above: [ha, d]}]', 'UNKNOWN_REFERENCE', '$.placement[0].above[0]'],
    ['[{above: [":duo:ha", d]}]', 'BAD_IDENTIFIER', '$.placement[0].above[0]'],
    ['[{above: [line, d]}]', 'UNKNOWN_REFERENCE', '$.placement[0].above[0]'],
    ['[{above: [a, constructor]}]', 'UNKNOWN_REFERENCE', '$.placement[0].above[1]'],
    ['[{above: [a, a], strength: preferred}]', 'DUPLICATE_MEMBER', '$.placement[0].above[1]'],
    ['[{sameRow: [a, b, a]}]', 'DUPLICATE_MEMBER', '$.placement[0].sameRow[2]'],
    ['[{sameRow: [a, b]}, {sameRow: [b, a], strength: preferred}]', 'DUPLICATE_RELATION', '$.placement[1]'],
    ['[{above: [a, b]}, {above: [a, b]}]', 'DUPLICATE_RELATION', '$.placement[1]'],
  ])('refuses %s with %s', (placement, code, path) => {
    const error = refusal(placement);
    expect(error).toMatchObject({ code, path });
    expect(error.line).toBe(6);
    // The strict reader of hand layouts checks the same syntax, IDs and duplicates.
    expect(() => parseInput(hand(placement))).toThrow(expect.objectContaining({ code, path }));
  });

  it('words the refusals for the reader', () => {
    expect(refusal('[{sameRow: [a, b], above: [a, b]}]').message).toBe('Needs exactly one of sameRow or above');
    expect(refusal('[{above: [a.up, b]}]').message).toBe('Needs an ID, without a port suffix');
    expect(refusal('[{sameRow: [a, west]}]').message).toBe('sameRow needs nodes. west is a group');
    expect(refusal('[{above: [a, a]}]').message).toBe('above compares a with itself');
    expect(refusal('[{sameRow: [b, a]}, {sameRow: [a, b]}]').message).toBe('sameRow [a, b] is repeated');
  });

  it('selects the node or group of an ID that also names a link, and allows overlapping rows and both directions', () => {
    const doc = parseTopology(with3('[{above: [a, west]}, {sameRow: [a, b]}, {sameRow: [a, d], strength: preferred}, {sameRow: [a, b, d], strength: preferred}]'));
    expect(doc.placement).toHaveLength(4);
    expect(parseInput(hand('[{above: [a, b]}, {above: [b, a]}]')).placement).toHaveLength(2);
  });

  it('validates direct library input in the measured network', () => {
    const doc = parseTopology('portograph: 3\n' + body);
    const bad = (placement: unknown) => () => makeNetwork({ ...doc, placement } as InputDocument);
    expect(bad([{ above: ['a', 'zz'] }])).toThrow(expect.objectContaining({ code: 'UNKNOWN_REFERENCE', path: '$.placement[0].above[1]' }));
    expect(bad([{ sameRow: ['a', 'b'] }, { sameRow: ['b', 'a'] }])).toThrow(expect.objectContaining({ code: 'DUPLICATE_RELATION' }));
    expect(bad(null)).toThrow(expect.objectContaining({ code: 'INVALID_TYPE' }));
    expect(bad([{ above: ['a', 'b'], strength: undefined }])).not.toThrow();
  });

  it('rejects placement in a v2 document before it drops fields', () => {
    const v2 = `portograph: 2\ngroups: {g: {tier: 0}}\nnodes: {a: {group: g}, b: {group: g}}\nlinks: []\nplacement: [{sameRow: [a, b]}]\n`;
    const expected = { code: 'PLACEMENT_VERSION', path: '$.placement' };
    expect(refusal('', v2)).toMatchObject({ ...expected, message: 'Migrate v2 to portograph 3 before adding placement' });
    expect(() => parseTopology(v2)).toThrow(expect.objectContaining(expected));
    expect(() => convertV2(v2)).toThrow(expect.objectContaining(expected));
    expect(convertV2(v2.replace(/placement.*\n/, '')).document.nodes).toHaveProperty('a');
  });
});

describe('topology digest', () => {
  const base = parseTopology(with3('[{sameRow: [a, b, d]}, {above: [a, west], strength: preferred}]'));
  const variant = (placement: InputDocument['placement']) => topologyDigest({ ...base, placement });

  it('ignores the order of statements and row members and the default strength', () => {
    const same = topologyDigest(base);
    expect(variant([{ above: ['a', 'west'], strength: 'preferred' }, { sameRow: ['d', 'a', 'b'], strength: 'required' }])).toBe(same);
    expect(variant([{ sameRow: ['a', 'b', 'd'] }, { above: ['a', 'west'] }])).not.toBe(same);
    expect(variant([{ sameRow: ['a', 'b'] }, { above: ['a', 'west'], strength: 'preferred' }])).not.toBe(same);
    expect(variant([{ sameRow: ['a', 'b', 'd'] }, { above: ['west', 'a'], strength: 'preferred' }])).not.toBe(same);
    expect(variant(undefined)).not.toBe(same);
  });

  it('keeps every other list in order, and the digest of a sheet without relations', () => {
    const plain = parseTopology('portograph: 3\n' + body);
    expect(topologyDigest(plain)).toBe(digest(plain));
    expect(topologyDigest({ ...plain, links: [...plain.links].reverse() })).not.toBe(digest(plain));
  });

  it('leaves out the viewport and the minimum screen size', () => {
    const plain = parseTopology('portograph: 3\nsheet: {flow: TB}\n' + body);
    const screen = (sheet: object, classes?: object) => topologyDigest({ ...plain, sheet, ...(classes ? { classes } : {}) } as InputDocument);
    expect(screen({ flow: 'TB', viewport: { width: 100, height: 50 } })).toBe(topologyDigest(plain));
    expect(screen({ flow: 'TB' }, { x: { portLabel: { minScreenPx: 10 } } })).toBe(topologyDigest(plain));
    expect(screen({ flow: 'TB' }, { x: { line: 'solid', portLabel: { fontSize: 16, minScreenPx: 10 } } }))
      .toBe(screen({ flow: 'TB' }, { x: { line: 'solid', portLabel: { fontSize: 16 } } }));
    expect(screen({ flow: 'TB' }, { x: { portLabel: { fontSize: 16 } } })).not.toBe(topologyDigest(plain));
  });
});
