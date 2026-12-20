import { describe, expect, it } from 'vitest';
import { routeCables } from '../src/auto/route.js';
import type { Body, Cable, Caption, Face, Item, Network, Pin, Point, Rect, Scene, Terminal, Wire } from '../src/auto/types.js';

const caption = (text: string, w = text.length * 7 + 6, h = 14): Caption => ({ text, w, h, font: 12, weight: 400, lineHeight: 14 });

class Builder {
  items: Body[] = [];
  pins: Terminal[] = [];
  links: Cable[] = [];

  node(id: string, x: number, y: number, w = 120, h = 60, parent?: string): Body {
    const b: Body = { id, kind: 'node', parent, title: caption(id), margin: 6, x, y, w, h, titleBox: { x: x + 8, y: y + h / 2 - 7, w: Math.min(w - 16, id.length * 7), h: 14 } };
    this.items.push(b);
    return b;
  }

  group(id: string, x: number, y: number, w: number, h: number, parent?: string): Body {
    const b: Body = { id, kind: 'group', parent, title: caption(id), margin: 6, x, y, w, h, titleBox: { x: x + 8, y: y + 6, w: id.length * 7 + 6, h: 14 } };
    this.items.push(b);
    return b;
  }

  /** Pin centered on the edge of its owner at `at` pixels from the top or left corner. */
  pin(id: string, owner: Body, side: Face, at: number, kind: Pin['kind'] = 'named'): Terminal {
    const w = side === 'N' || side === 'S' ? 24 : 12;
    const h = side === 'N' || side === 'S' ? 12 : 24;
    let cx: number;
    let cy: number;
    if (side === 'N') { cx = owner.x + at; cy = owner.y; }
    else if (side === 'S') { cx = owner.x + at; cy = owner.y + owner.h; }
    else if (side === 'W') { cx = owner.x; cy = owner.y + at; }
    else { cx = owner.x + owner.w; cy = owner.y + at; }
    const t: Terminal = { id, owner: owner.id, kind, active: true, side, x: cx - w / 2, y: cy - h / 2, w, h };
    this.pins.push(t);
    return t;
  }

  link(id: string, from: Terminal, to: Terminal, label?: string): Cable {
    const c: Cable = { id, from: from.id, to: to.id, primary: false, ...(label ? { label: caption(label) } : {}) };
    this.links.push(c);
    return c;
  }

  build(): { net: Network; scene: Scene } {
    const items: Item[] = this.items.map(({ x: _x, y: _y, titleBox: _t, ...rest }) => ({ ...rest }));
    const pins: Pin[] = this.pins.map(({ x: _x, y: _y, side: _s, ...rest }) => ({ ...rest }));
    return { net: { items, pins, links: this.links, peers: [] }, scene: { items: this.items, pins: this.pins } };
  }
}

const center = (r: Rect): Point => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });
const outward: Record<Face, Point> = { N: { x: 0, y: -1 }, S: { x: 0, y: 1 }, E: { x: 1, y: 0 }, W: { x: -1, y: 0 } };

/** True if the segment a-b passes through the open interior of r. */
function segmentHitsRect(a: Point, b: Point, r: Rect): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const clip = (p: number, q: number) => {
    if (p === 0) return q > 0;
    const t = q / p;
    if (p < 0) { if (t > t1) return false; if (t > t0) t0 = t; }
    else { if (t < t0) return false; if (t < t1) t1 = t; }
    return true;
  };
  const e = 1e-6;
  if (!clip(-dx, a.x - (r.x + e)) || !clip(dx, r.x + r.w - e - a.x) || !clip(-dy, a.y - (r.y + e)) || !clip(dy, r.y + r.h - e - a.y)) return false;
  return t1 - t0 > 1e-9;
}

function overlapRect(a: Rect, b: Rect): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

function segments(w: Wire): [Point, Point][] {
  const out: [Point, Point][] = [];
  for (let k = 0; k + 1 < w.points.length; k++) out.push([w.points[k]!, w.points[k + 1]!]);
  return out;
}

