import { describe, expect, it } from 'vitest';
import { parse } from 'yaml';
import { canonicalDrawing, checkSheet, differences, firstDifference, reversed, reversedPlacement, topologyKey } from '../../scripts/r3-lib.mjs';

describe('reversed', () => {
  const sheet = ['portograph: 2', 'nodes:', '  a: { group: g }', '  b: { group: g }', '  c: { group: g }', 'links:', '  - [a, b]', '  - [b, c]', '  - [c, a]', ''].join('\n');

  it('reverses the entries of one block and leaves the rest', () => {
    expect(reversed(sheet, 'links')).toBe(['portograph: 2', 'nodes:', '  a: { group: g }', '  b: { group: g }', '  c: { group: g }', 'links:', '  - [c, a]', '  - [b, c]', '  - [a, b]', ''].join('\n'));
    expect(reversed(sheet, 'nodes')).toContain('  c: { group: g }\n  b: { group: g }\n  a: { group: g }\nlinks:');
  });

  it('moves a record that spans lines whole; a comment line goes with the entry above it', () => {
    const text = 'nodes:\n  a:\n    group: g\n    label: A # first\n  # after a\n  b:\n    group: g\nlinks: []\n';
    expect(reversed(text, 'nodes')).toBe('nodes:\n  b:\n    group: g\n  a:\n    group: g\n    label: A # first\n  # after a\nlinks: []\n');
  });

  it('reads a block whose items stand at column 0 and keeps what follows the block', () => {
    expect(reversed('links:\n- [a, b]\n- [b, c]\n\n# end\nlegend: x\n', 'links')).toBe('links:\n- [b, c]\n- [a, b]\n\n# end\nlegend: x\n');
  });

  it('keeps the comments before the first entry in place', () => {
    expect(reversed('links:\n  # the flows\n  - [a, b]\n  - [b, c]\n', 'links')).toBe('links:\n  # the flows\n  - [b, c]\n  - [a, b]\n');
  });

  it('refuses a reversal that would change nothing', () => {
    expect(() => reversed('nodes:\n  a: {}\n', 'nodes')).toThrow(/fewer than two entries/);
    expect(() => reversed('nodes:\n  a: {}\n', 'links')).toThrow(/no top-level `links:` block/);
    expect(() => reversed('links:\nnodes:\n', 'links')).toThrow(/no entry/);
  });
});

describe('firstDifference', () => {
  it('is undefined for equal values and float noise', () => {
    expect(firstDifference({ a: [1, { b: 'x' }], c: 23.372072312499995 }, { a: [1, { b: 'x' }], c: 23.372072312500002 })).toBeUndefined();
  });

  it('names the first differing path in document order', () => {
    expect(firstDifference({ nodes: { a: { x: 1, y: 2 } }, z: 1 }, { nodes: { a: { x: 1, y: 3 } }, z: 2 })).toBe('$.nodes.a.y: 2 != 3');
    expect(firstDifference({ list: [1, 2, 3] }, { list: [1, 5, 3] })).toBe('$.list[1]: 2 != 5');
    expect(firstDifference({ list: [1, 2] }, { list: [1, 2, 3] })).toBe('$.list: length 2 != 3');
    expect(firstDifference({ a: 1 }, { a: 1, b: 2 })).toBe('$.b: absent != present');
    expect(firstDifference({ a: [] }, { a: {} })).toBe('$.a: [] != {}');
  });

  it('compares a list whose elements all have a unique id or node name as a set', () => {
    const labels = [{ id: 'l1', x: 1 }, { id: 'l2', x: 2 }];
    expect(firstDifference({ labels }, { labels: [...labels].reverse() })).toBeUndefined();
    expect(firstDifference({ labels }, { labels: [{ id: 'l2', x: 2 }, { id: 'l1', x: 9 }] })).toBe('$.labels[id l1].x: 1 != 9');
    expect(firstDifference({ labels }, { labels: [labels[0]] })).toBe('$.labels[id l2]: present != absent');
    const topology = [{ node: 'a', n: 1 }, { node: 'b', n: 2 }];
    expect(firstDifference({ topology }, { topology: [...topology].reverse() })).toBeUndefined();
  });

  it('keeps a list order when the names repeat or are missing', () => {
    expect(firstDifference({ s: [{ id: 'p' }, { id: 'p' }, { id: 'q' }] }, { s: [{ id: 'q' }, { id: 'p' }, { id: 'p' }] })).toBe('$.s[0].id: "p" != "q"');
    expect(firstDifference({ s: [{ x: 1 }, { x: 2 }] }, { s: [{ x: 2 }, { x: 1 }] })).toBe('$.s[0].x: 1 != 2');
  });

  it('lists every difference', () => {
    expect([...differences({ a: 1, b: 2 }, { a: 2, b: 3 })]).toEqual(['$.a: 1 != 2', '$.b: 2 != 3']);
  });
});

