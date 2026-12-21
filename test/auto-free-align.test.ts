import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { parse } from '../src/input.js';
import { restoreFinalLayout } from '../src/api.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { diagonal, freeAlign, type FreeAlignRefusal } from '../src/auto/free-align.js';
import { orderForSearch } from '../src/auto/order.js';
import * as evaluation from '../src/auto/evaluate.js';
import { REFERENCE_ASPECT, type Metrics } from '../src/auto/evaluate.js';
import * as directLines from '../src/auto/direct-lines.js';
import * as detour from '../src/auto/detour.js';
import * as shape from '../src/auto/end-shape.js';
import * as frames from '../src/auto/frames.js';
import * as foreignTurn from '../src/auto/foreign-turn.js';
import * as linkLabels from '../src/auto/link-labels.js';
import * as stability from '../src/auto/stability.js';
import type { Candidate } from '../src/auto/ranking.js';
import type { Drawing } from '../src/auto/types.js';

const read = (name: string) => parse(readFileSync('goldens/synthetic/' + name + '.yaml', 'utf8'));
const sheet = (name: string) => {
  const doc = read(name);
  return { doc, net: orderForSearch(makeNetwork(doc)), result: autoLayout(doc) };
};
const body = (d: Drawing, id: string) => d.items.find(b => b.id === id)!;
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;
const diagonals = (d: Drawing) => d.links.filter(diagonal).length;

/** What free alignment may not change: canvas, node sizes, terminal faces and offsets on their nodes. */
function keepsFixedParts(before: Drawing, after: Drawing) {
  expect(after.canvas).toEqual(before.canvas);
  for (const b of before.items.filter(b => b.kind === 'node')) {
    const a = body(after, b.id);
    expect([a.w, a.h]).toEqual([b.w, b.h]);
  }
  for (const p of before.pins) {
    const q = pin(after, p.id), owner = body(before, p.owner), moved = body(after, p.owner);
    expect(q.side).toBe(p.side);
    expect([q.x - moved.x, q.y - moved.y, q.w, q.h]).toEqual([p.x - owner.x, p.y - owner.y, p.w, p.h]);
  }
  // A level or vertical chord stays level or vertical.
  for (const w of before.links) if (w.points.length === 2 && !diagonal(w))
    expect(diagonal(after.links.find(l => l.id === w.id)!)).toBe(false);
}

afterEach(() => { vi.restoreAllMocks(); });

