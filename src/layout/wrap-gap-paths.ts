import type { Point } from '../model/geometry.js';
import type { LayoutModel, WrapInput, WrapStemWitness } from '../model/layout.js';
import { stageReached } from '../model/layout.js';
import { EPS, belowClearance, horizontal, near, pieceTurns, samePoint, vertical } from '../geometry/planar.js';
import { planRoute } from '../route/plan.js';
import { simplify } from '../route/paths.js';
import { laneRunKind } from './lane-kind.js';
import { nudgingDistance } from './bands.js';
import { plannedSegments, tierGapPlans, type GapPlan } from './gap-plan.js';
import { WrapPlacementRefusal } from './placement-refusal.js';
import { stemOf } from './read/lines.js';
import { transitTiers } from './read/tier.js';
import { findPort } from './row-paths.js';
import { compareId, portId } from './skeleton-graph.js';
import { farLineDrops, isPlainDrop, wrapDropsOf, wrapStemCorridorFault, type WrapDrop } from './wrap-drops.js';
import { provedRefusal } from './wrap-refusal-proof.js';

type Seat = { source: string; drop: WrapDrop; rowOrder: string[] };
type PathRecord = NonNullable<NonNullable<LayoutModel['freeze']>['wrapGapPaths']>[number];
type Refusal = NonNullable<WrapInput['refused']>[number];

function seatsOf(model: LayoutModel): Seat[] {
  return (model.rowWraps ?? []).flatMap(wrap => farLineDrops(wrap, wrapDropsOf(model, wrap.group))
    .filter(drop => isPlainDrop(model, drop)).map(drop => ({ source: wrap.group, drop, rowOrder: wrap.units.flat() })));
}

export const hasPlainWrapStems = (model: LayoutModel): boolean => seatsOf(model).length > 0;
export const wrapGapPathOrder = (a: PathRecord, b: PathRecord): number => compareId(a.link, b.link);

const refusal = ({ source, drop, rowOrder }: Seat, witness: WrapStemWitness): Refusal => ({ source, ...provedRefusal({
  kind: 'stem-shape', link: drop.link.id, own: portId(drop.own), far: portId(drop.far), rowOrder, witness,
}) });

function bySource(refused: Refusal[]): Refusal[] {
  const sources = new Set<string>();
  return refused.filter(item => {
    if (sources.has(item.source)) return false;
    sources.add(item.source);
    return true;
  });
}

/** Stage 7a installed an owned transit lane. The skipped band is the witness on either save. */
export function plainTransitFaults(model: LayoutModel): Refusal[] {
  if (!stageReached(model.stage, 'lanes')) return [];
  return bySource(seatsOf(model).flatMap(seat => {
    const tier = transitTiers(model, seat.drop.link)[0];
    return tier === undefined ? [] : [refusal(seat, { shape: 'transit', tier })];
  }));
}

function pointsOf(runs: readonly { from: Point; to: Point }[]): Point[] {
  if (!runs.length || runs.some((run, i) => i > 0 && !samePoint(runs[i - 1]!.to, run.from))) return [];
  const points = simplify([runs[0]!.from, ...runs.map(run => run.to)]);
  // Collinear seams may disappear. A reversal must not disappear with one.
  return points.length === pieceTurns(runs) + 2 ? points : [];
}

/** The drawn path has facing terminals, the admitted shape, and no turn within either owned stem. */
function pathHolds(model: LayoutModel, drop: WrapDrop, shape: PathRecord['shape'], points: readonly Point[]): boolean {
  const interval = stemOf(model, drop.link, drop.end);
  const own = drop.end === 'from' ? 0 : points.length - 1;
  const peer = drop.end === 'from' ? points.length - 1 : 0;
  if (interval === undefined || !Array.isArray(points) || points.length !== (shape === 'drop' ? 2 : 4)
    || !points.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    || !samePoint(points[own]!, interval.from) || !samePoint(points[peer]!, findPort(model, drop.far)!.anchor!)) return false;
  if (shape !== 'drop' && shape !== 'stepped') return false;
  const sign = drop.side === 'top' ? -1 : 1;
  if (points.slice(1).some((to, i) => {
    const from = points[i]!, owner = drop.link.owner;
    if (i % 2 === 1) return !horizontal({ from, to, owner }) || near(from.x, to.x);
    return !vertical({ from, to, owner }) || (to.y - from.y) * sign * (drop.end === 'from' ? 1 : -1) <= EPS;
  })) return false;
  const turn = points[drop.end === 'from' ? 1 : points.length - 2]!;
  return !belowClearance((turn.y - interval.from.y) * sign, (interval.to.y - interval.from.y) * sign);
}

function foreignLane(model: LayoutModel, item: GapPlan['residual'][number], gap: { low: number; high: number }): WrapStemWitness | undefined {
  const span = item.span;
  if (span === undefined) return undefined;
  const keep = nudgingDistance(model);
  const lanes = model.lanes.filter(lane => lane.owner.kind === 'link' && lane.owner.id !== item.link
    && lane.layer === 'routed' && laneRunKind(lane) === 'transit'
    && lane.bounds.y <= gap.low + EPS && lane.bounds.y + lane.bounds.height >= gap.high - EPS
    && span.x1 > lane.bounds.x - keep - EPS && span.x0 < lane.bounds.x + lane.bounds.width + keep + EPS);
  lanes.sort((a, b) => compareId(a.id, b.id));
  const lane = lanes[0];
  return lane === undefined || lane.owner.kind !== 'link' ? undefined : { shape: 'foreign-lane', link: lane.owner.id, tier: lane.tier,
    span: [span.x0, span.x1], wall: [lane.bounds.x - keep, lane.bounds.x + lane.bounds.width + keep] };
}

