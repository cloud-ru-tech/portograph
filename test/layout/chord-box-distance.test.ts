import { readFileSync } from 'node:fs';
import { expect, it, vi } from 'vitest';
import { layout, parse } from '../../src/index.js';
import { EPS, segmentRectDistance } from '../../src/geometry/planar.js';
import { blockReservationFaults, memberChord } from '../../src/layout/block-checks.js';
import * as chordBoxes from '../../src/layout/chord-boxes.js';
import { candidateCopy } from '../../src/layout/decide.js';
import type { LayoutModel, PathSegment } from '../../src/model/layout.js';
import { createAttempt } from './phase-two-fixture.js';
import { createAvoidAttempt } from '../route/fixture.js';

const place = (file: string): Promise<LayoutModel> => layout(parse(readFileSync(new URL(`../../goldens/${file}`, import.meta.url), 'utf8')), {
  createElkAttempt: createAttempt, createRouteAttempt: createAvoidAttempt,
});

function comparedDistances(make: typeof chordBoxes.createChordBoxDistances) {
  let reads = 0, misses = 0, different = 0;
  const cached = make(() => { misses++; });
  const distances: chordBoxes.ChordBoxDistances = chord => {
    const read = cached(chord);
    return (id, segment, box) => {
      reads++;
      const actual = read(id, segment, box), expected = segmentRectDistance(segment, box);
      if (!Object.is(actual, expected)) different++;
      return actual;
    };
  };
  return { distances, counts: () => ({ reads, misses, different }) };
}

it('matches the uncached distance for every memo read on the large sheet', async () => {
  const make = chordBoxes.createChordBoxDistances;
  const scopes: ReturnType<typeof comparedDistances>[] = [];
  const factory = vi.spyOn(chordBoxes, 'createChordBoxDistances').mockImplementation(() => {
    const scope = comparedDistances(make);
    scopes.push(scope);
    return scope.distances;
  });
  try { await place('real/ntp.yaml'); } finally { factory.mockRestore(); }
  expect(scopes.length).toBeGreaterThan(1);
  for (const scope of scopes) {
    const { reads, misses, different } = scope.counts();
    expect(different).toBe(0);
    expect(reads).toBeGreaterThan(misses);
    expect(misses).toBeGreaterThan(0);
  }
  expect(scopes.reduce((total, scope) => total + scope.counts().reads, 0)).toBeGreaterThan(1_000_000);
});

it('rereads a foreign box that a trial copy moves into a held chord', async () => {
  const base = await place('synthetic/a-solid-block-enters-beside-a-foreign-group.yaml');
  const trial = candidateCopy(base);
  const member = trial.fanFamilies!.find(item => item.kind === 'solid')!.members[0]!;
  const link = trial.links.find(item => item.id === member.link)!;
  const chord = memberChord(trial, link)!;
  const foreign = trial.groups.x!.bounds!;
  let reads = 0;
  const direct: chordBoxes.ChordBoxDistances = () => (_id, segment, box) => { reads++; return segmentRectDistance(segment, box); };
  const before = blockReservationFaults(trial, direct);
  expect(reads).toBeGreaterThan(0);

  const { distances, counts } = comparedDistances(chordBoxes.createChordBoxDistances);
  expect(blockReservationFaults(trial, distances)).toEqual(before);
  expect(blockReservationFaults(trial, distances)).toEqual(before);
  expect(counts().reads).toBeGreaterThan(counts().misses);
  const missesBeforeMove = counts().misses;

  // Change an object already read under this chord and box id. The distance is no longer the same.
  foreign.x = (chord.from.x + chord.to.x - foreign.width) / 2;
  foreign.y = (chord.from.y + chord.to.y - foreign.height) / 2;
  const expected = blockReservationFaults(trial);
  expect(expected.get(link.id)?.map(fault => fault.constraint)).toContain('box:x:frame');
  expect(expected).not.toEqual(before);
  expect(blockReservationFaults(trial, distances)).toEqual(expected);
  expect(counts().misses).toBeGreaterThan(missesBeforeMove);
  expect(counts().different).toBe(0);
  expect(blockReservationFaults(base)).toEqual(before);
});

it('keeps exact ordered coordinates, evicts the oldest entry and starts cold in a new scope', () => {
  let misses = 0;
  const measure = (): void => { misses++; };
  const memo = chordBoxes.createChordBoxDistances(measure);
  const chord: PathSegment = { from: { x: 0, y: 0 }, to: { x: 8, y: 0 }, owner: { kind: 'link', id: 'beam' } };
  const box = { x: 3, y: EPS, width: 2, height: 1 };
  const read = memo('beam');
  const equal = (): void => { expect(read('wall', chord, box)).toBe(segmentRectDistance(chord, box)); };
  equal(); equal();
  expect(misses).toBe(1);
  chord.from.x = -0;
  equal();
  expect(misses).toBe(2);
  for (const point of [chord.from, chord.to]) {
    point.x += 1; equal();
    point.y += 1; equal();
  }
  box.x += 1; equal();
  box.y += 1; equal();
  box.width += 1; equal();
  box.height += 1; equal();
  expect(misses).toBe(10);
  [chord.from, chord.to] = [chord.to, chord.from];
  equal();
  expect(misses).toBe(11);
  for (let i = 0; i < 64; i++) read(`side-${i}`, chord, box);
  equal();
  expect(misses).toBe(76);
  for (let i = 0; i < 128; i++) memo(`chord-${i}`)('wall', chord, box);
  expect(memo('beam')('wall', chord, box)).toBe(segmentRectDistance(chord, box));
  expect(misses).toBe(205);
  chordBoxes.createChordBoxDistances(measure)('beam')('wall', chord, box);
  expect(misses).toBe(206);
});