describe('reversed: flow style, comments on the key line, anchors', () => {
  // The file of the solid-blocks sheet: nodes as a block, links as one flow list.
  const flow = 'nodes:\n  a: { group: g }\n  b: { group: g }\nlinks: [[a, c], [a, d], [b, c]]\n';

  it('reverses a flow list through the document: the same entries in the other order, the rest unchanged', () => {
    const out = parse(reversed(flow, 'links'));
    expect(out.links).toEqual([['b', 'c'], ['a', 'd'], ['a', 'c']]);
    expect(out.nodes).toEqual(parse(flow).nodes);
  });

  it('reverses a flow map and a list with a trailing comment on the key line', () => {
    expect(Object.keys(parse(reversed('nodes: { a: { group: g }, b: { group: g } }\nlinks: []\n', 'nodes')).nodes)).toEqual(['b', 'a']);
    expect(reversed('links:  # the flows\n  - [a, b]\n  - [b, c]\n', 'links')).toBe('links:  # the flows\n  - [b, c]\n  - [a, b]\n');
  });

  it('refuses a flow list with fewer than two entries for the true reason', () => {
    expect(() => reversed('links: [[a, b]]\n', 'links')).toThrow(/fewer than two entries/);
    expect(() => reversed('links: 3\n', 'links')).toThrow(/not a list or a map/);
  });

  it('skips a block whose reversal puts an alias before its anchor, with a named reason', () => {
    expect(() => reversed('nodes:\n  a: &box { tier: 1 }\n  b: *box\n', 'nodes')).toThrow(/alias before its anchor/);
    expect(() => reversed('links: [&l [a, b], *l]\n', 'links')).toThrow(/alias before its anchor/);
  });

  it('reverses a block whose alias stands outside it, or whose anchor is set before it', () => {
    const out = parse(reversed('base: &box { tier: 1 }\nnodes:\n  a: *box\n  b: *box\n', 'nodes'));
    expect(Object.keys(out.nodes)).toEqual(['b', 'a']);
  });
});


