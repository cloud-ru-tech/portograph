import { readFileSync } from 'node:fs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FabricTrial } from '../src/auto/fabric.js';
import { makeNetwork } from '../src/auto/network.js';
import { routeProposal } from '../src/auto/route-proposal.js';
import { searchFamily } from '../src/auto/search.js';
import type { Drawing, Scene } from '../src/auto/types.js';
import { parse, type InputDocument } from '../src/index.js';
import { draw, type Box, type Seat } from './placement-scene.js';

/** Counted routers and replaced placements: a refusal before routing shows in the calls only. */
const spy = vi.hoisted(() => ({
  direct: 0, tracks: 0, angular: 0,
  /** Scenes that went to a router, in order. */
  sent: [] as unknown[],
  /** When set: what `placeScene` gives for its n-th call. */
  place: undefined as undefined | ((call: number, outward: boolean) => unknown),
  placed: 0,
  channel: undefined as unknown,
  spread: undefined as undefined | ((scale: number) => unknown),
  /** Scenes that no router can route. */
  blocked: undefined as unknown,
  fabric: undefined as undefined | unknown[],
  hubs: undefined as undefined | unknown[],
}));
type Fn = (...args: unknown[]) => unknown;
const counted = vi.hoisted(() => (name: 'direct' | 'tracks' | 'angular', real: Fn): Fn => (net, scene, ...rest) => {
  spy[name]++;
  spy.sent.push(scene);
  return scene === spy.blocked ? undefined : real(net, scene, ...rest);
});
vi.mock('../src/auto/direct.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, directCables: counted('direct', real.directCables!), openChannel: (...args: unknown[]) => spy.channel ?? real.openChannel!(...args) };
});
vi.mock('../src/auto/route.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, routeCables: counted('tracks', real.routeCables!) };
});
vi.mock('../src/auto/angular.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, angularCables: counted('angular', real.angularCables!), spread: (scene: unknown, scale: number) => spy.spread ? spy.spread(scale) : real.spread!(scene, scale) };
});
vi.mock('../src/auto/place.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, placeScene: (...args: unknown[]) => spy.place ? structuredClone(spy.place(spy.placed++, !!args[3])) : real.placeScene!(...args) };
});
vi.mock('../src/auto/fabric.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, fabricTrials: (...args: unknown[]) => spy.fabric ?? real.fabricTrials!(...args) };
});
vi.mock('../src/auto/shared-hubs.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, sharedHubTrials: (...args: unknown[]) => spy.hubs ?? real.sharedHubTrials!(...args) };
});
beforeEach(() => Object.assign(spy, { direct: 0, tracks: 0, angular: 0, sent: [], place: undefined, placed: 0, channel: undefined, spread: undefined, blocked: undefined, fabric: undefined, hubs: undefined }));
const calls = () => [spy.direct, spy.tracks, spy.angular];

/** `a` has an idle terminal on its south face, and `b` stands to the right, `gap` px under the outer edge of that terminal. */
const idle = parse('nodes: {a: {ports: [idle]}, b: {}, c: {}}\nlinks: [[a, c]]\nplacement: [{above: [a, b]}]');
function south(gap: number, shift = 0, turned = false): Drawing {
  const seats: Record<string, Seat> = { 'a.idle': turned ? ['S', 24 + shift, true] : ['S', 24 + shift], 'a:0:from': ['S', 74 + shift], 'c:0:to': ['N', 74 + shift] };
  const boxes = (y: number): Record<string, Box> => ({ a: [shift, 0, 100, 100], b: [300 + shift, y], c: [30 + shift, 300] });
  const t = draw(idle, boxes(0), seats).pins.find(p => p.id === 'a.idle')!;
  return draw(idle, boxes(t.y + t.h + gap), seats);
}
const scene = ({ items, pins }: Drawing): Scene => ({ items, pins });
const text = (gap: string) => `PLACEMENT_VIOLATION: $.placement[0] above [a, b] failed. Gap ${gap} at the south port of a (a.idle).`;
const without = ({ placement: _placement, ...doc }: InputDocument): InputDocument => doc;
const preferred = (doc: InputDocument): InputDocument => ({ ...doc, placement: doc.placement!.map(r => ({ ...r, strength: 'preferred' as const })) });

/** A ring of 64 nodes: a fast search has 4 proposals in the general family and 8 in the established one, which has 6 upright starts. */
const names = Array.from({ length: 64 }, (_, i) => 'n' + i);
const ring = parse(`nodes: {${names.map(n => `${n}: ${n === 'n0' ? '{ports: [idle]}' : '{}'}`).join(', ')}}
links: [${names.map((n, i) => `[${n}, ${names[(i + 1) % 64]}]`).join(', ')}]
placement: [{above: [n0, n1]}]`);
/** All nodes of the ring on one line: the requirement fails, and `shift` makes another scene of it. */
function line(shift: number): Scene {
  const at = (id: string) => names.indexOf(id) * 200 + shift;
  return scene(draw(ring, Object.fromEntries(names.map(n => [n, [at(n), 0] as Box])),
    Object.fromEntries(makeNetwork(ring).pins.map(p => [p.id, ['N', at(p.owner) + 20] as Seat]))));
}

