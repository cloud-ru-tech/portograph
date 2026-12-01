import { describe, expect, it } from 'vitest';
import { chordStepCandidates } from '../../src/layout/chord-clear.js';
import { PLACEMENT_EPS } from '../../src/layout/tolerance.js';

const reference = (edges: readonly number[], at: number, ok: (x: number) => boolean): number[] => edges
  .filter((x, index, list) => ok(x) && Math.abs(x - at) > PLACEMENT_EPS && list.findIndex(other => Math.abs(other - x) <= PLACEMENT_EPS) === index)
  .sort((a, b) => Math.abs(a - at) - Math.abs(b - at) || a - b);

describe('chord step candidates', () => {
  it('lets every earlier edge suppress a later edge within the tolerance', () => {
    const eps = PLACEMENT_EPS;
    const cases = [
      { edges: [0, eps, -eps], at: 4 * eps, ok: (x: number) => x !== 0 },
      { edges: [0, eps, 2 * eps], at: 4 * eps, ok: () => true },
      { edges: [0, eps, 2 * eps], at: 0, ok: () => true },
      { edges: [eps, 0, -eps], at: 4 * eps, ok: () => true },
      { edges: [0, eps * (1 + Number.EPSILON), -eps * (1 + Number.EPSILON)], at: 4 * eps, ok: () => true },
      { edges: [1, 1 + eps], at: 0, ok: () => true },
      { edges: [2, 2 + eps], at: 0, ok: () => true },
      { edges: [5, -5, Infinity, -Infinity, NaN, -0, 0], at: 0, ok: () => true },
      { edges: [-0, 0, 5, -5], at: 10, ok: () => true },
    ];
    for (const { edges, at, ok } of cases) {
      expect(chordStepCandidates(edges, at, ok), `edges ${edges.join(', ')} from ${at}`).toEqual(reference(edges, at, ok));
    }
  });

  it('matches the scan on seeded inputs with clusters, duplicates and gaps', () => {
    let seed = 38;
    const next = (max: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return Math.floor((seed / 2 ** 32) * max);
    };
    for (let trial = 0; trial < 500; trial++) {
      const step = PLACEMENT_EPS / 4;
      const base = next(16) - 8;
      const edges = Array.from({ length: next(96) }, () => base + next(9) + (next(33) - 16) * step);
      const at = base + next(9) + (next(33) - 16) * step;
      const low = base + next(5) * (1 + step);
      const high = low + next(5) * (1 - step);
      const ok = (x: number): boolean => low <= x && x <= high;
      expect(chordStepCandidates(edges, at, ok), `trial ${trial}`).toEqual(reference(edges, at, ok));
    }
  });
});