describe('canonicalDrawing', () => {
  const pin = (id: string, owner: string, x: number, kind = 'anonymous') => ({ id, owner, kind, side: 'E', x, y: 0, w: 6, h: 6 });
  const drawing = (first: string, second: string) => ({
    items: [{ id: 'a', kind: 'node' }, { id: 'b', kind: 'node' }],
    pins: [pin(`a:${first}:from`, 'a', 10), pin(`a:${second}:from`, 'a', 20), pin('b.eth', 'b', 30, 'named')],
    links: [
      { id: 'a~b.eth', from: `a:${first}:from`, to: 'b.eth', points: [{ x: 13, y: 3 }, { x: 33, y: 3 }] },
      { id: 'a~b.eth@2', from: `a:${second}:from`, to: 'b.eth', points: [{ x: 23, y: 3 }, { x: 33, y: 3 }] },
    ],
    canvas: { x: 0, y: 0, w: 40, h: 10 },
  });

  it('names unnamed terminals by owner and centre and drops @k, so two parallel links that exchange their index compare the same', () => {
    const swapped = { ...drawing('1', '0'), links: [...drawing('1', '0').links].reverse().map((link, index) => ({ ...link, id: index === 0 ? 'a~b.eth' : 'a~b.eth@2' })) };
    expect(firstDifference(canonicalDrawing(drawing('0', '1')), canonicalDrawing(swapped))).toBeUndefined();
  });

  it('still names a moved terminal and an authored id that moved to another cable', () => {
    const moved = drawing('0', '1');
    moved.pins[0] = { ...moved.pins[0]!, x: 11 };
    expect(firstDifference(canonicalDrawing(drawing('0', '1')), canonicalDrawing(moved))).toMatch(/^\$\.pins/);
    const authored = drawing('0', '1');
    authored.links = authored.links.map((link, index) => ({ ...link, id: index === 0 ? 'up' : 'down' }));
    const exchanged = { ...authored, links: authored.links.map((link, index) => ({ ...link, id: index === 0 ? 'down' : 'up' })) };
    expect(firstDifference(canonicalDrawing(authored), canonicalDrawing(exchanged))).toBeDefined();
  });

  it('names a mesh bus by its class and members, not by the index of its first member', () => {
    const mesh = (id: string) => ({ items: [{ id, kind: 'mesh', class: 'sync', mesh: [['b~c', 'b', 'c'], ['a~b', 'a', 'b']] }], pins: [], links: [], canvas: {} });
    expect(canonicalDrawing(mesh(':mesh:0')).items[0]!.id).toBe('mesh sync a~b,b~c');
    expect(firstDifference(canonicalDrawing(mesh(':mesh:0')), canonicalDrawing(mesh(':mesh:4')))).toBeUndefined();
  });
});

describe('topologyKey', () => {
  const doc = { groups: { g: {}, h: {} }, nodes: { a: { group: 'g', ports: [{ name: 'x' }, { name: 'y' }] }, b: { group: 'h', ports: [] } },
    links: [{ from: { node: 'a' }, to: { node: 'b' } }, { id: 'l2', from: { node: 'b' }, to: { node: 'a' } }], peers: [['b', 'a']], primaryPath: ['l2'] };

  it('is the same for a reordering of groups, nodes, links and peers', () => {
    const reordered = { primaryPath: ['l2'], peers: [['a', 'b']], links: [...doc.links].reverse(), nodes: { b: doc.nodes.b, a: doc.nodes.a }, groups: { h: {}, g: {} } };
    expect(topologyKey(reordered)).toBe(topologyKey(doc));
  });

  it('keeps the port occurrence order, which names repeated ports', () => {
    const ports = { ...doc, nodes: { ...doc.nodes, a: { group: 'g', ports: [{ name: 'y' }, { name: 'x' }] } } };
    expect(topologyKey(ports)).not.toBe(topologyKey(doc));
  });
});

