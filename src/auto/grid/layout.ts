/** Turns discrete slots (rows of members per container) into absolute boxes. */
import type { Container, Model } from './model.js';

/** Clear space between the outward margins of two siblings. */
export const GAP = 36;
/** Group padding inside the frame, outside child margins. */
export const PAD = 16;
/** Extra space per cable that must jog sideways in a gutter. */
const TRACK = 8;
const TRACK_CAP = 24;
const LABEL_CLEAR = 12;

/** Discrete placement: per container, rows of local member indices. */
export type Slots = number[][][];

/** rows: rows are laid out along x and stacked along y. Otherwise rows are columns. */
export interface Geometry {
  x: number[];
  y: number[];
  w: number[];
  h: number[];
  /** Position of each item along its row, relative to its container content. */
  along: number[];
  /** Row index of each item in its container. */
  row: number[];
  width: number;
  height: number;
}

export interface Arranged {
  cx: number[]; cy: number[]; cw: number; ch: number;
  /** Room between two rows beyond `GAP`: labels and jogging cables. */
  gutters: number[];
}

export function newGeometry(m: Model): Geometry {
  const z = () => new Array<number>(m.n).fill(0);
  return { x: z(), y: z(), w: [...m.w], h: [...m.h], along: z(), row: z(), width: 0, height: 0 };
}

/** Weighted isotonic placement: minimise Σ wt(p-d)² with p[i+1] ≥ p[i] + sep[i]. */
function placeOrdered(desired: number[], weight: number[], sep: number[]): number[] {
  const k = desired.length;
  const off = new Array<number>(k).fill(0);
  for (let i = 1; i < k; i++) off[i] = off[i - 1]! + sep[i - 1]!;
  const val: number[] = [];
  const wt: number[] = [];
  const cnt: number[] = [];
  for (let i = 0; i < k; i++) {
    let v = desired[i]! - off[i]!;
    let ww = weight[i]!;
    let c = 1;
    while (val.length && val[val.length - 1]! > v) {
      const pv = val.pop()!;
      const pw = wt.pop()!;
      const pc = cnt.pop()!;
      v = (pv * pw + v * ww) / (pw + ww);
      ww += pw;
      c += pc;
    }
    val.push(v);
    wt.push(ww);
    cnt.push(c);
  }
  const out = new Array<number>(k);
  let i = 0;
  for (let b = 0; b < val.length; b++) for (let j = 0; j < cnt[b]!; j++, i++) out[i] = val[b]! + off[i]!;
  return out;
}

/** The room that the labels of the direct cables of two members need between them, along x or along y. */
export function labelRoom(c: Container, alongX: boolean): (a: number, b: number) => number {
  const k = c.members.length, room = new Map<number, number>();
  const key = (a: number, b: number) => Math.min(a, b) * k + Math.max(a, b);
  for (const t of c.intra) {
    const lab = alongX ? t.labelW : t.labelH;
    if (lab > 0) room.set(key(t.a, t.b), Math.max(room.get(key(t.a, t.b)) ?? 0, lab + LABEL_CLEAR));
  }
  return (a, b) => room.get(key(a, b)) ?? 0;
}

/** The clear room of each item beyond the left and the right edge of its body. */
export interface Overhang { left: readonly number[]; right: readonly number[] }

/** `rowsAlongX` of all containers, or of each one. */
export type Axes = boolean | readonly boolean[];

