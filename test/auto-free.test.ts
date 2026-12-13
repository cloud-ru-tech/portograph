import { describe, expect, it } from 'vitest';
import { placeFree } from '../src/auto/free.js';
import type { Cable, Caption, Item, Network, Pin, Placement, Rect } from '../src/auto/types.js';

function cap(text: string, font = 12): Caption {
  return {
    text,
    font,
    weight: font >= 12 ? 700 : 400,
    lineHeight: Math.round(font * 1.3),
    w: Math.max(12, Math.ceil(text.length * font * 0.6)),
    h: Math.round(font * 1.3),
  };
}

function makeNode(
  id: string,
  opts: Partial<Pick<Item, 'w' | 'h' | 'margin' | 'parent' | 'class' | 'role'>> = {},
): Item {
  return {
    id,
    kind: 'node',
    parent: opts.parent,
    title: cap(id, 12),
    w: opts.w ?? 96,
    h: opts.h ?? 48,
    margin: opts.margin ?? 8,
    class: opts.class,
    role: opts.role,
  };
}

function makeGroup(
  id: string,
  opts: Partial<Pick<Item, 'w' | 'h' | 'margin' | 'parent' | 'role'>> & { titleText?: string } = {},
): Item {
  return {
    id,
    kind: 'group',
    parent: opts.parent,
    title: cap(opts.titleText ?? id, 12),
    w: opts.w ?? 80,
    h: opts.h ?? 60,
    margin: opts.margin ?? 6,
    role: opts.role,
  };
}

function makePin(
  id: string,
  owner: string,
  opts: Partial<Pick<Pin, 'kind' | 'active' | 'w' | 'h' | 'label'>> = {},
): Pin {
  return {
    id,
    owner,
    kind: opts.kind ?? 'named',
    active: opts.active ?? true,
    w: opts.w ?? 18,
    h: opts.h ?? 12,
    label: opts.label,
  };
}

function makeCable(
  id: string,
  from: string,
  to: string,
  opts: Partial<Pick<Cable, 'primary' | 'label'>> = {},
): Cable {
  return {
    id,
    from,
    to,
    primary: opts.primary ?? true,
    label: opts.label,
  };
}

function centerOf(r: Rect): { x: number; y: number } {
  return { x: r.x + r.w / 2, y: r.y + r.h / 2 };
}

function distCenters(a: Rect, b: Rect): number {
  const ca = centerOf(a);
  const cb = centerOf(b);
  return Math.hypot(ca.x - cb.x, ca.y - cb.y);
}

function canvasBounds(p: Placement): { w: number; h: number } {
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const r of Object.values(p)) {
    if (r.x < minX) minX = r.x;
    if (r.x + r.w > maxX) maxX = r.x + r.w;
    if (r.y < minY) minY = r.y;
    if (r.y + r.h > maxY) maxY = r.y + r.h;
  }
  return { w: Math.max(1, maxX - minX), h: Math.max(1, maxY - minY) };
}

/**
 * Verify all universal placement invariants required by src/auto/types.ts and placeFree contract.
 */
