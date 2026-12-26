import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DOMParser } from '@xmldom/xmldom';
import type { Element as XmlElement } from '@xmldom/xmldom';
import { parse } from '../src/input.js';
import { autoLayout, evaluate, makeNetwork, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/auto/index.js';
import { correctEndExits, inkAllowance, leavesWrongEdge } from '../src/auto/end-exit.js';
import { centredPoints, outerMidpoint, visibleTerminal } from '../src/auto/terminal.js';
import { orderForSearch } from '../src/auto/order.js';
import { beforeFreeAlign } from './free-align-stage.js';
import { smoothCables } from '../src/auto/smooth.js';
import { survivingRoutes } from '../src/auto/surviving.js';
import * as evaluation from '../src/auto/evaluate.js';
import * as terminal from '../src/auto/terminal.js';
import * as shape from '../src/auto/end-shape.js';
import * as detour from '../src/auto/detour.js';
import * as directLines from '../src/auto/direct-lines.js';
import type { Candidate } from '../src/auto/ranking.js';
import type { Drawing, Terminal, Wire } from '../src/auto/types.js';


const sheet = 'goldens/synthetic/a-named-end-leaves-its-name-through-the-outer-edge.yaml';
const doc = parse(readFileSync(sheet, 'utf8'));
const net = orderForSearch(makeNetwork(doc));
const result = autoLayout(doc);
const wire = (d: Drawing, id: string) => d.links.find(w => w.id === id)!;
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;

/** Every end on a named port with one link whose ink leaves its name through another edge. */
function wrongEdges(d: Drawing) {
  const found: string[] = [];
  for (const w of d.links) for (const end of [0, 1] as const) {
    const t = pin(d, end ? w.to : w.from);
    if (!t.fan && leavesWrongEdge(t, w, end)) found.push(w.id + ':' + end);
  }
  return found;
}

/** The recommended drawing as the search left it: the exact inverse of the end correction. */
function uncorrected(): Candidate {
  const c = structuredClone(result.recommended), d = c.drawing;
  d.links = d.links.map(w => {
    const { outerEnds: _, ...rest } = w;
    return { ...rest, points: centredPoints(w, pin(d, w.from), pin(d, w.to)) } as Wire;
  });
  const { metrics, errors } = evaluate(net, d);
  expect(errors).toEqual([]);
  return { ...c, metrics, revisions: c.revisions?.filter(r => r !== 'end-exit') };
}

afterEach(() => { vi.restoreAllMocks(); });

describe('the end correction on the synthetic sheet', () => {
  it('moves the named end that leaves its name through the top edge to the outer midpoint', () => {
    const d = result.recommended.drawing, e1 = wire(d, 'e-1'), t = pin(d, e1.to);
    expect(result.work!.endExit).toEqual({ wrongEdge: 1, shared: 0, trials: 1, corrected: 1, carried: 0, refused: {} });
    expect(result.recommended.revisions).toContain('end-exit');
    expect(e1.outerEnds).toBe('to');
    expect(e1.points.at(-1)).toEqual(outerMidpoint(t));
    // Without the pass this sheet has one wrong-edge end; with it, none.
    expect(wrongEdges(uncorrected().drawing)).toEqual(['e-1:1']);
    expect(wrongEdges(d)).toEqual([]);
    expect(evaluate(net, d)).toEqual({ errors: [], metrics: result.recommended.metrics });
  });

  it('keeps every other point, body, port, label and the canvas', () => {
    const before = uncorrected().drawing, after = result.recommended.drawing;
    expect(after.items).toEqual(before.items);
    expect(after.pins).toEqual(before.pins);
    expect(after.canvas).toEqual(before.canvas);
    for (const w of after.links) {
      const old = wire(before, w.id);
      expect(w.points.slice(1, -1)).toEqual(old.points.slice(1, -1));
      expect(w.labelBox).toEqual(old.labelBox);
      if (w.id !== 'e-1') expect(w).toEqual(old);
    }
  });

  it('replays the saved choice byte for byte and refuses a forged or misplaced one', () => {
    const d = result.recommended.drawing, saved = saveAutoLayout(doc, d);
    expect(JSON.parse(saved).drawing.links.find((w: Wire) => w.id === 'e-1').outerEnds).toBe('to');
    const restored = restoreAutoLayout(doc, saved);
    expect(saveAutoLayout(doc, restored)).toBe(saved);
    expect(renderAutoSvg(restored)).toBe(renderAutoSvg(d));
    expect(renderAutoDrawio(restored)).toBe(renderAutoDrawio(d));
    // A layout with sorted keys restores to the same drawing (R11).
    const sortKeys = (v: unknown): unknown => Array.isArray(v) ? v.map(sortKeys) : v && typeof v === 'object'
      ? Object.fromEntries(Object.keys(v).sort().map(k => [k, sortKeys((v as Record<string, unknown>)[k])])) : v;
    expect(restoreAutoLayout(doc, JSON.stringify(sortKeys(JSON.parse(saved))))).toEqual(restored);
    const forged = (edit: (w: Wire) => void) => {
      const copy = structuredClone(d);
      edit(wire(copy, 'e-1'));
      return evaluate(net, copy).errors;
    };
    // The stored decision without its geometry, and the geometry without the decision.
    expect(forged(w => { w.points[w.points.length - 1] = { x: pin(d, w.to).x + pin(d, w.to).w / 2, y: pin(d, w.to).y + pin(d, w.to).h / 2 }; })).toContain('Missing or misattached link e-1');
    expect(forged(w => { delete w.outerEnds; })).toContain('Missing or misattached link e-1');
    // An unknown value, and an outer end on a dot (the unnamed `from` end).
    expect(forged(w => { (w as { outerEnds?: string }).outerEnds = 'left'; })).toContain('Missing or misattached link e-1');
    expect(forged(w => { w.outerEnds = 'both'; })).toContain('Missing or misattached link e-1');
  });

  it('old layouts without the choice replay byte for byte', () => {
    const d = uncorrected().drawing, saved = saveAutoLayout(doc, d);
    expect(saved).not.toContain('outerEnds');
    expect(saveAutoLayout(doc, restoreAutoLayout(doc, saved))).toBe(saved);
  });

  it('pins the corrected end of the draw.io export to the middle of the outer edge of its port cell', () => {
    const d = result.recommended.drawing, t = pin(d, 'E0.pe0x0');
    expect(t.side).toBe('W');
    const file = new DOMParser().parseFromString(renderAutoDrawio(d, 'auto', doc), 'text/xml');
    const objects = Array.from(file.getElementsByTagName('object')) as unknown as XmlElement[];
    const link = objects.find(o => o.getAttribute('pg-kind') === 'link' && o.getAttribute('pg-id') === 'e-1')!;
    const port = objects.find(o => o.getAttribute('pg-kind') === 'port' && o.getAttribute('pg-port') === 'pe0x0')!;
    const cell = link.getElementsByTagName('mxCell')[0]!;
    expect(cell.getAttribute('target')).toBe(port.getAttribute('id'));
    const style = Object.fromEntries(cell.getAttribute('style')!.split(';').filter(Boolean).map(s => s.split('=') as [string, string]));
    expect([style.entryX, style.entryY, style.entryPerimeter]).toEqual(['0', '0.5', '0']);
    // The port cell is the painted name box.
    const geometry = port.getElementsByTagName('mxGeometry')[0]!;
    expect(Number(geometry.getAttribute('height'))).toBeCloseTo(visibleTerminal(t).h, 6);
  });

  it('gives the same drawing with the saved layout as the previous drawing', () => {
    const d = result.recommended.drawing;
    const again = autoLayout(doc, { previous: saveAutoLayout(doc, d) });
    expect(saveAutoLayout(doc, again.recommended.drawing)).toBe(saveAutoLayout(doc, d));
  });

  it('draws the corrected end of the SVG wire at the outer midpoint', () => {
    const d = result.recommended.drawing, mid = outerMidpoint(pin(d, 'E0.pe0x0'));
    const file = new DOMParser().parseFromString(renderAutoSvg(d), 'image/svg+xml');
    const lines = Array.from(file.getElementsByTagName('polyline')) as unknown as XmlElement[];
    const line = lines.find(l => l.getAttribute('data-id') === 'e-1')!;
    const last = line.getAttribute('points')!.trim().split(/\s+/).at(-1)!.split(',').map(Number);
    expect(last[0]).toBeCloseTo(mid.x, 2);
    expect(last[1]).toBeCloseTo(mid.y, 2);
    // The centre of the name is more than 2 px away: the test sees the move.
    const t = pin(d, 'E0.pe0x0');
    expect(Math.abs(t.x + t.w / 2 - mid.x)).toBeGreaterThan(2);
  });

  it('corrects the same end in parallel workers', () => {
    const run = spawnSync(process.execPath, ['--input-type=module', '-e', `
      import {readFileSync} from 'node:fs';
      import {autoLayoutParallel,parseTopology,saveAutoLayout} from './dist/index.js';
      const doc=parseTopology(readFileSync(${JSON.stringify(sheet)},'utf8'));
      process.stdout.write(saveAutoLayout(doc,(await autoLayoutParallel(doc)).recommended.drawing));
    `], { encoding: 'utf8' });
    expect(run.status, run.stderr).toBe(0);
    expect(run.stdout).toBe(saveAutoLayout(doc, result.recommended.drawing));
  });

  it('smooths a corrected end from the edge of its name', () => {
    // A square turn close before the outer end: smoothing keeps the lead straight
    // only until it clears the reservation beyond the edge of the name.
    const d = structuredClone(result.recommended.drawing), e1 = wire(d, 'e-1'), t = pin(d, e1.to);
    const mid = outerMidpoint(t), off = t.x + t.w / 2 - mid.x, gap = 3;
    // The turn stands near the frame border; only the terminal may limit it here.
    d.items = d.items.filter(b => b.kind !== 'group');
    expect(off).toBeGreaterThan(2);
    const lead = t.w / 2 + gap + 1 + 2, bend = { x: mid.x - lead, y: mid.y };
    e1.points = [e1.points[0]!, { x: bend.x, y: bend.y - 60 }, bend, mid];
    const arc = smoothCables(d).get(e1)!.steps.find(s => s.arc && s.to.y === mid.y)!;
    // From the terminal centre the lead would leave 2 px; from the outer end it leaves 2 + off, capped at 4.
    expect(arc.arc!.radius).toBeCloseTo(Math.min(4, 2 + off), 9);
    delete e1.outerEnds;
    e1.points[3] = { x: t.x + t.w / 2, y: mid.y };
    e1.points[2] = { x: e1.points[3].x - lead, y: mid.y };
    e1.points[1] = { x: e1.points[2].x, y: mid.y - 60 };
    const centre = smoothCables(d).get(e1)!.steps.find(s => s.arc && s.to.y === mid.y)!;
    expect(centre.arc!.radius).toBeCloseTo(2, 9);
  });
});

describe('the admission of a corrected end', () => {
  const tried = () => {
    const base = uncorrected(), frozen = JSON.stringify(base);
    const out = correctEndExits(net, base);
    return { base, frozen, out };
  };
  it('accepts the copy when every guard passes', () => {
    const { base, out } = tried();
    expect(out.work).toMatchObject({ wrongEdge: 1, trials: 1, corrected: 1, refused: {} });
    expect(out.candidate).not.toBe(base);
    expect(saveAutoLayout(doc, out.candidate.drawing)).toBe(saveAutoLayout(doc, result.recommended.drawing));
    expect(out.candidate.metrics).toEqual(result.recommended.metrics);
  });

  const refusals: [string, (base: Candidate) => void][] = [
    ['check', base => vi.spyOn(evaluation, 'evaluate').mockImplementation(() => ({ errors: ['blocked'], metrics: base.metrics }))],
    ['halo', () => {
      const real = directLines.chordHalos;
      // The moved chord would need a halo on the first group title.
      vi.spyOn(directLines, 'chordHalos').mockImplementation(d => {
        const items = real(d), i = items.findIndex(b => b.kind === 'group');
        return d.links.some(w => w.outerEnds) ? items.map((b, j) => j === i ? { ...b, titleHalo: !b.titleHalo || undefined } as typeof b : b) : items;
      });
    }],
    ['ink', () => {
      const real = terminal.visibleLength;
      // The moved copy ends at the outer midpoint: its ink is 1000 px longer.
      vi.spyOn(terminal, 'visibleLength').mockImplementation((w, a, b) => real(w, a, b) + (w.outerEnds ? 1000 : 0));
    }],
    ['shape', () => {
      const real = shape.ends;
      vi.spyOn(shape, 'ends').mockImplementation((w, a, b) => w.outerEnds ? [{ away: true, hairpin: true, hook: false }, { away: true, hairpin: false, hook: false }] : real(w, a, b));
    }],
    ['closeRun', () => vi.spyOn(shape, 'preservesGaps').mockReturnValue(false)],
    ['clearance', () => vi.spyOn(detour, 'keepsClearance').mockReturnValue(false)],
    ['trace', () => {
      const real = evaluation.traceColours;
      // The move would recolour the first link.
      vi.spyOn(evaluation, 'traceColours').mockImplementation((n, d) => {
        const colours = real(n, d);
        return d.links.some(w => w.outerEnds) ? colours.map((c, i) => i ? c : (c ?? 0) + 1) : colours;
      });
    }],
  ];
  it.each(refusals)('keeps the incumbent exactly when the %s guard refuses', (reason, mock) => {
    const base = uncorrected(), frozen = JSON.stringify(base);
    mock(base);
    const out = correctEndExits(net, base);
    expect(out.work).toMatchObject({ wrongEdge: 1, trials: 1, corrected: 0, refused: { [reason]: 1 } });
    expect(out.candidate).toBe(base);
    expect(JSON.stringify(base)).toBe(frozen);
  });

  // Every metric in which a lower value is better refuses the move when it gets worse.
  const metricKeys = ['crossings', 'maxCrossingsPerLink', 'shallowCrossings', 'crowdedBends', 'traceTurns', 'bends',
    'length', 'area', 'againstFlow', 'peerDistance', 'refinementCost', 'cost'] as const;
  it.each(metricKeys)('keeps the incumbent exactly when the %s metric gets worse', key => {
    const base = uncorrected(), frozen = JSON.stringify(base), real = evaluation.evaluate;
    vi.spyOn(evaluation, 'evaluate').mockImplementation((n, d) => {
      const e = real(n, d);
      return d.links.some(w => w.outerEnds) ? { ...e, metrics: { ...e.metrics, [key]: e.metrics[key] + 1e-6 } } : e;
    });
    const out = correctEndExits(net, base);
    expect(out.work).toMatchObject({ wrongEdge: 1, trials: 1, corrected: 0, refused: { [key]: 1 } });
    expect(out.candidate).toBe(base);
    expect(JSON.stringify(base)).toBe(frozen);
  });

  /** Fix the visible length of e-1: `before` px from the centre end, `after` px from the outer end. */
  const inkOf = (before: number, after: number) => {
    vi.spyOn(terminal, 'visibleLength').mockImplementation(w => w.outerEnds ? after : before);
  };
  it('accepts a visible length increase of exactly half the short side of the name', () => {
    const base = uncorrected(), allowance = inkAllowance(pin(base.drawing, 'E0.pe0x0'));
    const box = visibleTerminal(pin(base.drawing, 'E0.pe0x0'));
    expect(allowance).toBe(Math.min(box.w, box.h) / 2);
    inkOf(100, 100 + allowance);
    expect(correctEndExits(net, base).work).toMatchObject({ corrected: 1, refused: {} });
  });
  it('refuses a visible length increase just over half the short side of the name', () => {
    const base = uncorrected(), allowance = inkAllowance(pin(base.drawing, 'E0.pe0x0'));
    inkOf(100, 100 + allowance + 1e-6);
    const out = correctEndExits(net, base);
    expect(out.work).toMatchObject({ corrected: 0, refused: { ink: 1 } });
    expect(out.candidate).toBe(base);
  });

  it('counts a wrong-edge end on a shared name and leaves it in place', () => {
    const base = uncorrected();
    const t = pin(base.drawing, 'E0.pe0x0');
    // The visible box of a shared name is its whole reservation; this end still
    // leaves through the top edge of it.
    t.fan = 9;
    expect(leavesWrongEdge(t, wire(base.drawing, 'e-1'), 1)).toBe(true);
    const out = correctEndExits(net, base);
    expect(out.work).toMatchObject({ wrongEdge: 0, shared: 1, trials: 0, corrected: 0 });
    expect(out.candidate).toBe(base);
  });
});

describe('the end correction on a sheet with carried ends', () => {
  const both = 'goldens/synthetic/two-open-members-take-one-gap-by-content.yaml';
  const bothDoc = parse(readFileSync(both, 'utf8'));
  const bothNet = orderForSearch(makeNetwork(bothDoc));
  const full = autoLayout(bothDoc);
  // Free alignment moves a block of this sheet first; the exact counts below read the end
  // correction of the leader before that move.
  const leader = correctEndExits(bothNet, beforeFreeAlign(full).recommended);
  /** The corrected leader with every end back at its centre. */
  const centred = (): Candidate => {
    const c = structuredClone(leader.candidate), d = c.drawing;
    d.links = d.links.map(w => {
      const { outerEnds: _, ...rest } = w;
      return { ...rest, points: centredPoints(w, pin(d, w.from), pin(d, w.to)) } as Wire;
    });
    return { ...c, metrics: evaluate(bothNet, d).metrics };
  };

  it('carries the other end of a straight wire to its outer midpoint', () => {
    expect(leader.work).toMatchObject({ wrongEdge: 13, corrected: 12, carried: 2, refused: { trace: 1 } });
    // The final recommendation: the end correction ran after free alignment.
    expect(full.recommended.revisions?.slice(-2)).toEqual(['free-align', 'end-exit']);
    expect(full.work!.endExit).toMatchObject({ carried: 1 });
    for (const d of [leader.candidate.drawing, full.recommended.drawing]) {
      const carried = d.links.filter(w => w.outerEnds === 'both');
      expect(carried.length).toBeGreaterThan(0);
      for (const w of carried) {
        expect(w.points[0]).toEqual(outerMidpoint(pin(d, w.from)));
        expect(w.points.at(-1)).toEqual(outerMidpoint(pin(d, w.to)));
      }
      // The one refused end (a trace colour would change) keeps its centre.
      expect(wrongEdges(d)).toEqual(['c2.e1~h1.c:1']);
    }
  });

  it('refuses a carried end that cannot take an outer end', () => {
    const base = centred(), d = base.drawing;
    // The carried end of each wire that the search left straight: it leaves its name
    // through the outer edge until the other end moves.
    const carriedEnds = new Set(leader.candidate.drawing.links.filter(l => l.outerEnds === 'both').flatMap(l => {
      const w = wire(d, l.id);
      return [0, 1].filter(end => !leavesWrongEdge(pin(d, end ? w.to : w.from), w, end as 0 | 1)).map(end => end ? w.to : w.from);
    }));
    expect(carriedEnds.size).toBe(2);
    const real = terminal.takesOuterEnd;
    vi.spyOn(terminal, 'takesOuterEnd').mockImplementation((t, owner) => !!t && !carriedEnds.has((t as Terminal).id) && real(t, owner));
    const out = correctEndExits(bothNet, base);
    expect(out.work).toMatchObject({ carried: 0, refused: { otherEnd: 2 } });
  });

  it('corrects ends in fast mode too', () => {
    const fast = autoLayout(bothDoc, { fast: true }), work = fast.work!.endExit!;
    expect(work.corrected).toBeGreaterThan(0);
    expect(fast.recommended.drawing.links.some(w => w.outerEnds)).toBe(true);
    expect(wrongEdges(fast.recommended.drawing)).toEqual([]);
    expect(work.trials).toBe(work.corrected + Object.values(work.refused).reduce((n, k) => n + k!, 0));
  });
});

describe('the surviving routes of a previous drawing with outer ends', () => {
  const head = `portograph: 2
groups:
  cores: {}
  edges: {}
nodes:
  C0: { group: cores, class: router, ports: [pc0, pc1] }
  C1: { group: cores, class: router, ports: [pc0, pc1] }
  E0: { group: edges, class: router, ports: [pe0x0, pe0x1] }
  E1: { group: edges, class: router, ports: [pe1x0, pe1x1] }
links:
  - { id: e-1, from: C0.pc0, to: E0.pe0x0 }
  - { id: e-2, from: C0.pc1, to: E1.pe1x0 }
  - { id: e-3, from: C1.pc0, to: E0.pe0x1 }
`;
  it('starts every surviving wire from the centres of its ends', () => {
    const previous = autoLayout(parse(head + '  - { id: e-4, from: C1.pc1, to: E1.pe1x1 }\n')).recommended.drawing;
    const moved = previous.links.filter(w => w.id !== 'e-4' && w.outerEnds);
    expect(moved.length).toBeGreaterThan(0);
    const kept = survivingRoutes(orderForSearch(makeNetwork(parse(head))), previous)!;
    expect(kept).toBeDefined();
    for (const w of kept.drawing.links) {
      const old = wire(previous, w.id);
      expect(w.outerEnds).toBeUndefined();
      expect(w.points).toEqual(centredPoints(old, pin(previous, w.from), pin(previous, w.to)));
    }
  });
});

describe('the end correction after the placement trial', () => {
  it('corrects the drawing that the placement trial picked, and no alternative', () => {
    // two-bundles-on-one-face-stand-side-by-side: the trial replaces the leader.
    const trialDoc = parse(readFileSync('goldens/synthetic/two-bundles-on-one-face-stand-side-by-side.yaml', 'utf8'));
    const trialNet = orderForSearch(makeNetwork(trialDoc));
    const r = autoLayout(trialDoc), d = r.recommended.drawing;
    expect(r.work!.placementTrial!.picked).toBeDefined();
    expect(r.recommended.revisions?.at(-1)).toBe('end-exit');
    expect(r.work!.endExit!.corrected).toBeGreaterThan(0);
    for (const alternative of r.alternatives) expect(alternative.drawing.links.some(w => w.outerEnds)).toBe(false);
    // The pass ran on the picked drawing as the final labels left it: undoing the moved
    // ends and correcting again gives the same drawing.
    const c = structuredClone(r.recommended);
    c.drawing.links = c.drawing.links.map(w => {
      const { outerEnds: _, ...rest } = w;
      return { ...rest, points: centredPoints(w, pin(c.drawing, w.from), pin(c.drawing, w.to)) } as Wire;
    });
    c.metrics = evaluate(trialNet, c.drawing).metrics;
    c.revisions = c.revisions?.filter(v => v !== 'end-exit');
    expect(saveAutoLayout(trialDoc, correctEndExits(trialNet, c).candidate.drawing)).toBe(saveAutoLayout(trialDoc, d));
  });
});
