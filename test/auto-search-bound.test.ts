import { describe, expect, it } from 'vitest';
import { EAST, Grid, SOUTH } from '../src/auto/routing/grid.js';
import { Searcher, type Costs } from '../src/auto/routing/search.js';

const costs = (over: Partial<Costs> = {}): Costs => ({ bend: 0, cross: 0, lane: 0, conflict: 0, ...over });

describe('the lower bound of the track search', () => {
  it('refuses a negative or NaN charge, which would make the bound inexact', () => {
    const grid = new Grid([0, 10], [0, 10]);
    for (const key of ['bend', 'cross', 'lane', 'conflict'] as const) {
      expect(() => new Searcher(grid, costs({ [key]: -1 }), 1)).toThrow(/nonnegative/);
      expect(() => new Searcher(grid, costs({ [key]: Number.NaN }), 1)).toThrow(/nonnegative/);
    }
    expect(() => new Searcher(grid, costs(), 1)).not.toThrow();
  });

  it('skips a relaxation of equal cost and keeps the first predecessor', () => {
    // A 3x3 grid, 10 px a step, no bend charge. From the corner, east first:
    // node (2,1) is reached moving south (from (2,0)) and moving east (from
    // (1,1)), both at 30 px. Each relaxes the state (2,2) moving south at
    // 40 px: the second is a tie that the bound skips (gs + edge = g).
    const grid = new Grid([0, 10, 20], [0, 10, 20]);
    const searcher = new Searcher(grid, costs(), 0);
    const ep = { wire: 0, pinA: 0, pinB: 1, start: grid.node(0, 0), goal: grid.node(2, 2), exitDir: EAST, enterDir: SOUTH };
    const path = searcher.find(ep, { i0: 0, i1: 2, j0: 0, j1: 2 }, false, 1000);
    expect(path?.nodes).toEqual([grid.node(0, 0), grid.node(1, 0), grid.node(2, 0), grid.node(2, 1), grid.node(2, 2)]);
    expect(searcher.pruned).toBe(1);
  });
});