/** Arranges one container. Member sizes must be current in g.w/g.h. `overhang` replaces the margin along x. */
export function arrange(m: Model, ci: number, rows: number[][], rowsAlongX: boolean, g: Geometry, overhang?: Overhang): Arranged {
  const c = m.containers[ci]!;
  const k = c.members.length;
  const ea = (l: number) => (rowsAlongX ? g.w : g.h)[c.members[l]!]!;
  const eb = (l: number) => (rowsAlongX ? g.h : g.w)[c.members[l]!]!;
  // The clear room before and after a member along its row, and on the two sides of the row.
  const { left, right } = overhang ?? { left: m.margin, right: m.margin };
  const [before, after] = rowsAlongX ? [left, right] : [m.margin, m.margin];
  const [near, far] = rowsAlongX ? [m.margin, m.margin] : [left, right];
  const rowOf = new Array<number>(k).fill(0);
  const idxOf = new Array<number>(k).fill(0);
  rows.forEach((r, ri) => r.forEach((l, i) => { rowOf[l] = ri; idxOf[l] = i; }));

  // Separation between neighbours in a row, including room for labels of their direct cables.
  const pairLabel = labelRoom(c, rowsAlongX);
  const seps = rows.map((r) => {
    const s: number[] = [];
    for (let i = 0; i + 1 < r.length; i++) {
      const a = r[i]!;
      const b = r[i + 1]!;
      const lab = pairLabel(a, b);
      s.push((ea(a) + ea(b)) / 2 + after[c.members[a]!]! + before[c.members[b]!]! + GAP + lab);
    }
    return s;
  });

  // Start packed and centred, then pull towards neighbours in other rows.
  const pos = new Array<number>(k).fill(0);
  rows.forEach((r, ri) => {
    const s = seps[ri]!;
    const total = s.reduce((p, q) => p + q, 0);
    let p = -total / 2;
    r.forEach((l, i) => { pos[l] = p; if (i < s.length) p += s[i]!; });
  });
  if (rows.length > 1) {
    for (let sweep = 0; sweep < 4; sweep++) {
      const order = sweep % 2 === 0 ? rows.map((_, i) => i) : rows.map((_, i) => rows.length - 1 - i);
      for (const ri of order) {
        const r = rows[ri]!;
        if (r.length === 0) continue;
        const des: number[] = [];
        const wts: number[] = [];
        for (const l of r) {
          let sw = 0;
          let sp = 0;
          for (const { o, w } of c.adj[l]!) {
            if (rowOf[o] === ri) continue;
            sw += w;
            sp += w * pos[o]!;
          }
          if (sw > 0) { des.push(sp / sw); wts.push(sw); } else { des.push(pos[l]!); wts.push(0.05); }
        }
        const np = placeOrdered(des, wts, seps[ri]!);
        r.forEach((l, i) => { pos[l] = np[i]!; });
      }
    }
  }
  let minA = Infinity;
  let maxA = -Infinity;
  for (let l = 0; l < k; l++) {
    minA = Math.min(minA, pos[l]! - ea(l) / 2 - before[c.members[l]!]!);
    maxA = Math.max(maxA, pos[l]! + ea(l) / 2 + after[c.members[l]!]!);
  }
  if (k === 0) { minA = 0; maxA = 0; }
  for (let l = 0; l < k; l++) pos[l] = pos[l]! - minA;

  // Gutters between rows: base gap, label room and jogging cables. A pair of neighbours through a port is no cable
  // and has no track (`Intra.cables`).
  const nr = rows.length;
  const labelGap = new Array<number>(Math.max(0, nr - 1)).fill(0);
  const tracks = new Array<number>(Math.max(0, nr - 1)).fill(0);
  for (const t of c.intra) {
    const ra = rowOf[t.a]!;
    const rb = rowOf[t.b]!;
    const lab = rowsAlongX ? t.labelH : t.labelW;
    if (ra !== rb) {
      const lo = Math.min(ra, rb);
      const hi = Math.max(ra, rb);
      const jog = Math.abs(pos[t.a]! - pos[t.b]!) > 1 ? 1 : 0;
      for (let q = lo; q < hi; q++) {
        tracks[q] = tracks[q]! + jog * Math.min(t.cables, 4);
        if (lab > 0 && hi - lo === 1) labelGap[q] = Math.max(labelGap[q]!, lab + LABEL_CLEAR);
      }
    } else if (Math.abs(idxOf[t.a]! - idxOf[t.b]!) > 1 && nr > 1) {
      const q = ra < nr - 1 ? ra : ra - 1;
      tracks[q] = tracks[q]! + Math.min(t.cables, 4);
    }
  }
  const rowNear = rows.map((r) => r.reduce((p, l) => Math.max(p, eb(l) / 2 + near[c.members[l]!]!), 0));
  const rowFar = rows.map((r) => r.reduce((p, l) => Math.max(p, eb(l) / 2 + far[c.members[l]!]!), 0));
  const jogs = tracks.map((n) => TRACK * Math.min(TRACK_CAP, Math.max(0, n - 1)));
  const rowMid: number[] = [];
  let b = 0;
  for (let ri = 0; ri < nr; ri++) {
    rowMid.push(b + rowNear[ri]!);
    b += rowNear[ri]! + rowFar[ri]!;
    if (ri < nr - 1) b += GAP + labelGap[ri]! + jogs[ri]!;
  }
  const cx = new Array<number>(k);
  const cy = new Array<number>(k);
  for (let l = 0; l < k; l++) {
    const item = c.members[l]!;
    g.along[item] = pos[l]!;
    g.row[item] = rowOf[l]!;
    const bb = rowMid[rowOf[l]!]!;
    cx[l] = rowsAlongX ? pos[l]! : bb;
    cy[l] = rowsAlongX ? bb : pos[l]!;
  }
  const la = maxA - minA;
  return { cx, cy, cw: rowsAlongX ? la : b, ch: rowsAlongX ? b : la, gutters: jogs.map((jog, ri) => labelGap[ri]! + jog) };
}

