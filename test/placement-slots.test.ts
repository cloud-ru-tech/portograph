import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LayoutSearch } from '../src/index.js';

type Fn = (...args: unknown[]) => unknown;
/**
 * `blocked` tells for each router call if it finds no path. `solve` can replace the scene of the n-th slot. `unplaced` makes
 * the free placer fail. `broken` tells for each final check if it finds an error. `hubs` replaces the shared-hub trials.
 */
const spy = vi.hoisted(() => ({ slots: 0, table: [] as unknown[], blocked: () => false as boolean, solve: undefined as undefined | ((slot: number, real: () => unknown) => unknown), unplaced: false, broken: () => false as boolean, hubs: undefined as undefined | (() => unknown)[] }));
const gated = vi.hoisted(() => (real: Fn): Fn => (...args) => spy.blocked() ? undefined : real(...args));
vi.mock('../src/auto/direct.js', async original => { const real = await original<Record<string, Fn>>(); return { ...real, directCables: gated(real.directCables!) }; });
vi.mock('../src/auto/route.js', async original => { const real = await original<Record<string, Fn>>(); return { ...real, routeCables: gated(real.routeCables!) }; });
vi.mock('../src/auto/angular.js', async original => { const real = await original<Record<string, Fn>>(); return { ...real, angularCables: gated(real.angularCables!) }; });
vi.mock('../src/auto/shared-hubs.js', async original => { const real = await original<Record<string, Fn>>(); return { ...real, sharedHubTrials: (...args: unknown[]) => spy.hubs ?? real.sharedHubTrials!(...args) }; });
vi.mock('../src/auto/free.js', async original => { const real = await original<Record<string, Fn>>(); return { ...real, placeFree: (...args: unknown[]) => { if (spy.unplaced) throw new Error('no place'); return real.placeFree!(...args); } }; });
vi.mock('../src/auto/evaluate.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, finishDrawing: (...args: unknown[]) => { const result = real.finishDrawing!(...args) as { errors: string[] }; return spy.broken() ? { ...result, errors: ['broken drawing'] } : result; } };
});
vi.mock('../src/auto/place.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, placeSolved: (...args: unknown[]) => { (spy.table.at(-1) as unknown[]).push(args[2], args[3]); const run = () => real.placeSolved!(...args), slot = spy.slots++; return spy.solve ? spy.solve(slot, run) : run(); } };
});
vi.mock('../src/auto/grid/relations.js', async original => {
  const real = await original<Record<string, Fn>>();
  return { ...real, relationPacker: (...args: unknown[]) => { spy.table.push([args[2], args[3]]); return real.relationPacker!(...args); } };
});
beforeEach(() => Object.assign(spy, { slots: 0, table: [], blocked: () => false, solve: undefined, unplaced: false, broken: () => false, hubs: undefined }));

const { autoLayout, NoValidLayout, parse, saveAutoLayout } = await import('../src/index.js');
const { renderMain } = await import('../src/render/cli.js');
const sheet = (name: string) => readFileSync(`goldens/synthetic/${name}.yaml`, 'utf8');
const rows = sheet('a-row-crosses-groups-of-unequal-depth');
const wish = (text: string) => text.replace(/^( {2}- \{(?:sameRow|above):.*)\}$/gm, '$1, strength: preferred}');
type Work = NonNullable<LayoutSearch['work']>;
/** Three rows across two frames in frames, with large and small names that turn. */
const deep = parse(JSON.stringify({ sheet: { flow: 'TB' }, classes: { small: { title: { fontSize: 6 }, portLabel: { turn: 'always', fontSize: 6 } }, big: { title: { fontSize: 72 }, portLabel: { turn: 'always', fontSize: 72 } } },
  groups: { G: { titleSide: 'bottom' }, H: {}, D: { parent: 'G' }, K: { parent: 'H' } },
  nodes: { n00: { class: 'big', group: 'D', label: 'x\ny' }, n01: { class: 'big', group: 'K', label: 'x\ny' }, n10: { class: 'small', group: 'D' }, n11: { class: 'small', group: 'K' }, n20: { class: 'small', group: 'D' }, n21: { class: 'big', group: 'K' } },
  links: [['n20', 'n21'], ['n11', 'n20'], ['n10', 'n21'], ['n01', 'n20'], ['n11', 'n20']],
  placement: [{ sameRow: ['n00', 'n01'] }, { sameRow: ['n10', 'n11'] }, { above: ['n00', 'n11'] }, { above: ['n01', 'n10'] }, { sameRow: ['n20', 'n21'] }, { above: ['n10', 'n21'] }, { above: ['n11', 'n20'] }] }));