/** Independent checks of the routing contract. Returns a list of problems. */
function audit(net: Network, scene: Scene, wires: Wire[]): string[] {
  const problems: string[] = [];
  const pins = new Map(scene.pins.map((p) => [p.id, p]));
  const parent = new Map(scene.items.map((b) => [b.id, b.parent]));
  const inside = (id: string, g: string) => { for (let c = parent.get(id); c; c = parent.get(c)) if (c === g) return true; return false; };
  if (wires.length !== net.links.length) problems.push('wire count differs');
  const allSegs: { wire: string; a: Point; b: Point }[] = [];
  for (const w of wires) {
    const pa = pins.get(w.from)!;
    const pb = pins.get(w.to)!;
    const pts = w.points;
    if (pts.length < 2 || pts.some((p) => !Number.isFinite(p.x) || !Number.isFinite(p.y))) { problems.push(`${w.id}: bad points`); continue; }
    const ca = center(pa);
    const cb = center(pb);
    if (pts[0]!.x !== ca.x || pts[0]!.y !== ca.y) problems.push(`${w.id}: does not start at pin center`);
    if (pts.at(-1)!.x !== cb.x || pts.at(-1)!.y !== cb.y) problems.push(`${w.id}: does not end at pin center`);
    const dirOf = (p: Terminal, other: Terminal) => {
      const o = outward[p.side];
      const inward = p.kind === 'frame' && inside(other.owner, p.owner);
      return inward ? { x: -o.x, y: -o.y } : o;
    };
    const da = dirOf(pa, pb);
    const db = dirOf(pb, pa);
    const s0 = { x: pts[1]!.x - pts[0]!.x, y: pts[1]!.y - pts[0]!.y };
    const s1 = { x: pts.at(-2)!.x - pts.at(-1)!.x, y: pts.at(-2)!.y - pts.at(-1)!.y };
    if (s0.x * da.x + s0.y * da.y <= 0) problems.push(`${w.id}: leaves ${pa.id} on the wrong side`);
    if (s1.x * db.x + s1.y * db.y <= 0) problems.push(`${w.id}: enters ${pb.id} on the wrong side`);
    segments(w).forEach(([a, b], k, all) => {
      const fan = k === 0 || k === all.length - 1;
      if (!fan && a.x !== b.x && a.y !== b.y) problems.push(`${w.id}: diagonal segment away from a pin`);
      allSegs.push({ wire: w.id, a, b });
      for (const body of scene.items) {
        if (body.kind === 'node' && segmentHitsRect(a, b, body)) problems.push(`${w.id}: crosses node ${body.id}`);
        if (body.kind === 'group' && segmentHitsRect(a, b, body.titleBox)) problems.push(`${w.id}: crosses title of ${body.id}`);
      }
      for (const p of scene.pins) {
        if (p.id === pa.id || p.id === pb.id) continue;
        if (segmentHitsRect(a, b, p)) problems.push(`${w.id}: crosses pin ${p.id}`);
      }
    });
  }
  // Collinear overlap between different wires.
  const tol = 0.5;
  for (let i = 0; i < allSegs.length; i++) {
    const s = allSegs[i]!;
    for (let j = i + 1; j < allSegs.length; j++) {
      const t = allSegs[j]!;
      if (s.wire === t.wire) continue;
      const sh = s.a.y === s.b.y;
      const th = t.a.y === t.b.y;
      const sv = s.a.x === s.b.x;
      const tv = t.a.x === t.b.x;
      if (sh && th && Math.abs(s.a.y - t.a.y) < tol) {
        const lo = Math.max(Math.min(s.a.x, s.b.x), Math.min(t.a.x, t.b.x));
        const hi = Math.min(Math.max(s.a.x, s.b.x), Math.max(t.a.x, t.b.x));
        if (hi - lo > tol) problems.push(`${s.wire} and ${t.wire} overlap horizontally at y=${s.a.y}`);
      } else if (sv && tv && Math.abs(s.a.x - t.a.x) < tol) {
        const lo = Math.max(Math.min(s.a.y, s.b.y), Math.min(t.a.y, t.b.y));
        const hi = Math.min(Math.max(s.a.y, s.b.y), Math.max(t.a.y, t.b.y));
        if (hi - lo > tol) problems.push(`${s.wire} and ${t.wire} overlap vertically at x=${s.a.x}`);
      }
    }
  }
  // Labels.
  const boxes: { id: string; r: Rect }[] = [];
  for (const w of wires) {
    if (!w.label) { if (w.labelBox) problems.push(`${w.id}: label box without label`); continue; }
    const r = w.labelBox;
    if (!r) { problems.push(`${w.id}: missing label box`); continue; }
    if (r.w !== w.label.w || r.h !== w.label.h) problems.push(`${w.id}: label box size differs`);
    for (const b of scene.items) {
      if (b.kind === 'node' && overlapRect(r, b)) problems.push(`${w.id}: label over node ${b.id}`);
      if (overlapRect(r, b.titleBox)) problems.push(`${w.id}: label over title ${b.id}`);
    }
    for (const p of scene.pins) if (overlapRect(r, p)) problems.push(`${w.id}: label over pin ${p.id}`);
    for (const o of boxes) if (overlapRect(r, o.r)) problems.push(`${w.id}: label over label of ${o.id}`);
    boxes.push({ id: w.id, r });
    for (const s of allSegs) {
      if (segmentHitsRect(s.a, s.b, r)) problems.push(s.wire === w.id ? `${w.id}: own line through label` : `${s.wire}: crosses label of ${w.id}`);
    }
  }
  return problems;
}

