import type { LayoutModel, WrapAutoInput } from '../model/layout.js';
import { equal } from '../model/json-equality.js';
import { checkedAutoBudgetPublication } from './mutation.js';
import { compareId } from './skeleton-graph.js';
import { score } from '../score/index.js';
import { PLACEMENT_EPS } from './tolerance.js';

/** The next fit is available only after a completed first fit that did not stop the search. */
export function autoFitResult(first: LayoutModel, trial: LayoutModel, limit: number) {
  const baseline = score(first).snapshot, current = score(trial).snapshot;
  const removed = new Set(baseline.counters.removedLinkIds);
  const valid = current.counters.removedLinkIds.every(id => removed.has(id))
    && !Object.entries(current.gates).some(([id, gate]) => gate.severity === 'error' && !gate.passed
      && baseline.gates[id as keyof typeof baseline.gates].passed);
  const best = valid && trial.canvas!.width < first.canvas!.width - PLACEMENT_EPS ? trial : first;
  return { best, next: best.canvas!.width <= limit ? undefined : limit - ((valid ? trial : best).canvas!.width - limit) };
}

/** Measure the first publication by cell id. Canvas minus band includes frame margins once. */
export function autoAllowances(model: LayoutModel, target: number): Record<string, number> {
  const groups = new Map((model.wrapRequests ?? []).flatMap(request => request.requested === 'auto' && request.cells.length === 1
    && request.state === 'one-line' && request.why === 'budget-probe'
    ? [[request.cells[0]!, request.source] as const] : []));
  const result: [string, number][] = [];
  for (const band of model.tierBands) {
    const rows = band.groups.filter(id => groups.has(id)).sort(compareId)
      .map(id => ({ source: groups.get(id)!, width: model.groups[id]!.bounds!.width }));
    const sum = rows.reduce((total, row) => total + row.width, 0);
    if (!sum) continue;
    const width = band.bounds!.width, room = target - (model.canvas!.width - width), fixed = width - sum;
    for (const row of rows) result.push([row.source, room <= 0 ? 0 : Math.max(0, room - fixed) * row.width / sum]);
  }
  return Object.fromEntries(result.sort(([a], [b]) => compareId(a, b)));
}

export function autoAllowanceFault(model: LayoutModel, auto: WrapAutoInput): string | undefined {
  const basis = auto.basis;
  if (auto.allowances === undefined) return basis === undefined ? undefined : 'auto allowance proof has no allowances';
  if (!basis || typeof basis.first !== 'string' || Object.keys(basis).some(key => key !== 'first' && key !== 'overshoot')) return 'missing auto band allowance proof';
  const first = checkedAutoBudgetPublication(model, basis.first, auto.limit);
  if (first === undefined || first.canvas!.width <= auto.limit) return 'auto allowance does not name its first over-budget publication';
  let target = auto.limit;
  if (basis.overshoot !== undefined) {
    if (basis.overshoot === 'first') return 'auto allowance overshoot needs the completed first fit';
    const prior = checkedAutoBudgetPublication(model, basis.overshoot, auto.limit, basis.first);
    if (prior === undefined) return 'auto allowance overshoot needs the completed first fit';
    const next = autoFitResult(first, prior, auto.limit).next;
    if (next === undefined) return 'auto allowance follows a fit that already met the budget';
    target = next;
  }
  return equal(autoAllowances(first, target), auto.allowances) ? undefined : 'auto allowance differs from its measured band';
}
