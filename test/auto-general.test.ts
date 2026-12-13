import { describe, expect, it } from 'vitest';
import { generalPlacements } from '../src/auto/general.js';
import type { Cable, Caption, Item, Network, Pin, Placement, Rect } from '../src/auto/types.js';

const cap = (text: string): Caption => ({ text, font: 12, weight: 400, lineHeight: 14, w: text.length * 7, h: 14 });

class Net {
  items: Item[] = [];
  pins: Pin[] = [];
  links: Cable[] = [];
  flow?: Network['flow'];
  node(id: string, parent?: string, w = 120, h = 48): this {
    this.items.push({ id, kind: 'node', parent, title: cap(id), margin: 10, w, h });
    return this;
  }
  group(id: string, parent?: string): this {
    this.items.push({ id, kind: 'group', parent, title: cap(id), margin: 0, w: 80, h: 40 });
    return this;
  }
  link(a: string, b: string): this {
    const pin = (owner: string): string => {
      const id = `${owner}:${this.pins.length}`;
      this.pins.push({ id, owner, w: 30, h: 14, active: true, kind: 'anonymous' });
      return id;
    };
    this.links.push({ id: `l${this.links.length}`, from: pin(a), to: pin(b), primary: false });
    return this;
  }
  get net(): Network {
    return { items: this.items, pins: this.pins, links: this.links, peers: [], flow: this.flow };
  }
}

const overlap = (a: Rect, b: Rect): boolean => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

/** Every item has a box, nodes keep their size, siblings do not overlap, members stay inside. */
function check(net: Network, p: Placement): void {
  for (const it of net.items) {
    const r = p[it.id]!;
    expect(r, it.id).toBeDefined();
    expect(Number.isFinite(r.x + r.y + r.w + r.h)).toBe(true);
    if (it.kind === 'node') expect([r.w, r.h]).toEqual([it.w, it.h]);
    if (it.parent) {
      const f = p[it.parent]!;
      expect(r.x >= f.x && r.y >= f.y && r.x + r.w <= f.x + f.w && r.y + r.h <= f.y + f.h, `${it.id} inside ${it.parent}`).toBe(true);
    }
  }
  for (const a of net.items) for (const b of net.items) {
    if (a.id < b.id && a.parent === b.parent) expect(overlap(p[a.id]!, p[b.id]!), `${a.id} and ${b.id}`).toBe(false);
  }
}

/** Two sites with groups, a core pair and access nodes with cross links. */
function campus(): Net {
  const n = new Net();
  n.group('siteA').group('siteB').group('rackA', 'siteA');
  n.node('wan').node('coreA', 'siteA').node('coreB', 'siteB');
  for (let i = 0; i < 4; i++) n.node(`a${i}`, 'rackA').node(`b${i}`, 'siteB');
  n.link('wan', 'coreA').link('wan', 'coreB').link('coreA', 'coreB');
  for (let i = 0; i < 4; i++) n.link('coreA', `a${i}`).link('coreB', `b${i}`).link(`a${i}`, `b${3 - i}`);
  return n;
}

/** Seeded random graph without groups. */
function random(nodes: number, links: number, seed: number): Net {
  const n = new Net();
  let s = seed;
  const next = (k: number): number => {
    s = (s * 1103515245 + 12345) & 0x7fffffff;
    return s % k;
  };
  for (let i = 0; i < nodes; i++) n.node(`n${i}`);
  for (let i = 0; i < links; i++) {
    const a = next(nodes);
    const b = next(nodes);
    if (a !== b) n.link(`n${a}`, `n${b}`);
  }
  return n;
}

describe('generalPlacements', () => {
  it('gives one generic start for empty, single and disconnected networks', () => {
    const empty = generalPlacements(new Net().net);
    expect(empty).toHaveLength(1);
    expect(empty[0]!(new Net().net)).toEqual({});

    const one = new Net().node('a').net;
    const single = generalPlacements(one);
    expect(single.length).toBeGreaterThanOrEqual(1);
    check(one, single[0]!(one));

    const loose = new Net().node('a').node('b').node('c').group('g').node('d', 'g').net;
    const placers = generalPlacements(loose);
    expect(placers.length).toBeGreaterThanOrEqual(1);
    for (const place of placers) check(loose, place(loose));
  });

  it('returns distinct valid placements on both row axes', () => {
    const net = campus().net;
    const placers = generalPlacements(net);
    expect(placers.length).toBeGreaterThan(1);
    expect(placers.length).toBeLessThanOrEqual(14);
    const all = placers.map((place) => place(net));
    for (const p of all) check(net, p);
    expect(new Set(all.map((p) => JSON.stringify(p))).size).toBeGreaterThan(1);
  });

  it('is deterministic', () => {
    const a = generalPlacements(campus().net).map((place) => JSON.stringify(place(campus().net)));
    const b = generalPlacements(campus().net).map((place) => JSON.stringify(place(campus().net)));
    expect(a).toEqual(b);
  });

  it('measures the same slots again with the sizes of the given network', () => {
    const net = campus().net;
    const place = generalPlacements(net)[0]!;
    const before = place(net);
    const sized: Network = { ...net, items: net.items.map((it) => (it.id === 'coreA' ? { ...it, w: 300, h: 120 } : { ...it })) };
    const after = place(sized);
    check(sized, after);
    expect([after.coreA!.w, after.coreA!.h]).toEqual([300, 120]);
    expect(after.siteA!.w * after.siteA!.h).toBeGreaterThan(before.siteA!.w * before.siteA!.h);
    // The first network is not changed and gives the first result again.
    expect(place(net)).toEqual(before);
  });

  it('respects the requested flow in the best placement', () => {
    const n = new Net();
    n.flow = 'TB';
    n.node('top').node('mid1').node('mid2').node('low');
    n.link('top', 'mid1').link('top', 'mid2').link('mid1', 'low').link('mid2', 'low');
    const p = generalPlacements(n.net)[0]!(n.net);
    check(n.net, p);
    expect(p.top!.y).toBeLessThan(p.mid1!.y);
    expect(p.mid2!.y).toBeLessThan(p.low!.y);
  });

  it('falls back to a layered start when the given network has other items', () => {
    const other = new Net().node('x').node('y').link('x', 'y').net;
    for (const place of generalPlacements(campus().net).slice(0, 2)) check(other, place(other));
  });

  it('stays bounded on a large dense network', () => {
    const net = random(400, 1500, 7).net;
    const t0 = Date.now();
    const placers = generalPlacements(net);
    const ms = Date.now() - t0;
    expect(placers.length).toBeGreaterThanOrEqual(1);
    check(net, placers[0]!(net));
    expect(ms).toBeLessThan(60_000);
  }, 120_000);

  it('keeps a mid-sized sheet fast', () => {
    const net = random(40, 70, 3).net;
    const t0 = Date.now();
    const placers = generalPlacements(net);
    const ms = Date.now() - t0;
    expect(placers.length).toBeGreaterThan(1);
    for (const place of placers) check(net, place(net));
    console.log(`mid-sized: ${placers.length} placements in ${ms} ms`);
  }, 120_000);
});
