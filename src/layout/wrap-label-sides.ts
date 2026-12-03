import { EPS } from '../geometry/planar.js';
import type { LayoutModel, PlacedWrap, WrapRefusalProof } from '../model/layout.js';
import { measureText } from '../text/index.js';
import { linkStrokeWidth } from '../theme/geometry.js';
import { LINK_LABEL_GEOMETRY } from './link-label-geometry.js';
import { findPort } from './row-paths.js';
import { compareId } from './skeleton-graph.js';
import type { WrapDrop } from './wrap-refusal-proof.js';

/** A labelled drop of a wrapped row and the strip its label takes beside the vertical. */
interface Strip { link: string; from: number; to: number }

/**
 * Field ticket 28, review 1: whether every labelled routed drop of a wrapped row has a side for its label. A wrap puts the drops of
 * all lines side by side in one gap, so a far-line drop stands between the drops of the near line. Stage 9 stands the label of a
 * vertical run beside it: the first side (right) or the second (left), the box `normalGap` plus the half stroke from the line
 * (`candidateBox`), in link order, each label an obstacle for the next. The labels of one gap share its height, so a strip of one
 * label meets the strip of another whatever their y. This reads the same order and the same two boxes: a label with no clear side
 * refuses the wrap (`label-side`) while placement can still retry it on one line. A refusal names only a failure the wrap causes: the
 * label or a blocker is a far-line drop. Two near-line labels that block each other stand as they would on one line, and stage 9
 * decides them.
 */
export function labelSideFault(model: LayoutModel, wrap: Pick<PlacedWrap, 'stems'>, drops: readonly WrapDrop[]): WrapRefusalProof | undefined {
  const far = new Set(wrap.stems.map(stem => stem.link));
  for (const side of ['top', 'bottom'] as const) {
    const lines = drops.filter(drop => drop.side === side).flatMap(drop => {
      const x = findPort(model, drop.own)?.anchor?.x;
      return x === undefined ? [] : [{ link: drop.link, x, half: linkStrokeWidth(drop.link) / 2 }];
    });
    if (!lines.some(line => far.has(line.link.id))) continue;
    // Stage 9's order: the link order of the model (`produceLinkLabels`; a drop is no authored chord).
    const order = new Map(model.links.map((link, at) => [link.id, at]));
    const labelled = lines.filter(line => (model.document.links[line.link.sourceIndex]?.label ?? '') !== '' && line.link.removed !== true
      && line.link.meshBus === undefined && line.link.technique !== 'stub')
      .sort((a, b) => order.get(a.link.id)! - order.get(b.link.id)!);
    const strips: Strip[] = [];
    for (const line of labelled) {
      const measured = measureText(model.document.links[line.link.sourceIndex]!.label!,
        { fontSize: LINK_LABEL_GEOMETRY.fontSize, weight: LINK_LABEL_GEOMETRY.fontWeight });
      const gap = LINK_LABEL_GEOMETRY.normalGap + line.half;
      const sides: Strip[] = [
        { link: line.link.id, from: line.x + gap, to: line.x + gap + measured.height },
        { link: line.link.id, from: line.x - gap - measured.height, to: line.x - gap },
      ];
      const blockers = new Set<string>();
      const taken = sides.find(strip => {
        // Stage 9's hairs (`collides`): a line within its half stroke plus EPS, a placed label within EPS.
        const lineHits = lines.filter(other => other !== line && other.x > strip.from - other.half - EPS && other.x < strip.to + other.half + EPS);
        const labelHits = strips.filter(other => other.from < strip.to + EPS && strip.from < other.to + EPS);
        for (const hit of [...lineHits.map(other => other.link.id), ...labelHits.map(other => other.link)]) blockers.add(hit);
        return lineHits.length === 0 && labelHits.length === 0;
      });
      if (taken !== undefined) { strips.push(taken); continue; }
      const named = [...blockers].sort(compareId);
      if (far.has(line.link.id) || named.some(id => far.has(id))) return { kind: 'label-side', link: line.link.id, blockers: named };
    }
  }
  return undefined;
}