describe('an ordinary placement that misses a requirement', () => {
  it.each(['established', 'general'] as const)('never reaches a router in the %s family, and is refused once for equal scenes', family => {
    for (const fast of [true, false]) {
      Object.assign(spy, { fabric: [], hubs: [], placed: 0, place: () => scene(south(-1)) });
      const { candidates, refused, routes, placement } = searchFamily({ net: makeNetwork(idle), family, fast });
      expect(spy.placed).toBeGreaterThan(2);
      expect(calls()).toEqual([0, 0, 0]);
      expect(candidates).toEqual([]);
      expect(refused).toEqual([{ engine: family === 'general' ? 'general' : 'free', variant: 0, stage: 'place', errors: [text('−1 px')] }]);
      expect(routes).toBe(0);
      expect(placement).toEqual({ tried: 1, refused: 1, routed: 0, held: [0] });
    }
  });

  it('gives every missed requirement in the one refusal', () => {
    const both = parse('nodes: {a: {}, b: {}, c: {}}\nplacement: [{above: [a, b]}, {above: [a, c]}]');
    Object.assign(spy, { fabric: [], hubs: [], place: () => scene(draw(both, { a: [0, 90], b: [100, 0], c: [200, 0] }, {})) });
    const { refused } = searchFamily({ net: makeNetwork(both), family: 'established', fast: true });
    expect(refused.map(r => r.errors)).toEqual([[expect.stringContaining('above [a, b] failed'), expect.stringContaining('above [a, c] failed')]]);
  });

  it('uses one proposal of the fast limit, also across the outward pass', () => {
    const net = makeNetwork(ring), run = (family: 'established' | 'general', fast: boolean) => {
      Object.assign(spy, { fabric: [], hubs: [], placed: 0, place: (call: number) => line(call) });
      return searchFamily({ net, family, fast });
    };
    const established = run('established', true), general = run('general', true), full = run('established', false);
    const orientations = (r: typeof full) => r.refused.map(x => x.portOrientation ?? 'upright');
    expect(orientations(established)).toEqual([...Array(6).fill('upright'), 'outward', 'outward']);
    expect(orientations(general)).toEqual(Array(4).fill('upright'));
    expect(orientations(full)).toEqual([...Array(6).fill('upright'), ...Array(6).fill('outward')]);
    for (const { placement, routes, refused } of [established, general, full])
      expect([placement, routes]).toEqual([{ tried: refused.length, refused: refused.length, routed: 0, held: [0] }, 0]);
    expect(calls()).toEqual([0, 0, 0]);
  });

  it('shares the limit with the routed proposals', () => {
    Object.assign(spy, { fabric: [], hubs: [], place: (call: number, outward: boolean) => scene(south(call % 2 ? 0 : -1, call * 10, outward)) });
    const { routes, refused, placement } = searchFamily({ net: makeNetwork(idle), family: 'general', fast: true });
    const early = refused.filter(r => r.stage === 'place');
    expect(early.length).toBeGreaterThan(0);
    expect(routes).toBeGreaterThan(0);
    expect(placement).toEqual({ tried: routes + early.length, refused: early.length, routed: routes, held: [routes] });
    expect(routes + early.length).toBeLessThanOrEqual(8);
    expect(new Set(spy.sent.map(s => (s as Scene).items[0]!.x / 10 % 2))).toEqual(new Set([1]));
  });

  it('names the strategy and the port orientation of the start', () => {
    Object.assign(spy, { place: (call: number, outward: boolean) => scene(south(-1, call, outward)) });
    const { refused } = searchFamily({ net: makeNetwork(idle), family: 'established', fast: false, landscape: true });
    expect(refused.map(r => [r.engine, r.variant, r.strategy, r.portOrientation])).toEqual([
      ...[160, 161, 162, 163].map(v => ['grid', v, 'landscape', undefined]), ...[160, 161, 162, 163].map(v => ['grid', v, 'landscape', 'outward']),
    ]);
  });

  it.each(['established', 'general'] as const)('is routed as usual for a preference in the %s family', family => {
    const count = (doc: InputDocument) => {
      Object.assign(spy, { fabric: [], hubs: [], direct: 0, tracks: 0, angular: 0, placed: 0, place: (call: number, outward: boolean) => scene(south(-1, call, outward)) });
      const { routes } = searchFamily({ net: makeNetwork(doc), family, fast: false });
      return [routes, ...calls()];
    };
    const plain = count(without(idle));
    expect(plain[0]).toBeGreaterThan(1);
    expect(count(preferred(idle))).toEqual(plain);
  });
});

