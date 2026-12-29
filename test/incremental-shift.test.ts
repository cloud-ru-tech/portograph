// The ruling of a short shift: a node that the edit does not change moves a very short way when this saves a changed node a long one.
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { autoLayout, linkIds, parseTopology, saveAutoLayout, stringifyInput, type InputDocument } from '../src/index.js';
import { makeNetwork } from '../src/auto/index.js';
import { noWorse } from '../src/auto/incremental/gain.js';
import { levelOne } from '../src/auto/incremental/index.js';
import { matchPrevious } from '../src/auto/incremental/match.js';
import type { Drawn } from '../src/auto/incremental/propose.js';
import { shortShift } from '../src/auto/incremental/relax.js';
import { orderForSearch } from '../src/auto/order.js';
import type { Drawing } from '../src/auto/types.js';
import { edited } from '../scripts/edit-lib.mjs';

const doc = (text: string) => parseTopology('portograph: 3\n' + text), UNIT = 60;
/** The node or frame `id` with its ports at another place. */
function moved(d: Drawing, id: string, x: number, y = 0): Drawing {
  const by = <T extends { x: number; y: number }>(r: T): T => ({ ...r, x: r.x + x, y: r.y + y });
  return { ...d, items: d.items.map(b => b.id === id ? by(b) : b), pins: d.pins.map(p => p.owner === id ? by(p) : p) };
}

describe('the limits of a short shift', () => {
  // The edit puts c in a group. a, b and the frames g and h stay as the author wrote them.
  const text = (c: string) => `groups: {g: {}, h: {}}\nnodes: {a: {group: g, ports: [p]}, b: {group: g}, c: {${c}}, d: {group: h}}\nlinks: [[a.p, b], [b, c], [c, d]]`;
  const before = doc(text('')), old = autoLayout(before).recommended.drawing, match = matchPrevious(makeNetwork(doc(text('group: h'))), old);
  const far = moved(old, 'c', 300), short = (next: Drawing) => shortShift(match, far, next, UNIT);
  it('let an unchanged node move by half a size unit with its ports', () => {
    expect(short(moved(old, 'a', 30))).toBe(true);
    expect(short(moved(old, 'a', 18, 24))).toBe(true);
    expect(short(moved(old, 'a', 31))).toBe(false);
    expect(short(moved(old, 'a', 24, 24))).toBe(false);
  });
  it('need a way of the changed node that is shorter by a size unit', () => {
    expect(short(moved(moved(old, 'c', 240), 'a', 10))).toBe(true);
    expect(short(moved(moved(old, 'c', 241), 'a', 10))).toBe(false);
  });
  it('leave a linked port at its side and place on the node', () => {
    const near = moved(old, 'a', 10), pin = (change: (p: Drawing['pins'][number]) => object) => ({ ...near, pins: near.pins.map(p => p.id === 'a.p' ? { ...p, ...change(p) } : p) });
    expect(near.pins.find(p => p.id === 'a.p')!.active).toBe(true);
    expect(short(pin(p => ({ y: p.y + 3 })))).toBe(false);
    expect(short(pin(p => ({ side: p.side === 'N' ? 'S' : 'N' })))).toBe(false);
  });
  it('leave each unchanged frame round its old box', () => {
    const frame = (change: (b: Drawing['items'][number]) => object) => ({ ...old, items: old.items.map(b => b.id === 'g' ? { ...b, ...change(b) } : b) });
    expect(short(frame(b => ({ w: b.w + 20 })))).toBe(true);
    expect(short(frame(b => ({ x: b.x + 5 })))).toBe(false);
  });
});