describe('checkSheet', () => {
  const sheet = 'nodes:\n  a: {}\n  b: {}\nlinks:\n  - [a, b]\n  - [b, a]\ngroups:\n  g: {}\n  h: {}\n';
  const laid = (drawing: object) => ({ saved: JSON.stringify(drawing), drawing });
  const fixed = { items: [], pins: [], links: [], canvas: { x: 0 } };

  it('prints repeat and the three reversals SAME for a sheet whose drawing ignores declaration order', async () => {
    const result = await checkSheet({ read: () => sheet, lay: () => laid(fixed), describe: String });
    expect(result).toEqual({ lines: [['repeat', 'SAME'], ['links', 'SAME'], ['nodes', 'SAME'], ['groups', 'SAME']], bad: 0 });
  });

  it('compares the repeat with the corpus run, byte for byte', async () => {
    const result = await checkSheet({ read: () => sheet, readWritten: () => ({ saved: JSON.stringify({ ...fixed, canvas: { x: 1 } }) }), lay: () => laid(fixed), describe: String });
    expect(result.lines[0]).toEqual(['repeat', '$.canvas.x: 1 != 0']);
    expect(result.bad).toBe(1);
  });

  it('prints the first difference of a reversal that moves the drawing, and counts a failed layout', async () => {
    const result = await checkSheet({ read: () => sheet, lay: (text) => {
      if (text.includes('  - [b, a]\n  - [a, b]')) return laid({ ...fixed, canvas: { x: 5 } });
      if (text.includes('  h: {}\n  g: {}')) throw new Error('refused');
      return laid(fixed);
    }, describe: (error) => `ERROR ${(error as Error).message}` });
    expect(result.lines).toEqual([['repeat', 'SAME'], ['links', '$.canvas.x: 0 != 5'], ['nodes', 'SAME'], ['groups', 'ERROR refused']]);
    expect(result.bad).toBe(2);
  });

  it('skips a block that cannot be reversed, with its reason, and reports an unreadable sheet as one written line', async () => {
    const one = await checkSheet({ read: () => 'nodes:\n  a: {}\nlinks:\n  - [a, a]\n  - [a, a]\n', lay: () => laid(fixed), describe: String });
    expect(one.lines.map(([kind, text]) => [kind, text.split(':')[0]])).toEqual([['repeat', 'SAME'], ['links', 'SAME'], ['nodes', 'SKIP reversed'], ['groups', 'SKIP reversed']]);
    const unreadable = await checkSheet({ read: () => { throw new Error('ENOENT'); }, lay: () => laid(fixed), describe: (error) => `ERROR ${(error as Error).message}` });
    expect(unreadable).toEqual({ lines: [['written', 'ERROR ENOENT']], bad: 1 });
  });

  it('reverses the migrated v3 document when the source reversal is another topology, says so, and compares with the same drawing', async () => {
    // A topology stand-in: the source names its ports in node order, as a v2 wildcard does; the migrated text names them outright.
    const topology = (text: string) => JSON.stringify(text.startsWith('v3') ? 'same' : text.indexOf('  a: {}') < text.indexOf('  b: {}') ? 'same' : 'other');
    const migrate = () => `v3\n${sheet}`;
    const seen: string[] = [];
    const result = await checkSheet({ read: () => sheet, lay: (text) => { seen.push(text.split('\n')[0]!); return laid(fixed); }, topology, migrate, describe: String });
    expect(result.lines[2]).toEqual(['nodes', 'SAME (reversed in the migrated v3 document: the reversal of the source changes the topology at $: "same" != "other")']);
    expect(result.lines[1]).toEqual(['links', 'SAME']);
    expect(seen).toContain('v3');
    expect(result.bad).toBe(0);
  });

  it('fails a reversal that changes the topology in the migrated document too, never skips it', async () => {
    const topology = (text: string) => JSON.stringify(text.indexOf('  a: {}') < text.indexOf('  b: {}') ? 'same' : 'other');
    const result = await checkSheet({ read: () => sheet, lay: () => laid(fixed), topology, migrate: () => sheet, describe: (error) => `ERROR ${(error as Error).message}` });
    expect(result.lines[2]).toEqual(['nodes', 'ERROR the reversal changes the topology in the migrated v3 document too: $: "same" != "other"']);
    expect(result.bad).toBe(1);
  });

  it('reverses the statements and rows of `placement` only on a sheet that has it, and keeps the order of an `above`', async () => {
    const related = sheet + 'placement:\n  - {sameRow: [a, b]}\n  - {above: [a, g], strength: preferred}\n';
    expect(parse(reversedPlacement(related)).placement).toEqual([{ above: ['a', 'g'], strength: 'preferred' }, { sameRow: ['b', 'a'] }]);
    expect(topologyKey(parse(reversedPlacement(related)))).toBe(topologyKey(parse(related)));
    expect(topologyKey(parse(related.replace('[a, g]', '[g, a]')))).not.toBe(topologyKey(parse(related)));
    const result = await checkSheet({ read: () => related, lay: (text) => laid(text.includes('[ b, a ]') || text.includes('sameRow: [b, a]') ? { ...fixed, canvas: { x: 7 } } : fixed), describe: String });
    expect(result.lines.at(-1)).toEqual(['placement', '$.canvas.x: 0 != 7']);
    const one = await checkSheet({ read: () => sheet + 'placement: [{above: [a, b]}]\n', lay: () => laid(fixed), describe: String });
    expect(one.lines.at(-1)).toEqual(['placement', expect.stringContaining('SKIP reversed: `placement:` has one statement')]);
  });
});
