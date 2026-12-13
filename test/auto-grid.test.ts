import { describe, expect, it } from 'vitest';
import { placeGrid } from '../src/auto/grid.js';
import type { Cable, Caption, Item, Network, Pin, Placement, Rect } from '../src/auto/types.js';

const cap = (text: string, w = text.length * 7, h = 14): Caption => ({ text, font: 12, weight: 400, lineHeight: h, w, h });

class Net {
  items: Item[] = [];
  pins: Pin[] = [];
  links: Cable[] = [];
  peers: string[][] = [];
  flow?: Network['flow'];
  aspect?: number;
  node(id: string, parent?: string, w = 120, h = 48, margin = 10): this {
    this.items.push({ id, kind: 'node', parent, title: cap(id), margin, w, h });
    return this;
  }
  group(id: string, parent?: string, w = 80, h = 40, margin = 0): this {
    this.items.push({ id, kind: 'group', parent, title: cap(id), margin, w, h });
    return this;
  }
  pin(owner: string, name?: string): string {
    const id = `${owner}:${this.pins.length}`;
    this.pins.push({ id, owner, w: 30, h: 14, active: true, kind: name ? 'named' : 'anonymous', label: name ? cap(name) : undefined });
    return id;
  }
  link(a: string, b: string, opts: { label?: string; primary?: boolean; fromPin?: string; toPin?: string } = {}): this {
    const from = opts.fromPin ?? this.pin(a);
    const to = opts.toPin ?? this.pin(b);
    this.links.push({ id: `l${this.links.length}`, from, to, primary: opts.primary ?? false, label: opts.label ? cap(opts.label) : undefined });
    return this;
  }
  get net(): Network {
    return { items: this.items, pins: this.pins, links: this.links, peers: this.peers, flow: this.flow, aspect: this.aspect };
  }
}

const GAP = 36;
const PAD = 16;

function expand(r: Rect, m: number): Rect {
  return { x: r.x - m, y: r.y - m, w: r.w + 2 * m, h: r.h + 2 * m };
}
function gapBetween(a: Rect, b: Rect): number {
  const dx = Math.max(b.x - (a.x + a.w), a.x - (b.x + b.w));
  const dy = Math.max(b.y - (a.y + a.h), a.y - (b.y + b.h));
  return Math.max(dx, dy);
}
const cx = (r: Rect) => r.x + r.w / 2;
const cy = (r: Rect) => r.y + r.h / 2;

/** Checks the contract: all boxes, exact node sizes, containment, sibling separation. */
function checkPlacement(net: Network, p: Placement): void {
  const byId = new Map(net.items.map((i) => [i.id, i]));
  for (const it of net.items) {
    const r = p[it.id];
    expect(r, it.id).toBeDefined();
    if (!r) continue;
    for (const v of [r.x, r.y, r.w, r.h]) expect(Number.isFinite(v)).toBe(true);
    if (it.kind === 'node') { expect(r.w).toBe(it.w); expect(r.h).toBe(it.h); } else {
      expect(r.w).toBeGreaterThanOrEqual(it.w);
      expect(r.h).toBeGreaterThanOrEqual(it.h);
    }
    if (it.parent && byId.get(it.parent)?.kind === 'group') {
      const g = p[it.parent]!;
      const gi = byId.get(it.parent)!;
      const e = expand(r, it.margin);
      const tol = 1;
      expect(e.x, `${it.id} left in ${gi.id}`).toBeGreaterThanOrEqual(g.x + PAD - tol);
      expect(e.x + e.w, `${it.id} right in ${gi.id}`).toBeLessThanOrEqual(g.x + g.w - PAD + tol);
      expect(e.y, `${it.id} below title of ${gi.id}`).toBeGreaterThanOrEqual(g.y + gi.title.h + 16 + PAD - tol);
      expect(e.y + e.h, `${it.id} bottom in ${gi.id}`).toBeLessThanOrEqual(g.y + g.h - PAD + tol);
    }
  }
  const siblings = new Map<string, Item[]>();
  for (const it of net.items) {
    const k = it.parent ?? '';
    siblings.set(k, [...(siblings.get(k) ?? []), it]);
  }
  for (const list of siblings.values()) {
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const a = list[i]!, b = list[j]!;
        const d = gapBetween(expand(p[a.id]!, a.margin), expand(p[b.id]!, b.margin));
        expect(d, `${a.id}–${b.id}`).toBeGreaterThanOrEqual(GAP - 1);
      }
    }
  }
}

function seeded(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 4294967296; };
}

