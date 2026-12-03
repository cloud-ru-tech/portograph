import type { LayoutModel, WrapAutoInput } from '../model/layout.js';
import { equal } from '../model/json-equality.js';
import { checkedAutoBudgetPublication } from './mutation.js';
import { compareId } from './skeleton-graph.js';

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
  const prior = basis.overshoot === undefined ? undefined : basis.overshoot === 'first' ? first
    : checkedAutoBudgetPublication(model, basis.overshoot, auto.limit, basis.first);
  if (basis.overshoot !== undefined && (prior === undefined || prior.canvas!.width <= auto.limit)) return 'invalid auto allowance overshoot';
  const target = auto.limit - (prior === undefined ? 0 : prior.canvas!.width - auto.limit);
  return equal(autoAllowances(first, target), auto.allowances) ? undefined : 'auto allowance differs from its measured band';
}
