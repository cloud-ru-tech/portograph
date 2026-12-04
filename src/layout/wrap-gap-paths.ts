import type { Point } from '../model/geometry.js';
import type { LayoutModel, WrapInput, WrapStemWitness, WrapStemGap, WrapFailureObservation } from '../model/layout.js';
import { stageReached } from '../model/layout.js';
import { EPS, belowClearance, horizontal, near, pieceTurns, samePoint, vertical } from '../geometry/planar.js';
import { planRoute } from '../route/plan.js';
import { simplify } from '../route/paths.js';
import { preRoute } from '../route/validate.js';
import { laneRunKind } from './lane-kind.js';
import { nudgingDistance } from './bands.js';
import { plannedSegments, tierGapPlans, type GapPlan } from './gap-plan.js';
import { WrapPlacementRefusal } from './placement-refusal.js';
import { stemOf } from './read/lines.js';
import { stemDepth } from './sides-two.js';
import type { TierGap } from './gap-runs.js';
import { nodeTier, transitTiers } from './read/tier.js';
import { findPort } from './row-paths.js';
import { compareId, portId } from './skeleton-graph.js';
import { failedStemSeat, farLineDrops, isPlainDrop, wrapDropsOf, wrapStemCorridorFault, type WrapDrop } from './wrap-drops.js';
import { checkedWrapRefusal } from './wrap-refusal-proof.js';

type Seat = { source: string; drop: WrapDrop; rowOrder: string[] };
type PathRecord = NonNullable<NonNullable<LayoutModel['freeze']>['wrapGapPaths']>[number];
type Installed = ReadonlyArray<{ gap: TierGap; plan: GapPlan }>;
type Refusal = NonNullable<WrapInput['refused']>[number];

function seatsOf(model: LayoutModel): Seat[] {
  return (model.rowWraps ?? []).flatMap(wrap => farLineDrops(wrap, wrapDropsOf(model, wrap.group))
    .filter(drop => isPlainDrop(model, drop)).map(drop => ({ source: wrap.group, drop, rowOrder: wrap.units.flat() })));
}

export const hasPlainWrapStems = (model: LayoutModel): boolean => seatsOf(model).length > 0;
export const wrapGapPathOrder = (a: PathRecord, b: PathRecord): number => compareId(a.link, b.link);

const refusal = (model: LayoutModel, { source, drop, rowOrder }: Seat, observed: Extract<WrapFailureObservation, { kind: 'gap' | 'transit' }>): Refusal =>
  ({ source, ...checkedWrapRefusal(model, drop, {
    kind: 'stem-shape', link: drop.link.id, own: portId(drop.own), far: portId(drop.far), rowOrder,
    seat: failedStemSeat(model, drop),
    ...(observed.kind === 'transit' ? { witness: { shape: 'transit', tier: observed.tier } } : { witness: observed.verdict, gap: observed.gap }),
  }, observed) });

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
    return tier === undefined ? [] : [refusal(model, seat, { kind: 'transit', tier })];
  }));
}

function pointsOf(runs: readonly { from: Point; to: Point }[]): Point[] {
  if (!runs.length || runs.some((run, i) => i > 0 && !samePoint(runs[i - 1]!.to, run.from))) return [];
  const points = simplify([runs[0]!.from, ...runs.map(run => run.to)]);
  // Collinear seams may disappear. A reversal must not disappear with one.
  return points.length === pieceTurns(runs) + 2 ? points : [];
}