describe('placeGrid', () => {
  it('places a single node and an empty network', () => {
    expect(placeGrid(new Net().net, 0)).toEqual({});
    const n = new Net().node('a');
    const p = placeGrid(n.net, 0);
    expect(p.a).toMatchObject({ w: 120, h: 48 });
  });

  it('meets the contract on a hub with leaves, chains and isolated nodes', () => {
    const n = new Net().node('hub');
    for (let i = 0; i < 8; i++) n.node(`leaf${i}`).link('hub', `leaf${i}`);
    n.node('c1').node('c2').node('c3').link('c1', 'c2').link('c2', 'c3');
    n.node('lonely1').node('lonely2');
    for (const v of [0, 1, 2]) checkPlacement(n.net, placeGrid(n.net, v));
  });

  it('is deterministic and gives different candidates for variants 0 and 1', () => {
    const n = new Net().node('hub');
    for (let i = 0; i < 6; i++) n.node(`s${i}`).link('hub', `s${i}`);
    n.link('s0', 's1');
    const a = placeGrid(n.net, 0);
    expect(placeGrid(n.net, 0)).toEqual(a);
    const b = placeGrid(n.net, 1);
    expect(placeGrid(n.net, 1)).toEqual(b);
    expect(b).not.toEqual(a);
    checkPlacement(n.net, b);
  });

  it('aligns a chain straight and follows TB and LR flow', () => {
    const n = new Net().node('a').node('b').node('c').node('d').link('a', 'b').link('b', 'c').link('c', 'd');
    n.flow = 'TB';
    let p = placeGrid(n.net, 0);
    for (const [u, v] of [['a', 'b'], ['b', 'c'], ['c', 'd']] as const) {
      expect(cy(p[v]!)).toBeGreaterThan(cy(p[u]!));
      expect(cx(p[v]!)).toBeCloseTo(cx(p[u]!), 0);
    }
    n.flow = 'LR';
    p = placeGrid(n.net, 0);
    for (const [u, v] of [['a', 'b'], ['b', 'c'], ['c', 'd']] as const) {
      expect(cx(p[v]!)).toBeGreaterThan(cx(p[u]!));
      expect(cy(p[v]!)).toBeCloseTo(cy(p[u]!), 0);
    }
    n.flow = 'BT';
    p = placeGrid(n.net, 0);
    expect(cy(p.d!)).toBeLessThan(cy(p.a!));
  });

  it('centres a hub over its leaves without crossings', () => {
    const n = new Net().node('hub');
    for (let i = 0; i < 4; i++) n.node(`l${i}`).link('hub', `l${i}`);
    n.flow = 'TB';
    const p = placeGrid(n.net, 0);
    const leaves = [0, 1, 2, 3].map((i) => p[`l${i}`]!);
    for (const l of leaves) expect(cy(l)).toBeGreaterThan(cy(p.hub!));
    const mid = (Math.min(...leaves.map(cx)) + Math.max(...leaves.map(cx))) / 2;
    expect(Math.abs(cx(p.hub!) - mid)).toBeLessThan(2);
    checkPlacement(n.net, p);
  });

  it('puts peers side by side across the flow', () => {
    const n = new Net().node('core').node('r1').node('r2').node('sw');
    n.link('core', 'r1').link('r1', 'sw').link('core', 'r2').link('r2', 'sw').link('r1', 'r2');
    n.peers = [['r1', 'r2']];
    n.flow = 'TB';
    const p = placeGrid(n.net, 0);
    expect(cy(p.r1!)).toBeCloseTo(cy(p.r2!), 0);
    expect(cy(p.core!)).toBeLessThan(cy(p.r1!));
    expect(cy(p.sw!)).toBeGreaterThan(cy(p.r1!));
  });

  it('contains nested groups, keeps empty groups and handles group endpoints', () => {
    const n = new Net().group('site').group('rack', 'site').group('empty', 'site').group('cloud');
    n.node('fw', 'site').node('s1', 'rack').node('s2', 'rack').node('isp', 'cloud').node('out');
    n.link('fw', 's1').link('fw', 's2').link('s1', 's2');
    n.link('isp', 'fw', { primary: true });
    n.link('cloud', 'site'); // frame to frame
    n.link('out', 'rack'); // node to a nested frame
    n.link('s1', 'site'); // member to its own ancestor frame
    for (const v of [0, 1, 3]) checkPlacement(n.net, placeGrid(n.net, v));
    const p = placeGrid(n.net, 0);
    expect(p.empty!.w).toBeGreaterThanOrEqual(80);
  });

  it('accepts loops, parallel cables, shared and repeated pins', () => {
    const n = new Net().node('a').node('b').node('c');
    const shared = n.pin('a', 'eth0');
    const rep1 = n.pin('b', '100G');
    const rep2 = n.pin('b', '100G');
    n.link('a', 'b', { fromPin: shared, toPin: rep1 });
    n.link('a', 'b', { fromPin: shared, toPin: rep2 });
    n.link('a', 'c', { fromPin: shared });
    n.link('c', 'c');
    n.link('a', 'b');
    const p = placeGrid(n.net, 0);
    checkPlacement(n.net, p);
  });

  it('reserves room for link labels between neighbours', () => {
    const n = new Net().node('a', undefined, 80, 40, 0).node('b', undefined, 80, 40, 0);
    n.link('a', 'b', { label: 'a-very-long-cable-label-here' });
    n.flow = 'LR';
    const p = placeGrid(n.net, 0);
    const gap = p.b!.x - (p.a!.x + p.a!.w);
    expect(gap).toBeGreaterThanOrEqual(GAP + 'a-very-long-cable-label-here'.length * 7);
  });

  it('respects the aspect preference for unconnected nodes', () => {
    const make = (aspect: number) => {
      const n = new Net();
      for (let i = 0; i < 16; i++) n.node(`n${i}`, undefined, 80, 40);
      n.aspect = aspect;
      const p = placeGrid(n.net, 0);
      const rs = Object.values(p);
      const W = Math.max(...rs.map((r) => r.x + r.w)) - Math.min(...rs.map((r) => r.x));
      const H = Math.max(...rs.map((r) => r.y + r.h)) - Math.min(...rs.map((r) => r.y));
      checkPlacement(n.net, p);
      return W / H;
    };
    const wide = make(4);
    const tall = make(0.4);
    expect(wide).toBeGreaterThan(2);
    expect(tall).toBeLessThan(1);
  });

  it('separates a dense bipartite graph and keeps tiers', () => {
    const n = new Net();
    for (let i = 0; i < 4; i++) n.node(`sp${i}`);
    for (let j = 0; j < 12; j++) n.node(`lf${j}`);
    for (let i = 0; i < 4; i++) for (let j = 0; j < 12; j++) n.link(`sp${i}`, `lf${j}`);
    n.flow = 'TB';
    const p = placeGrid(n.net, 0);
    checkPlacement(n.net, p);
    const top = Math.max(...[0, 1, 2, 3].map((i) => cy(p[`sp${i}`]!)));
    for (let j = 0; j < 12; j++) expect(cy(p[`lf${j}`]!)).toBeGreaterThan(top);
  });

  it('ignores dangling references and parent cycles', () => {
    const n = new Net().node('a', 'missing').group('g1', 'g2').group('g2', 'g1').node('b', 'g1');
    n.link('a', 'b');
    n.links.push({ id: 'bad', from: 'nope', to: 'a:0', primary: false });
    const p = placeGrid(n.net, 0);
    expect(Object.keys(p).sort()).toEqual(['a', 'b', 'g1', 'g2']);
  });

  it('places 100 nodes and 300 cables in groups quickly and deterministically', () => {
    const rand = seeded(7);
    const n = new Net();
    for (let g = 0; g < 6; g++) n.group(`g${g}`, g >= 4 ? `g${g - 4}` : undefined);
    for (let i = 0; i < 100; i++) n.node(`n${i}`, i % 3 === 0 ? undefined : `g${i % 6}`, 100 + Math.floor(rand() * 80), 40 + Math.floor(rand() * 40), Math.floor(rand() * 12));
    for (let k = 0; k < 300; k++) {
      const a = Math.floor(rand() * 100);
      let b = Math.floor(rand() * 100);
      if (b === a) b = (a + 1) % 100;
      n.link(`n${a}`, `n${b}`, { primary: k < 5, label: k % 10 === 0 ? 'vlan' : undefined });
    }
    n.flow = 'TB';
    const t0 = performance.now();
    const p = placeGrid(n.net, 0);
    const dt = performance.now() - t0;
    checkPlacement(n.net, p);
    expect(placeGrid(n.net, 0)).toEqual(p);
    expect(dt).toBeLessThan(3000);
    const t1 = performance.now();
    checkPlacement(n.net, placeGrid(n.net, 1));
    expect(performance.now() - t1).toBeLessThan(3000);
  });

  it('bounds a large flat network', () => {
    const n = new Net();
    for (let i = 0; i < 400; i++) n.node(`n${i}`);
    const rand = seeded(3);
    for (let k = 0; k < 1200; k++) n.link(`n${Math.floor(rand() * 400)}`, `n${Math.floor(rand() * 400)}`);
    const t0 = performance.now();
    const p = placeGrid(n.net, 0);
    expect(performance.now() - t0).toBeLessThan(10000);
    expect(Object.keys(p)).toHaveLength(400);
  });
});
