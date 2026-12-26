import type { ExportOptions } from './auto/render.js';
import { snapshotNetwork } from './auto/network.js';
import { autoLayout, evaluate, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from './auto/index.js';
import type { AutoTheme, Drawing, LayoutOptions } from './auto/index.js';
import { evaluateSaved, type Evaluation } from './auto/evaluate.js';
import { placementOutcomes } from './placement/report.js';
import type { PlacementOutcome } from './placement/report.js';
import type { InputDocument } from './schema.js';
import { stringifyInput } from './serialize.js';
import { parseTopology } from './parse.js';

export interface LayoutModel {
  document: InputDocument;
  drawing: Drawing;
}

export function layout(document: InputDocument, options: LayoutOptions = {}): LayoutModel {
  return { document, drawing: autoLayout(document, options).recommended.drawing };
}

/** The check and the metrics of a drawing, and the outcome of each placement relation when the document has some.
 * `saved` is for a drawing that a file holds: an unnamed group end of an earlier version may leave to the other side of
 * its frame. Without it, each rule of a new drawing applies. */
export function score({document,drawing}: LayoutModel, options: {saved?: boolean} = {}): Evaluation & {placement?: PlacementOutcome[]} {
  const net=snapshotNetwork(document,drawing), result=(options.saved ? evaluateSaved : evaluate)(net,drawing);
  return net.relations ? {...result,placement:placementOutcomes(net.relations,drawing)} : result;
}

/** What a valid drawing shows of each placement relation of the document, in canonical order. Empty without relations. */
export function placementReport(document: InputDocument, drawing: Drawing): PlacementOutcome[] {
  const {relations}=snapshotNetwork(document,drawing);
  return relations ? placementOutcomes(relations,drawing) : [];
}

export function render(model: LayoutModel, options: ExportOptions & {theme?: AutoTheme} = {}) {
  return renderAutoSvg(model.drawing,options.theme,options,model.document);
}

export function drawio(model: LayoutModel, options: ExportOptions & {theme?: AutoTheme} = {}) {
  return renderAutoDrawio(model.drawing,options.theme,model.document,options);
}

export function serializeLayoutModel(model: LayoutModel) {
  return saveAutoLayout(model.document,model.drawing);
}

export const incompatibleLayout = 'Incompatible saved layout. Regenerate from the original YAML with portograph layout map.yaml --output map.layout.json.';

/** Validate the embedded topology independently of the supplied geometry and checksums. */
export function restoreFinalLayout(source: string): LayoutModel {
  const saved=JSON.parse(source);
  if (saved?.portografLayout!==1 || !saved.document || !saved.drawing) throw new Error(incompatibleLayout);
  const document=parseTopology(stringifyInput(saved.document));
  const drawing=restoreAutoLayout(document,source);
  const result={document,drawing};
  const {errors}=score(result,{saved:true});
  if (errors.length) throw new Error('Invalid saved layout: '+errors.join('; '));
  return result;
}