const ran = (r: LayoutSearch) => r.work!.placement!.slots.map(s => [s.slot, s.mode]);

describe('slots of the relations strategy', () => {
  it('run by strength and mode, before the ordinary starts and with their own counts', () => {
    const doc = parse(rows), fast = autoLayout(doc, { fast: true }), full = autoLayout(doc);
    expect(ran(fast)).toEqual([[200, 'fast'], [201, 'fast']]);
    expect(ran(full)).toEqual([[200, 'full'], [201, 'full'], [202, 'full'], [203, 'full']]);
    for (const { work, refused, recommended, alternatives } of [fast, full]) {
      const { slots, attempted, routed, ordinary } = work!.placement!;
      expect(attempted).toBe(slots.length);
      expect(routed).toBe(slots.filter(s => s.duplicateOf === undefined).length);
      expect(work!.routes).toBe(routed + ordinary.reduce((n, o) => n + o.routed, 0));
      expect(ordinary.every(o => o.tried === o.refused + o.unplaced + o.routed && o.tried > 0)).toBe(true);
      expect(slots.every(s => s.packs >= 2 && s.packs <= 5)).toBe(true);
      expect(refused.some(r => r.strategy === 'relations')).toBe(false);
      const own = [recommended, ...alternatives].flatMap(c => [c, ...c.alsoFoundBy ?? []]).filter(c => c.strategy === 'relations');
      expect(own.length).toBeGreaterThan(0);
      expect(own.every(c => c.engine === 'grid' && slots.some(s => s.slot === c.variant && s.candidates > 0))).toBe(true);
    }
  });

  it('use the seed, the preferences, the port policy and the name turn of the contract', () => {
    autoLayout(parse(rows));
    expect(spy.table).toEqual([
      [{ layers: 'flow', axis: 'rows' }, 'canonical', 0, true], [{ layers: 'hub', axis: 'relations' }, 'reverse', 1, 'measured'],
      [{ layers: 'hub', axis: 'rows' }, 'none', 0, false], [{ layers: 'flow', axis: 'columns' }, 'none', 1, false]]);
  });

  it('give two slots to preferences alone in every mode, and none to a search without grid', () => {
    const doc = parse(wish(rows));
    expect(doc.placement!.every(r => r.strength === 'preferred')).toBe(true);
    expect(ran(autoLayout(doc, { fast: true }))).toEqual([[200, 'fast'], [201, 'fast']]);
    expect(ran(autoLayout(doc))).toEqual([[200, 'full'], [201, 'full']]);
    expect(ran(autoLayout(doc, { engine: 'grid' }))).toEqual([[200, 'full'], [201, 'full']]);
    for (const engine of ['free', 'general'] as const) expect(autoLayout(doc, { engine }).work!.placement).toMatchObject({ slots: [], attempted: 0, routed: 0 });
    // After a fast search that draws nothing, the two are not repeated.
    Object.assign(spy, { slots: 0, blocked: () => true });
    expect(() => autoLayout(doc, { fast: true })).toThrow(NoValidLayout);
    expect(spy.slots).toBe(2);
  });

  it('try only the two slots that are left after a fast search without a drawing', () => {
    // Every router fails until slot 202 has its scene. The start of each slot is moved, so that no two are equal.
    spy.blocked = () => spy.slots < 3;
    spy.solve = (slot, run) => {
      const solved = run() as { scene: { items: { x: number; titleBox: { x: number } }[]; pins: { x: number }[] } };
      for (const box of [...solved.scene.items, ...solved.scene.items.map(b => b.titleBox), ...solved.scene.pins]) box.x += slot * 10;
      return solved;
    };
    const { recommended, work, refused } = autoLayout(parse(rows), { fast: true });
    expect(work!.budget).toBe('fallback');
    expect(work!.placement!.slots.map(s => [s.slot, s.mode, s.stage, s.candidates > 0])).toEqual([
      [200, 'fast', 'route', false], [201, 'fast', 'route', false], [202, 'fallback', undefined, true], [203, 'fallback', undefined, true]]);
    expect(work!.placement!.ordinary.map(o => `${o.family} ${o.batch}`)).toEqual(['established fast', 'general fast', 'established fallback', 'general fallback']);
    expect(refused.filter(r => r.strategy === 'relations').map(r => [r.variant, r.stage])).toEqual([[200, 'route'], [201, 'route']]);
    expect(recommended.drawing.links.length).toBe(5);
  });

  it('do not route a scene twice, also across the fallback', () => {
    let first: unknown;
    spy.solve = (_slot, run) => (first ??= run(), structuredClone(first));
    expect(autoLayout(parse(rows)).work!.placement!.slots.map(s => [s.slot, s.duplicateOf, s.candidates > 0])).toEqual([[200, undefined, true], [201, 200, false], [202, 200, false], [203, 200, false]]);
    spy.blocked = () => spy.slots < 7;
    let error: unknown;
    try { autoLayout(parse(rows), { fast: true }); } catch (e) { error = e; }
    const { refused } = error as InstanceType<typeof NoValidLayout>;
    expect(refused.filter(r => r.strategy === 'relations').map(r => r.variant)).toEqual([200]);
  });

  it('compare a fallback with the scene of each fast slot', () => {
    // Two different fast scenes fail in the router. Slot 203 gives the scene of 201 again.
    let second: unknown;
    spy.blocked = () => spy.slots < 3;
    spy.solve = (slot, run) => {
      if (slot === 3) return structuredClone(second);
      const solved = run() as { scene: { items: { x: number; titleBox: { x: number } }[]; pins: { x: number }[] } };
      for (const box of [...solved.scene.items, ...solved.scene.items.map(b => b.titleBox), ...solved.scene.pins]) box.x += slot * 10;
      if (slot === 1) second = structuredClone(solved);
      return solved;
    };
    const { work } = autoLayout(parse(rows), { fast: true });
    expect(work!.placement!.slots.map(s => [s.slot, s.stage, s.duplicateOf])).toEqual([[200, 'route', undefined], [201, 'route', undefined], [202, undefined, undefined], [203, undefined, 201]]);
    expect(work!.placement).toMatchObject({ attempted: 4, routed: 3 });
  });

  it('give a second scene only where the old form of a node changes a decision', () => {
    const doc = parse(rows), previous = saveAutoLayout(doc, autoLayout(doc, { fast: true }).recommended.drawing);
    for (const [fast, second] of [[true, []], [false, [203]]] as const) {
      const plain = autoLayout(doc, { fast }).work!, { placement, routes } = autoLayout(doc, { fast, previous }).work!;
      expect(placement!.slots.filter(s => !s.towardPrevious)).toEqual(plain.placement!.slots);
      expect(placement!.slots.filter(s => s.towardPrevious).map(s => s.slot)).toEqual(second);
      if (fast) expect(routes).toBe(plain.routes);
    }
  });

  it('read the old form of a group that had the name of a node only on a sheet with no pin on a frame', () => {
    const names = Array.from({ length: 4 }, (_, i) => 'p'.repeat(13) + i), others = ['b', 'c', 'd', 'e'];
    const doc = parse(JSON.stringify({ groups: { g: {} }, nodes: { a: { group: 'g', ports: names }, b: {}, c: {}, d: {}, e: {} },
      links: names.map((name, i) => [`a.${name}`, others[i]]), placement: [{ sameRow: ['a', 'b'] }] }));
    const second = (ports: string[]) => {
      const before = parse(JSON.stringify({ groups: { a: { label: 'wide title wide title', ports } }, nodes: {}, links: [] }));
      const previous = saveAutoLayout(before, autoLayout(before, { fast: true }).recommended.drawing);
      return autoLayout(doc, { previous }).work!.placement!.slots.filter(s => s.towardPrevious).length;
    };
    // A sheet with no pin on a frame keeps its result, so the frame stays an old form there (ADR-0033).
    expect([second([]), second(['p'])]).toEqual([1, 0]);
  });

  it('do not route a second scene that repeats an earlier one', () => {
    const doc = parse(rows), plain = autoLayout(doc, { fast: true }), previous = saveAutoLayout(doc, plain.recommended.drawing);
    let first: unknown;
    spy.slots = 0;
    spy.solve = (slot, run) => slot === 0 ? (first = { ...run() as object, differs: true }, structuredClone(first)) : slot === 2 ? structuredClone(first) : run();
    const { work } = autoLayout(doc, { fast: true, previous });
    expect(work!.placement!.slots.map(s => [s.slot, s.towardPrevious, s.duplicateOf, s.candidates > 0])).toEqual([[200, undefined, undefined, true], [201, undefined, undefined, true], [200, true, 200, false]]);
    expect(work!.placement).toMatchObject({ attempted: 3, routed: 2 });
    expect(work!.routes).toBe(plain.work!.routes);
  });

  it('record a slot that finds no scene or a scene that misses, and go on', () => {
    spy.solve = (slot, run) => {
      if (slot === 0) throw new Error('no heights');
      const solved = run() as { scene: { items: { id: string; y: number; titleBox: { y: number } }[] } };
      if (slot === 1) solved.scene.items.find(b => b.id === 'free')!.y += 30;
      return solved;
    };
    const { work, refused } = autoLayout(parse(rows));
    expect(work!.placement!.slots.map(s => s.stage)).toEqual(['place', 'place', undefined, undefined]);
    expect(work!.placement).toMatchObject({ attempted: 4, routed: 2 });
    expect(refused.filter(r => r.strategy === 'relations')).toEqual([
      { engine: 'grid', variant: 200, portOrientation: 'outward', strategy: 'relations', stage: 'place', errors: ['no heights'] },
      { engine: 'grid', variant: 201, strategy: 'relations', stage: 'place', errors: [expect.stringContaining('PLACEMENT_VIOLATION: $.placement[0] sameRow [deep, flat, free] failed. Centre range 30 px')] },
    ]);
  });

  it('record a slot whose drawings all fail the final check, with the refusal of each', () => {
    spy.broken = () => spy.slots === 1;
    const { work, refused } = autoLayout(parse(rows), { fast: true });
    expect(work!.placement!.slots.map(s => [s.slot, s.stage, s.candidates > 0])).toEqual([[200, 'check', false], [201, undefined, true]]);
    const own = refused.filter(r => r.strategy === 'relations');
    expect(own.length).toBeGreaterThan(0);
    expect(own.every(r => r.variant === 200 && r.stage === 'check' && r.errors[0] === 'broken drawing')).toBe(true);
    // The scene went to the router, so it counts as routed.
    expect(work!.placement!.routed).toBe(2);
  });

  it('name the earlier slot also for a scene that was refused', () => {
    let first: unknown;
    spy.solve = (slot, run) => {
      if (slot > 1) return run();
      if (!first) { first = run(); (first as { scene: { items: { id: string; y: number }[] } }).scene.items.find(b => b.id === 'free')!.y += 30; }
      return structuredClone(first);
    };
    const { work, refused } = autoLayout(parse(rows));
    expect(work!.placement!.slots.map(s => [s.stage, s.duplicateOf])).toEqual([['place', undefined], [undefined, 200], [undefined, undefined], [undefined, undefined]]);
    expect(refused.filter(r => r.strategy === 'relations').length).toBe(1);
  });

  it('turn the names of start 201 only where that makes the nodes clearly smaller', () => {
    const policy = (text: string) => {
      const { recommended, alternatives } = autoLayout(parse(text), { fast: true });
      return [recommended, ...alternatives].flatMap(c => [c, ...c.alsoFoundBy ?? []]).find(c => c.variant === 201)!.portOrientation;
    };
    const names = (to: string, n: number, name: string) => Array.from({ length: n }, (_, i) => name + to + i);
    const sheet = (n: number, name: string) => `nodes: {a: {ports: [${[...names('b', n, name), ...names('c', n, name)]}]}, b: {ports: [${names('b', n, name)}]}, c: {ports: [${names('c', n, name)}]}}
links: [${['b', 'c'].flatMap(to => names(to, n, name).map(p => `[a.${p}, ${to}.${p}]`))}]
placement: [{sameRow: [b, c]}, {above: [a, b]}]`;
    expect(policy(sheet(12, 'uplink'))).toBe('outward');
    expect(policy(sheet(1, 'p'))).toBeUndefined();
  });
  it('name the outward policy only where it decides the turn of a port', () => {
    const origin = (turn: string) => {
      const { recommended, alternatives } = autoLayout(parse(`classes: {up: {portLabel: {turn: ${turn}}}}\nnodes: {a: {class: up, ports: [p]}, b: {}}\nlinks: [[a.p, b]]\nplacement: [{above: [a, b]}]`), { engine: 'grid', fast: true });
      return [recommended, ...alternatives].flatMap(c => [c, ...c.alsoFoundBy ?? []]).find(c => c.variant === 200)!.portOrientation;
    };
    expect([origin('auto'), origin('always')]).toEqual(['outward', undefined]);
  });

  it('count an ordinary proposal without a placement', () => {
    spy.unplaced = true;
    const { work, refused } = autoLayout(parse(rows)), established = work!.placement!.ordinary.find(o => o.family === 'established')!;
    expect(established.unplaced).toBeGreaterThan(0);
    expect(established.unplaced).toBe(refused.filter(r => r.engine === 'free' && r.errors[0] === 'no place').length);
    expect(established.tried).toBe(established.refused + established.unplaced + established.routed);
  });

  it('count a shared-hub trial without a drawing as unplaced, and leave the work of a sheet without relations as it is', () => {
    const run = (text: string, hubs: (() => unknown)[]) => { spy.hubs = hubs; return autoLayout(parse(text)).work!; };
    const trials = [() => undefined, () => { throw new Error('no room'); }], bare = rows.slice(0, rows.indexOf('placement:'));
    const own = (w: LayoutSearch['work']) => w!.placement!.ordinary.find(o => o.family === 'established')!;
    const [without, tried] = [run(rows, []), run(rows, trials)];
    expect(own(tried)).toEqual({ ...own(without), tried: own(without).tried + 2, unplaced: own(without).unplaced + 2 });
    expect(tried.routes).toBe(without.routes);
    expect(tried.routes).toBe(tried.placement!.routed + tried.placement!.ordinary.reduce((n, o) => n + o.routed, 0));
    expect(run(bare, trials).routes).toBe(run(bare, []).routes + 2);
  });

  it('tell the cuts and the rows of the seed that gave way', () => {
    // The flow puts `g` over `x`, but `x` stands between two members of `g`. No start can keep the two apart.
    const torn = autoLayout(parse('groups: {g: {}}\nnodes: {c: {group: g}, b: {group: g}, x: {}}\nlinks: [[c, x], [b, x]]\nplacement: [{above: [c, x]}, {above: [x, b]}]'));
    expect(torn.work!.placement!.slots.find(s => s.slot === 200)!.dropped.cuts).toBeGreaterThan(0);
    expect(autoLayout(parse('nodes: {a: {}, b: {}}\nlinks: [[a, b]]\nplacement: [{above: [a, b]}]')).work!.placement!.slots.map(s => s.dropped)).toEqual(Array(4).fill({ cuts: 0, rows: 0, layers: 0 }));
  });

  it('tell the rows that gave way in the last pack, and those that the seed left out', () => {
    // The names turn on the faces of the first pack, so its rows are not those of the last one.
    const slot = (doc: ReturnType<typeof parse>, n: number) => autoLayout(doc, { fast: true }).work!.placement!.slots.find(s => s.slot === n)!;
    expect(slot(deep, 201)).toMatchObject({ packs: 3, dropped: { cuts: 1, rows: 3, layers: 0 } });
    // `x` and `y` have a row with different members of `g`.
    expect(slot(parse('groups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, x: {}, y: {}}\nlinks: []\nplacement: [{sameRow: [a, x]}, {sameRow: [b, y]}, {above: [x, y]}]'), 200).dropped.layers).toBe(1);
  });

  it('tell each row that the seed left out, in the order in which the start takes them', () => {
    // `x` stands over `y` and `z`, and each of them has a row with a member of `g`.
    const layers = (flow: string, wished: number) => {
      const strength = (i: number) => i < wished ? ', strength: preferred' : '';
      return autoLayout(parse(`sheet: {flow: ${flow}}\ngroups: {g: {}}\nnodes: {a: {group: g}, b: {group: g}, c: {group: g}, x: {}, y: {}, z: {}}\nlinks: []
placement: [${['a, x', 'b, y', 'c, z'].map((ids, i) => `{sameRow: [${ids}]${strength(i)}}`).join(', ')}, {above: [x, y]}, {above: [x, z]}]`)).work!.placement!.slots.map(s => s.dropped.layers);
    };
    for (const flow of ['TB', 'BT']) {
      expect(layers(flow, 0)).toEqual([2, 2, 2, 2]);
      // The requirements come first, so only the preferred row of `x` gives way.
      expect(layers(flow, 1).slice(0, 2)).toEqual([1, 1]);
      // 200 takes the preferred rows in canonical order, 201 in reverse. The other two starts add none.
      expect(layers(flow, 3)).toEqual([2, 1, 0, 0]);
    }
  });

  it('count the drawing that `previous` retains as routed, but not in the routes of the search', () => {
    const cables = (links: string) => parse(`nodes: {a: {ports: [p, q]}, b: {ports: [p, q]}}\nlinks: [${links}]\nplacement: [{above: [a, b]}]`);
    const both = cables('[a.p, b.p], [a.q, b.q]'), one = cables('[a.p, b.p]'), previous = saveAutoLayout(both, autoLayout(both).recommended.drawing);
    for (const fast of [true, false]) {
      const [plain, kept] = [autoLayout(one, { fast }), autoLayout(one, { fast, previous })].map(r => r.work!) as [Work, Work];
      const general = (w: Work) => w.placement!.ordinary.find(o => o.family === 'general')!, routed = (w: Work) => w.placement!.routed + w.placement!.ordinary.reduce((n, o) => n + o.routed, 0);
      expect(general(kept)).toEqual({ ...general(plain), tried: general(plain).tried + 1, routed: general(plain).routed + 1 });
      expect(kept.routes).toBe(plain.routes);
      expect([routed(plain) - plain.routes, routed(kept) - kept.routes]).toEqual([0, 1]);
    }
  });

  it('are not repeated by the landscape pass, and let an ordinary start win', () => {
    const tall = parse(`nodes: {${Array.from({ length: 7 }, (_, i) => `n${i}: {}`).join(', ')}}\nlinks: [[n0, n1], [n1, n2], [n2, n3], [n3, n4], [n4, n5], [n5, n6]]\nplacement: [${Array.from({ length: 6 }, (_, i) => `{above: [n${i}, n${i + 1}]}`).join(', ')}]`);
    const { work } = autoLayout(tall);
    expect(work!.placement!.ordinary.map(o => o.batch)).toContain('landscape');
    expect(ran({ work } as LayoutSearch).map(([slot]) => slot)).toEqual([200, 201, 202, 203]);
    const fast = autoLayout(parse(sheet('a-member-above-its-group-stands-over-every-other-member')), { fast: true });
    expect(fast.recommended.strategy).not.toBe('relations');
    expect(ran(fast).length).toBe(2);
  });

  it('solve opposite preferences in both orders', () => {
    const doc = parse('nodes: {a: {}, b: {}}\nlinks: [[a, b]]\nplacement: [{above: [a, b], strength: preferred}, {above: [b, a], strength: preferred}]');
    const { recommended, alternatives } = autoLayout(doc);
    const y = (c: LayoutSearch['recommended'], id: string) => c.drawing.items.find(b => b.id === id)!.y;
    const from = (slot: number) => [recommended, ...alternatives].find(c => [c, ...c.alsoFoundBy ?? []].some(p => p.variant === slot))!;
    expect(y(from(200), 'a')).toBeLessThan(y(from(200), 'b'));
    expect(y(from(201), 'a')).toBeGreaterThan(y(from(201), 'b'));
  });
});

