import { expect, it } from 'vitest';
import { score } from '../../src/index.js';
import { layoutGolden } from '../layout/golden-cache.js';
import { CARD_CLOSE_UP, expectSortedSaveSvg } from './sorted-layout-save-fixture.js';

it(`keeps the overlay counts and restores a byte-equal sorted save for ${CARD_CLOSE_UP}`, async () => {
  const model = await layoutGolden(`goldens/synthetic/${CARD_CLOSE_UP}`);
  const { counters, counts } = score(model).snapshot;
  expect(counts.routed).toMatchObject({ bent: 6, turns: 12, crossings: 3 });
  expect(counts.overlay).toMatchObject({ turns: 30, crossings: { pairs: 85, points: 90 } });
  expect(counters.overlayTrackShares ?? 0).toBe(0);
  expectSortedSaveSvg(model);
});