function assertValidPlacement(net: Network, placement: Placement, minGap = 35.5): void {
  expect(Object.keys(placement).sort()).toEqual(net.items.map(i => i.id).sort());

  const itemById = new Map(net.items.map(i => [i.id, i]));

  // 1. Finite coordinates and exact node sizing / minimum group sizing
  for (const item of net.items) {
    const r = placement[item.id]!;
    expect(Number.isFinite(r.x), `${item.id}.x finite`).toBe(true);
    expect(Number.isFinite(r.y), `${item.id}.y finite`).toBe(true);
    expect(Number.isFinite(r.w), `${item.id}.w finite`).toBe(true);
    expect(Number.isFinite(r.h), `${item.id}.h finite`).toBe(true);

    if (item.kind === 'node') {
      expect(r.w, `${item.id} exact width`).toBe(item.w);
      expect(r.h, `${item.id} exact height`).toBe(item.h);
    } else {
      expect(r.w, `${item.id} min width`).toBeGreaterThanOrEqual(item.w - 1e-6);
      expect(r.h, `${item.id} min height`).toBeGreaterThanOrEqual(item.h - 1e-6);
    }
  }

  // 2. Strict parent containment with child margins and space below group title (title.h + 16)
  for (const item of net.items) {
    if (!item.parent || !itemById.has(item.parent)) continue;
    const parent = itemById.get(item.parent)!;
    if (parent.kind !== 'group') continue;
    const pr = placement[parent.id]!;
    const cr = placement[item.id]!;
    const titleStrip = parent.title.h + 16;

    expect(cr.x - item.margin, `${item.id} left inside ${parent.id}`).toBeGreaterThanOrEqual(pr.x + 8);
    expect(cr.x + cr.w + item.margin, `${item.id} right inside ${parent.id}`).toBeLessThanOrEqual(pr.x + pr.w - 8);
    expect(cr.y - item.margin, `${item.id} top below title of ${parent.id}`).toBeGreaterThanOrEqual(
      pr.y + titleStrip + 4,
    );
    expect(cr.y + cr.h + item.margin, `${item.id} bottom inside ${parent.id}`).toBeLessThanOrEqual(
      pr.y + pr.h - 8,
    );
  }

  // 3. Sibling separation: every pair of siblings + outward margins separated by >= minGap
  const byParent = new Map<string, Item[]>();
  for (const item of net.items) {
    const key = item.parent && itemById.has(item.parent) ? item.parent : '__root__';
    let list = byParent.get(key);
    if (!list) {
      list = [];
      byParent.set(key, list);
    }
    list.push(item);
  }

  for (const siblings of byParent.values()) {
    for (let i = 0; i < siblings.length; i++) {
      const a = siblings[i]!;
      const ra = placement[a.id]!;
      for (let j = i + 1; j < siblings.length; j++) {
        const b = siblings[j]!;
        const rb = placement[b.id]!;
        const gapX = Math.max(rb.x - (ra.x + ra.w), ra.x - (rb.x + rb.w)) - a.margin - b.margin;
        const gapY = Math.max(rb.y - (ra.y + ra.h), ra.y - (rb.y + rb.h)) - a.margin - b.margin;
        expect(
          Math.max(gapX, gapY),
          `siblings ${a.id} and ${b.id} separation (gapX=${gapX.toFixed(1)}, gapY=${gapY.toFixed(1)})`,
        ).toBeGreaterThanOrEqual(minGap);
      }
    }
  }

  // 4. Global node-node disjointness (even across different parent groups)
  const allNodes = net.items.filter(i => i.kind === 'node');
  for (let i = 0; i < allNodes.length; i++) {
    const a = allNodes[i]!;
    const ra = placement[a.id]!;
    for (let j = i + 1; j < allNodes.length; j++) {
      const b = allNodes[j]!;
      const rb = placement[b.id]!;
      const gapX = Math.max(rb.x - (ra.x + ra.w), ra.x - (rb.x + rb.w)) - a.margin - b.margin;
      const gapY = Math.max(rb.y - (ra.y + ra.h), ra.y - (rb.y + rb.h)) - a.margin - b.margin;
      expect(
        Math.max(gapX, gapY),
        `global nodes ${a.id} and ${b.id} non-overlap`,
      ).toBeGreaterThanOrEqual(minGap);
    }
  }
}

