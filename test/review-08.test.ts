import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { checkLayoutText, checkPicture, checkSheet, computeGeometry, parseInput, routeLayout, stringifyLayout } from '../src/index.js';
import { renderDrawio, renderSvg } from '../src/render/index.js';
import { makeScene } from '../src/render/scene.js';
import { Edit } from './drawio-editor.js';

// Regressions for cross-review 08 (.scratch/portograf-v1/reviews/08-review.md); fixtures from 08-out.
const read = (name: string) => readFileSync(new URL(`./fixtures/review-08/${name}`, import.meta.url), 'utf8');
const load = (name: string, inputName = name) => ({ input: parseInput(read(`${inputName}.input.yaml`)), layout: read(`${name}.layout.yaml`) });
async function routed(name: string, inputName = name) {
  const { input, layout } = load(name, inputName);
  const c = checkLayoutText(input, layout);
  expect(c.errors).toEqual([]);
  return { input, resolved: c.resolved!, r: await routeLayout(input, c.resolved!) };
}
const busLabel = async (name: string) => (await routed(name)).r.routes.buses![0]!.label;

describe('blockers', () => {
  it('B1: a link from a node to itself is not a bus member, so it cannot stand for the missing pair a-c', () => {
    const { input, layout } = load('missing-mesh');
    const errors = checkLayoutText(input, layout).errors;
    expect(errors.map(e => e.code)).toEqual(['bus-member']);
    expect(errors[0]!.message).toContain('a~a');
  });

  it.each(['mixed-taps', 'all-taps-s'])('B2: %s: draw.io has each tap one time, from its node, at the routed coordinates', async name => {
    const { input, r } = await routed(name);
    const bus = r.routes.buses![0]!;
    const scene = makeScene(input, r.geometry, r.routes), edit = new Edit(renderDrawio(input, r.geometry, r.routes));
    const taps = bus.taps.map(t => ({ t, id: `pg:bus:${bus.id}:tap:${t.node}` }));
    expect(edit.ids().filter(id => id.startsWith(`pg:bus:${bus.id}:tap:`)).sort()).toEqual(taps.map(x => x.id).sort());
    for (const { t, id } of taps) {
      const cell = edit.cell(id);
      expect(cell.getAttribute('source')).toBe(t.port ? `pg:port:${t.port}` : t.node);
      expect(cell.getAttribute('target')).toBe(bus.id);
      const exit = edit.end(id, 'exit'), entry = edit.end(id, 'entry'), from = t.from.map((v, i) => v + scene.offset[i]!), to = t.to.map((v, i) => v + scene.offset[i]!);
      // A bare tap starts at its routed point. A tap on a pill starts at the outer edge of the pill (review 10, S2): on
      // the tap, between the routed point and the trunk.
      if (!t.port) { expect(exit[0]).toBeCloseTo(from[0]!, 9); expect(exit[1]).toBeCloseTo(from[1]!, 9); }
      else {
        const along = t.from[0] === t.to[0] ? 1 : 0, across = 1 - along;
        expect(exit[across]).toBeCloseTo(from[across]!, 9);
        expect(Math.sign(exit[along]! - from[along]!)).toBe(Math.sign(to[along]! - from[along]!));
        expect(Math.abs(exit[along]! - from[along]!)).toBeLessThan(Math.abs(to[along]! - from[along]!));
      }
      expect(entry[0]).toBeCloseTo(to[0]!, 9);
      expect(entry[1]).toBeCloseTo(to[1]!, 9);
    }
    // The parts of the bus are the trunk pieces, each on its routed line.
    const parts = edit.ids().filter(id => id.startsWith(`pg:bus:${bus.id}:trunk:`));
    expect(parts).toHaveLength(bus.trunk.length);
    bus.trunk.forEach(([p, q], i) => {
      const box = edit.box(`pg:bus:${bus.id}:trunk:${i}`);
      expect(box.x + box.w / 2).toBeCloseTo((p[0] + q[0]) / 2 + scene.offset[0], 9);
      expect(box.y + box.h / 2).toBeCloseTo((p[1] + q[1]) / 2 + scene.offset[1], 9);
      expect(Math.max(box.w, box.h)).toBeCloseTo(Math.abs(p[0] - q[0]) + Math.abs(p[1] - q[1]), 9);
    });
  });

  it('B3: a port named W, E, S or N keeps #1 in the canonical text, and the text reads back', () => {
    const { input, layout } = load('reserved-port');
    const c = checkLayoutText(input, layout);
    expect(c.errors).toEqual([]);
    const text = stringifyLayout(c.resolved!);
    expect(text).toContain('sw: N W#1 E#1 S#1 N#1 P');
    const back = checkLayoutText(input, text);
    expect(back.errors).toEqual([]);
    expect(stringifyLayout(back.resolved!)).toBe(text);
  });
});