const RECORDED = "[[\"l1\",[{\"x\":120,\"y\":20},{\"x\":355.8333333333333,\"y\":20},{\"x\":355.8333333333333,\"y\":320},{\"x\":400,\"y\":320}],{\"x\":358.8333333333333,\"y\":69,\"w\":27,\"h\":14}],[\"l2\",[{\"x\":400,\"y\":20},{\"x\":372,\"y\":20},{\"x\":372,\"y\":38},{\"x\":165,\"y\":38},{\"x\":165,\"y\":320},{\"x\":120,\"y\":320}],{\"x\":168,\"y\":67,\"w\":27,\"h\":14}],[\"l3\",[{\"x\":40,\"y\":60},{\"x\":40,\"y\":256.44444444444446},{\"x\":440,\"y\":256.44444444444446},{\"x\":440,\"y\":300}],null],[\"l4\",[{\"x\":480,\"y\":60},{\"x\":480,\"y\":288},{\"x\":80,\"y\":288},{\"x\":80,\"y\":300}],null],[\"l5\",[{\"x\":120,\"y\":45},{\"x\":400,\"y\":45}],null]]";

describe('routeCables', () => {
  it('keeps every route when the lower bound skips relaxations', () => {
    // Four nodes around a blocker: the cables cross and bend, so many open
    // states are reached again at a higher edge cost. The wires were recorded
    // with the search before the bound (release 0.7.1).
    const b = new Builder();
    const a = b.node('a', 0, 0);
    const c = b.node('c', 400, 0);
    const d = b.node('d', 0, 300);
    const e = b.node('e', 400, 300);
    b.node('m', 180, 130, 80, 60);
    b.link('l1', b.pin('a1', a, 'E', 20), b.pin('e1', e, 'W', 20), 'one');
    b.link('l2', b.pin('c1', c, 'W', 20), b.pin('d1', d, 'E', 20), 'two');
    b.link('l3', b.pin('a2', a, 'S', 40), b.pin('e2', e, 'N', 40));
    b.link('l4', b.pin('c2', c, 'S', 80), b.pin('d2', d, 'N', 80));
    b.link('l5', b.pin('a3', a, 'E', 45), b.pin('c3', c, 'W', 45));
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(audit(net, scene, wires)).toEqual([]);
    expect(JSON.stringify(wires.map((w) => [w.id, w.points, w.labelBox]))).toBe(RECORDED);
  });

  it('draws a straight cable between facing aligned pins', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0);
    const c = b.node('c', 300, 0);
    const pa = b.pin('a1', a, 'E', 30);
    const pc = b.pin('c1', c, 'W', 30);
    b.link('l1', pa, pc);
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(audit(net, scene, wires)).toEqual([]);
    expect(wires[0]!.points).toEqual([{ x: 120, y: 30 }, { x: 300, y: 30 }]);
  });

  it('keeps the cable fields and returns wires in input order', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0);
    const c = b.node('c', 0, 200);
    b.link('second', b.pin('a1', a, 'S', 40), b.pin('c1', c, 'N', 40));
    const l1 = b.link('first', b.pin('a2', a, 'S', 80), b.pin('c2', c, 'N', 80));
    l1.class = 'uplink';
    l1.dash = '4 2';
    l1.primary = true;
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(wires.map((w) => w.id)).toEqual(['second', 'first']);
    expect(wires[1]).toMatchObject({ class: 'uplink', dash: '4 2', primary: true, from: 'a2', to: 'c2' });
    expect(audit(net, scene, wires)).toEqual([]);
  });

  it('detours around an unrelated device instead of crossing it', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0);
    b.node('mid', 200, 0);
    const c = b.node('c', 400, 0);
    b.link('l1', b.pin('a1', a, 'E', 30), b.pin('c1', c, 'W', 30));
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(audit(net, scene, wires)).toEqual([]);
    expect(wires[0]!.points.length).toBeGreaterThan(2);
  });

  it('leaves each pin on its outward side even when the target is behind it', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0);
    const c = b.node('c', 300, 200);
    b.link('l1', b.pin('a1', a, 'W', 30), b.pin('c1', c, 'E', 30));
    b.link('l2', b.pin('a2', a, 'N', 60), b.pin('c2', c, 'S', 60));
    const { net, scene } = b.build();
    expect(audit(net, scene, routeCables(net, scene))).toEqual([]);
  });

  it('fans out shared pins and exact parallel cables without overlapping lengths', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0, 200, 60);
    const c = b.node('c', 0, 240, 200, 60);
    const d = b.node('d', 300, 240, 120, 60);
    const shared = b.pin('a1', a, 'S', 100);
    const c1 = b.pin('c1', c, 'N', 100);
    b.link('p1', shared, c1);
    b.link('p2', shared, c1);
    b.link('p3', shared, c1);
    b.link('s1', shared, b.pin('c2', c, 'N', 40));
    b.link('s2', shared, b.pin('d1', d, 'N', 60));
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(audit(net, scene, wires)).toEqual([]);
    const firstSegs = wires.filter((w) => w.from === 'a1').map((w) => `${w.points[1]!.x},${w.points[1]!.y}`);
    expect(new Set(firstSegs).size).toBe(firstSegs.length);
  });

  it('routes self links between two pins of the same device', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0, 200, 80);
    b.link('loop1', b.pin('a1', a, 'N', 40), b.pin('a2', a, 'N', 160));
    b.link('loop2', b.pin('a3', a, 'E', 40), b.pin('a4', a, 'S', 100));
    const { net, scene } = b.build();
    expect(audit(net, scene, routeCables(net, scene))).toEqual([]);
  });

  it('rejects a cable that starts and ends at the same pin', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0);
    const p = b.pin('a1', a, 'N', 40);
    b.link('bad', p, p);
    const { net, scene } = b.build();
    expect(() => routeCables(net, scene)).toThrow(/bad connects pin a1 to itself/);
  });

  it('rejects unknown pins with the cable id', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0);
    const p = b.pin('a1', a, 'N', 40);
    b.links.push({ id: 'ghost', from: p.id, to: 'missing', primary: false });
    const { net, scene } = b.build();
    expect(() => routeCables(net, scene)).toThrow(/ghost ends at unknown pin missing/);
  });

  it('routes frame endpoints inward to members and outward to outside devices', () => {
    const b = new Builder();
    const g = b.group('site', 200, 0, 300, 200);
    const inner = b.node('inner', 320, 80, 120, 60, 'site');
    const outer = b.node('outer', 0, 70, 100, 60);
    const fIn = b.pin('f-in', g, 'W', 110, 'frame');
    const fOut = b.pin('f-out', g, 'W', 150, 'frame');
    b.link('internal', fIn, b.pin('i1', inner, 'W', 30));
    b.link('external', fOut, b.pin('o1', outer, 'E', 30));
    b.link('through', b.pin('o2', outer, 'S', 50), b.pin('i2', inner, 'S', 60));
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(audit(net, scene, wires)).toEqual([]);
    const internal = wires.find((w) => w.id === 'internal')!;
    expect(internal.points[1]!.x).toBeGreaterThan(200);
    const external = wires.find((w) => w.id === 'external')!;
    expect(external.points[1]!.x).toBeLessThan(200);
  });

  it('avoids group titles and frame borders', () => {
    const b = new Builder();
    const g = b.group('a-very-long-group-title', 100, 0, 400, 200);
    const x = b.node('x', 0, 300);
    const y = b.node('y', 600, 300);
    b.node('m', 250, 80, 100, 60, g.id);
    b.link('over', b.pin('x1', x, 'N', 60), b.pin('y1', y, 'N', 60));
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(audit(net, scene, wires)).toEqual([]);
  });

  it('reserves free label boxes beside their own cables', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0, 300, 60);
    const c = b.node('c', 0, 300, 300, 60);
    for (let k = 0; k < 5; k++) {
      b.link(`l${k}`, b.pin(`a${k}`, a, 'S', 30 + k * 60), b.pin(`c${k}`, c, 'N', 270 - k * 60), `10.0.${k}.0/24`);
    }
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(audit(net, scene, wires)).toEqual([]);
    for (const w of wires) expect(w.labelBox).toBeDefined();
  });

  it('places a label even when the cable is a short straight run', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0);
    const c = b.node('c', 220, 0);
    b.link('l1', b.pin('a1', a, 'E', 30), b.pin('c1', c, 'W', 30), 'trunk');
    const { net, scene } = b.build();
    const wires = routeCables(net, scene);
    expect(audit(net, scene, wires)).toEqual([]);
    expect(wires[0]!.points).toHaveLength(2);
  });

  it('throws when a device sits right against a port', () => {
    const b = new Builder();
    const a = b.node('a', 0, 0);
    const c = b.node('c', 300, 0);
    b.node('wall', 125, -40, 30, 140);
    b.link('l1', b.pin('a1', a, 'E', 30), b.pin('c1', c, 'W', 30));
    const { net, scene } = b.build();
    expect(() => routeCables(net, scene)).toThrow(/pin a1 .*without space/);
  });

  function fabric(channel: number, labelEvery: number) {
    const b = new Builder();
    const spines: Body[] = [];
    const leaves: Body[] = [];
    const nSpine = 8;
    const nLeaf = 32;
    for (let s = 0; s < nSpine; s++) spines.push(b.node(`spine${s}`, 300 + s * 720, 0, 480, 60));
    for (let l = 0; l < nLeaf; l++) leaves.push(b.node(`leaf${l}`, l * 210, 60 + channel, 140, 60));
    let n = 0;
    for (let s = 0; s < nSpine; s++) {
      for (let l = 0; l < nLeaf; l++) {
        // Narrow, almost touching ports, as on a dense switch.
        const sp = b.pin(`s${s}-${l}`, spines[s]!, 'S', 8 + l * 14.5);
        const lp = b.pin(`l${l}-${s}`, leaves[l]!, 'N', 8 + s * 16);
        sp.x += 5.5;
        sp.w = 13;
        lp.x += 5;
        lp.w = 14;
        n++;
        b.link(`x${n}`, sp, lp, n % labelEvery === 0 ? `vlan ${n}` : undefined);
      }
    }
    for (let l = 0; l < nLeaf; l += 2) b.link(`peer${l}`, b.pin(`pe${l}`, leaves[l]!, 'E', 30), b.pin(`pw${l + 1}`, leaves[l + 1]!, 'W', 30), 'peer');
    return b.build();
  }

  it('routes a dense many-to-many fabric with many labels quickly and cleanly', () => {
    const { net, scene } = fabric(1440, 3);
    const t0 = performance.now();
    const wires = routeCables(net, scene);
    const ms = performance.now() - t0;
    expect(wires).toHaveLength(8 * 32 + 16);
    expect(wires.filter((w) => w.labelBox)).toHaveLength(net.links.filter((c) => c.label).length);
    expect(audit(net, scene, wires)).toEqual([]);
    console.log(`dense fabric: ${wires.length} links, ${wires.filter((w) => w.label).length} labels in ${ms.toFixed(0)} ms`);
    expect(ms).toBeLessThan(5000);
  });

  it('fails fast with a diagnostic when the channel cannot hold all crossing cables', () => {
    // 128 cables overlap at one x position, but the channel has room for about 75 tracks.
    const { net, scene } = fabric(640, 1000);
    const t0 = performance.now();
    expect(() => routeCables(net, scene)).toThrow(/routeCables: .*cable x\d+.*(congested|search limit)/);
    expect(performance.now() - t0).toBeLessThan(10000);
  });
  it('routes a seeded mesh with pins on every face, nested groups and frame links', () => {
    let seed = 7;
    const rand = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
    const b = new Builder();
    const site = b.group('site', -40, -60, 1240, 820);
    const rack = b.group('rack', 380, 330, 520, 240, site.id);
    const nodes: Body[] = [];
    for (let r = 0; r < 4; r++) {
      for (let c = 0; c < 5; c++) {
        const inRack = r >= 2 && r <= 2 && c >= 2 && c <= 3;
        nodes.push(b.node(`n${r}-${c}`, c * 240, r * 200, 140, 70, inRack ? rack.id : site.id));
      }
    }
    // Put two rack members fully inside the rack frame.
    for (const id of ['n2-2', 'n2-3']) {
      const n = b.items.find((i) => i.id === id)!;
      n.y = 420;
    }
    const faces: Face[] = ['N', 'S', 'E', 'W'];
    const pins: Terminal[] = [];
    for (const n of nodes) {
      for (const f of faces) {
        const len = f === 'N' || f === 'S' ? n.w : n.h;
        const count = f === 'N' || f === 'S' ? 4 : 2;
        for (let k = 0; k < count; k++) pins.push(b.pin(`${n.id}-${f}${k}`, n, f, (len * (k + 1)) / (count + 1)));
      }
    }
    const frameIn = b.pin('rack-in', rack, 'N', 120, 'frame');
    const frameOut = b.pin('rack-out', rack, 'N', 300, 'frame');
    const used = new Map<string, number>();
    const pick = () => {
      for (;;) {
        const p = pins[Math.floor(rand() * pins.length)]!;
        const u = used.get(p.id) ?? 0;
        if (u < 2) { used.set(p.id, u + 1); return p; }
      }
    };
    for (let k = 0; k < 90; k++) {
      const p = pick();
      let q = pick();
      while (q.owner === p.owner) q = pick();
      b.link(`m${k}`, p, q, rand() < 0.4 ? `L${k}` : undefined);
    }
    b.link('frame-in', frameIn, b.pins.find((p) => p.id === 'n2-2-N0')!, 'uplink');
    b.link('frame-out', frameOut, b.pins.find((p) => p.id === 'n0-3-S1')!);
    const { net, scene } = b.build();
    const t0 = performance.now();
    const wires = routeCables(net, scene);
    const ms = performance.now() - t0;
    expect(audit(net, scene, wires)).toEqual([]);
    console.log(`seeded mesh: ${wires.length} links in ${ms.toFixed(0)} ms`);
  });
});