describe('placeFree', () => {
  it('handles empty network, single node, and empty groups', () => {
    const empty: Network = { items: [], pins: [], links: [], peers: [] };
    expect(placeFree(empty, 0)).toEqual({});
    expect(placeFree(empty, 1)).toEqual({});

    const solo: Network = {
      items: [
        makeNode('n1', { w: 110, h: 52, margin: 10 }),
        makeGroup('emptyG', { w: 120, h: 70, margin: 8, titleText: 'Empty Region' }),
        makeGroup('parentG', { w: 90, h: 70, margin: 6 }),
        makeGroup('nestedEmptyG', { parent: 'parentG', w: 80, h: 50, margin: 4 }),
      ],
      pins: [],
      links: [],
      peers: [],
    };

    for (const v of [0, 1]) {
      const p = placeFree(solo, v);
      assertValidPlacement(solo, p);
      expect(p['emptyG']).toBeDefined();
      expect(p['nestedEmptyG']).toBeDefined();
    }
  });

  it('is strictly deterministic and supports iterative port-sizing re-runs', () => {
    const net: Network = {
      items: [
        makeNode('a', { w: 90, h: 48, margin: 8 }),
        makeNode('b', { w: 100, h: 48, margin: 8 }),
        makeNode('c', { w: 95, h: 54, margin: 12 }),
      ],
      pins: [
        makePin('a.1', 'a'),
        makePin('a.2', 'a'),
        makePin('b.1', 'b'),
        makePin('b.2', 'b'),
        makePin('c.1', 'c'),
      ],
      links: [
        makeCable('e1', 'a.1', 'b.1'),
        makeCable('e2', 'a.2', 'b.2'),
        makeCable('e3', 'b.2', 'c.1'),
      ],
      peers: [],
    };

    const p0a = placeFree(net, 0);
    const p0b = placeFree(net, 0);
    expect(p0a).toEqual(p0b);
    assertValidPlacement(net, p0a);

    // Simulate second pass after port measurement increases node b size & margin
    const resized: Network = {
      ...net,
      items: net.items.map(it =>
        it.id === 'b' ? { ...it, w: 175, h: 86, margin: 18 } : it,
      ),
    };
    const pResized = placeFree(resized, 0);
    assertValidPlacement(resized, pResized);
    expect(pResized['b']!.w).toBe(175);
    expect(pResized['b']!.h).toBe(86);
  });

  it('handles parallel cables, shared pins, self-loops, and link label clearance', () => {
    const net: Network = {
      items: [
        makeNode('sw', { w: 100, h: 56, margin: 10 }),
        makeNode('srv', { w: 110, h: 56, margin: 10 }),
        makeNode('peer', { w: 96, h: 48, margin: 8 }),
      ],
      pins: [
        makePin('sw.100g#1', 'sw'),
        makePin('sw.100g#2', 'sw'),
        makePin('sw.loop', 'sw'),
        makePin('srv.n0', 'srv'),
        makePin('srv.n1', 'srv'),
        makePin('peer.p1', 'peer'),
      ],
      links: [
        makeCable('c1', 'sw.100g#1', 'srv.n0', { label: cap('100G-TRUNK-PRIMARY', 10) }),
        makeCable('c2', 'sw.100g#2', 'srv.n1'),
        makeCable('c3', 'sw.100g#1', 'peer.p1'), // shared pin sw.100g#1
        makeCable('c4', 'sw.loop', 'sw.loop', { label: cap('loopback', 10) }), // self-loop
      ],
      peers: [],
    };

    for (const v of [0, 1]) {
      const p = placeFree(net, v);
      assertValidPlacement(net, p);
      // Verify extra label clearance between sw and srv
      const rSw = p['sw']!;
      const rSrv = p['srv']!;
      const gapX = Math.max(rSrv.x - (rSw.x + rSw.w), rSw.x - (rSrv.x + rSrv.w)) - 20;
      const gapY = Math.max(rSrv.y - (rSw.y + rSw.h), rSw.y - (rSrv.y + rSrv.h)) - 20;
      const lbl = net.links[0]!.label!;
      // On whichever axis separates sw and srv, clearance accommodates the label
      if (gapX >= gapY) {
        expect(gapX).toBeGreaterThanOrEqual(36 + lbl.w);
      } else {
        expect(gapY).toBeGreaterThanOrEqual(36 + lbl.h);
      }
    }
  });

  it('handles group frame endpoints (node-to-group, group-to-group, empty group, and boundary link)', () => {
    const net: Network = {
      items: [
        makeGroup('siteA', { titleText: 'Site A', margin: 10 }),
        makeNode('a1', { parent: 'siteA' }),
        makeNode('a2', { parent: 'siteA' }),
        makeGroup('siteB', { titleText: 'Site B', margin: 10 }),
        makeNode('b1', { parent: 'siteB' }),
        makeGroup('wanCloud', { titleText: 'WAN Cloud', w: 130, h: 72, margin: 12 }), // empty group endpoint!
        makeNode('edge', { w: 96, h: 48, margin: 8 }),
      ],
      pins: [
        makePin('siteA.ext', 'siteA', { kind: 'frame' }),
        makePin('siteA.in', 'siteA', { kind: 'frame' }),
        makePin('siteB.ext', 'siteB', { kind: 'frame' }),
        makePin('wan.1', 'wanCloud', { kind: 'frame' }),
        makePin('wan.2', 'wanCloud', { kind: 'frame' }),
        makePin('a1.p1', 'a1'),
        makePin('a2.p1', 'a2'),
        makePin('b1.p1', 'b1'),
        makePin('edge.p1', 'edge'),
      ],
      links: [
        makeCable('l1', 'a1.p1', 'a2.p1'),
        makeCable('l2', 'a2.p1', 'siteA.in'), // child-to-parent-frame boundary cable
        makeCable('l3', 'siteA.ext', 'wan.1'), // group-to-empty-group
        makeCable('l4', 'wan.2', 'siteB.ext'), // empty-group-to-group
        makeCable('l5', 'edge.p1', 'siteB.ext'), // node-to-group
      ],
      peers: [],
    };

    for (const v of [0, 1]) {
      const p = placeFree(net, v);
      assertValidPlacement(net, p);
      // wanCloud sits between siteA and siteB
      const dAB = distCenters(p['siteA']!, p['siteB']!);
      const dAW = distCenters(p['siteA']!, p['wanCloud']!);
      const dWB = distCenters(p['wanCloud']!, p['siteB']!);
      expect(dAW + dWB).toBeLessThan(dAB * 2.5);
    }
  });

  it('handles 3-level nested hierarchies cleanly', () => {
    const net: Network = {
      items: [
        makeGroup('region', { titleText: 'Region West' }),
        makeGroup('az1', { parent: 'region', titleText: 'AZ 1' }),
        makeGroup('az2', { parent: 'region', titleText: 'AZ 2' }),
        makeGroup('subWeb', { parent: 'az1', titleText: 'Web Subnet' }),
        makeGroup('subApp', { parent: 'az1', titleText: 'App Subnet' }),
        makeGroup('subDb', { parent: 'az2', titleText: 'DB Subnet' }),
        makeNode('web1', { parent: 'subWeb' }),
        makeNode('web2', { parent: 'subWeb' }),
        makeNode('app1', { parent: 'subApp' }),
        makeNode('app2', { parent: 'subApp' }),
        makeNode('db', { parent: 'subDb', w: 112, h: 56 }),
      ],
      pins: [
        makePin('w1', 'web1'),
        makePin('w2', 'web2'),
        makePin('a1i', 'app1'),
        makePin('a1o', 'app1'),
        makePin('a2i', 'app2'),
        makePin('a2o', 'app2'),
        makePin('d1', 'db'),
        makePin('d2', 'db'),
      ],
      links: [
        makeCable('e1', 'w1', 'a1i'),
        makeCable('e2', 'w2', 'a2i'),
        makeCable('e3', 'a1o', 'd1'),
        makeCable('e4', 'a2o', 'd2'),
      ],
      peers: [
        ['web1', 'web2'],
        ['app1', 'app2'],
      ],
      flow: 'LR',
    };

    for (const v of [0, 1]) {
      const p = placeFree(net, v);
      assertValidPlacement(net, p);
      // Flow LR: subWeb left of subApp left of subDb
      expect(centerOf(p['subWeb']!).x).toBeLessThan(centerOf(p['subApp']!).x);
      expect(centerOf(p['subApp']!).x).toBeLessThan(centerOf(p['subDb']!).x);
    }
  });

  it('respects flow preferences (LR, RL, TB, BT) on chains', () => {
    const baseItems = ['n1', 'n2', 'n3', 'n4', 'n5'].map(id => makeNode(id));
    const basePins: Pin[] = [];
    const baseLinks: Cable[] = [];
    for (let i = 0; i < 4; i++) {
      const a = `n${i + 1}`;
      const b = `n${i + 2}`;
      basePins.push(makePin(`${a}.out`, a), makePin(`${b}.in`, b));
      baseLinks.push(makeCable(`e${i + 1}`, `${a}.out`, `${b}.in`, { primary: true }));
    }

    const lr = placeFree({ items: baseItems, pins: basePins, links: baseLinks, peers: [], flow: 'LR' }, 0);
    assertValidPlacement({ items: baseItems, pins: basePins, links: baseLinks, peers: [], flow: 'LR' }, lr);
    expect(centerOf(lr['n1']!).x).toBeLessThan(centerOf(lr['n5']!).x);

    const rl = placeFree({ items: baseItems, pins: basePins, links: baseLinks, peers: [], flow: 'RL' }, 0);
    assertValidPlacement({ items: baseItems, pins: basePins, links: baseLinks, peers: [], flow: 'RL' }, rl);
    expect(centerOf(rl['n1']!).x).toBeGreaterThan(centerOf(rl['n5']!).x);

    const tb = placeFree({ items: baseItems, pins: basePins, links: baseLinks, peers: [], flow: 'TB' }, 0);
    assertValidPlacement({ items: baseItems, pins: basePins, links: baseLinks, peers: [], flow: 'TB' }, tb);
    expect(centerOf(tb['n1']!).y).toBeLessThan(centerOf(tb['n5']!).y);

    const bt = placeFree({ items: baseItems, pins: basePins, links: baseLinks, peers: [], flow: 'BT' }, 0);
    assertValidPlacement({ items: baseItems, pins: basePins, links: baseLinks, peers: [], flow: 'BT' }, bt);
    expect(centerOf(bt['n1']!).y).toBeGreaterThan(centerOf(bt['n5']!).y);
  });

  it('keeps peer pairs close together even on hubs and with secondary links', () => {
    const items: Item[] = [makeNode('hub', { w: 110, h: 90 })];
    const pins: Pin[] = [];
    const links: Cable[] = [];
    for (let i = 1; i <= 8; i++) {
      items.push(makeNode(`L${i}`));
      pins.push(makePin(`hub.p${i}`, 'hub'), makePin(`L${i}.up`, `L${i}`));
      links.push(makeCable(`up${i}`, `hub.p${i}`, `L${i}.up`, { primary: true }));
    }
    const peers = [
      ['L1', 'L2'],
      ['L3', 'L4'],
      ['L5', 'L6'],
      ['L7', 'L8'],
    ];
    // Add a non-primary cross link to verify primary + peers remain coherent
    pins.push(makePin('L1.bk', 'L1'), makePin('L5.bk', 'L5'));
    links.push(makeCable('sec', 'L1.bk', 'L5.bk', { primary: false }));

    const net: Network = { items, pins, links, peers };
    const p0 = placeFree(net, 0);
    const p1 = placeFree(net, 1);
    assertValidPlacement(net, p0);
    assertValidPlacement(net, p1);

    // Average peer distance is significantly smaller than average non-peer leaf distance
    let peerSum = 0;
    for (const [a, b] of peers) peerSum += distCenters(p0[a!]!, p0[b!]!);
    const avgPeer = peerSum / peers.length;

    let nonPeerSum = 0;
    let nonPeerCnt = 0;
    const peerSet = new Set(peers.map(([a, b]) => `${a}-${b}`));
    for (let i = 1; i <= 8; i++) {
      for (let j = i + 1; j <= 8; j++) {
        if (peerSet.has(`L${i}-L${j}`)) continue;
        nonPeerSum += distCenters(p0[`L${i}`]!, p0[`L${j}`]!);
        nonPeerCnt++;
      }
    }
    expect(avgPeer).toBeLessThan((nonPeerSum / nonPeerCnt) * 0.85);

    // Variant 0 and Variant 1 should produce genuinely distinct placements
    const maxDiff = Math.max(
      ...items.map(it => Math.hypot(p0[it.id]!.x - p1[it.id]!.x, p0[it.id]!.y - p1[it.id]!.y)),
    );
    expect(maxDiff).toBeGreaterThan(20);
  });

  it('respects aspect preference when packing disconnected components', () => {
    const items: Item[] = [];
    for (let i = 1; i <= 8; i++) {
      items.push(makeNode(`iso${i}`, { w: 100, h: 50, margin: 8 }));
    }
    const wideNet: Network = { items, pins: [], links: [], peers: [], aspect: 3.0 };
    const tallNet: Network = { items, pins: [], links: [], peers: [], aspect: 0.4 };

    const pWide = placeFree(wideNet, 0);
    const pTall = placeFree(tallNet, 0);
    assertValidPlacement(wideNet, pWide);
    assertValidPlacement(tallNet, pTall);

    const bWide = canvasBounds(pWide);
    const bTall = canvasBounds(pTall);
    expect(bWide.w / bWide.h).toBeGreaterThan(bTall.w / bTall.h);
  });

  it('handles ungrouped dense bipartite and grouped 3-tier fabric with distinct variant 0 vs 1', () => {
    // 1. Ungrouped K_{4,10}
    const bipItems: Item[] = [];
    const bipPins: Pin[] = [];
    const bipLinks: Cable[] = [];
    for (let s = 1; s <= 4; s++) bipItems.push(makeNode(`S${s}`, { w: 180, h: 48 }));
    for (let l = 1; l <= 10; l++) bipItems.push(makeNode(`L${l}`, { w: 120, h: 48 }));
    for (let s = 1; s <= 4; s++) {
      for (let l = 1; l <= 10; l++) {
        const pf = `S${s}.p${l}`;
        const pt = `L${l}.p${s}`;
        bipPins.push(makePin(pf, `S${s}`), makePin(pt, `L${l}`));
        bipLinks.push(makeCable(`b-${s}-${l}`, pf, pt, { primary: true }));
      }
    }
    const bipNet: Network = { items: bipItems, pins: bipPins, links: bipLinks, peers: [] };
    assertValidPlacement(bipNet, placeFree(bipNet, 0));
    assertValidPlacement(bipNet, placeFree(bipNet, 1));

    // 2. Grouped 3-tier fabric (8 spines + 32 leaf groups + 32 hosts = 72 nodes, 34 groups, 288 cables)
    const fabItems: Item[] = [
      makeGroup('spines', { titleText: 'Spines' }),
      makeGroup('hosts', { titleText: 'Hosts' }),
    ];
    const fabPins: Pin[] = [];
    const fabLinks: Cable[] = [];
    for (let s = 1; s <= 8; s++) {
      fabItems.push(makeNode(`S${s}`, { parent: 'spines', w: 260, h: 48, margin: 6 }));
    }
    for (let l = 1; l <= 32; l++) {
      fabItems.push(makeGroup(`lg${l}`, { titleText: `Leaf ${l}` }));
      fabItems.push(makeNode(`L${l}`, { parent: `lg${l}`, w: 140, h: 48, margin: 6 }));
      fabItems.push(makeNode(`H${l}`, { parent: 'hosts', w: 72, h: 40, margin: 6 }));
      fabPins.push(makePin(`L${l}.h`, `L${l}`), makePin(`H${l}.u`, `H${l}`));
      fabLinks.push(makeCable(`lh-${l}`, `L${l}.h`, `H${l}.u`, { primary: true }));
      for (let s = 1; s <= 8; s++) {
        const pf = `S${s}.l${l}`;
        const pt = `L${l}.s${s}`;
        fabPins.push(makePin(pf, `S${s}`), makePin(pt, `L${l}`));
        fabLinks.push(makeCable(`sl-${s}-${l}`, pf, pt, { primary: true }));
      }
    }
    const fabNet: Network = { items: fabItems, pins: fabPins, links: fabLinks, peers: [], flow: 'TB' };

    const t0 = performance.now();
    const fp0 = placeFree(fabNet, 0);
    const dt0 = performance.now() - t0;
    const fp1 = placeFree(fabNet, 1);

    assertValidPlacement(fabNet, fp0);
    assertValidPlacement(fabNet, fp1);
    expect(dt0).toBeLessThan(1000);

    // Variant 0 keeps spines -> leaves -> hosts cleanly ordered top to bottom
    expect(centerOf(fp0['spines']!).y).toBeLessThan(centerOf(fp0['lg1']!).y);
    expect(centerOf(fp0['lg1']!).y).toBeLessThan(centerOf(fp0['hosts']!).y);

    // Variant 1 wraps wide frontiers into a more compact width than variant 0
    expect(canvasBounds(fp1).w).toBeLessThan(canvasBounds(fp0).w);
  });

  it('runs subsecond on 100 nodes / 300 cables and bounds worst-case 220-node graphs', () => {
    // 100 nodes across 10 groups, 300 cables
    const items: Item[] = [];
    const pins: Pin[] = [];
    const links: Cable[] = [];
    for (let g = 0; g < 10; g++) {
      items.push(makeGroup(`G${g}`, { titleText: `Cluster ${g}` }));
      for (let k = 0; k < 10; k++) {
        const nid = `N${g}_${k}`;
        items.push(makeNode(nid, { parent: `G${g}`, w: 88, h: 44, margin: 6 }));
      }
    }
    let eIdx = 0;
    for (let i = 0; i < 300; i++) {
      const aG = i % 10;
      const aK = Math.floor(i / 10) % 10;
      const bG = (aG + 1 + (i % 3)) % 10;
      const bK = (aK + 3 + Math.floor(i / 30)) % 10;
      const a = `N${aG}_${aK}`;
      const b = `N${bG}_${bK}`;
      const pa = `${a}.p${eIdx}`;
      const pb = `${b}.p${eIdx}`;
      pins.push(makePin(pa, a), makePin(pb, b));
      links.push(makeCable(`e${eIdx++}`, pa, pb, { primary: i % 3 !== 0 }));
    }

    const net100: Network = { items, pins, links, peers: [['N0_0', 'N0_1'], ['N5_0', 'N5_1']] };
    const t0 = performance.now();
    const p100 = placeFree(net100, 0);
    const ms100 = performance.now() - t0;

    assertValidPlacement(net100, p100);
    expect(ms100, `100-node 300-cable runtime (${ms100.toFixed(1)}ms)`).toBeLessThan(1000);

    // Worst-case large ungrouped graph (220 nodes, 440 links) stays bounded
    const bigItems: Item[] = [];
    const bigPins: Pin[] = [];
    const bigLinks: Cable[] = [];
    for (let i = 0; i < 220; i++) {
      bigItems.push(makeNode(`B${i}`, { w: 72, h: 36, margin: 4 }));
    }
    for (let i = 0; i < 220; i++) {
      const j1 = (i + 1) % 220;
      const j2 = (i + 17) % 220;
      bigPins.push(
        makePin(`B${i}.a`, `B${i}`),
        makePin(`B${j1}.b`, `B${j1}`),
        makePin(`B${i}.c`, `B${i}`),
        makePin(`B${j2}.d`, `B${j2}`),
      );
      bigLinks.push(
        makeCable(`m${i}`, `B${i}.a`, `B${j1}.b`, { primary: true }),
        makeCable(`s${i}`, `B${i}.c`, `B${j2}.d`, { primary: false }),
      );
    }
    const bigNet: Network = { items: bigItems, pins: bigPins, links: bigLinks, peers: [] };
    const tBig = performance.now();
    const pBig = placeFree(bigNet, 0);
    const msBig = performance.now() - tBig;

    assertValidPlacement(bigNet, pBig);
    expect(msBig, `220-node worst-case runtime (${msBig.toFixed(1)}ms)`).toBeLessThan(2000);
  });

  it('produces distinct valid variant 0 and variant 1 candidates on small, nested, and multi-component topologies', () => {
    // Small 2-node parallel links (no flow -> different orientation; with flow -> different spacing)
    const twoNoFlow: Network = {
      items: [makeNode('sw', { w: 100, h: 52 }), makeNode('srv', { w: 110, h: 52 })],
      pins: [makePin('sw.1', 'sw'), makePin('sw.2', 'sw'), makePin('srv.1', 'srv'), makePin('srv.2', 'srv')],
      links: [makeCable('e1', 'sw.1', 'srv.1'), makeCable('e2', 'sw.2', 'srv.2')],
      peers: [],
    };
    const t0 = placeFree(twoNoFlow, 0);
    const t1 = placeFree(twoNoFlow, 1);
    assertValidPlacement(twoNoFlow, t0);
    assertValidPlacement(twoNoFlow, t1);
    const b0 = canvasBounds(t0);
    const b1 = canvasBounds(t1);
    // Variant 0 is landscape while variant 1 offers portrait alternative
    expect(b0.w > b0.h).toBe(true);
    expect(b1.h > b1.w).toBe(true);

    // Multi-component nested groups with idle nodes, core role, and shared pin
    const multiComp: Network = {
      items: [
        makeGroup('core', { titleText: 'Core', role: 'core' }),
        makeGroup('upper', { titleText: 'Upper' }),
        makeGroup('nb', { titleText: 'Neighbour' }),
        makeGroup('town', { titleText: 'Town' }),
        makeGroup('east', { parent: 'town', titleText: 'East' }),
        makeGroup('south', { parent: 'town', titleText: 'South' }),
        makeGroup('upper2', { titleText: 'Upper 2' }),
        makeNode('c1', { parent: 'core', w: 140, h: 120 }),
        makeNode('c2', { parent: 'core', w: 120, h: 72 }),
        makeNode('u1', { parent: 'upper', w: 110, h: 64 }),
        makeNode('nb1', { parent: 'nb', w: 130, h: 96 }),
        makeNode('nb2', { parent: 'nb', w: 120, h: 72 }),
        makeNode('e1', { parent: 'east', w: 100, h: 52 }),
        makeNode('s1', { parent: 'south', w: 100, h: 48 }),
        makeNode('u4', { parent: 'upper2', w: 110, h: 68 }),
        makeNode('u5', { parent: 'upper2', w: 110, h: 68 }),
        makeNode('u6', { parent: 'upper2', w: 110, h: 68 }), // isolated inside group
        makeNode('u7', { parent: 'upper2', w: 110, h: 68 }), // isolated inside group
        makeNode('u8', { parent: 'upper2', w: 110, h: 68 }),
      ],
      pins: [
        makePin('u1.shared', 'u1'),
        makePin('u1.p2', 'u1'),
        makePin('u1.p3', 'u1'),
        makePin('c1.p1', 'c1'),
        makePin('c2.p1', 'c2'),
        makePin('nb1.p1', 'nb1'),
        makePin('nb2.p1', 'nb2'),
        makePin('u4.p1', 'u4'),
        makePin('u5.p1', 'u5'),
        makePin('u8.p1', 'u8'),
        makePin('e1.p1', 'e1'),
        makePin('e1.p2', 'e1'),
        makePin('s1.p1', 's1'),
      ],
      links: [
        makeCable('l1', 'u1.shared', 'c1.p1'),
        makeCable('l2', 'u1.shared', 'nb2.p1'), // shared pin
        makeCable('l3', 'u1.p2', 'c2.p1'),
        makeCable('l4', 'u1.p3', 'nb1.p1'),
        makeCable('l5', 'u4.p1', 'u5.p1'),
        makeCable('l6', 'u8.p1', 'e1.p2'),
        makeCable('l7', 'e1.p1', 's1.p1'),
      ],
      peers: [],
    };
    const m0 = placeFree(multiComp, 0);
    const m1 = placeFree(multiComp, 1);
    assertValidPlacement(multiComp, m0);
    assertValidPlacement(multiComp, m1);
    const diff = Math.max(
      ...multiComp.items.map(it => Math.hypot(m0[it.id]!.x - m1[it.id]!.x, m0[it.id]!.y - m1[it.id]!.y)),
    );
    expect(diff).toBeGreaterThan(20);

    // Non-finite or negative variant inputs degrade deterministically without throwing
    expect(placeFree(twoNoFlow, -1)).toEqual(t1);
    expect(placeFree(twoNoFlow, Number.NaN)).toEqual(t0);
  });

  it('defensively tolerates broken parent references and cyclic parent pointers', () => {
    const broken: Network = {
      items: [
        makeGroup('ga', { parent: 'gb' }),
        makeGroup('gb', { parent: 'ga' }),
        makeNode('orphan', { parent: 'nonexistent' }),
        makeNode('underNode', { parent: 'orphan' }),
      ],
      pins: [makePin('o.1', 'orphan'), makePin('u.1', 'underNode')],
      links: [makeCable('e1', 'o.1', 'u.1')],
      peers: [],
    };
    const p = placeFree(broken, 0);
    expect(Object.keys(p).sort()).toEqual(['ga', 'gb', 'orphan', 'underNode']);
    for (const r of Object.values(p)) {
      expect(Number.isFinite(r.x) && Number.isFinite(r.y)).toBe(true);
    }
  });
});
