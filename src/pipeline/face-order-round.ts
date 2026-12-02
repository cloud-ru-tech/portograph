import type { Diagnostic, LayoutModel, NormalisedDocument } from '../model/index.js';
import { LIFT_SIZE_CAP, liftSize } from '../layout/lift.js';
import { PlacementRefusal, PostconditionRefusal } from '../layout/placement-refusal.js';
import { farEndEntries } from '../layout/reservations.js';
import { straightFaceMatches } from '../layout/read/face-crossings.js';
import { proposeFaceOrders, type FaceOrderOffer } from '../layout/settled-face-order.js';
import { judgeFaceOrder, readFaceOrderTrial, type FaceOrderVerdict } from '../layout/settled-face-judge.js';
import { isDeadlineError } from './deadline.js';

/** The two complete trials of one public layout command, with the same published baseline (R4). */
const FACE_ORDER_TRIALS = 2;

export async function decideFaceOrder(document: NormalisedDocument, base: LayoutModel,
  run: (faces: readonly FaceOrderOffer[]) => Promise<LayoutModel>): Promise<{ model: LayoutModel; notes: Diagnostic[] }> {
  const matches = straightFaceMatches(base), notes: Diagnostic[] = [];
  if (!matches.length) return { model: base, notes };
  const note = (code: string, message: string, faces: readonly { node: string }[], severity: Diagnostic['severity'] = 'info'): void => {
    notes.push({ stage: 'placement', code, message, severity, owners: [...new Set(faces.map(face => face.node))].map(id => ({ kind: 'node' as const, id })) });
  };
  if (liftSize(document) > LIFT_SIZE_CAP) {
    note('FACE_ORDER_CAPPED', `The sheet has ${liftSize(document)} nodes and links, above the ${LIFT_SIZE_CAP} limit for a face order trial.`, matches);
    return { model: base, notes };
  }

  let offered = proposeFaceOrders(base, matches);
  if (!offered.length) {
    note('FACE_ORDER_DECLINED', 'No exchange of the matched ports keeps their owners and the routed far-end order.', matches);
    return { model: base, notes };
  }
  const before = readFaceOrderTrial(base), label = (face: FaceOrderOffer) => `${face.node} ${face.side}`;
  for (let attempt = 0; attempt < FACE_ORDER_TRIALS; attempt++) {
    const refusedFaces = new Set<FaceOrderOffer>();
    let verdict: FaceOrderVerdict;
    let severity: Diagnostic['severity'] = 'info';
    try {
      const trial = await run(offered);
      verdict = judgeFaceOrder(base, trial, before, readFaceOrderTrial(trial), offered, document.layout?.maxWidth);
      if (verdict.reasons.length === 0) {
        note('FACE_ORDER_TAKEN', `Placement held the new order of ${offered.map(label).join(', ')} without a regression.`, offered);
        return { model: trial, notes };
      }
    } catch (error) {
      // The command deadline chooses no drawing (R4). The trial's placement uses the caller's budget.
      if (isDeadlineError(error)) throw error;
      if (!(error instanceof PlacementRefusal)) severity = 'warning';
      const owners = error instanceof PlacementRefusal ? error.owners : [];
      // A producer can refuse the draft before it has links to score. Its stored findings still name
      // the reservation that failed. Match that identity to the proposal, not to the explanation.
      const refused = error instanceof PostconditionRefusal ? new Set(error.findings.filter(f => f.kind === 'stored').map(f => f.subject)) : undefined;
      if (refused?.size) for (const face of offered) {
        const [record] = farEndEntries([face], 'faceOrder', 0);
        if (record !== undefined && refused.has(`${record.kind}:${record.id}`)) refusedFaces.add(face);
      }
      const message = error instanceof Error ? error.message : String(error);
      verdict = { reasons: [`could not publish the trial (${message})`], worse: new Set(owners.flatMap(owner => 'id' in owner ? [owner.id] : [])) };
    }
    note('FACE_ORDER_DECLINED', `The face order trial of ${offered.map(label).join(', ')} ${verdict.reasons.join(', ')}.`, offered, severity);
    const kept = offered.filter(face => !refusedFaces.has(face) && !verdict.worse.has(face.node) && face.links.every(link => !verdict.worse.has(link)));
    if (!kept.length || kept.length === offered.length) break;
    if (attempt + 1 === FACE_ORDER_TRIALS) {
      note('FACE_ORDER_CAPPED', `The command has made both face order trials.`, kept);
      break;
    }
    offered = kept;
  }
  return { model: base, notes };
}