describe('a short shift that makes the drawing worse to read', () => {
  const old = autoLayout(doc('nodes: {a: {}, b: {}, c: {}, d: {}}\nlinks: [[a, b], [c, d]]')).recommended.drawing;
  /** Four nodes in two rows and two columns, and the two links with these points. Each point between the ends is a bend. */
  const sheet = (one: number[][], two: number[][], c = [0, 200]): Drawn => {
    const at: Record<string, number[]> = { a: [0, 0], b: [300, 0], c, d: [300, 200] }, points = (list: number[][]) => list.map(([x, y]) => ({ x: x!, y: y! }));
    const drawing: Drawing = { ...old, items: old.items.map(b => ({ ...b, x: at[b.id]![0]! - b.w / 2, y: at[b.id]![1]! - b.h / 2 })), links: old.links.map((w, i) => ({ ...w, points: points([one, two][i]!) })) };
    return { drawing, metrics: { bends: one.length + two.length - 4 }, astray: 0 } as unknown as Drawn;
  };
  const plain = sheet([[50, 0], [250, 0]], [[50, 200], [250, 200]]);
  it.each([
    ['nothing', plain, true],
    ['a crossing', sheet([[50, 0], [250, 200]], [[50, 200], [250, 0]]), false],
    ['a bend', sheet([[50, 0], [150, 10], [250, 0]], [[50, 200], [250, 200]]), false],
    ['a node out of its row and column', sheet([[50, 0], [250, 0]], [[50, 200], [250, 200]], [20, 220]), false],
    ['a new object out of line', { ...plain, astray: 1 }, false],
  ])('is no result: %s', (_name, next, right) => { expect(noWorse(plain, next, UNIT)).toBe(right); });
  it('is no result: a clear detour', () => {
    const bent = sheet([[50, 0], [150, 10], [250, 0]], [[50, 200], [250, 200]]), round = sheet([[50, 0], [150, 90], [250, 0]], [[50, 200], [250, 200]]);
    expect(noWorse(bent, round, UNIT)).toBe(false);
    expect(noWorse(round, bent, UNIT)).toBe(true);
  });
});

it('keeps a new duo near its old place when an unchanged node moves a very short way for it', () => {
  // 0.8.2 moved the duo by 546 and 390 px to the free room, and w-1 by 185 px, with 17 crossings.
  const path = 'goldens/synthetic/a-feeding-chain-moves-over-its-wrapped-block.yaml', d = parseTopology(readFileSync(path, 'utf8')), old = autoLayout(d).recommended.drawing;
  const next: InputDocument = parseTopology(stringifyInput(edited(d, 'add-duo', path, linkIds(d), old)!.doc)), { incremental: report } = autoLayout(next, { previous: saveAutoLayout(d, old), incremental: true });
  const way = (id: string) => report!.movedNodes.find(n => n.id === id)?.distance;
  expect(report!.level).toBe(2);
  expect(report!.gain).toBeUndefined();
  expect(report!.movedNodes.map(n => n.id).sort()).toEqual(['w-18', 'w-5', 'w-hub']);
  expect(way('w-5')).toBeLessThan(10);
  expect(way('w-18')).toBeLessThan(250);
  expect(report!.crossings.after).toBeLessThan(17);
});

it('moves no unchanged node when a frame leaves its row for it', () => {
  // The shift of top breaks the rows of g with wall and of h with top: five objects out of line in place of three.
  const text = (a: string) => `groups: {g: {label: ""}, h: {label: ""}}\nnodes: {a: {${a}}, m: {group: g}, f: {group: g}, top: {}, wall: {}, x: {group: h}}\nlinks: []\nplacement: [{above: [a, m]}]`;
  const before = doc(text('')), old = structuredClone(autoLayout(before).recommended.drawing), next = doc(text('group: g'));
  const at: Record<string, [number, number, number?, number?]> = { g: [86, 0, 172, 128], h: [300, -94, 112, 96], a: [-125, -68], m: [40, 0], f: [110, -28], top: [80, -94], wall: [-38, 0], x: [300, -94] };
  for (const b of old.items) {
    const [x, y, w = b.w, h = b.h] = at[b.id]!, was = { x: b.x + b.w / 2, y: b.y + b.h / 2 };
    b.titleBox.x += x - was.x; b.titleBox.y += y - was.y;
    Object.assign(b, { x: x - w / 2, y: y - h / 2, w, h });
    if (b.kind === 'group') b.titleBox.y = b.y + 6;
  }
  old.canvas = { x: -400, y: -200, w: 1000, h: 650 };
  const contents = { now: new Map<string, string>(), was: new Map<string, string>() }, first = levelOne(orderForSearch(makeNetwork(next)), old, contents)!;
  const { recommended: { drawing }, incremental: report } = autoLayout(next, { previous: saveAutoLayout(before, old), incremental: true });
  expect(report).toMatchObject({ level: 1, movedNodes: [{ id: 'a' }] });
  expect(drawing).toEqual(first);
});