/** The drawn path has facing terminals, the admitted shape, and no turn within either owned stem. */
function pathHolds(model: LayoutModel, drop: WrapDrop, record: PathRecord, installed: Installed): boolean {
  const { shape, points, row } = record;
  if (!Array.isArray(points)) return false;
  const interval = stemOf(model, drop.link, drop.end);
  const own = drop.end === 'from' ? 0 : points.length - 1;
  const peer = drop.end === 'from' ? points.length - 1 : 0;
  const hub = findPort(model, drop.far), member = findPort(model, drop.own);
  if (!interval || !hub?.anchor || !member?.anchor || points.length !== (shape === 'drop' ? 2 : 4)
    || !points.every(p => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    || !samePoint(points[own]!, interval.from) || !samePoint(points[peer]!, hub.anchor)) return false;
  if (shape !== 'drop' && shape !== 'stepped') return false;
  const sign = drop.side === 'top' ? -1 : 1;
  if (points.slice(1).some((to, i) => {
    const from = points[i]!, owner = drop.link.owner;
    if (i % 2 === 1) return !horizontal({ from, to, owner }) || near(from.x, to.x);
    return !vertical({ from, to, owner }) || (to.y - from.y) * sign * (drop.end === 'from' ? 1 : -1) <= EPS;
  })) return false;
  const turn = points[drop.end === 'from' ? 1 : points.length - 2]!;
  const hubTurn = points[drop.end === 'from' ? points.length - 2 : 1]!;
  if (belowClearance((turn.y - interval.from.y) * sign, Math.max((interval.to.y - interval.from.y) * sign, stemDepth(model, member)))
    || belowClearance((hub.anchor.y - hubTurn.y) * sign, stemDepth(model, hub))) return false;
  if (shape === 'drop') return row === undefined;
  const a = nodeTier(model, drop.own.node), b = nodeTier(model, drop.far.node);
  const fit = installed.find(({ gap }) => gap.above === Math.min(a, b) && gap.below === Math.max(a, b));
  const part = fit?.plan.parts.find(item => item.id === drop.link.id + '#0' && item.link === drop.link.id);
  return fit !== undefined && part?.shape === 'stepped' && row !== undefined && row !== null
    && row.above === fit.gap.above && row.below === fit.gap.below && near(row.y, turn.y)
    && near(row.y, part.rows[0]!) && row.y >= fit.gap.low - EPS && row.y <= fit.gap.high + EPS;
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
    span: [span.x0, span.x1], wall: [lane.bounds.x - keep, lane.bounds.x + lane.bounds.width + keep], bounds: { ...lane.bounds } };
}

/** The net 7f draft already has its height. Claim only the exact parts which need no router connector. */
export function reservePlainWrapPaths(model: LayoutModel): Refusal[] {
  const { paths, refused } = readPlainWrapPaths(model);
  if (paths !== undefined) model.freeze!.wrapGapPaths = paths;
  else if (refused.length) throw new WrapPlacementRefusal(refused, 'bands');
  return refused;
}

