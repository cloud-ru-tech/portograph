import { hasFramePin } from '../attachment.js';
import { placementErrors } from '../placement/measure.js';
import { isRequired } from '../placement/statements.js';
import { PlacementTally, type PlacementAttempts, type RefusalStage } from '../placement/attempts.js';
import type { CompiledPlacement } from '../placement/compile.js';
import type { Seed } from './grid/relation-seeds.js';
import { relationPacker, type Dropped, type Preferences } from './grid/relations.js';
import { clearExits } from './direct.js';
import { digest } from './digest.js';
import { placeSolved, policyMatters } from './place.js';
import { routeProposal } from './route-proposal.js';
import type { Candidate, Refusal } from './ranking.js';
import type { Drawing, Engine, Network } from './types.js';

/**
 * The starts of the `relations` strategy, by grid variant. `policy` is the port policy of `placeScene`. Names on top and
 * bottom are turned (`outward`), upright, or as the node area decides (`measured`). Two starts always offer them upright.
 */
const SLOTS = {
  200: { layers: 'flow', axis: 'rows', preferences: 'canonical', policy: 0, outward: true },
  201: { layers: 'hub', axis: 'relations', preferences: 'reverse', policy: 1, outward: 'measured' },
  202: { layers: 'hub', axis: 'rows', preferences: 'none', policy: 0, outward: false },
  203: { layers: 'flow', axis: 'columns', preferences: 'none', policy: 1, outward: false },
} as const satisfies Record<number, Seed & { preferences: Preferences; policy: 0 | 1; outward: boolean | 'measured' }>;
export type RelationSlot = keyof typeof SLOTS;

/** Which part of a search a batch is. A fallback is the full search after a fast one without a candidate. */
export type SearchMode = 'fast' | 'full' | 'fallback';

/** What one scene of a slot gave. It counts on entry, also when it finds no heights or repeats a scene. */
export interface SlotOutcome {
  slot: RelationSlot;
  mode: SearchMode;
  /** The second scene of the slot, with its nodes toward the form that they have in the previous drawing. */
  towardPrevious?: true;
  /** Height solves of the scene: at most five. */
  packs: number;
  /** Suggestions of the seed that the relations did not permit, the cuts and rows of the last pack. A dropped cut is a sign of a poor seed. */
  dropped: Dropped;
  /** The slot that gave the same scene before. A repeated scene is not routed again. */
  duplicateOf?: RelationSlot;
  /** Where the scene failed. Absent with a candidate or a duplicate. */
  stage?: RefusalStage;
  candidates: number;
}

/** The placement counts of a search, on a sheet with placement relations only. */
export interface PlacementWork {
  /** Every scene of the slots in the order in which it ran. A slot has a second entry for its second scene. */
  slots: SlotOutcome[];
  /** The number of entries in `slots`. */
  attempted: number;
  /** Scenes that went to the router. */
  routed: number;
  /**
   * The other proposals, by family and batch. `unplaced` proposals gave no placement. A drawing that `previous` retains came
   * with its routes: it counts as tried and routed in the general family, but it uses no route of `work.routes`.
   */
  ordinary: { family: 'established' | 'general'; batch: SearchMode | 'landscape'; tried: number; refused: number; unplaced: number; routed: number }[];
}
/** The slots of one batch, with the scenes that a fallback must not route again. */
export interface SlotBatch { outcomes: SlotOutcome[]; attempts: PlacementAttempts; seen: [string, RelationSlot][] }

/**
 * The slots of a mode. A requirement gets two in a fast search, four in a full one, and a fallback runs only the two that
 * the fast search left out. Preferences alone get the two slots that read them, once.
 */
export function relationSlots(relations: CompiledPlacement | undefined, only: Engine | undefined, mode: SearchMode): RelationSlot[] {
  if (!relations || (only && only !== 'grid')) return [];
  if (!relations.statements.some(isRequired)) return mode === 'fallback' ? [] : [200, 201];
  return { fast: [200, 201] as const, full: [200, 201, 202, 203] as const, fallback: [202, 203] as const }[mode].slice();
}

