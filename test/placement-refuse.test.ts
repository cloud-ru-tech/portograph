import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { FabricTrial } from '../src/auto/fabric.js';
import { makeNetwork } from '../src/auto/network.js';
import { orderForSearch } from '../src/auto/order.js';
import { routeProposal } from '../src/auto/route-proposal.js';
import { searchFamily } from '../src/auto/search.js';
import type { Drawing, Scene } from '../src/auto/types.js';
import { autoLayout, parse, saveAutoLayout, type InputDocument } from '../src/index.js';
import { placementErrors } from '../src/placement/measure.js';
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
  spreads: 0,
  /** The scene that no router can route, or `all` scenes. */
  blocked: undefined as unknown,
  fabric: undefined as undefined | unknown[],
  hubs: undefined as undefined | unknown[],
  /** The starts of the `relations` strategy. Off for the tests of the ordinary starts. */
  slots: false,
  solved: 0,
  solve: undefined as undefined | ((call: number) => unknown),
}));
type Fn = (...args: unknown[]) => unknown;
const counted = vi.hoisted(() => (name: 'direct' | 'tracks' | 'angular', real: Fn): Fn => (net, scene, ...rest) => {
  spy[name]++;
  spy.sent.push(scene);
  return spy.blocked === 'all' || scene === spy.blocked ? undefined : real(net, scene, ...rest);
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
  return { ...real, angularCables: counted('angular', real.angularCables!), spread: (scene: unknown, scale: number) => ++spy.spreads && spy.spread ? spy.spread(scale) : real.spread!(scene, scale) };
});
vi.mock('../src/auto/place.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, placeSolved: (...args: unknown[]) => spy.solve?.(spy.solved++) ?? real.placeSolved!(...args), placeScene: (...args: unknown[]) => spy.place ? structuredClone(spy.place(spy.placed++, !!args[3])) : real.placeScene!(...args) };
});
vi.mock('../src/auto/fabric.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, fabricTrials: (...args: unknown[]) => spy.fabric ?? real.fabricTrials!(...args) };
});
vi.mock('../src/auto/shared-hubs.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, sharedHubTrials: (...args: unknown[]) => spy.hubs ?? real.sharedHubTrials!(...args) };
});
vi.mock('../src/auto/relation-slots.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, relationSlots: (...args: unknown[]) => spy.slots ? real.relationSlots!(...args) : [] };
});
beforeEach(() => Object.assign(spy, { direct: 0, tracks: 0, angular: 0, sent: [], place: undefined, placed: 0, channel: undefined, spread: undefined, spreads: 0, blocked: undefined, slots: false, solved: 0, solve: undefined, fabric: undefined, hubs: undefined }));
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

  it('names the strategy of an established start, and none for a plain one', () => {
    const star = parse('nodes: {h: {}, a: {}, b: {}, c: {}, d: {}, e: {}}\nlinks: [[h, a], [h, b], [h, c], [h, d], [h, e]]\nplacement: [{above: [a, b]}]');
    const pins = makeNetwork(star).pins.map(p => p.id);
    const miss = (shift: number) => scene(draw(star, Object.fromEntries([...'habcde'].map((n, i) => [n, [i * 200 + shift, 0] as Box])), Object.fromEntries(pins.map(p => [p, ['N', 20 + shift] as Seat]))));
    Object.assign(spy, { fabric: [], hubs: [], place: miss });
    const { refused } = searchFamily({ net: makeNetwork(star), family: 'established', fast: false });
    const strategies = Object.fromEntries(refused.map(r => [`${r.engine}/${r.variant}`, r.strategy]));
    expect(strategies).toMatchObject({ 'grid/52': 'fan', 'grid/53': 'fan' });
    expect(refused.filter(r => r.variant < 2).map(r => Object.hasOwn(r, 'strategy'))).toEqual([false, false, false, false]);
  });

  it('gets no spread retry, also when a larger scale would hold the requirement', async () => {
    const net = makeNetwork(idle), start = scene(south(-1)), { spread } = await import('../src/auto/angular.js');
    expect(placementErrors(net.relations!, start)).toHaveLength(1);
    expect(placementErrors(net.relations!, spread(start, 1.5))).toEqual([]);
    for (const family of ['established', 'general'] as const) {
      Object.assign(spy, { fabric: [], hubs: [], spreads: 0, place: () => start });
      const { candidates, refused } = searchFamily({ net, family, fast: false });
      expect([candidates.length, refused.length, spy.spreads, ...calls()]).toEqual([0, 1, 0, 0, 0, 0]);
    }
  });

  it.each(['established', 'general'] as const)('is counted once beside failures of the router and of the placement in the %s family', family => {
    const seen = { miss: 0, unplaced: 0, blocked: 0 };
    Object.assign(spy, { fabric: [], hubs: [], blocked: 'all', place: (call: number, outward: boolean) => {
      if (call % 3 === 0) { seen.unplaced++; throw new Error('no place'); }
      seen[call % 3 === 1 ? 'miss' : 'blocked']++;
      return scene(south(call % 3 === 1 ? -1 : 0, call * 10, outward));
    } });
    const { placement, refused } = searchFamily({ net: makeNetwork(idle), family, fast: false });
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
    expect(placement).toEqual({ tried: seen.unplaced + seen.miss + seen.blocked, refused: seen.miss, routed: seen.blocked, held: [seen.blocked] });
    expect(refused.filter(r => r.stage === 'route').length).toBe(seen.blocked);
    expect(refused.length).toBe(placement!.tried);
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
    expect(message.startsWith('No valid route for placement; ' + low)).toBe(true);
    expect(calls()).toEqual([1, 1, 1]);
  });

  it('records the refused channel beside its candidate and charges no proposal for it', () => {
    Object.assign(spy, { fabric: [], hubs: [], place: () => crossed(120), channel: crossed(260, -200) });
    for (const [family, engine, variant] of [['established', 'free', 10], ['general', 'general', 0]] as const) {
      const { candidates, refused, routes, placement } = searchFamily({ net, family, fast: true });
      expect(candidates.length).toBeGreaterThan(0);
      expect(refused).toEqual([{ engine, variant, stage: 'place', retry: 'channel', errors: [expect.stringContaining(low)] }]);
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

describe('surviving routes that no longer fit', () => {
  const source = `classes: {plain: {portLabel: {fontSize: 9}}}
nodes: {a: {class: plain, ports: [one, two]}, b: {class: plain, ports: [one, two]}, c: {class: plain, ports: [one]}}
links: [[a.one, b.one], [b.two, c.one], [a.two, b.two]]
`;
  const old = parse(source), drawing = autoLayout(old).recommended.drawing;
  const [upper, lower] = [...drawing.items].sort((p, q) => p.y - q.y || p.x - q.x).filter((_, i) => i !== 1).map(b => b.id);
  const fewer = source.replace(', [a.two, b.two]', '');
  const holds = `placement: [{above: [${upper}, ${lower}]}]\n`, misses = `placement: [{above: [${lower}, ${upper}]}]\n`;
  it.each([
    ['a new requirement', fewer + misses, 'PLACEMENT_VIOLATION: '],
    ['a new port size', fewer.replace('fontSize: 9', 'fontSize: 16') + holds, ''],
  ])('leave a named refusal and the previous file as it was after %s', (_name, text, reason) => {
    const doc = parse(text), net = orderForSearch(makeNetwork(doc));
    const fresh = searchFamily({ net, family: 'general', fast: true }), kept = searchFamily({ net, family: 'general', fast: true, previous: drawing });
    const named = kept.refused.filter(r => r.strategy === 'surviving-routes');
    expect(named).toEqual([{ engine: 'general', variant: -1, stage: 'check', strategy: 'surviving-routes', errors: expect.any(Array) }]);
    expect(named[0]!.errors[0]!.startsWith('Surviving routes: ' + reason)).toBe(true);
    // It came with its routes: one more placement with routes, and no route of the budget.
    expect([kept.placement!.tried, kept.placement!.routed, kept.placement!.refused, kept.routes]).toEqual([fresh.placement!.tried + 1, fresh.placement!.routed + 1, fresh.placement!.refused, fresh.routes]);
    expect(kept.candidates.map(c => c.strategy)).not.toContain('surviving-routes');

    const dir = mkdtempSync(join(tmpdir(), 'pg-refuse-'));
    try {
      const [map, prior, next] = ['map.yaml', 'prior.json', 'next.json'].map(f => join(dir, f)) as [string, string, string], saved = saveAutoLayout(old, drawing);
      writeFileSync(map, text);
      writeFileSync(prior, saved);
      const run = spawnSync(process.execPath, ['bin/portograph.mjs', 'layout', map, '--previous', prior, '-o', next], { encoding: 'utf8', timeout: 25000 });
      expect(run.status, run.stderr).toBe(0);
      expect(existsSync(next)).toBe(true);
      expect(readFileSync(prior, 'utf8')).toBe(saved);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });

  it('are a candidate and one placement with routes when they hold', () => {
    const net = orderForSearch(makeNetwork(parse(fewer + holds)));
    const { candidates, refused, placement, routes } = searchFamily({ net, family: 'general', fast: true, previous: drawing });
    expect(candidates.map(c => c.strategy)).toContain('surviving-routes');
    expect(refused.some(r => r.variant === -1)).toBe(false);
    expect(placement!.routed).toBe(routes + 1);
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
