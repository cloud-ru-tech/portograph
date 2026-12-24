import { describe, expect, it } from 'vitest';
import { arrange, GAP, newGeometry } from '../src/auto/grid/layout.js';
import { buildModel } from '../src/auto/grid/model.js';
import { seedSlots, type Seed } from '../src/auto/grid/relation-seeds.js';
import { orderForSearch } from '../src/auto/order.js';
import { makeNetwork, parse } from '../src/index.js';

/** The slots of each container by ID, the root as `''`, with an arrow for the axis: `>` rows along x, `v` columns. */
function seeded(text: string, { layers = 'flow', axis = 'relations' }: Partial<Seed> = {}) {
  const net = orderForSearch(makeNetwork(parse(text))), m = buildModel(net), { slots, axes } = seedSlots(m, net.relations!.statements, { layers, axis });
  return Object.fromEntries(m.containers.map((c, ci) => [c.group < 0 ? '' : m.ids[c.group]!, `${axes[ci] ? '>' : 'v'} ${slots[ci]!.map(row => row.map(l => m.ids[c.members[l]!]).join(' ')).join(' | ')}`]));
}
/** Two sites; `p` stands over all of its site, and `s1`, `s2` have links to both. */
const sites = (head = '', relations = '{sameRow: [p, q]}, {above: [p, west]}, {above: [q, east]}') => `${head}groups: {west: {}, east: {}}
nodes: {p: {group: west}, r: {group: west}, m: {group: west}, q: {group: east}, t: {group: east}, u: {group: east}, s1: {}, s2: {}, w1: {}, e1: {}}
links: [[r, p], [r, m], [t, q], [t, u], [r, s1], [t, s1], [m, s2], [u, s2], [r, w1], [t, e1], [r, t]]
placement: [${relations}]\n`;

describe('the axis of a container', () => {
  it('is columns where a row crosses its members, and rows elsewhere', () => {
    expect(seeded(sites())).toEqual({ '': 'v east e1 | s1 s2 | west w1', west: '> p | r | m', east: '> q | t | u' });
  });
  it('is one for the whole sheet in the starts for rows and for columns', () => {
    expect(Object.values(seeded(sites(), { axis: 'rows' })).map(s => s[0])).toEqual(['>', '>', '>']);
    expect(Object.values(seeded(sites(), { axis: 'columns' })).map(s => s[0])).toEqual(['v', 'v', 'v']);
    expect(seeded(sites('', '{above: [p, west]}'))['']![0]).toBe('>');
  });
  it('comes from an authored flow in each start', () => {
    for (const axis of ['rows', 'relations', 'columns'] as const) for (const [flow, sign] of [['TB', '>'], ['BT', '>'], ['LR', 'v'], ['RL', 'v']] as const)
      expect(Object.values(seeded(sites(`sheet: {flow: ${flow}}\n`), { axis })).map(s => s[0])).toEqual([sign, sign, sign]);
    // Columns of a flow are its layers, also where a row crosses them.
    expect(seeded('sheet: {flow: LR}\nnodes: {a: {}, m: {}, b: {}, x: {}}\nlinks: [[a, m], [m, b], [b, x]]\nplacement: [{sameRow: [a, b]}]')['']).toBe('v a | m | b | x');
    expect(seeded('sheet: {flow: LR}\nnodes: {a: {}, m: {}, b: {}, x: {}}\nlinks: [[a, m], [m, b], [a, x]]\nplacement: [{sameRow: [a, b]}]')['']).toBe('v a | m x | b');
  });
});

