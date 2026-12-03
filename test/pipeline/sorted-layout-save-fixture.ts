import { expect } from 'vitest';
import { render, restoreFinalLayout, serializeLayoutModel, type LayoutModel } from '../../src/index.js';

export const CARD_CLOSE_UP = 'a-refused-close-up-of-card-nodes-keeps-the-node-labels-in-order.yaml';

/** Treat objects as unordered and keep every array in the order the producer wrote it. */
export const sortKeys = (json: string): string => JSON.stringify(JSON.parse(json), (_key, value: unknown) =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, (value as Record<string, unknown>)[key]]))
    : value);

export function expectSortedSaveSvg(original: LayoutModel): void {
  const restored = restoreFinalLayout(sortKeys(serializeLayoutModel(original)));
  expect(render(restored)).toBe(render(original));
}
