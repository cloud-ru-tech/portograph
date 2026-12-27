/**
 * Grid search placement. Each container (the root and every group) holds its direct members
 * in discrete slots: rows and an order inside each row. A layered start is refined by
 * deterministic hill climbing on one cost: cable length, bends, estimated crossings, cables
 * through unrelated boxes, flow direction, peers, compactness and aspect. Positions along
 * a row are aligned to connected neighbours, so the result is not snapped to fixed columns.
 *
 * The output is a box per item. Nodes keep their exact size, groups grow to contain their
 * members with margins, padding and a title strip.
 */
import type { Network, Placement } from './types.js';
import { evaluate } from './grid/cost.js';
import { initialSlots, type Strategy } from './grid/init.js';
import { layout, newGeometry, type Geometry, type Slots } from './grid/layout.js';
import { buildModel, type Model } from './grid/model.js';
import { perturb, rng, search, signature } from './grid/search.js';

/** Total work units per call: bounded, deterministic and independent of wall clock. */
const WORK_BUDGET = 30_000_000;

/** Extra weight of cables against the requested flow when ranking whole candidates. */
const FLOW_RANK = 4;

/** Ranking key: the search cost, with the flow preference made stronger between candidates. */
function rankOf(m: Model, g: Geometry): number {
  const parts: Record<string, number> = {};
  const c = evaluate(m, g, parts);
  return c.total + FLOW_RANK * ((parts.flowBack ?? 0) + (parts.flowFlat ?? 0));
}

interface Start { strategy: Strategy; rowsAlongX: boolean; reverse: boolean }
interface Found { slots: Slots; rowsAlongX: boolean; cost: number; geometry: Geometry }
/** The slots of a finished search: enough to measure the same arrangement again with another inner room. */
interface Kept { slots: Slots; rowsAlongX: boolean }

function starts(m: Model): Start[] {
  const f = m.net.flow;
  if (f) {
    const along = f === 'TB' || f === 'BT';
    const reverse = f === 'BT' || f === 'RL';
    return [
      { strategy: 'flow', rowsAlongX: along, reverse },
      { strategy: 'hub', rowsAlongX: along, reverse },
      { strategy: 'flow', rowsAlongX: !along, reverse: false },
      { strategy: 'hub', rowsAlongX: !along, reverse: false },
    ];
  }
  return [
    { strategy: 'hub', rowsAlongX: true, reverse: false },
    { strategy: 'hub', rowsAlongX: false, reverse: false },
    { strategy: 'flow', rowsAlongX: true, reverse: false },
    { strategy: 'flow', rowsAlongX: false, reverse: false },
  ];
}

function placementOf(m: Model, g: Geometry): Placement {
  const out: Placement = {};
  for (let i = 0; i < m.n; i++) {
    const node = !m.isGroup[i];
    out[m.ids[i]!] = {
      x: Math.round(g.x[i]!),
      y: Math.round(g.y[i]!),
      w: node ? m.w[i]! : Math.ceil(g.w[i]!),
      h: node ? m.h[i]! : Math.ceil(g.h[i]!),
    };
  }
  return out;
}

/**
 * Places every item of the network. variant 0 is the best candidate found, variant 1 a
 * different useful alternative, higher variants are perturbed searches. Deterministic.
 */
export function placeGrid(net: Network, variant: number): Placement {
  return gridChoices(net,variant)[Math.floor(variant)===1 ? 1 : 0]!;
}

/** Variants zero and one search exactly the same starts. Keep both
 * finalists together so measuring an alternate doesn't repeat the work.
 * `kept` holds the slots of an earlier search of this network with another inner room: with them the arrangement is
 * measured again and nothing is searched. An empty `kept` takes the slots of this search. */
function gridChoices(net:Network,variant:number, budget=WORK_BUDGET, kept?:Kept[]):Placement[] {
  const m = buildModel(net);
  if (!m.n) return [{},{}];
  if (kept?.length) return kept.map(({slots,rowsAlongX}) => { const g = newGeometry(m); layout(m, slots, rowsAlongX, g); return placementOf(m, g); });
  const v = Number.isFinite(variant) && variant > 0 ? Math.floor(variant) : 0;
  const g0 = newGeometry(m);
  const inits = starts(m).map((s) => {
    const slots = initialSlots(m, s.strategy, s.rowsAlongX, s.reverse);
    layout(m, slots, s.rowsAlongX, g0);
    return { s, slots, cost: rankOf(m, g0) };
  });
  // Drop duplicate starts, keep the cheaper first.
  const ranked = inits
    .map((x, i) => ({ ...x, i }))
    .sort((a, b) => a.cost - b.cost || a.i - b.i)
    .filter((x, k, arr) => arr.findIndex((y) => y.s.rowsAlongX === x.s.rowsAlongX && signature(y.slots) === signature(x.slots)) === k);

  if (v >= 2) {
    const base = ranked[v % ranked.length]!;
    const slots = perturb(m, base.slots, rng(v * 2654435761), Math.max(2, Math.ceil(m.n / 4)));
    const r = search(m, slots, base.s.rowsAlongX, budget / 2);
    kept?.push({ slots: r.slots, rowsAlongX: base.s.rowsAlongX });
    return [placementOf(m, r.geometry)];
  }

  // Search the most promising starts until two distinct results exist.
  const per = budget / 2;
  const found: Found[] = [];
  const keys = new Set<string>();
  let left = budget;
  for (const start of ranked) {
    if (found.length >= 2 || left <= 0) break;
    const r = search(m, start.slots, start.s.rowsAlongX, Math.min(per, left));
    left -= r.work;
    const p = placementOf(m, r.geometry);
    const key = JSON.stringify(p);
    if (keys.has(key)) continue;
    keys.add(key);
    found.push({ slots: r.slots, rowsAlongX: start.s.rowsAlongX, cost: rankOf(m, r.geometry), geometry: r.geometry });
  }
  found.sort((a, b) => a.cost - b.cost);
  const first=placementOf(m,found[0]!.geometry);
  kept?.push(...[found[0]!,found[1] ?? found[0]!].map(({slots,rowsAlongX})=>({slots,rowsAlongX})));
  return [first,found[1] ? placementOf(m,found[1].geometry) : first];
}

/** One cache per layout request. Include projected topology (paired
 * containers remap pin owners) and the dimensions of each sizing pass.
 * Callers extend bus frames and can move boxes, so never expose a cached box.
 * A network is searched once for all its inner rooms (`Network.room`): a change of room alone moves no member to
 * another slot, so the seats of the ports and the size of a frame cannot chase each other through a new search
 * (ADR-0033). The slots are kept by the network without its room. The first pack of a scene has no room, so the
 * search of the network without room keeps its slots too, and the first room is measured in them. */
export function gridCache(budget=WORK_BUDGET) {
  const cache=new Map<string,Placement[]>();
  const slots=new Map<string,Kept[]>();
  const stats={searches:0,hits:0};
  function place(net:Network,variant:number):Placement {
    const start=variant<2 ? 0 : variant;
    const key=JSON.stringify([start,net]);
    let results=cache.get(key);
    if (results) stats.hits++;
    else {
      const bare=net.room ? JSON.stringify([start,{...net,room:undefined}]) : key;
      let kept=slots.get(bare);
      if (!kept) slots.set(bare,kept=[]);
      const again=kept.length>0;
      results=gridChoices(net,variant,budget,kept);
      cache.set(key,results);
      if (again) stats.hits++; else stats.searches++;
    }
    return structuredClone(results[Math.floor(variant)===1 ? 1 : 0]!);
  }
  return {place,stats};
}