describe('rows that read the relations', () => {
  it('put a member over the hub that it stands above, and the other neighbours under it', () => {
    expect(seeded(sites(), { layers: 'hub' })).toMatchObject({ west: '> p | r | m', east: '> q | t | u' });
  });
  it('turn a link that a relation opposes, and keep the others', () => {
    const chain = (relation: string, flow = '') => seeded(`${flow}nodes: {a: {}, b: {}, c: {}, d: {}}\nlinks: [[a, b], [b, c], [c, d]]\nplacement: [${relation}]`);
    expect(chain('{above: [a, d]}')['']).toBe('> a | b | c | d');
    expect(chain('{above: [d, c]}')['']).toBe('> a | b d | c');
    expect(chain('{above: [d, c]}', 'sheet: {flow: BT}\n')['']).toBe('> d | c | b | a');
    expect(chain('{above: [d, a]}')['']).toBe('> b | c | d | a');
  });
  it('count a relation without a link, also of a member without links', () => {
    expect(seeded('nodes: {a: {}, b: {}, x: {}, y: {}}\nlinks: [[a, b]]\nplacement: [{above: [x, a]}, {above: [b, y]}]')['']).toBe('> x | a | b | y');
  });
  it('put the members of a row, or the frames that hold them, on one layer', () => {
    const text = 'groups: {g: {}}\nnodes: {a: {}, b: {}, c: {}, d: {group: g}}\nlinks: [[a, b], [b, c], [a, d]]\nplacement: [{sameRow: [c, d]}, {above: [b, d]}]';
    expect(seeded(text, { axis: 'rows' })['']).toBe('> a | b | g c');
    // Also when no link joins them.
    expect(seeded('nodes: {a: {}, x: {}, y: {}, b: {}}\nlinks: [[a, x], [y, b]]\nplacement: [{sameRow: [a, b]}]', { axis: 'rows' })['']).toBe('> y | a b x');
  });
  it('settle a chain of relations that comes in the wrong order', () => {
    expect(seeded('nodes: {b: {}, c: {}, d: {}, h: {}}\nlinks: [[h, b], [h, c], [h, d]]\nplacement: [{above: [b, c]}, {above: [d, b]}]', { layers: 'hub' })['']).toBe('> h | d | b | c');
  });
  it('put linked members of a row next to each other, but keep peers together', () => {
    const row = (head: string, links: string) => seeded(`${head}nodes: {a: {}, b: {}, c: {}, d: {}}\nlinks: [${links}]\nplacement: [{sameRow: [a, b, c, d]}]`, { axis: 'rows' })[''];
    expect(row('', '[a, d], [d, b], [b, c]')).toMatch(/^> (a d b c|c b d a)$/);
    expect(row('peers: [[a, b]]\n', '[a, d], [d, b], [b, c]')).toMatch(/a b|b a/);
  });
  it('wrap by the sizes of the frames', () => {
    const wide = ['e', 'f', 'g', 'h'], text = `groups: {${wide.map(g => `${g}: {}`).join(', ')}}
nodes: {${wide.flatMap(g => [1, 2, 3].map(i => `${g}${i}: {group: ${g}}`)).join(', ')}, top: {}}
links: [${wide.map(g => `[top, ${g}1]`).join(', ')}]
placement: [${wide.map(g => `{sameRow: [${g}1, ${g}2, ${g}3]}`).join(', ')}]`;
    expect(seeded(text, { axis: 'rows' })['']!.split(' | ').map(row => row.split(' ').length)).toEqual([2, 2, 2]);
  });
});

