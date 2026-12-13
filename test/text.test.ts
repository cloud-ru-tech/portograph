import { expect, it } from 'vitest';
import { measureText } from '../src/text/index.js';
import { estimateText } from '../src/geometry/measure.js';
it('measures glyph advances instead of character counts', () => {
  expect(measureText('WWW').width).toBeGreaterThan(measureText('iii').width * 3);
  expect(estimateText('WWW', { fontSize: 12, lineHeight: 16 }).width).toBeGreaterThan(estimateText('iii', { fontSize: 12, lineHeight: 16 }).width * 3);
});
it('normalizes line endings and tabs for both measure and render', () => {
  expect(measureText('a\r\nb\rc\td').lines).toEqual(['a', 'b', 'c    d']);
  expect(estimateText('a\r\nb\rc', { fontSize: 12, lineHeight: 16 }).height).toBe(48);
});
it('reserves one em for unknown glyphs and rejects invalid font sizes', () => {
  expect(measureText('🛰', { fontSize: 12 }).width).toBe(12);
  expect(measureText('🛰').unsupportedCharacters).toEqual(['🛰']);
  expect(() => measureText('a', { fontSize: Infinity })).toThrow();
});
