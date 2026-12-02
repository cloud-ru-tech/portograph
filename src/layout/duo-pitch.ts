import type { LayoutModel, PairPitch } from '../model/layout.js';
import { DEFAULT_STROKE_WIDTHS, PARALLEL_LINK_CLEARANCE } from '../theme/geometry.js';
import { keptDuos } from '../resolve/duos.js';
import { duoLinksByIdentity } from '../resolve/duo-links.js';
import { LINK_LABEL_GEOMETRY } from './link-label-geometry.js';
import { addPairPitches } from './pair-pitch.js';
import { duoFace } from './read/duo.js';
import { portId } from './skeleton-graph.js';
import { equal } from '../model/json-equality.js';
import { portPitch } from '../geometry/index.js';
import { measurePortPill } from '../text/index.js';

// Pair design Section 16, Q1: 11 px line height and a halo on each side.
const ON_LINK_LABEL_PITCH = 11 + 2 * LINK_LABEL_GEOMETRY.halo;

/** Before stage 5 places the face order, every possible neighbour pair keeps its pitch. */
function* duoPitches(model: LayoutModel) {
  const duos = keptDuos(model);
  if (!duos.length) return;
  const byId = duoLinksByIdentity(model);
  for (const duo of duos) {
    const links = duo.links.map(id => byId.get(id)!);
    const faces = [duo.left, duo.right].map(node => {
      const side = duoFace(duo, node)!;
      const pills = model.nodes[node]!.ports.filter(port => (port.side ?? port.sizingSide) === side && port.ref.anonymous !== true)
        .map(port => measurePortPill(port.ref.name!));
      const refs = links.map(link => {
        const { from, to } = link.attachments!;
        return portId(from.node === node ? from : to);
      });
      return { node, side, refs, floor: portPitch(pills) };
    });
    // Both sides hold the same intervals. Each face keeps its own insets at the body ends.
    const pill = Math.max(...faces.map(face => face.floor));
    const intervals: { i: number; j: number; min: number }[] = [];
    for (const [i, a] of links.entries()) for (let j = i + 1; j < links.length; j++) {
      const b = links[j]!;
      const stroke = (a.strokeWidth ?? DEFAULT_STROKE_WIDTHS.path) / 2 + (b.strokeWidth ?? DEFAULT_STROKE_WIDTHS.path) / 2;
      const label = model.document.links[a.sourceIndex]?.label && model.document.links[b.sourceIndex]?.label ? ON_LINK_LABEL_PITCH : 0;
      intervals.push({ i, j, min: Math.max(pill, PARALLEL_LINK_CLEARANCE + stroke, label) });
    }
    for (const { node, side, refs, floor } of faces) {
      const pairs: PairPitch[] = intervals.map(({ i, j, min }) => ({ rule: 'duo', ports: [refs[i]!, refs[j]!].sort(), min }));
      yield { node, side, pairs, floor };
    }
  }
}

export function reserveDuoPitches(model: LayoutModel): void {
  for (const { node, side, pairs } of duoPitches(model)) if (pairs.length) addPairPitches(model.nodes[node]!, side, pairs);
}

export function duoPitchFault(model: LayoutModel, sized: boolean): string | undefined {
  const expected = new Map(sized ? [...duoPitches(model)].map(face =>
    [`${face.node}.${face.side}`, face] as const) : []);
  for (const node of Object.values(model.nodes)) for (const side of ['left', 'right'] as const) {
    const face = expected.get(`${node.id}.${side}`), pitch = node.sidePitch?.[side];
    if (face !== undefined && (pitch === undefined || !Number.isFinite(pitch) || pitch < face.floor)) return `Invalid measured pitch on ${node.id}.${side}`;
    const pairs = face?.pairs.sort((a, b) => a.ports.join('|').localeCompare(b.ports.join('|'))) ?? [];
    if (!equal(node.pairPitch?.[side] ?? [], pairs)) return `Invalid duo pitches on ${node.id}.${side}`;
  }
}