describe('exhausted search', () => {
  it('names the slots, the other proposals, the first failure of each stage and each requirement', () => {
    spy.blocked = () => true;
    for (const fast of [false, true]) {
      let error: unknown;
      try { autoLayout(parse(rows), { fast }); } catch (e) { error = e; }
      expect(error).toBeInstanceOf(NoValidLayout);
      const { message, code, refused } = error as InstanceType<typeof NoValidLayout>, lines = message.split('\n');
      expect(code).toBe('PLACEMENT_EXHAUSTED');
      const [, slots, sent, tried, early, unplaced, routed] = /^No valid drawing found\. Relation scenes tried: (\d+), routed: (\d+)\. Other proposals tried: (\d+)\. Refused before routing: (\d+)\. Without a placement: (\d+)\. Routed, or placed with routes: (\d+)\./.exec(lines[0]!)!.map(Number) as number[];
      expect([slots, sent! <= 4 && sent! > 0]).toEqual([4, true]);
      expect(tried).toBe(early! + unplaced! + routed!);
      expect(early).toBe(refused.filter(r => r.stage === 'place' && r.strategy !== 'relations').length);
      expect(lines[0]!.includes('the fast search and the full search')).toBe(fast);
      expect(lines.filter(l => l.startsWith('Placement failed on ')).length).toBe(1);
      expect(lines.filter(l => l.startsWith('Routing failed on ')).length).toBe(1);
      const required = lines.filter(l => l.startsWith('Required ')).map(l => /^Required (.*) held in (\d+) of (\d+) placements\.$/.exec(l)!);
      expect(required.map(r => r[1])).toEqual(['above [flat, east]', 'sameRow [deep, flat, free]']);
      for (const [, , held, of] of required) { expect(Number(of)).toBe(sent! + early! + routed!); expect(Number(held)).toBeGreaterThanOrEqual(sent!); }
    }
  });

  it('counts apart the proposals without a placement and those that reached the router', () => {
    Object.assign(spy, { blocked: () => true, hubs: [() => undefined] });
    let error: unknown;
    try { autoLayout(parse(sheet('two-nodes-of-different-groups-stand-on-one-row'))); } catch (e) { error = e; }
    const [tried, early, unplaced, routed] = /Other proposals tried: (\d+)\. Refused before routing: (\d+)\. Without a placement: (\d+)\. Routed, or placed with routes: (\d+)\./.exec((error as Error).message)!.slice(1).map(Number) as [number, number, number, number];
    expect(unplaced).toBe(1);
    expect(routed).toBeGreaterThan(0);
    expect(tried).toBe(early + unplaced + routed);
  });

  it('exits 3 and writes nothing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pg-slots-')), map = join(dir, 'map.yaml'), out = join(dir, 'map.svg');
    let text = '';
    const stderr = vi.spyOn(process.stderr, 'write').mockImplementation(chunk => { text += String(chunk); return true; });
    try {
      writeFileSync(map, rows);
      spy.blocked = () => true;
      expect(await renderMain(['render', map, '-o', out, '--diagnostics', 'json'])).toBe(3);
      expect(text).toContain('PLACEMENT_EXHAUSTED');
      expect(existsSync(out)).toBe(false);
    } finally { stderr.mockRestore(); rmSync(dir, { recursive: true, force: true }); }
  });
});

it('gives the same drawing, refusals and counts serial, parallel and in the browser build', async () => {
  type Built = typeof import('../src/index.js');
  const built = await import(pathToFileURL('dist/index.js').href) as Built, browser = await import(pathToFileURL('dist/browser.js').href) as Pick<Built, 'autoLayout'>;
  for (const text of [rows, sheet('a-second-row-lines-up-under-unequal-groups')]) for (const fast of [true, false]) {
    const doc = parse(text), serial = JSON.parse(JSON.stringify(autoLayout(doc, { fast })));
    expect(JSON.parse(JSON.stringify(await built.autoLayoutParallel(doc, { fast })))).toEqual(serial);
    expect(JSON.parse(JSON.stringify(browser.autoLayout(doc, { fast })))).toEqual(serial);
  }
});