/**
 * Place, check and route each slot once, apart from the ordinary budget. `earlierScenes` holds the scenes of earlier slots, also
 * of the fast search before a fallback. `finish` keeps the drawings that pass the complete check and records the others.
 * With `previous`, a slot in which the old form of a node changes a decision of the rule for slim nodes gives a second
 * scene. All scenes of a search without `previous` come first, so a previous drawing only adds candidates.
 */
export function runRelationSlots(net: Network, relations: CompiledPlacement, slots: readonly RelationSlot[], mode: SearchMode,
  earlierScenes: SlotBatch['seen'], refused: Refusal[], finish: (candidates: Candidate[]) => Candidate[], previous?: Drawing) {
  const seen = new Map(earlierScenes);
  const tally = new PlacementTally(relations), candidates: Candidate[] = [], outcomes: SlotOutcome[] = [];
  const turnable = policyMatters(net.pins);
  const second: RelationSlot[] = [];
  // The old form of a node is the box of that node. After an edit, a node can have the name that a group had, and the
  // frame of the group is no old form. A sheet with no pin on a frame, now and before, keeps its earlier result (ADR-0033).
  const kinds = new Map(net.items.map(b => [b.id, b.kind]));
  const old = previous && (hasFramePin(net) || hasFramePin(previous)) ? { items: previous.items.filter(b => kinds.get(b.id) === b.kind) } : previous;
  const run = (slot: RelationSlot, toward: boolean) => {
    const { preferences, policy, outward: names, ...seed } = SLOTS[slot], outcome: SlotOutcome = { slot, mode, packs: 0, dropped: { cuts: 0, rows: 0, layers: 0 }, candidates: 0, ...(toward ? { towardPrevious: true } : {}) };
    const origin: Pick<Candidate, 'variant' | 'portOrientation'> & { engine: 'grid'; strategy: 'relations' } = { engine: 'grid', variant: slot, strategy: 'relations' };
    const turned = (outward: boolean) => { if (outward && turnable) origin.portOrientation = 'outward'; };
    turned(names === true);
    outcomes.push(outcome);
    let stage: RefusalStage = 'place';
    try {
      const pack = relationPacker(net, relations, seed, preferences, counts => { outcome.dropped = counts; });
      const { scene, packs, outward, differs } = placeSolved(net, (sized, depths) => { outcome.packs++; return pack(sized, depths); }, policy, names, old, toward);
      if (differs && !toward) second.push(slot);
      turned(outward);
      outcome.packs = packs;
      clearExits(scene, net);
      const key = digest(scene), earlier = seen.get(key);
      if (earlier !== undefined) { outcome.duplicateOf = earlier; return; }
      seen.set(key, slot);
      const errors = placementErrors(relations, scene);
      if (errors.length) {
        tally.refuse(scene);
        outcome.stage = stage;
        refused.push({ ...origin, stage, errors });
        return;
      }
      tally.route(scene);
      stage = 'route';
      const { drafts, refused: retries } = routeProposal(net, scene, { retry: 'full' });
      for (const { retry, errors } of retries) refused.push({ ...origin, stage: 'place', retry, errors });
      const kept = finish(drafts.map(draft => ({ ...draft, ...origin })));
      outcome.candidates = kept.length;
      if (!kept.length) outcome.stage = 'check';
      candidates.push(...kept);
    } catch (e) {
      outcome.stage = stage;
      refused.push({ ...origin, stage, errors: [e instanceof Error ? e.message : String(e)] });
    }
  };
  for (const slot of slots) run(slot, false);
  for (const slot of second) run(slot, true);
  return { candidates, slots: { outcomes, attempts: tally.attempts(), seen: [...seen] } satisfies SlotBatch };
}
