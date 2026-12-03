/** Automatic row selection under a published canvas width budget (ticket 166). */
import type { Diagnostic, LayoutModel, StaggerRow, WrapInput } from '../model/layout.js';
import type { NormalisedDocument } from '../model/document.js';
import type { LayoutOptions } from './options.js';
import { score } from '../score/index.js';
import { staggerCandidates } from '../layout/stagger.js';
import { publishAutoFit, republishLayoutModel } from '../layout/mutation.js';
import { PLACEMENT_EPS } from '../layout/tolerance.js';
import { pathBends } from '../layout/objective.js';
import { isDeadlineError } from './deadline.js';
import { chordHubOf } from '../layout/read/stagger.js';
import { carryFit } from './publication-fit.js';
import { hasAutoWrap } from '../layout/read/lines.js';
import { compareId } from '../layout/skeleton-graph.js';

type Run = (document: NormalisedDocument, options: LayoutOptions, rows?: StaggerRow[]) => Promise<LayoutModel>;
/** At most two complete auto fits per effective growth command (R4). */
const WRAP_FITS = 2;

/** Replays read the chosen counts. A width claim must be proved on their new publication. */
export function replayAutoWraps(model: LayoutModel): WrapInput | undefined {
  const input = model.wrapInput;
  if (input?.auto === undefined) return undefined;
  const auto = { ...input.auto };
  delete auto.fits;
  return { ...input, auto };
}