describe('free alignment on the recommended drawing', () => {
  it('slides a one-sided frame along its side until its feeds are level', () => {
    const { net, result } = sheet('a-node-spans-both-peers-to-keep-its-links-straight');
    const next = result.recommended, base = result.alternatives[0]!;
    expect(next.revisions?.at(-1)).toBe('free-align');
    expect(result.work!.freeAlign).toMatchObject({ before: 3, after: 0, accepted: 1 });
    expect(diagonals(base.drawing)).toBe(3);
    expect(diagonals(next.drawing)).toBe(0);
    keepsFixedParts(base.drawing, next.drawing);
    // A rigid slide: Group A and RA move by one offset, on one axis.
    const was = body(base.drawing, 'rA'), now = body(next.drawing, 'rA');
    expect(now.x).toBe(was.x);
    const dy = now.y - was.y;
    expect(dy).not.toBe(0);
    expect(body(next.drawing, 'ga').y - body(base.drawing, 'ga').y).toBe(dy);
    expect(body(next.drawing, 'ga').h).toBe(body(base.drawing, 'ga').h);
    expect(evaluate(net, next.drawing).errors).toEqual([]);
    // The pass is a function of the drawing it reads: the same copy again, and no change to its input.
    const snapshot = JSON.stringify(base);
    expect(freeAlign(net, base).candidate!.drawing).toEqual(next.drawing);
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it('changes the pitch of the members of a frame, and the frame follows with its insets', () => {
    const { net, result } = sheet('a-one-sided-frame-spreads-its-members-to-level-its-links');
    const next = result.recommended.drawing, base = result.alternatives[0]!.drawing;
    expect(result.recommended.revisions?.at(-1)).toBe('free-align');
    expect(diagonals(base)).toBe(1);
    expect(diagonals(next)).toBe(0);
    keepsFixedParts(base, next);
    const pitch = (d: Drawing) => body(d, 'hub-2').y - body(d, 'hub-1').y;
    expect(pitch(next)).not.toBe(pitch(base));
    const inset = (d: Drawing) => [body(d, 'hub-1').y - body(d, 'hub').y,
      body(d, 'hub').y + body(d, 'hub').h - body(d, 'hub-2').y - body(d, 'hub-2').h];
    expect(inset(next)).toEqual(inset(base));
    for (const id of ['hub-1~n-gw', 'hub-2~s-gw']) {
      const [a, b] = next.links.find(w => w.id === id)!.points;
      expect(a!.y).toBe(b!.y);
    }
    // The rigid slide that would tilt the level feed is refused by name.
    expect(result.work!.freeAlign!.refused.tilt).toBe(1);
    expect(evaluate(net, next).errors).toEqual([]);
  });

  it('runs before the end correction and replays byte for byte through both restore paths', () => {
    const { doc, result } = sheet('a-flat-block-member-pushed-past-its-box-falls-back');
    const d = result.recommended.drawing;
    expect(result.recommended.revisions?.slice(-2)).toEqual(['free-align', 'end-exit']);
    // On the seats of the trial placement both Upstream feeds stand vertical.
    expect(result.work!.placementTrial!.picked).toBeDefined();
    for (const id of ['edge-1.po01~up-13', 'edge-2.po01~up-11']) {
      const w = d.links.find(l => l.id === id)!;
      expect(w.points).toHaveLength(2);
      expect(w.points[0]!.x).toBe(w.points[1]!.x);
    }
    const saved = saveAutoLayout(doc, d), restored = restoreAutoLayout(doc, saved);
    expect(saveAutoLayout(doc, restored)).toBe(saved);
    expect(renderAutoSvg(restored)).toBe(renderAutoSvg(d));
    expect(renderAutoDrawio(restored)).toBe(renderAutoDrawio(d));
    const model = restoreFinalLayout(saved);
    expect(saveAutoLayout(doc, model.drawing)).toBe(saved);
  });

  it('does no work in a fast layout', () => {
    const doc = read('a-node-spans-both-peers-to-keep-its-links-straight');
    const fast = autoLayout(doc, { fast: true });
    expect(fast.work!.freeAlign).toBeUndefined();
    expect(fast.recommended.revisions ?? []).not.toContain('free-align');
  });

  it('keeps a level chord level: a node whose two feeds reach peers at other offsets is not moved', () => {
    // The Pod case: one link is level, the other diagonal. A slide that levels the diagonal
    // tilts the level one, so no copy stands, and the drawing keeps its one diagonal.
    const doc = parse(`portograph: 2
groups:
  site: {label: Site}
  pod: {label: Pod}
nodes:
  leaf-a: {group: site}
  leaf-b: {group: site}
  leaf-c: {group: site}
  stub: {group: pod}
links:
- [leaf-a, stub]
- [leaf-c, stub]
- [leaf-a, leaf-b]
- [leaf-b, leaf-c]
`);
    const { recommended, work } = autoLayout(doc);
    expect(work!.freeAlign).toMatchObject({ before: 1, after: 1, accepted: 0 });
    expect(work!.freeAlign!.refused.tilt).toBeGreaterThan(0);
    expect(recommended.revisions ?? []).not.toContain('free-align');
  });

  it('bounds its work by the sheet: four slides for each link and one pitch copy for each group', () => {
    for (const name of ['a-node-spans-both-peers-to-keep-its-links-straight', 'a-flat-block-member-pushed-past-its-box-falls-back']) {
      const { result } = sheet(name), work = result.work!.freeAlign!, d = result.alternatives[0]!.drawing;
      expect(work.bound).toBe(4 * d.links.length + d.items.filter(b => b.kind === 'group').length);
      expect(work.tried).toBeLessThanOrEqual(work.bound);
      const refused = Object.values(work.refused).reduce((n, k) => n + k!, 0);
      expect(work.accepted + refused).toBe(work.tried);
    }
  });
});

describe('each refusal leaves the drawing as it was', () => {
  const { net, result } = sheet('a-node-spans-both-peers-to-keep-its-links-straight');
  const base = result.alternatives[0]!;
  /** A mock that answers the base drawing truly and every copy with `copy`. */
  const second = <T>(real: (...a: never[]) => T, copy: (t: T) => T) => {
    let calls = 0;
    return (...a: never[]) => { const t = real(...a); return calls++ ? copy(t) : t; };
  };
  const cases: [FreeAlignRefusal, (c: Candidate) => void][] = [
    ['canvas', () => {
      const real = evaluation.compose;
      vi.spyOn(evaluation, 'compose').mockImplementation((n, scene, l) => {
        const d = real(n, scene, l);
        return { ...d, canvas: { ...d.canvas, x: d.canvas.x - 1 } };
      });
    }],
    ['frame', () => vi.spyOn(frames, 'keepsFramePlace').mockReturnValue(false)],
    // The new gap is read first, then the old one.
    ['gap', () => { let calls = 0; vi.spyOn(frames, 'separation').mockImplementation(() => calls++ % 2 ? 100 : -1); }],
    ['blocked', () => vi.spyOn(directLines, 'blocked').mockReturnValue(true)],
    ['labels', () => vi.spyOn(linkLabels, 'keepsLabelBorders').mockReturnValue(false)],
    ['foreign', () => { const real = foreignTurn.foreignPairs; vi.spyOn(foreignTurn, 'foreignPairs').mockImplementation(second(real as never, n => (n as number) + 1) as never); }],
    ['companion', () => { const real = directLines.companionCrossings; vi.spyOn(directLines, 'companionCrossings').mockImplementation(second(real as never, n => (n as number) + 1) as never); }],
    ['clearance', () => vi.spyOn(detour, 'keepsClearance').mockReturnValue(false)],
    ['closeRun', () => vi.spyOn(shape, 'preservesGaps').mockReturnValue(false)],
    ['check', c => {
      vi.spyOn(evaluation, 'evaluate').mockReturnValue({ errors: ['forged'], metrics: c.metrics });
      vi.spyOn(evaluation, 'finishDrawing').mockReturnValue({ errors: ['forged'], metrics: c.metrics });
    }],
    // Each term that the ranking reads, worse on the copy alone.
    ...(['crossings', 'maxCrossingsPerLink', 'shallowCrossings', 'crowdedBends', 'bends', 'traceTurns', 'length', 'area',
      'aspectError', 'againstFlow', 'peerDistance'] as const).map(term => [term, (c: Candidate) => {
      let calls = 0;
      const worse = (m: Metrics): Metrics => term === 'aspectError'
        ? { ...m, aspect: m.aspect >= REFERENCE_ASPECT ? m.aspect * 2 : m.aspect / 2 } : { ...m, [term]: m[term] + 1 };
      const answer = () => ({ errors: [], metrics: calls++ ? worse(c.metrics) : c.metrics });
      vi.spyOn(evaluation, 'evaluate').mockImplementation(answer);
      vi.spyOn(evaluation, 'finishDrawing').mockImplementation(answer);
    }] as [FreeAlignRefusal, (c: Candidate) => void]),
  ];
  it.each(cases)('refuses by %s', (reason, mock) => {
    const snapshot = JSON.stringify(base);
    mock(base);
    const { candidate, work } = freeAlign(net, base);
    expect(candidate).toBeUndefined();
    expect(work.refused[reason]).toBeGreaterThan(0);
    expect(work.after).toBe(work.before);
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it('refuses a copy that moves away from the previous drawing', () => {
    const snapshot = JSON.stringify(base);
    vi.spyOn(stability, 'stabilityCost').mockImplementation((_, d) => d === base.drawing ? 0 : 1);
    const { candidate, work } = freeAlign(net, base, base.drawing);
    expect(candidate).toBeUndefined();
    expect(work.refused.stability).toBeGreaterThan(0);
    expect(JSON.stringify(base)).toBe(snapshot);
  });

  it('refuses a drawing that already has an outer end: the end correction comes after it', () => {
    const forged = structuredClone(base);
    forged.drawing.links[0]!.outerEnds = 'to';
    const { candidate, work } = freeAlign(net, forged);
    expect(candidate).toBeUndefined();
    expect(work.refused).toEqual({ outerEnds: 1 });
    expect(work.tried).toBe(0);
  });
});
