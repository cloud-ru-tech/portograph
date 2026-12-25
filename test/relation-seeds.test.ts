import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { initialSlots, orderRows } from '../src/auto/grid/init.js';
import { arrange, GAP, newGeometry } from '../src/auto/grid/layout.js';
import { buildModel } from '../src/auto/grid/model.js';
import { seedSlots, type Seed } from '../src/auto/grid/relation-seeds.js';
import { orderForSearch } from '../src/auto/order.js';
import { autoLayout, makeNetwork, parse } from '../src/index.js';
import { requirePossible } from '../src/placement/compile.js';

/** The slots of each container by ID, the root as `''`, with an arrow for the axis: `>` rows along x, `v` columns. */
function seeded(text: string, { layers = 'flow', axis = 'relations' }: Partial<Seed> = {}) {
  const net = orderForSearch(makeNetwork(parse(text))), m = buildModel(net), { slots, axes } = seedSlots(m, net.relations!.statements, { layers, axis });
  return Object.fromEntries(m.containers.map((c, ci) => [c.group < 0 ? '' : m.ids[c.group]!, `${axes[ci] ? '>' : 'v'} ${slots[ci]!.map(row => row.map(l => m.ids[c.members[l]!]).join(' ')).join(' | ')}`]));
}
const flat = (ids: string, links: string, relations: string) => `nodes: {${ids.split(' ').map(id => `${id}: {}`).join(', ')}}\nlinks: [${links}]\nplacement: [${relations}]`;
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
  it('leave out a row that would contradict the order of what stands beside a frame, and count it', () => {
    // `a` and `b` stand at different heights in `g`, so `x` and `y` can both have a row with it. As one layer they cannot.
    const text = (order: string, flow = '') => `${flow}groups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, x: {}, y: {}}\nlinks: []\nplacement: [{sameRow: [a, x]}, {sameRow: [b, y]}, {above: [${order}]}]`;
    const left = (sheet: string, axis: Seed['axis'] = 'rows') => { const net = orderForSearch(makeNetwork(parse(sheet))); return seedSlots(buildModel(net), net.relations!.statements, { layers: 'flow', axis }).left; };
    for (const layers of ['flow', 'hub'] as const) {
      expect(seeded(text('x, y'), { axis: 'rows', layers })['']).toBe('> g x | y');
      expect(seeded(text('y, x'), { axis: 'rows', layers })['']).toBe('> y | g x');
      expect(seeded(text('x, y', 'sheet: {flow: BT}\n'), { layers })['']).toBe('> g x | y');
    }
    expect([left(text('x, y')), left(text('y, x')), left(text('x, g').replace('sameRow: [a, x]', 'sameRow: [a, b]'))]).toEqual([1, 1, 0]);
    // The order can also go over a member that stands in no row.
    expect(left(`groups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, x: {}, y: {}, z: {}}\nlinks: []\nplacement: [{sameRow: [a, x]}, {sameRow: [b, y]}, {above: [x, z]}, {above: [z, y]}]`)).toBe(1);
    // A row is no member: `g` is the first member and stands over the first row.
    const first = 'groups: {g: {}}\nnodes: {a: {group: g}, x: {}, y: {}}\nlinks: []\nplacement: [{above: [g, x]}, {sameRow: [x, y]}]';
    expect([left(first), seeded(first, { axis: 'rows' })['']]).toEqual([0, '> g | x y']);
    // Each container counts.
    expect(left(`groups: {g: {}, k: {}, h: {parent: k}}\nnodes: {a: {group: g}, b: {group: g}, x: {}, y: {}, c: {group: h}, d: {group: h}, u: {group: k}, v: {group: k}}\nlinks: []
placement: [{sameRow: [a, x]}, {sameRow: [b, y]}, {above: [x, y]}, {sameRow: [c, u]}, {sameRow: [d, v]}, {above: [u, v]}]`)).toBe(2);
    // Columns ask for no common height: `x` and `y` stand beside `g`.
    expect(seeded(text('x, y'))['']).toBe('v g | x | y');
    expect(left(text('x, y'), 'relations')).toBe(0);
  });
  it('keep the order and the rows in the layers of each possible sheet', () => {
    let seed = 11, sheets = 0, without = 0;
    const random = (n: number) => { seed = (seed * 48271) % 2147483647; return seed % n; };
    for (let round = 0; round < 800; round++) {
      const ids = ['a1', 'a2', 'b1', 'b2', 'x', 'y', 'z', 'w'], two = (from: string[]) => { const i = random(from.length); return [from[i]!, from[(i + 1 + random(from.length - 1)) % from.length]!]; };
      const relations = [...new Set(Array.from({ length: 2 + random(5) }, () => random(2) ? `{sameRow: [${ids[random(4)]}, ${ids[4 + random(4)]}]}` : `{above: [${two(random(2) ? ids.slice(4) : [...ids, 'a', 'b']).join(', ')}]}`))];
      let doc;
      try {
        doc = parse(`groups: {a: {}, b: {}}\nnodes: {${ids.map(id => `${id}: {${/\d/.test(id) ? `group: ${id[0]}` : ''}}`).join(', ')}}\nlinks: [${Array.from({ length: random(6) }, () => `[${two(ids).join(', ')}]`).join(', ')}]\nplacement: [${relations.join(', ')}]`);
        requirePossible(doc);
      } catch { continue; }
      const net = orderForSearch(makeNetwork(doc)), m = buildModel(net), { statements } = net.relations!;
      const { slots, left } = seedSlots(m, statements, { layers: random(2) ? 'flow' : 'hub', axis: 'rows' });
      const rowOf = new Map(m.containers.flatMap((c, ci) => slots[ci]!.flatMap((row, ri) => row.map(l => [m.ids[c.members[l]!]!, `${ci} ${ri}`.split(' ').map(Number)] as const))));
      sheets++; without += left;
      for (const { upper, lower } of statements.flatMap(s => s.pairs)) {
        const [a, b] = [rowOf.get(upper)!, rowOf.get(lower)!];
        if (a[0] === b[0]) expect(a[1], `${upper} above ${lower} in ${JSON.stringify(doc.placement)}`).toBeLessThan(b[1]!);
      }
    }
    expect(sheets).toBeGreaterThan(300);
    expect(without).toBeGreaterThan(10);
  });
  it('compare a longer chain of exchanges, and leave an ordinary start as it is', () => {
    // The first pass gives `d b c a`, the next one `b d c a`.
    expect(seeded(flat('a b c d', '[a, c], [b, d], [c, d]', '{sameRow: [a, b, c, d]}'), { axis: 'rows' })['']).toBe('> b d c a');
    const m = buildModel(makeNetwork(parse('nodes: {a: {}, b: {}, c: {}, d: {}}\nlinks: [[a, b], [a, c], [a, d], [b, d]]')));
    expect(initialSlots(m, 'hub', true, false)[0]!.map(row => row.map(l => m.ids[m.containers[0]!.members[l]!]))).toEqual([['a'], ['b', 'c', 'd']]);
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
  const nodes = (ids: string, links: string, relations: string) => seeded(flat(ids, links, relations))[''];
  it('put a member with links to two branches between them, and one with links to a single branch into its column', () => {
    expect(nodes('a b m x y z', '[a, m], [m, b], [a, x], [x, y], [b, z]', '{sameRow: [a, b]}')).toBe('v a x y | m | b z');
  });
  it('use the free column nearest to the links, and the emptier one on a tie', () => {
    // `m` has links to the first two only. `n1` and `n2` are pulled to the middle, so each side gets one of them.
    expect(nodes('a b c m n1 n2', '[a, m], [a, m], [a, m], [m, b], [n1, a], [n1, b], [n1, c], [n2, a], [n2, b], [n2, c]', '{sameRow: [a, b, c]}')!.split(' | ')).toEqual(['v a', 'm n2', 'b', 'n1', 'c']);
    // Three links weigh more than one.
    expect(nodes('a b c m', '[a, b], [a, b], [a, b], [b, c], [b, c], [b, c], [a, m], [m, c], [m, c], [m, c]', '{sameRow: [a, b, c]}')).toMatch(/a \| b \| m \| c|c \| m \| b \| a/);
  });
  /** Three links from each branch to the next keep them in this order. */
  const chain = (ids: string) => [...ids].slice(1).flatMap((id, i) => Array<string>(3).fill(`[${ids[i]}, ${id}]`)).join(', ');
  it('count each member of a free column for a tie, also one of a shorter row and one with a single column', () => {
    // First wave: `x` and `w` go under `d`, `y` under `e`. Then `m` is pulled to the middle and goes to the emptier side.
    expect(nodes('a b c d e x y w m', '[x, d], [y, e], [w, d], [x, m], [y, m], [b, c]', '{sameRow: [a, b, c]}, {sameRow: [d, e]}')).toBe('v a | w d x | b | e y m | c');
    // In one wave `m` comes first by name, but `z` has no choice and counts first.
    expect(nodes('a b c d e m z', `${chain('abc')}, [m, a], [m, c], [z, d]`, '{sameRow: [a, b, c]}, {sameRow: [d, e]}')).toBe('v c | d z | b | e m | a');
    // `f` and `g` stand in the two inner ones of four free columns. `m` is as near to the inner right one as to the outer one.
    expect(nodes('a b c d e f g m', `${chain('abcde')}, [m, c], [m, e]`, '{sameRow: [a, b, c, d, e]}, {sameRow: [f, g]}')).toBe('v a | b | f | c | g | d | m | e');
    // Equal loads: the left one.
    expect(nodes('a b c d e m', `${chain('abc')}, [m, a], [m, c]`, '{sameRow: [a, b, c]}, {sameRow: [d, e]}')).toBe('v a | d m | b | e | c');
  });
  it('put a member with links to two members of one column into that column', () => {
    expect(nodes('a b c d x', '[a, x], [c, x]', '{sameRow: [a, b]}, {sameRow: [c, d]}')).toBe('v a x c | b d');
  });
  it('compare the exact mean of the links', () => {
    // Two links to `a` at 0 and three to `c` at 4: the mean 2.4 is nearer to 3. The middle would be a tie for 1.
    expect(nodes('a b c m', `${chain('abc')}, [a, m], [a, m], [m, c], [m, c], [m, c]`, '{sameRow: [a, b, c]}')).toBe('v a | b | m | c');
  });
  it('join all rows that a later row meets', () => {
    expect(nodes('a b x y z', '', '{sameRow: [a, x]}, {sameRow: [b, y, z]}, {sameRow: [x, y]}')).toBe('v a | b | x | y | z');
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

describe('members that have links out of their frame', () => {
  /** Members `a`, `b` and `c` of a frame, and `x`, `y` and `z` outside, which stand in this order. */
  const frame = (links: string, { head = '', groups = 'g: {}', nodes = '', relations = '{above: [g, x]}' } = {}) =>
    `${head}groups: {${groups}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: g}, x: {}, y: {}, z: {}${nodes}}\nlinks: [${links}]\nplacement: [${relations}]`;
  const rows = (text: string) => seeded(text, { axis: 'rows' });
  it('stand in the order of the other ends', () => {
    expect(rows(frame('[a, z], [b, y], [c, x]'))).toEqual({ '': '> g | x y z', g: '> c b a' });
    expect(rows(frame('[a, y], [b, z], [c, x]'))).toEqual({ '': '> g | x y z', g: '> c a b' });
    // The direction of a link and the axis make no difference.
    expect(rows(frame('[z, a], [y, b], [x, c]', { relations: '{above: [x, g]}, {above: [y, g]}, {above: [z, g]}' })).g).toBe('> c b a');
    expect(seeded(frame('[a, z], [b, y], [c, x]', { head: 'sheet: {flow: LR}\n' }), { axis: 'rows' })).toEqual({ '': 'v g | x y z', g: 'v c b a' });
  });
  it('count each link, and a primary one more', () => {
    // The relations fix the order outside. The mean of `a` lies near `x`, or near `z`; `b` hangs on `y`, and `c` on the other side of it.
    const column = (links: string, head = '') => seeded(frame(links, { head: `sheet: {flow: LR}\n${head}`, relations: '{above: [x, y]}, {above: [y, z]}' }));
    expect(column('[a, x], [a, x], [a, x], [a, z], [b, y], [c, z]')).toEqual({ '': 'v g | x y z', g: 'v a b c' });
    expect(column('[a, x], [a, z], [a, z], [a, z], [b, y], [c, x]')).toEqual({ '': 'v g | x y z', g: 'v c b a' });
    expect(column('[a, x], [a, x], [a, x], {id: main, from: a, to: z}, [b, y], [c, x]').g).toBe('v c a b');
    expect(column('[a, x], [a, x], [a, x], {id: main, from: a, to: z}, [b, y], [c, x]', 'primaryPath: [main]\n').g).toBe('v c b a');
  });
  it('count the links inside the frame too', () => {
    // `a` and `b` hang on `r`, and only the link of `a` to the far right tells them apart. `c` has no link out and stays under `r`.
    const text = frame('[r, a], [r, b], [r, c], [a, z], [b, x]', { nodes: ', r: {group: g}' });
    expect(rows(text).g).toBe('> r | b c a');
  });
  it('keep their order without such a link, also beside a frame that has some', () => {
    const text = frame('[a, z], [b, y], [c, x], [d, e], [d, f]', { groups: 'g: {}, k: {}', nodes: ', d: {group: k}, e: {group: k}, f: {group: k}' });
    expect(rows(text)).toMatchObject({ g: '> c b a', k: '> d | e f' });
    // A link on the frame itself, or from a member to its own frame, says nothing about the members.
    expect(rows(frame('[g, x], [g, z], [a, b]')).g).toBe(rows(frame('[a, b]')).g);
    expect(rows(frame('[c, g], [a, x], [b, y]')).g).toBe('> a c b');
  });
  it('follow a frame that holds the other end, and take a member frame along', () => {
    // `x1` and `y1` stand in frames, and `a` itself in the frame `h` inside `g`.
    const text = `groups: {g: {}, h: {parent: g}, p: {}, q: {}}\nnodes: {a: {group: h}, a2: {group: h}, b: {group: g}, x1: {group: p}, y1: {group: q}, t: {}}
links: [[a, y1], [a2, x1], [b, x1], [b, x1], [t, p], [t, q]]\nplacement: [{above: [g, p]}, {above: [g, q]}, {above: [t, p]}]`;
    const all = rows(text), place = (id: string, row: string) => row.replace(/^> |\|/g, '').split(/ +/).indexOf(id);
    const order = all['']!, [first, second] = place('p', order) < place('q', order) ? ['b h', 'a2 a'] : ['h b', 'a a2'];
    expect([all.g, all.h]).toEqual([`> ${first}`, `> ${second}`]);
  });
  it('leave the links without a crossing on the sheet of the rule', () => {
    const text = readFileSync('goldens/synthetic/members-of-a-group-stand-in-the-order-of-their-links-out.yaml', 'utf8');
    expect(rows(text).rack).toBe('> trunk | module-2 module-4 module-1 module-3');
    const { recommended, alternatives } = autoLayout(parse(text), { fast: true });
    const own = [recommended, ...alternatives].flatMap(c => [c, ...c.alsoFoundBy ?? []].some(q => q.strategy === 'relations') ? [c.metrics.crossings] : []);
    expect(own.length).toBeGreaterThan(0);
    expect(own.every(n => n === 0)).toBe(true);
  });
  /** Nodes with their group after a slash, or none. */
  const small = (nodes: string, links: string, relation: string, groups = 'g: {}', head = '') =>
    `${head}groups: {${groups}}\nnodes: {${nodes.split(' ').map(n => n.split('/')).map(([id, g]) => `${id}: {${g ? `group: ${g}` : ''}}`).join(', ')}}\nlinks: [${links}]\nplacement: [${relation}]`;
  it('are sorted by their links out before the exchanges in a row', () => {
    // The link out pulls `a` to the middle and the link inside pulls `d` there. The tie goes to `a`. An exchange alone gains nothing and leaves `d a`.
    expect(seeded(small('a/g d/g e/g x', '[d, e], [a, x]', '{above: [a, x]}'), { layers: 'hub', axis: 'rows' })).toEqual({ '': '> g | x', g: '> a d | e' });
  });
  it('divide by the weight of a link out', () => {
    // `y` is over the middle, left of the place of `b`, which has no link out. Without the weight in the sum the mean of `a` lies far to the right.
    expect(rows(small('a/g b/g y', '[y, a], {from: b, to: {group: g}}', '{above: [a, y]}'))).toEqual({ '': '> y | g', g: '> a b' });
  });
  it('have the weighted mean of their links out as their place', () => {
    // Three links to the left edge and one to the right edge give 0.25, before the 0.4 of the other member. The plain mean is 0.5.
    const c = buildModel(makeNetwork(parse('nodes: {a: {}, b: {}}\nlinks: []'))).containers[0]!, rows = [[1, 0]];
    orderRows(c, rows, [[{ at: 0, w: 3 }, { at: 1, w: 1 }], [{ at: 0.4, w: 1 }]]);
    expect(rows).toEqual([[0, 1]]);
  });
  it('count a link out as much as one inside', () => {
    // Each time one link inside and one link out pull two members. With twice or half the weight of the link out they change places.
    expect(rows(small('a/g b/g c/g d/g z', '[c, b], [d, z]', '{above: [a, b]}'))).toEqual({ '': '> g | z', g: '> a c d | b' });
    expect(rows(small('a/g b/g c/g d/g x', '[x, c], [d, a]', '{above: [b, a]}'))).toEqual({ '': '> x | g', g: '> b c d | a' });
  });
  it('are ordered in the outer frames first, and each frame sees the new order of the ones before it', () => {
    // Each frame can follow the other one. The order of the frames decides which one stays, so this fixes it: `h` follows `g` here.
    expect(seeded(small('a/h b/h c/g d/g', '[b, c], [d, a]', '{above: [a, c]}', 'g: {}, h: {}'), { layers: 'hub' })).toEqual({ '': '> g | h', g: '> c d', h: '> b a' });
    // Here `h` stands in `g`. It gets its place beside `d` before its own members get theirs.
    expect(seeded(small('a/h b/h d/g x y', '[a, x], [b, y], [x, d], [x, a]', '{above: [a, y]}', 'g: {}, h: {parent: g}'), { layers: 'hub', axis: 'rows' })).toEqual({ '': '> g | x y', g: '> d h', h: '> a b' });
  });
  it('keep their order in a frame with no link out, and do not count a link inside it or to a frame around it', () => {
    const hub = { layers: 'hub', axis: 'relations' } as const;
    expect(seeded(small('a/g b/g c/g d/h e/g', '[b, e], [d, a], [a, b]', '{sameRow: [a, c, d]}, {above: [e, b]}', 'g: {}, h: {parent: g}'), hub)).toEqual({ '': '> g', g: 'v a e b | h | c', h: '> d' });
    const LR = 'sheet: {flow: LR}\n';
    expect(seeded(small('a/g b/g c/g', '[c, b], [b, a]', '{above: [a, b]}', 'g: {}', LR), { layers: 'hub' }).g).toBe('v b | a c');
    expect(seeded(small('a/h c/h d/h', '{from: c, to: {group: g}}, [d, a]', '{above: [a, d]}', 'g: {}, h: {parent: g}', LR), { layers: 'hub' }).h).toBe('v a c | d');
  });
  it('keep peers together, except where the relations order a column between them', () => {
    expect(rows(frame('[a, x], [a, x], [b, z], [b, z], [c, y], [c, y]', { head: 'peers: [[a, b]]\n' })).g).toMatch(/a b|b a/);
    expect(seeded(frame('[a, z], [b, y], [c, x]', { head: 'sheet: {flow: LR}\n', relations: '{above: [a, b]}' }), { axis: 'rows' }).g).toBe('v c a b');
    expect(seeded(frame('[a, x], [b, y], [c, z]', { head: 'sheet: {flow: LR}\npeers: [[a, b]]\n', relations: '{above: [a, c]}, {above: [c, b]}' }), { axis: 'rows' }).g).toBe('v a c b');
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
