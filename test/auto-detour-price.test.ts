import { expect, it } from 'vitest';
import { crossingCharge, minimumSine, paysForCrossings } from '../src/auto/detour-price.js';
import type { Metrics } from '../src/auto/evaluate.js';

const before: Metrics={
  crossings:100, maxCrossingsPerLink:10, shallowCrossings:2, crowdedBends:2,
  traceTurns:10, bends:20, length:5000, area:10000, aspect:1, againstFlow:1,
  peerDistance:0, cost:10, refinementCost:9,
};
const after={...before, crossings:102, bends:18, length:4200, cost:9};
const paid=(patch:Partial<Metrics>, sine=minimumSine)=>
  paysForCrossings(before,{...after,...patch},50,40,sine);

it('uses the exact change in the two logarithms at the sheet scale',()=>{
  const charge=crossingCharge(before,50,40,2);
  expect(charge).toBeCloseTo(7000*(1-(150/152)**5),9);
  expect(paid({length:before.length-charge-0.01})).toBe(true);
  expect(paid({length:before.length-charge+0.01})).toBe(false);
  expect(paid({})).toBe(true);
  expect(paid({},Math.sin(19.99*Math.PI/180))).toBe(false);
});

it.each([
  ['no spend', {crossings:100}], ['too few turns saved',{bends:19}],
  ['peak',{maxCrossingsPerLink:11}], ['shallow',{shallowCrossings:3}],
  ['crowded',{crowdedBends:3}], ['trace',{traceTurns:11}], ['area',{area:10001}],
  ['flow',{againstFlow:2}], ['equal cost',{cost:10}],
] as const)('rejects a move on %s alone',(_,patch)=>{
  expect(paid(patch)).toBe(false);
});
