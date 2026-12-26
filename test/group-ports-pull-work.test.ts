import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as pg from '../src/index.js';
import * as pull from '../src/auto/pull.js';

/** One search computes the neighbours through the ports once (ADR-0033, ticket 08): every family, pass and scene of
 * one network gets the same list. */
vi.mock('../src/auto/pull.js', async original => {
  const real = await original<typeof pull>();
  return { ...real, pullPairs: vi.fn(real.pullPairs) };
});

const passage = pg.parse(`portograph: 3
groups: {yard: {ports: [p]}, hall: {parent: yard, ports: [p]}}
nodes: {lamp: {ports: [a]}, pine: {group: hall, ports: [a, b]}, oak: {group: hall, ports: [a, b]}, elm: {group: yard, ports: [a, b]}}
links: [[lamp.a, yard.p], [yard.p, hall.p], [hall.p, pine.a], [pine.b, elm.a], [oak.b, elm.b], [pine, oak], [hall.p, oak.a]]
`);

describe('the neighbours through a port in one search', () => {
  // A function that `beforeEach` returns is a cleanup, so this one returns nothing.
  beforeEach(() => { vi.mocked(pull.pullPairs).mockClear(); });

  it.each([true, false])('are computed once for all families and scenes (fast: %s)', fast => {
    const result = pg.autoLayout(passage, { fast });
    expect([result.recommended, ...result.alternatives].some(c => c.variant >= 600 && c.variant < 620)).toBe(true);
    expect(vi.mocked(pull.pullPairs)).toHaveBeenCalledTimes(1);
  });
});