/** The net 7f draft already has its height. Claim only the exact parts which need no router connector. */
export function reservePlainWrapPaths(model: LayoutModel): void {
  const seats = seatsOf(model);
  if (!seats.length) return;
  const plans = tierGapPlans(model), routes = planRoute(model, plans);
  const segments = new Map(routes.links.filter(item => item.connectors.length === 0).map(item =>
    [item.link, item.pieces.flatMap(piece => piece.kind === 'gap' ? [] : piece.segments)]));
  const records = new Map<string, PathRecord>(), failures: Refusal[] = [];
  for (const seat of seats) {
    const { source, drop } = seat, { link } = drop;
    const interval = stemOf(model, link, drop.end)!;
    const hasPart = plans.find(({ plan }) => plan.parts.some(part => part.link === link.id));
    const part = hasPart?.plan.parts.find(item => item.link === link.id);
    const residualPlan = plans.find(({ plan }) => plan.residual.some(item => item.link === link.id));
    const residual = residualPlan?.plan.residual.find(item => item.link === link.id);
    const connector = routes.links.find(item => item.link === link.id)?.connectors[0];
    const points = pointsOf(link.path?.segments ?? segments.get(link.id) ?? []);
    const shape = part?.shape ?? 'drop';
    let problem: WrapStemWitness | undefined;
    if (link.bundle !== undefined) {
      if (link.path?.fixed === true && pathHolds(model, drop, 'drop', points)) {
        records.set(link.id, { link: link.id, shape: 'drop', points });
        continue;
      }
      const wanted = interval.from.x, given = points.find(p => !near(wanted, p.x))?.x ?? findPort(model, drop.far)!.anchor!.x;
      failures.push({ source, ...provedRefusal({ kind: 'bundle-bent', why: 'plain-path',
        link: link.id, bundle: link.bundle, port: portId(drop.far), wanted, given }) });
      continue;
    }
    if (residual?.reason === 'crosses-lane') problem = foreignLane(model, residual, residualPlan!.gap) ?? { shape: 'missing' };
    else if (residual?.reason === 'leg-blocked' || residual?.reason === 'row-cycle' || residual?.reason === 'crosses-shared-run') {
      problem = { shape: 'residual', reason: residual.reason };
    } else if (part === undefined) problem = { shape: 'missing' };
    else if (part.jog !== undefined) problem = { shape: 'jog', dx: Math.abs(part.upper.x - part.lower.x) };
    else if (shape === 'z' || shape === 'u') {
      problem = { shape, points: pointsOf(plannedSegments(part, hasPart!.gap)), edge: interval.to.y };
    } else if (hasPart!.plan.growth > EPS) {
      const plan = hasPart!.plan;
      problem = { shape: 'unfit', needed: plan.height, available: plan.bandTop - plan.low };
    } else if (connector !== undefined) problem = { shape: 'connector', part: Number(connector.id.slice(connector.id.lastIndexOf('#') + 1)) };
    else if (!pathHolds(model, drop, shape, points)) problem = points.length === 4
      ? { shape: 'short-leg', points, edge: interval.to.y } : { shape: 'missing' };
    if (problem !== undefined) failures.push(refusal(seat, problem));
    else if (shape === 'drop' || shape === 'stepped') records.set(link.id, { link: link.id, shape, points });
  }
  if (failures.length) throw new WrapPlacementRefusal(bySource(failures), 'bands');

  // A path reserved for another link may not cross an owned stem inside the row.
  const drawn: LayoutModel = { ...model, links: model.links.map(link => {
    const runs = segments.get(link.id);
    return runs === undefined || link.path !== undefined ? link : { ...link, path: { fixed: true, segments: runs, owner: link.owner, layer: 'routed' } };
  }) };
  const blocked = seats.flatMap(({ source, drop }) => {
    const fault = wrapStemCorridorFault(drawn, drop);
    return fault === undefined ? [] : [{ source, ...fault }];
  });
  if (blocked.length) throw new WrapPlacementRefusal(bySource(blocked), 'bands');
  model.freeze!.wrapGapPaths = [...records.values()].sort(wrapGapPathOrder);
}

/** Writer and restore read the same geometry. Neither has to allocate a gap from a saved wrap. */
export function wrapGapPathFault(model: LayoutModel): string | undefined {
  const saved = model.freeze?.wrapGapPaths;
  if (!stageReached(model.stage, 'bands')) return saved === undefined ? undefined : 'Premature plain-hub path record';
  const seats = seatsOf(model);
  if (!seats.length) return saved === undefined ? undefined : 'Unexpected plain-hub path record';
  if (!Array.isArray(saved)) return 'Missing plain-hub path record';
  const expected = new Set(seats.map(seat => seat.drop.link.id)), records = new Map<string, PathRecord>();
  for (const item of saved) {
    if (!item || !expected.has(item.link) || records.has(item.link)) return 'Unexpected or duplicate plain-hub path ' + item?.link;
    records.set(item.link, item);
  }
  for (const { drop } of seats) {
    const record = records.get(drop.link.id);
    if (!record || !pathHolds(model, drop, record.shape, record.points)) return 'Plain-hub path does not hold for ' + drop.link.id;
    if (!stageReached(model.stage, 'route')) continue;
    const points = pointsOf(drop.link.path?.segments ?? []);
    if (drop.link.removed === true || points.length !== record.points.length
      || points.some((point, i) => !samePoint(point, record.points[i]!))) return 'Published path changed for ' + drop.link.id;
  }
  return undefined;
}
