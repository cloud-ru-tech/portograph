import type { Scene } from '../auto/types.js';
import type { CompiledPlacement } from './compile.js';
import { isViolation, measurePlacement, requiredRecords } from './measure.js';
import { statementText } from './statements.js';

/** The counts and the message of a search that finds no drawing for the required relations. */

/** Where a proposal failed: while it was placed, routed, or in the final check of the finished drawing. */
export type RefusalStage = 'place' | 'route' | 'check';
interface Failure { engine: string; variant: number; strategy?: string; stage?: RefusalStage; revision?: string; errors: string[] }

export interface PlacementAttempts {
  /** Proposals that were placed or failed on the way there. A repeated scene in one search is not a new proposal. */
  tried: number;
  /** Placements that missed a requirement and never reached the router. */
  refused: number;
  /** Placements that went to the router, or that came with their routes. The routing can fail after that. */
  routed: number;
  /** For each requirement, the placements (refused and routed) in which it held. */
  held: number[];
}

/** Counts the proposals of one search family. Without a relation it gives no result. */
export class PlacementTally {
  private tried = 0;
  private refused = 0;
  private routed = 0;
  private readonly held: number[];
  constructor(private readonly relations: CompiledPlacement | undefined) {
    this.held = relations?.requirements.map(() => 0) ?? [];
  }
  /** A proposal that gave no placement. */
  unplaced() { this.tried++; }
  /** A placement that missed a requirement and does not go to the router. */
  refuse(scene: Scene) { this.refused++; this.measure(scene); }
  /** A placement that goes to the router, or that came with its routes. */
  route(scene: Scene) { this.routed++; this.measure(scene); }
  private measure(scene: Scene) {
    this.tried++;
    if (!this.relations || !this.held.length) return;
    const { records } = measurePlacement(this.relations, scene);
    for (const [i, r] of requiredRecords(this.relations, records).entries()) if (r[0]?.held) this.held[i]!++;
  }
  /** Spread into a result: a sheet without relations gets no field. */
  result(): { placement?: PlacementAttempts } {
    return this.relations ? { placement: { tried: this.tried, refused: this.refused, routed: this.routed, held: this.held } } : {};
  }
}

const stages = [['Placement', 'place'], ['Routing', 'route'], ['The final check', 'check']] as const;

/** A router joins the errors of its attempts in one text. A refused retry comes after the routing errors there: that is a routing failure.
 * The boxes of surviving routes come from the previous drawing: that is a failure of the final check, with all its errors. */
const violation = (r: Failure) => r.strategy === 'surviving-routes' ? undefined : r.errors.find(isViolation);

/**
 * What an exhausted search tried, the first failure of each stage in proposal order, and one line for each requirement.
 * It says only what was tried: a contradiction is proven and reported before the search. After a `fallback` the counts
 * add both searches.
 */
export function exhaustedText(relations: CompiledPlacement, refused: readonly Failure[], attempts: readonly PlacementAttempts[], fallback: boolean): string {
  const sum = (count: (a: PlacementAttempts) => number) => attempts.reduce((n, a) => n + count(a), 0);
  const early = sum(a => a.refused), routed = sum(a => a.routed);
  const lines = [`No valid drawing found. Tried ${sum(a => a.tried)} proposals. Refused before routing: ${early}. Routed, or placed with routes: ${routed}.`
    + (fallback ? ' The counts add the fast search and the full search after it, which can repeat a proposal.' : '')];
  for (const [name, stage] of stages) {
    // A missed requirement is a failure of the placement, wherever the check found it.
    const first = refused.find(r => (violation(r) ? 'place' : r.stage) === stage);
    if (first) lines.push(`${name} failed on ${first.engine}/${first.variant}: ${violation(first) ?? first.errors.join('; ')}`);
  }
  for (const [i, { statements }] of relations.requirements.entries()) {
    const text = relations.statements.filter(s => statements.includes(s.key)).map(statementText).join(' and ');
    lines.push(`Required ${text} held ${statements.length > 1 ? 'as one row ' : ''}in ${sum(a => a.held[i]!)} of ${early + routed} placements.`);
  }
  return lines.join('\n');
}