describe('should-fix', () => {
  it('S1: a bipartite caption names a side only when the name holds exactly that side', async () => {
    const ab = await busLabel('partition-ab'), ac = await busLabel('partition-ac');
    expect(ab).not.toBe(ac);
    expect(ab).toBe('sync: each of a, b to each of 2');
    expect(ac).toBe('sync: each of a, c to each of 2');
    // Three routers: c is a router on the other side, so "2 router" would be false.
    expect(await busLabel('class-partition')).toBe('sync: each of a, b to each of 2');
    // c is in a child group of Site, so "(Site)" is not exact for {a, b}.
    expect(await busLabel('nested-partition')).not.toContain('Site');
  });

  it('S2: a member node without a cell gives node-missing, not a crash', async () => {
    const { input, layout } = load('missing-cell');
    const r = await checkSheet(input, layout);
    expect(r.defects.map(d => d.code)).toContain('node-missing');
  });

  it('S3: a bus can list derived parallel-link ids; only a last word with @ is the label position', () => {
    const { input, layout } = load('parallel-list');
    const c = checkLayoutText(input, layout);
    expect(c.errors).toEqual([]);
    expect(c.resolved!.buses![0]).toMatchObject({ links: ['a~b', 'a~b@2'], labelPosition: 0.2 });
  });

  it('S4: an authored gap is kept: slots never move, so the gap holds one slot pitch', async () => {
    const yes = (await routed('gap-yes')).r, no = (await routed('gap-no', 'gap-yes')).r;
    const x = (r: typeof yes, id: string) => r.routes.ports!.find(p => p.id === id)!.at[0];
    const sw = yes.geometry.nodes.find(n => n.id === 'sw')!.box;
    expect(x(yes, 'sw.p1#1')).toBeCloseTo(sw.x + sw.w / 4, 6);
    expect(x(yes, 'sw.p2#1')).toBeCloseTo(sw.x + 3 * sw.w / 4, 6);
    expect(x(no, 'sw.p2#1') - x(no, 'sw.p1#1')).toBeLessThan(x(yes, 'sw.p2#1') - x(yes, 'sw.p1#1'));
  });

  it('S5: a bus tap and a link on the same declared port share its stub without an overlap', async () => {
    const { input, resolved, r } = await routed('same-pin');
    expect(r.errors).toEqual([]);
    expect(checkPicture(input, resolved, r).defects.filter(d => d.code === 'route-overlap')).toEqual([]);
  });

  it('S6: a render from the geometry alone draws every declared port', async () => {
    const { input, layout } = load('switch48');
    const c = checkLayoutText(input, layout);
    const geometry = computeGeometry(input, c.resolved!);
    expect(geometry.ports).toHaveLength(48);
    const svg = renderSvg(input, geometry);
    expect(svg.match(/id="pg:port:/g)).toHaveLength(48);
    expect(renderDrawio(input, geometry).match(/id="pg:port:/g)).toHaveLength(48);
  });

  describe('S7: the check compares the declared attachments with the drawn records', () => {
    it.each([
      ['drop-idle', 'port-place'], ['double-idle', 'port-place'], ['wrong-pill', 'port-place'], ['pill-on-neighbour', 'port-place'],
    ] as const)('%s gives %s', async (mode, code) => {
      const { input, resolved, r } = await routed('pill-check');
      expect(checkPicture(input, resolved, r).defects).toEqual([]);
      const alt = structuredClone(r), ports = alt.routes.ports!;
      const p = ports.find(x => x.id === 'sw.p2#1')!, q = ports.find(x => x.id === 'sw.p1#1')!;
      if (mode === 'drop-idle') alt.routes.ports = ports.filter(x => x !== p);
      if (mode === 'double-idle') ports.push({ ...p });
      if (mode === 'wrong-pill') q.at = [q.at[0] - 10, q.at[1]];
      if (mode === 'pill-on-neighbour') { const b = r.geometry.nodes.find(n => n.id === 'a')!.box; p.at = [b.x + 8, b.y + 3]; }
      expect(checkPicture(input, resolved, alt).defects.map(d => d.code)).toContain(code);
    });
    it('a pill on a foreign node body in the drawn geometry is a label-collision', async () => {
      const { input, resolved, r } = await routed('pill-check');
      const alt = structuredClone(r), b = r.geometry.nodes.find(n => n.id === 'a')!.box;
      alt.geometry.ports!.find(x => x.id === 'sw.p2#1')!.at = [b.x + 8, b.y + 3];
      expect(checkPicture(input, resolved, alt).defects.some(d => d.code === 'label-collision' && d.ids.join() === 'sw.p2#1,a')).toBe(true);
    });
    it.each(['omit-tap', 'wrong-source'])('a bus with %s gives route-attachment', async mode => {
      const { input, resolved, r } = await routed('bus-check');
      const alt = structuredClone(r), bus = alt.routes.buses![0]!, node = bus.taps[1]!.node;
      if (mode === 'omit-tap') bus.taps.splice(1, 1);
      if (mode === 'wrong-source') { const t = bus.taps[1]!; t.from = [t.from[0] + 12, t.from[1] - 8]; }
      expect(checkPicture(input, resolved, alt).defects.some(d => d.code === 'route-attachment' && d.ids.join() === `bar,${node}`)).toBe(true);
    });
  });

  it('S8: a bus caption over a tap junction is a label-collision that names the tap node', async () => {
    const { input, layout } = load('caption-on-tap');
    const r = await checkSheet(input, layout);
    expect(r.defects.some(d => d.code === 'label-collision' && d.ids.join() === 'bar,b')).toBe(true);
  });

  it.each(['bus-alias-p', 'bus-garbage-override'])('S9: %s is a bus-syntax error', name => {
    const { input, layout } = load(name);
    expect(checkLayoutText(input, layout).errors.map(e => e.code)).toContain('bus-syntax');
  });

  it('S10: the canonical text does not keep an unused default tap side', () => {
    const s = load('all-taps-s'), e = load('all-taps-e', 'all-taps-s');
    const text = (x: typeof s) => stringifyLayout(checkLayoutText(x.input, x.layout).resolved!);
    expect(text(s)).toBe(text(e));
    expect(text(s)).toContain('  bar: h1 N class sync @0.2\n');
  });

  it('S11: a range must end with the name as written, and its numbers must be exact integers', () => {
    const { input, layout } = load('range-end');
    expect(checkLayoutText(input, layout).errors.map(e => e.code)).toContain('port-syntax');
    const big = `${'9'.repeat(16)}`;
    expect(checkLayoutText(input, layout.replace('p1..p03', `p${big}..p${big.slice(0, -1)}9`)).errors.map(e => e.code)).toContain('port-syntax');
  });
});

describe('nits', () => {
  it('N1: an unplaced declared port gives only port-unplaced; P2 gets a hint for P', () => {
    const omitted = load('omitted-port48');
    expect(checkLayoutText(omitted.input, omitted.layout).errors.map(e => e.code)).toEqual(['port-unplaced']);
    const numbered = load('ordinal-and-side');
    const e = checkLayoutText(numbered.input, numbered.layout).errors;
    expect(e.map(x => x.code)).toEqual(['link-syntax']);
    expect(e[0]!.message).toContain('P takes no position number');
  });
});

describe('decision: declared slots are fixed; bare-end projection has no winner', () => {
  it('the projection-tie fixture: both slots keep their even places', async () => {
    const { r } = await routed('projection-tie');
    const sw = r.geometry.nodes.find(n => n.id === 'sw')!.box;
    expect(r.routes.ports!.filter(p => p.node === 'sw').map(p => p.at[0])).toEqual([sw.x + sw.w / 3, sw.x + 2 * sw.w / 3]);
  });
  it('two bare ends that want the same place both keep their even places', async () => {
    const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes: {a: {group: g}, up: {group: g, ports: [p]}, b: {group: g}, sw: {group: g}}\nlinks: [[up.p, sw], [up.p, sw]]\n');
    const c = checkLayoutText(input, 'layout: 1\nnodes: {a: 1 1, up: 1 2, b: 1 3, sw: 2 1-3 fill}\nports: {up: S p}\nlinks: {up.p~sw: P N direct, up.p~sw@2: P N direct}\n');
    expect(c.errors).toEqual([]);
    const r = await routeLayout(input, c.resolved!);
    const sw = r.geometry.nodes.find(n => n.id === 'sw')!.box;
    expect(r.routes.links.map(l => l.points.at(-1)![0]).sort((x, y) => x - y)).toEqual([sw.x + sw.w / 3, sw.x + 2 * sw.w / 3]);
  });
  it('a crossing that fixed slots cannot draw is an error that names both links and the port list', async () => {
    const input = parseInput('portograf: 1\ngroups: {g: {}}\nnodes:\n  A: {group: g, ports: [p1, p2]}\n  B: {group: g, ports: [q1, q2]}\nlinks:\n  - [A.p1, B.q1, {id: s1}]\n  - [A.p2, B.q2, {id: s2}]\n  - [A.p1, B.q2, {id: l1}]\n  - [A.p2, B.q1, {id: l2}]\n');
    const c = checkLayoutText(input, 'layout: 1\nnodes: {A: 1 1, B: 2 1}\nports: {A: S p1 p2, B: N q1 q2}\nlinks: {s1: P P, s2: P P, l1: P P, l2: P P}\n');
    const r = await routeLayout(input, c.resolved!);
    const e = r.errors.find(x => x.code === 'route-overlap')!;
    expect(e.links).toEqual(['l1', 'l2']);
    expect(e.message).toContain('fixed places from ports.A and ports.B');
  });
});