describe('a retry on a changed scene', () => {
  /** Two links that cross at less than 10 degrees. `lift` moves `d` over the row of `a`. */
  const cross = parse('nodes: {a: {}, b: {}, c: {}, d: {}}\nlinks: [[a, d], [b, c]]\nplacement: [{above: [a, d]}]');
  const crossed = (y: number, d = y) => scene(draw(cross, { a: [0, 0], b: [1200, 0], c: [0, y], d: [1200, d] },
    { 'a:0:from': ['S', 30], 'd:0:to': ['N', 1230], 'b:1:from': ['S', 1230], 'c:1:to': ['N', 30] }));
  const net = makeNetwork(cross), low = 'PLACEMENT_VIOLATION: $.placement[0] above [a, d] failed. Gap ';

  it('checks a wider channel before it routes it, and keeps the draft and the reason', () => {
    spy.channel = crossed(260, -200);
    const refused = routeProposal(net, crossed(120), { retry: 'none' });
    expect(calls()).toEqual([1, 0, 0]);
    expect(refused.drafts.map(d => d.router)).toEqual(['direct']);
    expect(refused.refused).toEqual([{ retry: 'channel', errors: [expect.stringContaining(low)] }]);
    spy.channel = crossed(260);
    const kept = routeProposal(net, crossed(120), { retry: 'none' });
    expect(calls()).toEqual([3, 0, 0]);
    expect(kept.refused).toEqual([]);
    expect(kept.drafts.map(d => d.router)).toEqual(['direct', 'channel']);
  });

  it('checks each spread scene once, and routes the next one', () => {
    const start = crossed(120), scales: number[] = [];
    Object.assign(spy, { blocked: start, spread: (scale: number) => { scales.push(scale); return scale < 4 ? crossed(260, -200 * scale) : crossed(260); } });
    const { drafts, refused } = routeProposal(net, start, { retry: 'spread' });
    expect(scales).toEqual([1.5, 2.5, 4]);
    expect(calls()).toEqual([2, 1, 1]);
    expect(drafts.map(d => d.router)).toEqual(['direct']);
    expect(refused.map(r => [r.retry, r.errors.length])).toEqual([['spread', 1], ['spread', 1]]);
  });

  it('gives every reason when no scene is left', () => {
    const start = crossed(120);
    Object.assign(spy, { blocked: start, spread: (scale: number) => crossed(260, -200 * scale) });
    let message = '';
    try { routeProposal(net, start, { retry: 'full' }); } catch (e) { message = (e as Error).message; }
    expect(message.split('; ').filter(m => m.startsWith(low)).length).toBe(3);
    expect(calls()).toEqual([1, 1, 1]);
  });

  it('records the refused channel beside its candidate and charges no proposal for it', () => {
    Object.assign(spy, { fabric: [], hubs: [], place: () => crossed(120), channel: crossed(260, -200) });
    for (const [family, engine, variant] of [['established', 'free', 10], ['general', 'general', 0]] as const) {
      const { candidates, refused, routes, placement } = searchFamily({ net, family, fast: true });
      expect(candidates.length).toBeGreaterThan(0);
      expect(refused).toEqual([{ engine, variant, stage: 'place', errors: [expect.stringContaining(low)] }]);
      expect([routes, placement]).toEqual([1, { tried: 1, refused: 0, routed: 1, held: [1] }]);
    }
  });
});

describe('a finished drawing of a specialist', () => {
  it('is still refused for a missed requirement, and stays one route', () => {
    const bad = south(-1);
    const trial = { horizontal: true, maxCrossBands: 1, moves: [], draw: () => bad, layout: () => ({}) } as unknown as FabricTrial;
    for (const extra of [{ fabric: [trial], hubs: [] }, { fabric: [], hubs: [() => bad] }]) {
      Object.assign(spy, { placed: 0, place: () => scene(south(0)), ...extra });
      const { refused, candidates, routes, placement } = searchFamily({ net: makeNetwork(idle), family: 'established', only: 'grid', fast: false });
      const missed = refused.filter(r => r.errors.includes(text('−1 px')));
      expect(missed.map(r => r.stage)).toEqual(missed.map(() => 'route'));
      expect(missed.length).toBe(extra.fabric.length ? 2 : 1);
      expect(candidates.length).toBeGreaterThan(0);
      expect(placement).toEqual({ tried: missed.length + 1, refused: 0, routed: missed.length + 1, held: [1] });
      // The outward pass charges the two trials of the fabric again, before it finds that they turn no name.
      expect(routes).toBe(extra.fabric.length ? 5 : 2);
    }
  });
});

it('keeps the router calls of a sheet without relations', () => {
  const plain = parse(readFileSync('goldens/synthetic/duo-pass-ranked.yaml', 'utf8'));
  const count = (family: 'established' | 'general', fast: boolean) => {
    Object.assign(spy, { direct: 0, tracks: 0, angular: 0 });
    const result = searchFamily({ net: makeNetwork(plain), family, fast });
    expect(Object.hasOwn(result, 'placement')).toBe(false);
    return [result.routes, ...calls()];
  };
  // Counted on the commit before the check.
  expect([count('established', true), count('general', true), count('established', false), count('general', false)])
    .toEqual([[9, 9, 9, 2], [8, 8, 8, 2], [9, 9, 9, 2], [18, 18, 18, 18]]);
});
