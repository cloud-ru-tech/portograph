import type { Diagnostic, LayoutModel, NormalisedDocument, Side } from '../model/index.js';
import { LIFT_SIZE_CAP, liftSize } from '../layout/lift.js';
import { PlacementRefusal, PostconditionRefusal } from '../layout/placement-refusal.js';
import { farEndOrderId } from '../layout/reservations.js';
import { linkVisible } from '../score/model.js';
import { SIDE_TIE_ORDER } from '../layout/sides-one.js';
import { faceKey } from '../layout/turn-order.js';
import { straightFaceMatches } from '../layout/read/face-crossings.js';
import { FACE_ORDER_GROWTH_LIMIT, proposeFaceOrders, type FaceOrderOffer, type FaceOrderSubject } from '../layout/settled-face-order.js';
import { judgeFaceOrder, readFaceOrderTrial, type FaceOrderVerdict } from '../layout/settled-face-judge.js';
import { isDeadlineError } from './deadline.js';

/** The two complete trials of one public layout command, with the same published baseline (R4). */
const FACE_ORDER_TRIALS = 2;

export async function decideFaceOrder(document: NormalisedDocument, base: LayoutModel,
  run: (faces: readonly FaceOrderOffer[]) => Promise<LayoutModel>): Promise<{ model: LayoutModel; notes: Diagnostic[]; kept?: readonly FaceOrderOffer[] }> {
  const matches = straightFaceMatches(base, link => linkVisible(base, link));
  const notes: Diagnostic[] = [];
  if (!matches.length) return { model: base, notes };
  const label = (face: FaceOrderSubject) => `${face.node} ${face.side} (${face.links.join(', ')})`;
  const note = (code: string, message: string, faces: readonly Pick<FaceOrderSubject, 'node' | 'links'>[], severity: Diagnostic['severity'] = 'info'): void => {
    const owners = [
      ...[...new Set(faces.map(face => face.node))].map(id => ({ kind: 'node' as const, id })),
      ...[...new Set(faces.flatMap(face => face.links))].map(id => ({ kind: 'link' as const, id })),
    ];
    notes.push({ stage: 'placement', code, message, severity, owners });
  };
  if (liftSize(document) > LIFT_SIZE_CAP) {
    const faces = matches.map(match => ({ ...match, links: match.ends.map(end => end.link.id) }));
    note('FACE_ORDER_CAPPED', `The sheet has ${liftSize(document)} nodes and links, above the ${LIFT_SIZE_CAP} limit for a face order trial: ${faces.map(label).join(', ')}.`, faces);
    return { model: base, notes };
  }

  const proposals = proposeFaceOrders(base, matches);
  for (const skipped of proposals.skipped) note('FACE_ORDER_DECLINED', `No exchange on ${label(skipped)}: ${skipped.why}.`, [skipped]);
  let offered = proposals.offers;
  if (!offered.length) return { model: base, notes };
  const before = readFaceOrderTrial(base);
  for (let attempt = 0; attempt < FACE_ORDER_TRIALS; attempt++) {
    let verdict: FaceOrderVerdict;
    let severity: Diagnostic['severity'] = 'info';
    try {
      const trial = await run(offered);
      verdict = judgeFaceOrder(base, trial, before, readFaceOrderTrial(trial), offered, document.layout?.maxWidth);
      if (verdict.reasons.length === 0) {
        const grown = verdict.growth.map(({ node, width, height }) => {
          const dimensions = [[width, 'width'], [height, 'height']] as const;
          return `${node} grows by ${dimensions.filter(([value]) => value > 0).map(([value, name]) => `${+value.toFixed(3)} px in ${name}`).join(' and ')}`;
        });
        const room = grown.length ? ` To fit the ports, ${grown.join(', ')}. The limit is one port pitch (${FACE_ORDER_GROWTH_LIMIT} px).` : '';
        note('FACE_ORDER_TAKEN', `Placement held the new order of ${offered.map(label).join(', ')} without a regression.${room}`, [...offered, ...verdict.growth]);
        return { model: trial, notes, kept: offered };
      }
    } catch (error) {
      // The command deadline chooses no drawing (R4). The trial's placement uses the caller's budget.
      if (isDeadlineError(error)) throw error;
      if (!(error instanceof PlacementRefusal)) severity = 'warning';
      const owners = error instanceof PlacementRefusal ? error.owners : [];
      const ids = new Set(error instanceof PlacementRefusal ? error.reservationIds : []);
      const subjects = new Set(error instanceof PostconditionRefusal ? error.findings.filter(f => f.kind === 'stored').map(f => f.subject) : []);
      const namesFace = (node: string, side: Side): boolean => {
        const id = farEndOrderId(node, side);
        return ids.has(id) || subjects.has(`farEndOrder:${id}`);
      };
      const exact = offered.filter(face => namesFace(face.node, face.side));
      // A face already removed from the retry still gives a narrower owner than its whole node.
      const worse = new Set(owners.flatMap(owner => 'id' in owner && (owner.kind !== 'node'
        || !SIDE_TIE_ORDER.some(side => namesFace(owner.id, side))) ? [owner.id] : []));
      const message = error instanceof Error ? error.message : String(error);
      verdict = { reasons: [`could not be published (${message})`], worse, worseFaces: new Set(exact.map(face => faceKey(face.node, face.side))), growth: [] };
    }
    note('FACE_ORDER_DECLINED', `The face order trial of ${offered.map(label).join(', ')} ${verdict.reasons.join(', ')}.`, offered, severity);
    const kept: FaceOrderOffer[] = [], dropped: { face: FaceOrderOffer; reason: string }[] = [];
    for (const face of offered) {
      const links = face.links.filter(link => verdict.worse.has(link));
      const reason = verdict.worseFaces.has(faceKey(face.node, face.side)) ? 'this face is named by the refusal'
        : verdict.worse.has(face.node) ? 'its node is named by the refusal'
        : links.length > 0 ? `affected links ${links.join(', ')}` : undefined;
      if (reason === undefined) kept.push(face);
      else dropped.push({ face, reason });
    }
    if (!kept.length || !dropped.length) break;
    if (attempt + 1 === FACE_ORDER_TRIALS) {
      note('FACE_ORDER_CAPPED', `The command has made both face order trials. It cannot retry ${kept.map(label).join(', ')}.`, kept);
      break;
    }
    note('FACE_ORDER_RETRY', `The retry drops ${dropped.map(item => `${label(item.face)}: ${item.reason}`).join(', ')} because the trial ${verdict.reasons.join(', ')}.`,
      dropped.map(item => item.face));
    offered = kept;
  }
  return { model: base, notes };
}
