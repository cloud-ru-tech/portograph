import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { canonicalDrawing, firstDifference, reversed, reversedPlacement } from '../scripts/r3-lib.mjs';
import { placementProblems } from '../scripts/sheet-check.mjs';
import { autoLayout, evaluate, makeNetwork, parse, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import type { Drawing, InputDocument } from '../src/index.js';

/** The core maps with the providers of both hubs on one row, each over its hub. The sheet has turned names at 16 px; at 9 px it has no classes. */
const related = (variant: string, size: number) => {
  const text = readFileSync(`goldens/synthetic/a-core-map-keeps-its-providers-on-one-row-with-one-dwdm-node-${variant}.yaml`, 'utf8');
  if (size === 16) return text;
  const plain = text.replace(/^classes: .*\n/m, '');
  expect(plain).not.toBe(text);
  return plain;
};
/** The shift in px of a centre that a reader does not see as a move: about one gap between nodes (36 px). */
const SAME_PLACE = 40;
/** The largest short side of a node in px. Without the rule for slim nodes six nodes have 236 px or more, with it the largest has 211. */
const SLIM = 230;

/** One provider port and its link more, on the first router of hub A. */
function edited(text: string) {
  const next = text.replace('      - { name: ha10, label: Tyrnix }\n', '$&      - { name: ha11, label: Brenquil }\n')
    .replace('ports: [ha01, ha03,', 'ports: [ha11, ha01, ha03,').replace('  - [providers_a.ha10, a2.ha10, { id: ha10 }]\n', '$&  - [providers_a.ha11, a1.ha11, { id: ha11 }]\n');
  expect(next.match(/ha11/g)).toHaveLength(5);
  return next;
}
function sound(doc: InputDocument, drawing: Drawing) {
  expect(evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
  expect(placementProblems(doc, drawing)).toEqual([]);
  const ends = (l: { from: object; to: object }) => [l.from, l.to].map(e => { const { node, port } = e as { node: string; port: string }; return `${node}.${port}`; });
  expect(Object.fromEntries(drawing.links.map(l => [l.id, [l.from, l.to]]))).toEqual(Object.fromEntries(doc.links.map(l => [l.id, ends(l)])));
}

/** One test file for each map, so that they run at the same time. */
export const coreMap = (variant: 'in-each-hub' | 'for-each-destination') => describe(`core map with one DWDM node ${variant}`, () => {
  it.each([[9, true], [9, false], [16, true], [16, false]])('holds its relations at %i px before and after an edit (fast: %s)', (size, fast) => {
    const text = related(variant, size), doc = parse(text), next = parse(edited(text));
    const before = autoLayout(doc, { fast }), previous = saveAutoLayout(doc, before.recommended.drawing);
    expect(restoreAutoLayout(doc, previous)).toEqual(before.recommended.drawing);
    expect(before.work!.budget).toBe(fast ? 'fast' : 'full');
    // Each ordinary start was refused before the router, so the drawing comes from a slot.
    expect(before.work!.placement!.ordinary.every(o => o.tried > 0 && o.refused === o.tried)).toBe(true);
    expect(before.recommended.strategy).toBe('relations');
    const after = autoLayout(next, { fast, previous }), old = new Map(before.recommended.drawing.items.map(b => [b.id, b]));
    // One more provider leaves each node where it was.
    for (const b of after.recommended.drawing.items) if (b.kind === 'node') {
      const o = old.get(b.id)!;
      expect(Math.hypot(b.x + b.w / 2 - o.x - o.w / 2, b.y + b.h / 2 - o.y - o.h / 2), b.id).toBeLessThan(SAME_PLACE);
    }
    // A previous drawing only adds scenes, after those of the search without it.
    const fresh = autoLayout(next, { fast }), slots = after.work!.placement!.slots;
    expect(slots.slice(0, fresh.work!.placement!.slots.length)).toEqual(fresh.work!.placement!.slots);
    expect(slots.slice(fresh.work!.placement!.slots.length).every(s => s.towardPrevious)).toBe(true);
    expect(fresh.work!.placement!.slots.some(s => s.towardPrevious)).toBe(false);
    // The fast search costs at most a close call more. The full search has no such rule: its later passes can gain less on the second scene.
    if (fast) expect(after.recommended.metrics.cost).toBeLessThanOrEqual(fresh.recommended.metrics.cost + 0.1);
    for (const [of, result] of [[doc, before], [next, fresh], [next, after]] as const)
      for (const { drawing } of [result.recommended, ...result.alternatives]) sound(of, drawing);
    // No node is wide and high: its ports are on one axis, apart from those that fit anyway.
    const nodes = before.recommended.drawing.items.filter(b => b.kind === 'node');
    expect(Math.max(...nodes.map(b => Math.min(b.w, b.h)))).toBeLessThan(SLIM);
    if (size === 16) for (const { drawing } of [before.recommended, ...before.alternatives]) {
      const names = drawing.pins.filter(p => p.owner.startsWith('providers') && p.kind === 'named');
      expect(names.length).toBeGreaterThan(20);
      expect(names.every(p => p.turn === 'always' && (p.textRotation === -90) === (p.side === 'N' || p.side === 'S'))).toBe(true);
    }
  });

  it('does not depend on the order of the input', () => {
    const text = related(variant, 9), lay = (yaml: string) => canonicalDrawing(autoLayout(parse(yaml), { fast: true }).recommended.drawing), written = lay(text);
    for (const turned of [...(['nodes', 'groups', 'links'] as const).map(key => reversed(text, key)), reversedPlacement(text)]) {
      expect(turned).not.toBe(text);
      expect(firstDifference(written, lay(turned))).toBeUndefined();
    }
  });
});