/** Read the reservations and their corridor verdict on the same placed geometry, at 7f or on restore. */
export function readPlainWrapPaths(model: LayoutModel): { paths?: PathRecord[]; refused: Refusal[] } {
  const seats = seatsOf(model);
  if (!seats.length) return { refused: [] };
  const plans = tierGapPlans(model), gaps = plans.map(({ gap }) => gap), routes = planRoute(model, plans);
  const segments = reservedRouteSegments(routes);
  const records = new Map<string, PathRecord>(), failures: Refusal[] = [];
  for (const seat of seats) {
    const { source, drop } = seat, { link } = drop;
    const interval = stemOf(model, link, drop.end)!;
    const hasPart = plans.find(({ plan }) => plan.parts.some(part => part.link === link.id));
    const part = hasPart?.plan.parts.find(item => item.link === link.id);
    const residualPlan = plans.find(({ plan }) => plan.residual.some(item => item.link === link.id));
    const residual = residualPlan?.plan.residual.find(item => item.link === link.id);
    const route = routes.links.find(item => item.link === link.id);
    const connector = route?.pieces.find(item => item.kind === 'gap');
    const points = pointsOf(link.path?.segments ?? segments.get(link.id) ?? []);
    const shape = part?.shape ?? 'drop';
    let problem: WrapStemWitness | undefined;
    if (link.bundle !== undefined) {
      // The bundle pass has already checked the slots and its channel. Keep its fixed straight paths.
      const record = { link: link.id, shape: 'drop' as const, points };
      if (link.path?.fixed !== true || !pathHolds(model, drop, record, plans)) {
        throw new Error('Plain-hub bundle path changed after its channel was placed for ' + link.id);
      }
      records.set(link.id, record);
      continue;
    }
    const a = nodeTier(model, drop.own.node), b = nodeTier(model, drop.far.node);
    const gap = hasPart?.gap ?? residualPlan?.gap ?? gaps.find(item => item.above === Math.min(a, b) && item.below === Math.max(a, b));
    const span = [Math.min(interval.from.x, findPort(model, drop.far)!.anchor!.x),
      Math.max(interval.from.x, findPort(model, drop.far)!.anchor!.x)] as [number, number];
    const record = shape === 'drop' ? { link: link.id, shape, points } : shape === 'stepped' && gap !== undefined
      ? { link: link.id, shape, points, row: { above: gap.above, below: gap.below, y: part!.rows[0]! } } : undefined;
    if (residual?.reason === 'crosses-lane') problem = foreignLane(model, residual, residualPlan!.gap);
    else if (residual?.reason === 'leg-blocked' || residual?.reason === 'row-cycle' || residual?.reason === 'crosses-shared-run') {
      problem = { shape: 'residual', reason: residual.reason, span };
    } else if (part?.jog !== undefined) problem = { shape: 'jog', dx: Math.abs(part.upper.x - part.lower.x), turn: part.jog };
    else if (part !== undefined && (shape === 'z' || shape === 'u')) {
      problem = { shape, points: pointsOf(plannedSegments(part, hasPart!.gap)), edge: interval.to.y };
    } else if (part !== undefined && hasPart!.plan.growth > EPS) {
      const plan = hasPart!.plan;
      problem = { shape: 'unfit', needed: plan.height, available: plan.bandTop - plan.low };
    } else if (part !== undefined && record !== undefined && !pathHolds(model, drop, record, plans) && points.length === 4) {
      const y = points[1]!.y;
      problem = gap !== undefined && (y < gap.low - EPS || y > gap.high + EPS) ? { shape: 'outside-gap', y }
        : { shape: 'short-leg', points, edge: interval.to.y,
          ownNeed: stemDepth(model, findPort(model, drop.own)!), farNeed: stemDepth(model, findPort(model, drop.far)!) };
    }
    if (problem === undefined && connector !== undefined) problem = { shape: 'connector',
      part: Number(connector.connector.slice(connector.connector.lastIndexOf('#') + 1)),
      from: { ...connector.from }, to: { ...connector.to } };
    if (problem !== undefined && gap !== undefined) {
      const placed = part === undefined ? undefined : {
        id: part.id, link: part.link, shape: part.shape, rows: [...part.rows],
        ...(part.jog === undefined ? {} : { jog: part.jog }),
        segments: plannedSegments(part, gap).map(run => ({ from: run.from, to: run.to })),
      };
      const failedGap: WrapStemGap = { ...gap, part: part?.id ?? residual?.id ?? link.id + '#0' };
      failures.push(refusal(model, seat, { kind: 'gap', gap: failedGap, verdict: problem,
        ...(placed === undefined ? {} : { part: placed }),
        ...(residual === undefined ? {} : { residual: { id: residual.id, link: residual.link, reason: residual.reason } }),
      }));
    } else if (part !== undefined && record !== undefined && pathHolds(model, drop, record, plans)) records.set(link.id, record);
    else throw new Error('No measured cause or fixed plain-hub path for ' + link.id + ' in ' + source);
  }
  if (failures.length) return { refused: bySource(failures) };
  return { paths: [...records.values()].sort(wrapGapPathOrder), refused: plainWrapCorridorFaults(model, segments, seats) };
}

function reservedRouteSegments(routes: ReturnType<typeof planRoute>) {
  return new Map(routes.links.filter(item => item.connectors.length === 0).map(item =>
    [item.link, item.pieces.flatMap(piece => piece.kind === 'gap' ? [] : piece.segments)]));
}

function plainWrapCorridorFaults(model: LayoutModel, segments: ReturnType<typeof reservedRouteSegments>, seats: Seat[]): Refusal[] {
  // A path reserved for another link may not cross an owned stem inside the row.
  const drawn: LayoutModel = { ...model, links: model.links.map(link => {
    const runs = segments.get(link.id);
    return runs === undefined || link.path !== undefined ? link : { ...link, path: { fixed: true, segments: runs, owner: link.owner, layer: 'routed' } };
  }) };
  return bySource(seats.flatMap(({ source, drop }) => {
    const fault = wrapStemCorridorFault(drawn, drop);
    return fault === undefined ? [] : [{ source, ...fault }];
  }));
}

/** Writer and restore read the same installed placement. No failed placement is run again. */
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
  const plans = tierGapPlans(preRoute(model));
  for (const { drop } of seats) {
    const record = records.get(drop.link.id);
    if (!record || !pathHolds(model, drop, record, plans)) return 'Plain-hub path does not hold for ' + drop.link.id;
    if (!stageReached(model.stage, 'route')) continue;
    const points = pointsOf(drop.link.path?.segments ?? []);
    if (drop.link.removed === true || points.length !== record.points.length
      || points.some((point, i) => !samePoint(point, record.points[i]!))) return 'Published path changed for ' + drop.link.id;
  }
  return undefined;
}
