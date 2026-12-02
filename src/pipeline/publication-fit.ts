/**
 * The publication fit of a command (dense-16x9 ticket 42, review 1): a step that fits the published sheet runs once per command, on the run
 * that publishes, never inside a group-lift trial or a width trial. A complete run offers its fit with its published model (`offerFit`); a
 * wrapper that picks one run of several and decorates its model (`decideLifts`, `fitWidthBudget`) carries the fit of the run it picked
 * (`carryFit`); the command applies the fit of the model it would publish, once (`fitPublication`). The trials are judged on their models
 * without the fit, as they were before the final flat-gap choice.
 *
 * The room choice (field-2026-12 ticket 45) is no step of the fit: it is made once for each public `layout()` call, on the sheet chosen for
 * publication, after every wrapper (review 1, R4). A run offers the trial of that choice with its model (`offerRoom`), and the offer follows the
 * model through the fit and through every wrapper that decorates it (`carryFit`, `carryRoom`), so `layout()` finds it on the sheet it would
 * publish (`takeRoom`).
 */
import type { LayoutModel } from '../model/index.js';
import { compareOverlayPublications } from '../layout/course-measure.js';
import { republishLayoutModel } from '../layout/mutation.js';
import type { LayoutOptions } from './options.js';
import type { OverlayAlternative } from './state.js';

/**
 * What a wrapper asks of the fit of the run it picked (review 2, P2b; review 3): `maxWidth`, the widest sheet the fit may publish: the width
 * budget when the picked run met it, else the width of the picked run (the fit declines a candidate past it by name).
 */
export interface FitLimits { maxWidth?: number }
type Fit = (limits: FitLimits) => Promise<LayoutModel>;
type OverlayTrial = (limits: FitLimits) => Promise<OverlayAlternative>;
interface PublicationWork { fit?: Fit; overlay?: OverlayTrial }
const publicationWork = new WeakMap<LayoutModel, PublicationWork>();

function pending(model: LayoutModel): PublicationWork {
  const prior = publicationWork.get(model);
  if (prior !== undefined) return prior;
  const work: PublicationWork = {};
  publicationWork.set(model, work);
  return work;
}

/** This run can try a no-wall batch, if the whole reference command selects it. */
export function offerOverlayTrial(model: LayoutModel, trial: OverlayTrial): void {
  pending(model).overlay = trial;
}

/** Carry the optional trial with the reference winner, not with a run it discarded. */
export function carryOverlayTrial(from: LayoutModel, to: LayoutModel, decorate?: (model: LayoutModel) => LayoutModel | undefined, limits: FitLimits = {}): LayoutModel {
  const trial = publicationWork.get(from)?.overlay;
  if (trial !== undefined) pending(to).overlay = async outer => {
    const result = await trial({ ...outer, ...limits });
    if (decorate === undefined || result.candidate === undefined) return result;
    const candidate = decorate(result.candidate);
    return candidate === undefined ? { notes: result.notes } : { ...result, candidate };
  };
  return to;
}

/** Compare publications only after the reference path has spent all its own starts and made every choice. */
export async function selectOverlayTrial(reference: LayoutModel, options: LayoutOptions): Promise<LayoutModel> {
  const trial = publicationWork.get(reference)?.overlay;
  options.testSideTrace?.({ ev: 'overlay-reference', reference, hasAlternative: trial !== undefined });
  if (trial === undefined) return reference;
  publicationWork.delete(reference);
  if (options.budget !== undefined && options.budget.remainingMs() <= 0) return reference;
  const { candidate, notes } = await trial({});
  const order = candidate === undefined ? undefined : compareOverlayPublications(candidate, reference);
  const kept = candidate !== undefined && order !== undefined && order < 0;
  options.testSideTrace?.({ ev: 'overlay-published', candidate, order, kept });
  // The room offer of the reference (field-2026-12 ticket 45) follows the sheet this selection publishes: the room choice comes after it.
  if (kept) return carryRoom(reference, candidate, model => model);
  if (notes.length === 0) return reference;
  return carryRoom(reference, republishLayoutModel(reference, { diagnostics: [...reference.diagnostics, ...notes] }), model => model);
}


/** `model` with its fit: the command runs `fit` when it publishes `model`. */
export function offerFit(model: LayoutModel, fit: Fit): LayoutModel {
  pending(model).fit = fit;
  return model;
}

/**
 * `to`, the decorated copy of `from` (`decorate(from)`, or `from` itself), with the fit of `from`, decorated the same way and held to
 * `limits`. A fit that returns `from` itself changed nothing: the result is `to`, already built (review 2, P3b).
 */
export function carryFit(from: LayoutModel, to: LayoutModel, decorate: (model: LayoutModel) => LayoutModel, limits: FitLimits = {}): LayoutModel {
  const fit = publicationWork.get(from)?.fit;
  if (fit !== undefined) pending(to).fit = async outer => {
    const fitted = await fit({ ...outer, ...limits });
    return fitted === from ? to : carryRoom(fitted, decorate(fitted), decorate);
  };
  carryRoom(from, to, decorate);
  return carryOverlayTrial(from, to, decorate, limits);
}

/**
 * The model the command publishes: `model` after its fit, or `model` when it has none. A fit runs once. `limits` are the limits of a caller that
 * is itself a fit: the room choice (field-2026-12 ticket 45) fits its trial run inside the limits it was given.
 */
export async function fitPublication(model: LayoutModel, limits: FitLimits = {}): Promise<LayoutModel> {
  const work = publicationWork.get(model);
  if (work?.fit === undefined) return model;
  const fit = work.fit;
  delete work.fit;
  return carryOverlayTrial(model, await fit(limits));
}

/**
 * The trial of the room choice that a run offers with its model (field-2026-12 ticket 45): `trial` runs the pipeline once more with room, with
 * the options, the lift record and the stagger rows of the run that offers it, and applies the flat-gap fit of that run inside `limits`. It
 * returns the run as the pipeline published it. `finish` gives a kept run what the wrappers gave the sheet without room (the lift record and
 * notes, the width notes, the record and notes of the growth choice), in their order; the room choice calls it after it has judged the run
 * and written the record, so no restore reads a run that the command has not judged.
 */
export interface RoomOffer { trial: (limits: FitLimits) => Promise<LayoutModel>; finish: (model: LayoutModel) => LayoutModel }
const rooms = new WeakMap<LayoutModel, RoomOffer>();

/** `model` with the offer of its room trial. */
export function offerRoom(model: LayoutModel, trial: RoomOffer['trial']): LayoutModel {
  rooms.set(model, { trial, finish: kept => kept });
  return model;
}

/** `to`, the decorated copy of `from` (or `from` itself), with the room offer of `from`: a kept run is decorated the same way, after what came before. */
export function carryRoom(from: LayoutModel, to: LayoutModel, decorate: (model: LayoutModel) => LayoutModel): LayoutModel {
  const offer = rooms.get(from);
  if (offer === undefined) return to;
  if (to !== from) rooms.delete(from);
  rooms.set(to, { trial: offer.trial, finish: to === from ? offer.finish : kept => decorate(offer.finish(kept)) });
  return to;
}

/** The room offer of the model the command would publish, taken once: one room trial for each `layout()` call (R4). */
export function takeRoom(model: LayoutModel): RoomOffer | undefined {
  const offer = rooms.get(model);
  rooms.delete(model);
  return offer;
}
