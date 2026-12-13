/** Placement cost from absolute boxes. Lower is better. Units are roughly pixels of cable. */
import type { Geometry } from './layout.js';
import type { Model } from './model.js';

const W_BEND = 70;
const W_CROSS = 150;
const W_THROUGH_NODE = 250;
const W_THROUGH_GROUP = 160;
const W_FLOW_BACK = 1200;
const W_FLOW_FLAT = 500;
const W_PEER_SKEW = 300;
const AREA_DIV = 1000;
const DEFAULT_ASPECT = 1.5;
/** Overlap of facing sides that still allows a straight cable. */
const STRAIGHT_OVERLAP = 8;

export interface Costing {
  total: number;
  /** Primitive checks performed, used for the deterministic work budget. */
  work: number;
}

interface Seg { x1: number; y1: number; x2: number; y2: number; u: number; v: number; m: number; lo: number; hi: number; dense: number }

function flowVector(m: Model): [number, number] | undefined {
  switch (m.net.flow) {
    case 'TB': return [0, 1];
    case 'BT': return [0, -1];
    case 'LR': return [1, 0];
    case 'RL': return [-1, 0];
    default: return undefined;
  }
}

const clamp = (v: number, a: number, b: number) => (v < a ? a : v > b ? b : v);

function orient(ax: number, ay: number, bx: number, by: number, cx: number, cy: number): number {
  const v = (bx - ax) * (cy - ay) - (by - ay) * (cx - ax);
  return v > 1e-9 ? 1 : v < -1e-9 ? -1 : 0;
}

function crosses(p: Seg, q: Seg): boolean {
  const o1 = orient(p.x1, p.y1, p.x2, p.y2, q.x1, q.y1);
  const o2 = orient(p.x1, p.y1, p.x2, p.y2, q.x2, q.y2);
  const o3 = orient(q.x1, q.y1, q.x2, q.y2, p.x1, p.y1);
  const o4 = orient(q.x1, q.y1, q.x2, q.y2, p.x2, p.y2);
  return o1 * o2 < 0 && o3 * o4 < 0;
}

/** Liang–Barsky: does the segment pass through the rectangle interior? */
function hitsRect(s: Seg, x: number, y: number, w: number, h: number): boolean {
  let t0 = 0;
  let t1 = 1;
  const dx = s.x2 - s.x1;
  const dy = s.y2 - s.y1;
  const p = [-dx, dx, -dy, dy];
  const q = [s.x1 - x, x + w - s.x1, s.y1 - y, y + h - s.y1];
  for (let i = 0; i < 4; i++) {
    const pi = p[i]!;
    const qi = q[i]!;
    if (pi === 0) { if (qi <= 0) return false; continue; }
    const r = qi / pi;
    if (pi < 0) { if (r > t1) return false; if (r > t0) t0 = r; } else { if (r < t0) return false; if (r < t1) t1 = r; }
  }
  return t1 - t0 > 1e-6;
}

function isAncestor(m: Model, a: number, x: number): boolean {
  const c = m.chain[x]!;
  for (let i = 1; i < c.length; i++) if (c[i] === a) return true;
  return false;
}