/** Measure each tier band on the first run. A frame's margins stand in canvas minus band. */
function autoAllowances(model: LayoutModel, target: number): Record<string, number> {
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

function keepsAutoTrial(first: ReturnType<typeof score>['snapshot'], trial: LayoutModel): boolean {
  const current = score(trial).snapshot;
  const removed = new Set(first.counters.removedLinkIds);
  return current.counters.removedLinkIds.every(id => removed.has(id))
    && !Object.entries(current.gates).some(([id, gate]) => gate.severity === 'error' && !gate.passed
      && first.gates[id as keyof typeof first.gates].passed);
}

/**
 * A staggered member's routed links are complete vertical drops, including through the near line; a link to a compact hub (dense-16x9 ticket 03,
 * slice C) is one segment with no bend, its chord.
 */
function straightDrops(model: LayoutModel): boolean {
  const members = new Set((model.staggerRows ?? []).flatMap(row => row.order));
  return model.links.filter(link => link.layer === 'routed' && link.attachments
    && [link.attachments.from.node, link.attachments.to.node].some(id => members.has(id)))
    .every(link => link.removed !== true && link.path !== undefined && link.path.segments.length > 0
      && pathBends(link) === 0
      && (chordHubOf(model, link) !== undefined ? link.path.segments.length === 1
        : link.path.segments.every(segment => Math.abs(segment.from.x - segment.to.x) <= PLACEMENT_EPS)));
}

export async function fitWidthBudget(input: NormalisedDocument, options: LayoutOptions, run: Run): Promise<LayoutModel> {
  const budget = input.layout!.maxWidth!;
  if (!Number.isFinite(budget) || budget <= 0) throw new Error('layout.maxWidth must be positive and finite');
  // An operational input: already-fitting output has the exact normal document projection too.
  const document: NormalisedDocument = { ...input, layout: { ...input.layout } };
  delete document.layout!.maxWidth;
  if (Object.keys(document.layout!).length === 0) delete document.layout;
  const keyed = hasAutoWrap(document);
  const runOptions: LayoutOptions = { ...options, wrapBudget: true, ...(keyed ? { wrapAuto: { limit: budget } } : {}) };
  let best = await run(document, runOptions);
  // A run that meets the budget keeps it through the publication fit (review 2, P2b): the fit declines a candidate past it by name.
  if (best.canvas!.width <= budget) return carryFit(best, publishAutoFit(best), publishAutoFit, { maxWidth: budget });
  // The group lift (D-Q5) is decided once, by the first run; every stagger trial applies its record (`fixedLifts`) and decides none, so a
  // command runs at most 1 + LIFT_TRIALS lift runs and then one run per stagger trial. The lift notes of the first run stay the command's.
  const first = best;
  const liftOptions: LayoutOptions = first.groupLifts !== undefined ? { ...runOptions, fixedLifts: first.groupLifts } : runOptions;
  const liftNotes = first.diagnostics.filter(note => note.code.startsWith('GROUP_LIFT_'));
  const notes: Diagnostic[] = [];
  if (keyed && options.fixedWraps === undefined) {
    const firstReport = score(first).snapshot;
    let target = budget;
    for (let fit = 0; fit < WRAP_FITS; fit++) {
      const allowances = autoAllowances(first, target);
      if (!Object.keys(allowances).length) break;
      const owners = Object.keys(allowances).map(id => ({ kind: 'group' as const, id }));
      try {
        const trial = await run(document, { ...liftOptions,
          ...(document.layout?.autoArrange === false ? {} : { fixedLifts: first.groupLifts ?? [] }),
          wrapAuto: { limit: budget, allowances } });
        const valid = keepsAutoTrial(firstReport, trial);
        if (valid && trial.canvas!.width < best.canvas!.width - PLACEMENT_EPS) best = trial;
        if (best.canvas!.width <= budget) break;
        target -= (valid ? trial : best).canvas!.width - budget;
      } catch (error) {
        if (isDeadlineError(error)) throw error;
        notes.push({ stage: 'placement', severity: 'warning', code: 'ROW_WRAP_AUTO_FIT_REFUSED', owners,
          message: 'Auto width fit ' + (fit + 1) + ' failed. ' + String(error) });
        break;
      }
    }
  }
  const tried = new Set<string>();
  // Each normal row is visited once, widest first. This finite traversal bounds the complete pipeline trials.
  for (;;) {
    const row = (best.canvas!.width <= budget ? [] : staggerCandidates(best)).find(row => !tried.has(row.group));
    if (row === undefined) break;
    tried.add(row.group);
    let trial: LayoutModel;
    const trialOptions = best.wrapRequests === undefined ? liftOptions : { ...liftOptions, fixedWraps: best.wrapInput ?? {} };
    try { trial = await run(document, trialOptions, [...(best.staggerRows ?? []), row]); }
    catch (error) {
      // A deadline ends the command; it never chooses which geometry to publish (R4).
      if (isDeadlineError(error)) throw error;
      notes.push({ stage: 'placement', severity: 'warning', code: 'ROW_STAGGER_REFUSED', owners: [{ kind: 'group', id: row.group }],
        message: `The stagger trial was refused: ${String(error)}` });
      continue;
    }
    const report = score(trial).snapshot;
    const failed = Object.entries(report.gates).filter(([, gate]) => !gate.passed).map(([id]) => id);
    if (trial.canvas!.width >= best.canvas!.width - PLACEMENT_EPS || report.counters.removedLinks > 0
      || failed.length > 0 || !straightDrops(trial)) {
      notes.push({ stage: 'placement', severity: 'info', code: 'ROW_STAGGER_REFUSED', owners: [{ kind: 'group', id: row.group }],
        message: `The stagger trial was refused: width ${trial.canvas!.width.toFixed(2)} px; failed gates ${failed.join(', ') || 'none'}; removed ${report.counters.removedLinks}; vertical drops ${straightDrops(trial)}.` });
      continue;
    }
    best = trial;
    if (best.canvas!.width <= budget) break;
  }
  if (best !== first) notes.unshift(...liftNotes);
  // The publication fit of the run picked is the command's (`carryFit`, dense-16x9 ticket 42 review 1); the trials were judged without it. The
  // width finding reads the model the command returns, after its fit (review 2, P2b). The fit publishes no sheet wider than the budget or, when
  // the picked run missed it, than that run (review 3): an unmet budget does not get worse, and the finding names the narrowest result.
  const unmet = (model: LayoutModel): Diagnostic[] => model.canvas!.width > budget ? [{ stage: 'placement', severity: 'warning', code: 'WIDTH_BUDGET_UNMET',
    message: `The narrowest valid result tried is ${model.canvas!.width.toFixed(2)} px wide; the width budget is ${budget} px.` }] : [];
  const decorate = (model: LayoutModel): LayoutModel => {
    const extra = [...notes, ...unmet(model)];
    return extra.length === 0 ? model : republishLayoutModel(model, { diagnostics: [...model.diagnostics, ...extra] });
  };
  return carryFit(best, decorate(best), decorate, { maxWidth: Math.max(budget, best.canvas!.width) });
}