describe('columns of a container that a row crosses', () => {
  const nodes = (ids: string, links: string, relations: string) => seeded(`nodes: {${ids.split(' ').map(id => `${id}: {}`).join(', ')}}\nlinks: [${links}]\nplacement: [${relations}]`)[''];
  it('put a member with links to two branches between them, and one with links to a single branch into its column', () => {
    expect(nodes('a b m x y z', '[a, m], [m, b], [a, x], [x, y], [b, z]', '{sameRow: [a, b]}')).toBe('v a x y | m | b z');
  });
  it('use the free column nearest to the links, and the emptier one on a tie', () => {
    // `m` has links to the first two only. `n1` and `n2` are pulled to the middle, so each side gets one of them.
    expect(nodes('a b c m n1 n2', '[a, m], [a, m], [a, m], [m, b], [n1, a], [n1, b], [n1, c], [n2, a], [n2, b], [n2, c]', '{sameRow: [a, b, c]}')!.split(' | ')).toEqual(['v a', 'm n2', 'b', 'n1', 'c']);
    // Three links weigh more than one.
    expect(nodes('a b c m', '[a, b], [a, b], [a, b], [b, c], [b, c], [b, c], [a, m], [m, c], [m, c], [m, c]', '{sameRow: [a, b, c]}')).toMatch(/a \| b \| m \| c|c \| m \| b \| a/);
  });
  it('keep a second row of the same branches in the same columns, and a shorter row on the middle', () => {
    expect(nodes('a b c d m', '[a, m], [b, m], [a, c], [b, d]', '{sameRow: [a, b]}, {sameRow: [c, d]}')).toBe('v a c | m | b d');
    expect(nodes('a b c x y', '[a, x], [b, x], [b, y], [c, y]', '{sameRow: [a, b, c]}, {sameRow: [x, y]}')).toBe('v a | x | b | y | c');
  });
  it('put branches with links to each other next to each other', () => {
    expect(nodes('a b c d', '[a, d], [d, b], [b, c]', '{sameRow: [a, b, c, d]}')).toMatch(/^v (a \| d \| b \| c|c \| b \| d \| a)$/);
  });
  it('put linked members of a column next to each other', () => {
    expect(nodes('a x y z b', '[a, z], [z, x], [x, y]', '{sameRow: [a, b]}')).toMatch(/a z x y|y x z a/);
  });
  it('join rows that share a branch, and place a member without a link', () => {
    expect(nodes('a b c x y lone', '[a, x], [b, x], [b, y], [c, y]', '{sameRow: [a, b]}, {sameRow: [b, c]}')).toBe('v a | lone x | b | y | c');
  });
  it('follow the order of the relations from top to bottom', () => {
    expect(nodes('a b m n', '[a, m], [m, b], [a, n], [n, b]', '{sameRow: [a, b]}, {above: [n, m]}')).toBe('v a | n m | b');
    expect(nodes('a b m n', '[a, m], [m, b], [a, n], [n, b]', '{sameRow: [a, b]}, {above: [m, n]}')).toBe('v a | m n | b');
  });
  it('wrap a column that is too long', () => {
    const many = Array.from({ length: 12 }, (_, i) => `m${i}`);
    const columns = nodes(['a', 'b', ...many].join(' '), many.map(m => `[a, ${m}], [${m}, b]`).join(', '), '{sameRow: [a, b]}')!.split(' | ');
    expect(columns.length).toBeGreaterThan(3);
    expect([columns[0], columns.at(-1)]).toEqual(['v a', 'b']);
  });
});

it('gives each side along x its own room, and keeps the margins without one', () => {
  const net = makeNetwork(parse('nodes: {a: {}, b: {}, c: {}}\nlinks: [[a, b], [a, c]]')), m = buildModel(net), g = newGeometry(m), w = (i: number) => m.w[i]!;
  const none = { left: [0, 0, 0], right: [0, 0, 0] };
  const row = arrange(m, 0, [[0, 1]], true, g, { left: [5, 7, 0], right: [11, 3, 0] });
  expect(row.cx.slice(0, 2)).toEqual([5 + w(0) / 2, 5 + w(0) + 11 + GAP + 7 + w(1) / 2]);
  expect(row.cw).toBe(5 + w(0) + 11 + GAP + 7 + w(1) + 3);
  const column = arrange(m, 0, [[0, 1], [2]], false, g, { left: [5, 7, 2], right: [11, 3, 0] });
  const plain = arrange(m, 0, [[0, 1], [2]], false, g, none);
  expect(column.cx[0]).toBe(7 + Math.max(w(0), w(1)) / 2);
  expect(column.cw - plain.cw).toBe(7 + 11 + 2);
  expect(column.cy).toEqual(arrange(m, 0, [[0, 1], [2]], false, g).cy);
});
