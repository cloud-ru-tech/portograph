import { describe, expect, it } from 'vitest';
import { autoLayout, makeNetwork, evaluate, parseTopology, renderAutoDrawio, renderAutoSvg, restoreAutoLayout, saveAutoLayout } from '../src/index.js';
import type { Drawing } from '../src/auto/types.js';

const BEFORE = `
portograph: 3
groups:
  fabric: {label: Fabric}
  access: {label: Access}
nodes:
  a: {group: fabric, ports: [p1, p2, p3]}
  b: {group: fabric, ports: [p1, p2, p3]}
  x: {group: access, ports: [left, right]}
  y: {group: access, ports: [left, right]}
placement:
  - {sameRow: [a, b]}
  - {above: [fabric, access]}
links:
  - [a.p1, x.left, {id: ax}]
  - [b.p1, x.right, {id: bx}]
  - [a.p2, y.left, {id: ay}]
  - [b.p2, y.right, {id: by}]
`;
const AFTER = BEFORE.replace('placement:', '  z: {group: access, ports: [left, right]}\nplacement:')
  + '  - [a.p3, z.left, {id: az}]\n  - [b.p3, z.right, {id: bz}]\n';

const layout = (yaml: string, previous?: string) => {
  const doc = parseTopology(yaml);
  const search = autoLayout(doc, previous === undefined ? {} : { previous, incremental: true });
  const { drawing } = search.recommended;
  // Every result passes the whole check, replays and exports.
  expect(evaluate(makeNetwork(doc), drawing).errors).toEqual([]);
  const saved = saveAutoLayout(doc, drawing), restored = restoreAutoLayout(doc, saved);
  expect(saveAutoLayout(doc, restored)).toBe(saved);
  expect(renderAutoSvg(restored)).toBe(renderAutoSvg(drawing));
  expect(renderAutoDrawio(restored)).toBe(renderAutoDrawio(drawing));
  return { doc, drawing, saved, report: search.incremental };
};
const body = (d: Drawing, id: string) => d.items.find(b => b.id === id)!;
const pin = (d: Drawing, id: string) => d.pins.find(p => p.id === id)!;
const wire = (d: Drawing, id: string) => d.links.find(w => w.id === id)!;
const centre = (r: { x: number; y: number; w: number; h: number }) => ({ x: r.x + r.w / 2, y: r.y + r.h / 2 });

describe('incremental layout, example of issue 46', () => {
  const before = layout(BEFORE);
  const after = layout(AFTER, before.saved);

  it('keeps the old nodes, links and linked ports when a device with two uplinks comes', () => {
    expect(after.report?.level).toBe(1);
    for (const id of ['a', 'b', 'x', 'y']) expect(centre(body(after.drawing, id)), id).toEqual(centre(body(before.drawing, id)));
    for (const id of ['ax', 'bx', 'ay', 'by']) {
      expect(wire(after.drawing, id).points, id).toEqual(wire(before.drawing, id).points);
      expect(wire(after.drawing, id).trace, id).toBe(wire(before.drawing, id).trace);
    }
    for (const id of ['a.p1', 'a.p2', 'b.p1', 'b.p2', 'x.left', 'x.right', 'y.left', 'y.right']) {
      const { side, x, y } = pin(before.drawing, id);
      expect(pin(after.drawing, id), id).toMatchObject({ side, x, y });
    }
  });
});
