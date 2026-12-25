import { checkPlacement } from '../placement/measure.js';
import type { Network, Scene } from './types.js';

/** A build that measures the ranking without this rule sets it to false. It is no option of the product. */
const active: boolean = true;

/**
 * A replacement that the ranking does not decide keeps every preferred placement relation that `before` holds. Only the
 * ranking can pay for a miss (`missWeight`), and an equal number of misses can hide that one relation went for another.
 * The passes that call it: frame fitting, block chords, paid crossings, direct lines, the placement trial, free alignment
 * and the two rules of `wins` past the ranking. Every other pass goes through the ranking or keeps all heights.
 */
export function keepsPreferences(net: Pick<Network, 'relations'>, before: Scene, after: Scene) {
  if (!active || !net.relations?.preferences.length) return true;
  const held = new Set(checkPlacement(net.relations, after).held);
  return checkPlacement(net.relations, before).held.every(key => held.has(key));
}