/** Group frame size and content offset for an arranged content box. The inner room of a side (`Network.room`) adds to
 * the pad of that side. The title strip holds the room of the top up to its height; a title at the bottom leaves the
 * top (`bottomRoom`, `direct.ts`), so the top then gets all its room. */
export function frame(m: Model, gi: number, cw: number, ch: number): { w: number; h: number; ox: number; oy: number } {
  const top = m.titleH[gi]! + 16;
  const room = m.room[gi];
  if (room) {
    const n = m.titleLow[gi] ? room.N : Math.max(0, room.N - top), s = room.S, l = room.W, r = room.E;
    const w = Math.max(m.w[gi]!, cw + 2 * PAD + l + r, m.titleW[gi]! + 2 * PAD);
    const h = Math.max(m.h[gi]!, top + ch + 2 * PAD + n + s);
    return { w, h, ox: l + (w - l - r - cw) / 2, oy: top + n + PAD + (h - top - n - s - 2 * PAD - ch) / 2 };
  }
  const w = Math.max(m.w[gi]!, cw + 2 * PAD, m.titleW[gi]! + 2 * PAD);
  const h = Math.max(m.h[gi]!, top + ch + 2 * PAD);
  return { w, h, ox: (w - cw) / 2, oy: top + PAD + (h - top - 2 * PAD - ch) / 2 };
}

/** Full layout: sizes bottom-up, positions top-down. */
export function layout(m: Model, slots: Slots, axes: Axes, g: Geometry): void {
  const arr: (Arranged | undefined)[] = new Array(m.containers.length);
  const off: { ox: number; oy: number }[] = new Array(m.containers.length);
  for (const ci of m.postOrder) {
    const a = arrange(m, ci, slots[ci]!, typeof axes === 'boolean' ? axes : axes[ci]!, g);
    arr[ci] = a;
    const gi = m.containers[ci]!.group;
    if (gi >= 0) {
      const f = frame(m, gi, a.cw, a.ch);
      g.w[gi] = f.w;
      g.h[gi] = f.h;
      off[ci] = { ox: f.ox, oy: f.oy };
    } else {
      off[ci] = { ox: 0, oy: 0 };
      g.width = a.cw;
      g.height = a.ch;
    }
  }
  // Top-down: containers in reverse post order (parents first).
  for (let q = m.postOrder.length - 1; q >= 0; q--) {
    const ci = m.postOrder[q]!;
    const c = m.containers[ci]!;
    const a = arr[ci]!;
    const o = off[ci]!;
    const bx = c.group >= 0 ? g.x[c.group]! : 0;
    const by = c.group >= 0 ? g.y[c.group]! : 0;
    c.members.forEach((item, l) => {
      g.x[item] = bx + o.ox + a.cx[l]! - g.w[item]! / 2;
      g.y[item] = by + o.oy + a.cy[l]! - g.h[item]! / 2;
    });
  }
}
