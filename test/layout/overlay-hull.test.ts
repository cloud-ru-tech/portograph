import { describe, expect, it } from 'vitest';
import { bottom, EPS, right } from '../../src/geometry/planar.js';
import { growDetourHull, overlayBlockers, sharedBlockers, withMovingBlockers } from '../../src/layout/overlay-paths.js';
import { RectangleIndex, type RectangleExtent } from '../../src/layout/rectangle-index.js';
import type { Rect } from '../../src/model/geometry.js';
import { scene } from '../render/fixture.js';

/** The original loop, with its original broad query and four contact thresholds. */
function referenceHull(hull: RectangleExtent, step: number, blockers: ReturnType<typeof overlayBlockers>): RectangleExtent {
  for (let grown = true; grown;) {
    grown = false;
    const reach: Rect = { x: hull.left - step, y: hull.top - step,
      width: hull.right - hull.left + 2 * step, height: hull.bottom - hull.top + 2 * step };
    blockers.some(reach, box => {
      if (!(reach.x <= right(box) - EPS && right(reach) >= box.x + EPS
        && reach.y <= bottom(box) - EPS && bottom(reach) >= box.y + EPS)) return false;
      if (box.x < hull.left || right(box) > hull.right || box.y < hull.top || bottom(box) > hull.bottom) grown = true;
      hull.left = Math.min(hull.left, box.x); hull.right = Math.max(hull.right, right(box));
      hull.top = Math.min(hull.top, box.y); hull.bottom = Math.max(hull.bottom, bottom(box));
      return false;
    });
  }
  return hull;
}

const modelOf = (boxes: readonly Rect[]) => scene({
  nodes: boxes.map((bounds, index) => ({ id: `node-${index}`, bounds })),
});

describe('overlay detour hull', () => {
  it('matches the original fixed point on random blockers and translated window candidates', () => {
    let state = 696279;
    const random = () => { state = (Math.imul(state, 1664525) + 1013904223) >>> 0; return state / 2 ** 32; };
    const rect = (): Rect => ({
      x: (random() - .5) * 500, y: (random() - .5) * 500,
      width: random() < .1 ? 0 : random() * 40, height: random() < .1 ? 0 : random() * 40,
    });
    for (let trial = 0; trial < 240; trial++) {
      const fixed = Array.from({ length: 75 }, rect);
      const moving = Array.from({ length: 25 }, rect);
      const dx = (random() - .5) * 250;
      const shifted = moving.map(box => ({ ...box, x: box.x + dx, pill: true as const }));
      const box = rect(), step = random() * 15;
      const seed = { left: box.x, top: box.y, right: right(box), bottom: bottom(box) };
      const expected = referenceHull({ ...seed }, step, overlayBlockers(modelOf([...fixed, ...shifted])));
      const blockers = withMovingBlockers(sharedBlockers(modelOf(fixed)), shifted);
      expect(growDetourHull({ ...seed }, step, blockers)).toEqual(expected);
      const reversed = sharedBlockers(modelOf([...shifted, ...fixed].reverse()));
      expect(growDetourHull({ ...seed }, step, reversed)).toEqual(expected);
    }
  });

  it('includes exact EPS contacts and follows a body-to-pill chain in both query sources', () => {
    const seed = { left: 0, top: 0, right: 10, bottom: 10 }, step = 2;
    const fixedBody = { x: 11, y: 1, width: 4, height: 2 };
    const shiftedPill = { x: 16, y: 1, width: 4, height: 2, pill: true as const };
    const firstPass = { ...seed };
    const blockers = withMovingBlockers(sharedBlockers(modelOf([fixedBody])), [shiftedPill]);
    // The fixed body extends the hull on this pass. The pill is in reach on the next pass.
    blockers.extendHull({ left: -2, top: -2, right: 12, bottom: 12 }, firstPass);
    expect(firstPass.right).toBe(15);

    for (const delta of [0, EPS / 2, EPS, EPS * 2]) {
      const body = { x: 12 - delta, y: 1, width: 5, height: 2 };
      const pill = { x: 18 - delta, y: 2, width: 7, height: 1, pill: true as const };
      const blocked = withMovingBlockers(sharedBlockers(modelOf([body])), [pill]);
      const reference = referenceHull({ ...seed }, step, overlayBlockers(modelOf([body, pill])));
      expect(reference.right).toBe(delta >= EPS ? right(pill) : seed.right);
      expect(growDetourHull({ ...seed }, step, blocked)).toEqual(reference);
    }
  });

  it('keeps the original arithmetic on both edges at large coordinates', () => {
    const long = 2 ** 52;
    const seed = { left: -long, top: -long, right: .25, bottom: .25 }, step = .5;
    const boxes = [
      { x: .75, y: 0, width: 1, height: 1 },
      { x: 0, y: .75, width: 1, height: 1 },
      { x: long, y: long, width: 1, height: 1 },
    ];
    const model = modelOf(boxes);
    const expected = referenceHull({ ...seed }, step, overlayBlockers(model));
    expect(growDetourHull({ ...seed }, step, sharedBlockers(model))).toEqual(expected);

    // At this coordinate, adding EPS rounds back to the edge and subtracting EPS moves it.
    const edge = 2 ** 30;
    const near = { x: edge, y: 1, width: 3, height: 2 };
    const far = { x: edge - 3, y: 1, width: 3, height: 2 };
    for (const [left, right, blocker, extent] of [
      [edge - 10, edge - 2, near, { left: edge - 10, right: edge + 3 }],
      [edge + 2, edge + 10, far, { left: edge + 2, right: edge + 10 }],
    ] as const) {
      const box = { left, top: 0, right, bottom: 10 };
      const blockers = modelOf([blocker]);
      const reference = referenceHull({ ...box }, 2, overlayBlockers(blockers));
      expect(reference).toEqual({ ...box, ...extent });
      expect(growDetourHull({ ...box }, 2, sharedBlockers(blockers))).toEqual(reference);
    }

    const zero = { left: 0, top: 0, right: 4, bottom: 4 };
    const zeroBlockers = modelOf([{ x: -0, y: -0, width: 1, height: 1 }]);
    const zeroReference = referenceHull({ ...zero }, 2, overlayBlockers(zeroBlockers));
    expect(zeroReference).toEqual({ ...zero, left: -0, top: -0 });
    expect(growDetourHull({ ...zero }, 2, sharedBlockers(zeroBlockers))).toEqual(zeroReference);
  });

  it('reads subtree extents without visiting blockers already inside the hull', () => {
    const items = Array.from({ length: 8192 }, (_, value) => ({
      bounds: { x: value % 100 + 1, y: Math.floor(value / 100) + 1, width: 1, height: 1 }, value,
    }));
    const index = new RectangleIndex(items);
    index.add({ x: 104, y: 10, width: 4, height: 4 }, items.length);
    const window = { left: 0, top: 0, right: 106, bottom: 100 };
    const extent = { left: 0, top: 0, right: 102, bottom: 100 }, work = { nodes: 0, items: 0 };
    index.extendExtent(window, extent, work);
    expect(extent).toEqual({ left: 0, top: 0, right: 108, bottom: 100 });
    expect(work).toEqual({ nodes: 2, items: 0 });
  });
});
