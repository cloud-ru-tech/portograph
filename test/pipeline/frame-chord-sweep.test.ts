import { expect, it } from 'vitest';
import { checkFrameChordTotals } from '../../scripts/frame-chord-sweep.js';

it('refuses a corpus run that substitutes a duplicate synthetic sheet for a missing one', () => {
  const names = Array.from({ length: 401 }, (_, index) => 'leg-' + String(index).padStart(3, '0') + '.yaml');
  const results = names.map(name => ({ name, legs: 1, chords: 1 }));
  expect(checkFrameChordTotals(names, results)).toEqual({ legs: 401, chords: 401 });
  const checked = [...results.slice(0, -1), results[0]!];
  expect(() => checkFrameChordTotals(names, checked)).toThrow(/synthetic sheets checked/);
});
