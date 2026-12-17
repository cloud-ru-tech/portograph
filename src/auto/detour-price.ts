import { crossingWeight, type Metrics } from './evaluate.js';

// Prototype hypothesis: twice the 10 degree shallow-crossing threshold.
const minimumAngleDegrees = 20;
// Prototype hypothesis: the length saving pays the full increase in the
// crossing term of the sheet score, without a premium or discount.
const chargeMultiplier = 1.0;
export const minimumSine = Math.sin(minimumAngleDegrees * Math.PI / 180);

export function crossingCharge(m: Metrics, count: number, unit: number, extra: number) {
  const total=count+m.crossings;
  return chargeMultiplier*(m.length+count*unit)*(1-(total/(total+extra))**crossingWeight);
}

/** Necessary even before we know the price of the complete drawing. */
export function canSpend(extra:number,removed:number,sine:number) {
  return extra>0 && extra<=removed && sine>=minimumSine;
}

/** Only for added crossings. The caller checks the drawing (including
 * identities) and uses the ordinary revision comparison for other moves. */
export function paysForCrossings(m: Metrics, n: Metrics, count: number, unit: number, sine: number) {
  const extra=n.crossings-m.crossings;
  return canSpend(extra,m.bends-n.bends,sine) &&
    m.length-n.length>=crossingCharge(m,count,unit,extra) &&
    n.maxCrossingsPerLink<=m.maxCrossingsPerLink && n.shallowCrossings<=m.shallowCrossings &&
    n.crowdedBends<=m.crowdedBends && n.traceTurns<=m.traceTurns &&
    n.area<=m.area && n.againstFlow<=m.againstFlow && n.cost<m.cost;
}
