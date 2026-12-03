import type { Point } from '../model/geometry.js';
import { overlayCrossingPairs } from './read/crossings.js';

/** The count bounds are per row. At most 8! assignments of at most 32 chords are scored. */
export const MULTI_SLOT_UNITS = 8;
export const MULTI_SLOT_CHORDS = 32;

export interface SlotChord { from: Point; to: Point }
type ChordsAt = (member: number, slot: number) => SlotChord[];

const distance = ({ from, to }: SlotChord): number => Math.hypot(from.x - to.x, from.y - to.y);

/** Shortest perfect matching, O(n³). An augmenting path takes at most n distinct slots. */
function shortestMatching(count: number, chords: ChordsAt): number[] | undefined {
  const costs = Array.from({ length: count }, (_, member) =>
    Array.from({ length: count }, (_, slot) => distance(chords(member, slot)[0]!)));
  const memberPotential = new Float64Array(count + 1), slotPotential = new Float64Array(count + 1);
  // One-based indices. Slot 0 holds the member whose path is not yet complete.
  const owner = new Uint32Array(count + 1), via = new Uint32Array(count + 1);
  for (let member = 1; member <= count; member++) {
    const seen = new Uint8Array(count + 1), cost = new Float64Array(count + 1).fill(Infinity);
    owner[0] = member;
    let at = 0;
    do {
      seen[at] = 1;
      const row = owner[at]!;
      let delta = Infinity, next = 0;
      // The scan takes the lowest numbered slot on a cost tie (R3).
      for (let slot = 1; slot <= count; slot++) if (!seen[slot]) {
        const reduced = costs[row - 1]![slot - 1]! - memberPotential[row]! - slotPotential[slot]!;
        if (reduced < cost[slot]!) { cost[slot] = reduced; via[slot] = at; }
        if (cost[slot]! < delta) { delta = cost[slot]!; next = slot; }
      }
      // A cost matrix with no finite path cannot offer a reservation.
      if (next === 0) return undefined;
      for (let slot = 0; slot <= count; slot++) {
        if (seen[slot]) {
          memberPotential[owner[slot]!]! += delta;
          slotPotential[slot]! -= delta;
        } else cost[slot]! -= delta;
      }
      at = next;
    } while (owner[at] !== 0);

    while (at !== 0) {
      const previous = via[at]!;
      owner[at] = owner[previous]!;
      at = previous;
    }
  }
  const slots = Array<number>(count);
  for (let slot = 1; slot <= count; slot++) slots[owner[slot]! - 1] = slot - 1;
  return slots;
}

const crossingCount = (slots: readonly number[], chords: ChordsAt): number =>
  overlayCrossingPairs(slots.flatMap((slot, member) => chords(member, slot).map(chord => [chord])));

/** Multiple chords move together. Count the proper crossing pairs on both faces. */
function countSearch(standing: number[], chords: ChordsAt, before: number): number[] {
  const count = standing.length;
  const table = standing.map((_, member) => standing.map((_, slot) => chords(member, slot)));
  const at: ChordsAt = (member, slot) => table[member]![slot]!;
  const taken = new Set<number>(), next: number[] = [];
  let best = standing, crossings = before, length = Infinity;
  function visit(): void {
    if (next.length === count) {
      const pairs = crossingCount(next, at);
      if (pairs > crossings || pairs === before) return;
      const distanceSum = next.reduce((sum, slot, member) => sum + at(member, slot).reduce((d, chord) => d + distance(chord), 0), 0);
      if (pairs < crossings || distanceSum < length) {
        best = [...next]; crossings = pairs; length = distanceSum;
      }
      return;
    }
    // Final tie: assign the lowest slot first, in member id order.
    for (let slot = 0; slot < count; slot++) if (!taken.has(slot)) {
      taken.add(slot); next.push(slot);
      visit();
      next.pop(); taken.delete(slot);
    }
  }
  visit();
  return best;
}

export function chooseChordSlots(standing: number[], oneChord: boolean, chords: ChordsAt): number[] | undefined {
  const before = crossingCount(standing, chords);
  if (before === 0) return undefined;
  // With interchangeable endpoints, uncrossing two chords strictly shortens the sum.
  const next = oneChord ? shortestMatching(standing.length, chords) : countSearch(standing, chords, before);
  return next !== undefined && crossingCount(next, chords) < before ? next : undefined;
}
