import type { LayoutModel } from '../model/index.js';
import type { DuoInput } from '../model/layout.js';
import { keptDuoEntries } from '../resolve/duos.js';
import { compareId } from './skeleton-graph.js';
import { formsChains, gatherPairs, lateralPairs, type NeighbourPair } from './bundle-ends.js';
export type { NeighbourPair };
export { gatherPairs };
import { orderTools, reseatRow } from './overlay-order.js';
import { bundleNeighboursFailure, duoSeatFailure, duoSeatIdsFault, ofKind, reservation, splitPair, type Reservation } from './reservations.js';
import { duoSeatGroup } from './read/duo.js';
import { DuoPlacementRefusal } from './placement-refusal.js';

type Pair = readonly [string, string];

/**
 * The pairs a row keeps (R3). A node has one neighbour on its right and one on its left, and a chain never closes a ring, so a node
 * with enclosed bundles to three peers keeps what it can: the heaviest bundle first (most members), then the names of the two nodes.
 * Nothing here reads the input order of nodes or links.
 */
export function keptPairs(pairs: readonly NeighbourPair[]): NeighbourPair[] {
  const ranked = [...pairs].sort((a, b) => b.members - a.members || compareId(a.left, b.left) || compareId(a.right, b.right));
  const kept: NeighbourPair[] = [];
  for (const pair of ranked) if (formsChains([...kept, pair].map(item => [item.left, item.right] as const))) kept.push(pair);
  return kept;
}

/** A bundle cannot ask for either of the two seats a duo already owns. */
export function bundlesBesideDuos(bundles: readonly NeighbourPair[], duos: readonly Pair[]): NeighbourPair[] {
  return keptPairs(bundles.filter(bundle => !duos.some(([left, right]) => left === bundle.left || right === bundle.right)));
}

/** Whether the directed chain from the duo's right node closes at its left node. */
function closesRing([left, right]: Pair, next: ReadonlyMap<string, string>): boolean {
  const seen = new Set<string>();
  for (let at: string | undefined = right; at !== undefined && !seen.has(at); at = next.get(at)) {
    if (at === left) return true;
    seen.add(at);
  }
  return false;
}

/**
 * The row neighbours of the bundles a free row holds (stage 4, after the ELK result is read and before any order stage). Each free row that
 * encloses a lateral facing bundle decides once which pairs it keeps (`keptPairs`), seats its order with them side by side, and writes the
 * decision to the ledger (`bundleNeighbours`, R1). `reseatRow`, every replay and `validateBundleNeighbours` read that record and never decide
 * again. A row that cannot be seated (no room to its right) records nothing and says so (`BUNDLE_NEIGHBOURS_REFUSED`, R6).
 * The duo owns a pair in its row, including a rank cell or one cell of a canton member. Only a free row can reserve bundle neighbours.
 */
export function seatBundleNeighbours(model: LayoutModel): void {
  const { freeRow } = orderTools(model);
  const entries: Reservation[] = [];
  const refused: DuoInput['refused'] = [];
  const refuse = (id: string, text: string): void => { refused.push({ id, reason: 'seat', text }); };
  const byGroup = new Map<string, { id: string; pair: Pair }[]>();
  for (const [id, duo] of keptDuoEntries(model)) {
    const group = duoSeatGroup(model, duo);
    if (group === undefined) { refuse(id, 'both nodes must stand in one free row without a flank or in one frame cell'); continue; }
    const own = byGroup.get(group.id) ?? [];
    own.push({ id, pair: [duo.left, duo.right] });
    byGroup.set(group.id, own);
  }
  // A placement re-run decides again on its own skeleton: the entries of an earlier run are dropped.
  if (model.reservations !== undefined) model.reservations = model.reservations.filter(entry => entry.kind !== 'bundleNeighbours' && entry.kind !== 'duoSeat');
  for (const group of Object.values(model.groups).filter(group => freeRow(group) || byGroup.has(group.id)).sort((a, b) => compareId(a.id, b.id))) {
    const duos = byGroup.get(group.id) ?? [], duoPairs = duos.map(item => item.pair);
    const kept = freeRow(group) ? bundlesBesideDuos(lateralPairs(model, group.id), duoPairs) : [];
    const pairs = kept.map(pair => [pair.left, pair.right] as const), all = [...duoPairs, ...pairs];
    if (!all.length) continue;
    if (!formsChains(all)) {
      const next = new Map(all);
      for (const { id, pair } of duos) if (closesRing(pair, next)) refuse(id, `the neighbour pairs of ${group.id} close a ring`);
      continue;
    }
    const order = group.rowOrder ?? group.nodes, next = gatherPairs(order, all);
    const seats = duos.map(({ id, pair: [left, right] }) =>
      reservation('duoSeat', { kind: 'duo', id }, '', 'skeleton', 0, { group: group.id, left, right }));
    if (splitPair(all, next) !== undefined) throw new Error(`Neighbours of ${group.id} cannot stand side by side`);
    const needsSeat = next.some((node, i) => node !== order[i]) || seats.some(entry => duoSeatFailure(entry, model) !== undefined);
    // The pair takes its higher top. Moving up stays within the cell that already contained both bodies.
    const tops = duos.length ? new Map(duos.flatMap(({ pair: [left, right] }) => {
      const top = Math.min(model.nodes[left]!.bounds!.y, model.nodes[right]!.bounds!.y);
      return [[left, top], [right, top]] as const;
    })) : undefined;
    if (needsSeat && !reseatRow(model, group, next, group.frame === undefined ? true : 'column', tops)) {
      if (duos.length) {
        for (const { id } of duos) refuse(id, `the row ${group.id} cannot seat the pair within its available room`);
        continue;
      }
      model.diagnostics.push({ stage: 'placement', severity: 'warning', code: 'BUNDLE_NEIGHBOURS_REFUSED',
        message: `${group.id} cannot seat the two ends of ${kept.map(pair => pair.bundle).join(', ')} side by side: the row has no room to its right.`,
        owners: [group.owner] });
      continue;
    }
    if (pairs.length) entries.push(reservation('bundleNeighbours', { kind: 'group', id: group.id }, '', 'skeleton', 0, { group: group.id, pairs }));
    for (const entry of seats) {
      const fault = duoSeatFailure(entry, model);
      if (fault === undefined) entries.push(entry);
      else if (entry.owner.kind === 'duo') refuse(entry.owner.id, fault);
    }
  }
  if (refused.length) throw new DuoPlacementRefusal(refused.sort((a, b) => compareId(a.id, b.id)));
  if (entries.length) model.reservations = [...(model.reservations ?? []), ...entries];
}

/** The stage-4 check (R2, R5): every `bundleNeighbours` entry holds on the row as it stands, by the predicate the restore asks (`bundleNeighboursFailure`). */
export function validateBundleNeighbours(model: LayoutModel): string[] {
  return ofKind(model.reservations ?? [], 'bundleNeighbours').flatMap(entry => {
    const why = bundleNeighboursFailure(entry, model);
    return why === undefined ? [] : [why];
  });
}

export function validateDuoSeats(model: LayoutModel): string[] {
  const ids = duoSeatIdsFault(model, true);
  return [
    ...(ids === undefined ? [] : [ids]),
    ...ofKind(model.reservations ?? [], 'duoSeat').flatMap(entry => {
      const why = duoSeatFailure(entry, model);
      return why === undefined ? [] : [`${entry.id}: ${why}`];
    }),
  ];
}