export function evaluate(m: Model, g: Geometry, parts?: Record<string, number>): Costing {
  let total = 0;
  const add = (key: string, v: number) => { total += v; if (parts) parts[key] = (parts[key] ?? 0) + v; };
  let work = m.n + m.edges.length;
  const fv = flowVector(m);
  const cxOf = (i: number) => g.x[i]! + g.w[i]! / 2;
  const cyOf = (i: number) => g.y[i]! + g.h[i]! / 2;
  const segs: Seg[] = [];

  for (const e of m.edges) {
    const { u, v } = e;
    const ux = g.x[u]!, uy = g.y[u]!, uw = g.w[u]!, uh = g.h[u]!;
    const vx = g.x[v]!, vy = g.y[v]!, vw = g.w[v]!, vh = g.h[v]!;
    if (e.anc !== 0) {
      // Cable to an enclosing frame: keep the inner item near that frame.
      const [ix, iy, iw, ih, ox, oy, ow, oh] = e.anc === 1 ? [vx, vy, vw, vh, ux, uy, uw, uh] : [ux, uy, uw, uh, vx, vy, vw, vh];
      const d = Math.min(ix - ox, ox + ow - ix - iw, iy - oy, oy + oh - iy - ih);
      add('frame', Math.max(0, d) * e.m * 0.5);
      continue;
    }
    const primF = 1 + (e.prim > 0 ? 1.5 : 0);
    const dx = Math.max(0, Math.max(ux, vx) - Math.min(ux + uw, vx + vw));
    const dy = Math.max(0, Math.max(uy, vy) - Math.min(uy + uh, vy + vh));
    // Room reserved for the label is not counted as extra cable.
    const lab = dx > dy ? e.labelW : e.labelH;
    add('length', Math.max(0, dx + dy - (lab > 0 ? lab + 12 : 0)) * e.m * primF);
    const ox = Math.min(ux + uw, vx + vw) - Math.max(ux, vx);
    const oy = Math.min(uy + uh, vy + vh) - Math.max(uy, vy);
    const ucx = ux + uw / 2, ucy = uy + uh / 2, vcx = vx + vw / 2, vcy = vy + vh / 2;
    if (ox < STRAIGHT_OVERLAP && oy < STRAIGHT_OVERLAP) add('bend', W_BEND * Math.sqrt(e.m) * primF);
    else {
      // Prefer centred straight cables: small skew cost.
      const skew = ox >= STRAIGHT_OVERLAP ? Math.abs(ucx - vcx) : Math.abs(ucy - vcy);
      add('skew', Math.min(skew, 60) * 0.25 * primF);
    }
    if (fv && e.dir !== 0) {
      const along = ((vcx - ucx) * fv[0] + (vcy - ucy) * fv[1]) * Math.sign(e.dir);
      const sep = fv[0] !== 0 ? dx : dy;
      const k = Math.abs(e.dir) * (e.prim > 0 ? 2 : 1);
      if (along < -1 && sep > 0) add('flowBack', W_FLOW_BACK * k);
      else if (sep <= 0) add('flowFlat', W_FLOW_FLAT * k);
    }
    // Representative straight segment for crossing estimates.
    const p1x = m.isGroup[u] ? clamp(vcx, ux, ux + uw) : ucx;
    const p1y = m.isGroup[u] ? clamp(vcy, uy, uy + uh) : ucy;
    const p2x = m.isGroup[v] ? clamp(p1x, vx, vx + vw) : vcx;
    const p2y = m.isGroup[v] ? clamp(p1y, vy, vy + vh) : vcy;
    segs.push({ x1: p1x, y1: p1y, x2: p2x, y2: p2y, u, v, m: e.m, lo: Math.min(p1x, p2x), hi: Math.max(p1x, p2x), dense: Math.max(1, Math.min(m.degree[u]!, m.degree[v]!)) });
  }

  // Pairwise crossings with an x sweep.
  segs.sort((a, b) => a.lo - b.lo);
  for (let i = 0; i < segs.length; i++) {
    const p = segs[i]!;
    const pyl = Math.min(p.y1, p.y2), pyh = Math.max(p.y1, p.y2);
    for (let j = i + 1; j < segs.length; j++) {
      const q = segs[j]!;
      if (q.lo > p.hi) break;
      work++;
      if (Math.max(q.y1, q.y2) < pyl || Math.min(q.y1, q.y2) > pyh) continue;
      if (p.u === q.u || p.u === q.v || p.v === q.u || p.v === q.v) continue;
      if (crosses(p, q)) add('cross', W_CROSS * Math.sqrt((p.m * q.m) / (p.dense * q.dense)));
    }
  }

  // Cables through unrelated boxes.
  const boxes = g.x.map((_, i) => i).sort((a, b) => g.x[a]! - g.x[b]!);
  for (const s of segs) {
    for (const b of boxes) {
      const bx = g.x[b]!;
      if (bx > s.hi) break;
      if (bx + g.w[b]! < s.lo) continue;
      work++;
      if (b === s.u || b === s.v) continue;
      const by = g.y[b]!, bh = g.h[b]!;
      if (by > Math.max(s.y1, s.y2) || by + bh < Math.min(s.y1, s.y2)) continue;
      if (m.isGroup[b] && (isAncestor(m, b, s.u) || isAncestor(m, b, s.v))) continue;
      if (!m.isGroup[b] && (isAncestor(m, s.u, b) || isAncestor(m, s.v, b))) continue;
      if (hitsRect(s, bx + 2, by + 2, g.w[b]! - 4, bh - 4)) add('through', (m.isGroup[b] ? W_THROUGH_GROUP : W_THROUGH_NODE) * s.m);
    }
  }

  // Peers sit side by side across the flow.
  for (const [a, b] of m.peerPairs) {
    const ddx = Math.abs(cxOf(a) - cxOf(b));
    const ddy = Math.abs(cyOf(a) - cyOf(b));
    const skew = fv ? (fv[0] !== 0 ? ddx : ddy) : Math.min(ddx, ddy);
    add('peers', (skew > 4 ? W_PEER_SKEW : 0) + skew * 0.5 + (ddx + ddy) * 0.2);
  }

  // Compactness and aspect preference.
  const W = Math.max(1, g.width);
  const H = Math.max(1, g.height);
  const target = m.net.aspect && m.net.aspect > 0 ? m.net.aspect : DEFAULT_ASPECT;
  const aspW = m.net.aspect && m.net.aspect > 0 ? 1.2 : 0.15;
  add('area', (W * H) / AREA_DIV);
  add('aspect', Math.abs(Math.log(W / H / target)) * (W + H) * aspW);
  return { total, work };
}
