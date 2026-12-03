import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import type { LayoutModel } from '../src/index.js';

type FrameChordApi = Pick<typeof import('../src/internal.js'), 'findPort' | 'isRoutedChord' | 'orthogonalLeg'>;
type SheetCounts = { name: string; legs: number; chords: number };

const LEG_SHEET = /fan|gap|row|leg|chord|tier|canton|held|leaf|lateral|title|narrow/;

/** Each published first or last vertical run of a routed link that is not a chord, against the bound `orthogonalLeg` gives on the same model. */
export function endLegs({ findPort, orthogonalLeg }: FrameChordApi, model: LayoutModel, name: string): { key: string; published: number; bound: number }[] {
  const found: { key: string; published: number; bound: number }[] = [];
  for (const link of model.links) {
    if (link.layer !== 'routed' || link.technique === 'straight' || link.technique === 'stub' || !link.path || link.path.segments.length < 2) continue;
    for (const end of ['from', 'to'] as const) {
      const port = findPort(model, link.attachments![end]);
      if (!port?.anchor || (port.side !== 'top' && port.side !== 'bottom')) continue;
      const segments = end === 'from' ? link.path.segments : [...link.path.segments].reverse().map(s => ({ from: s.to, to: s.from }));
      let y = port.anchor.y;
      for (const segment of segments) {
        if (Math.abs(segment.from.x - port.anchor.x) > 1e-6 || Math.abs(segment.to.x - port.anchor.x) > 1e-6 || Math.abs(segment.from.y - y) > 1e-6) break;
        y = segment.to.y;
      }
      // Runs inside the gap the port faces only: a run that goes on through a band (a lane run, a straight drop) is clipped at the band edge. A chord
      // of a canton frame does not cross it (ticket 95, asserted below).
      const sign = port.side === 'bottom' ? 1 : -1;
      const edges = model.tierBands.map(band => (sign > 0 ? band.bounds!.y : band.bounds!.y + band.bounds!.height) - port.anchor!.y).filter(d => d * sign > 1e-6).map(Math.abs);
      const published = Math.min(Math.abs(y - port.anchor.y), edges.length ? Math.min(...edges) : Infinity);
      const bound = orthogonalLeg(model, link, end)!;
      found.push({ key: `${name} ${link.id}.${end}`, published, bound: Math.abs(bound.to.y - bound.from.y) });
    }
  }
  return found;
}
/**
 * The end legs that run past their bound since the move-before-grow default (dense-16x9 ticket 45). On the census class B sheet the last leg of
 * link-6 into l1 runs 26.5 px where the plan bounds it at 15: the router drops its horizontal 11.5 px lower (a checkpoint it skips), a leg
 * routing finds and placement did not reserve. A known defect of 0.3.0, dense-16x9 ticket 58; the test below is its named expected-fail.
 */
export const KNOWN_LONG_LEGS = new Set(['a-held-lane-is-reserved-before-a-foreign-lane.yaml link-6.to']);

export function frameChordSheets(directory: URL): string[] {
  return readdirSync(directory).filter(name => name !== 'stage-inputs.yaml' && name.endsWith('.yaml')).sort();
}

/** The test and the head corpus must read the same layout with the same predicates and limits. */
export function checkFrameChordSheet(api: FrameChordApi, model: LayoutModel, name: string): SheetCounts {
  let legs = 0, chords = 0;
  if (LEG_SHEET.test(name)) {
    for (const { key, published, bound } of endLegs(api, model, name)) {
      if (KNOWN_LONG_LEGS.has(key)) continue;
      assert(published <= bound + 1e-6, `${key}: published leg ${published} exceeds ${bound}`);
      legs++;
    }
  }
  for (const link of model.links) {
    if (!api.isRoutedChord(model, link)) continue;
    const s = link.path!.segments[0]!;
    const ends = [link.attachments!.from.node, link.attachments!.to.node].map(id => model.groups[model.document.nodes[id]!.group]!.tier!);
    for (const band of model.tierBands) {
      const b = band.bounds;
      if (!b || ends.includes(band.tier)) continue;
      for (let t = 0.02; t < 1; t += 0.02) {
        const x = s.from.x + (s.to.x - s.from.x) * t, y = s.from.y + (s.to.y - s.from.y) * t;
        assert(!(x > b.x && x < b.x + b.width && y > b.y + 0.5 && y < b.y + b.height - 0.5), `${name} ${link.id} in band ${band.tier}`);
      }
    }
    chords++;
  }
  return { name, legs, chords };
}

/** Refuse missing or duplicated sheets and keep all four minimum counts from the original test. */
export function checkFrameChordTotals(names: string[], checked: SheetCounts[]): { legs: number; chords: number } {
  assert.deepEqual(checked.map(sheet => sheet.name).sort(), names, 'synthetic sheets checked');
  assert(names.length > 400, 'synthetic sheets must number more than 400');
  assert(names.filter(name => LEG_SHEET.test(name)).length > 20, 'leg sheets must number more than 20');
  const legs = checked.reduce((sum, sheet) => sum + sheet.legs, 0);
  const chords = checked.reduce((sum, sheet) => sum + sheet.chords, 0);
  assert(legs > 50, 'published legs must number more than 50');
  assert(chords > 100, 'published chords must number more than 100');
  return { legs, chords };
}
